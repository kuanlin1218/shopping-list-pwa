import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createECDH, generateKeyPairSync, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import worker,{ buildReminderRequest,dispatchReminders,handlePushRequest } from '../worker.js';
import { digest } from '../push-protocol.js';

test('outbound Apple Web Push uses RFC 8291 aes128gcm and the existing VAPID key',async()=>{
  const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const privateJWK=privateKey.export({format:'jwk'});
  const publicKey=Buffer.concat([Buffer.from([4]),Buffer.from(privateJWK.x,'base64url'),Buffer.from(privateJWK.y,'base64url')]).toString('base64url');
  const receiver=createECDH('prime256v1');
  receiver.generateKeys();
  const subscription={endpoint:'https://web.push.apple.com/fixture',keys:{
    p256dh:receiver.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')
  }};
  const {endpoint,headers,body}=await buildReminderRequest({privateJWK,publicKey,contact:'mailto:test@example.org'},
    subscription,{title:'test',body:'fixture'},120,'fixture');
  assert.equal(endpoint,subscription.endpoint);
  assert.equal(headers.get('Content-Encoding'),'aes128gcm');
  assert.equal(headers.get('TTL'),'120');
  assert.ok(headers.get('Authorization').endsWith(`k=${publicKey}`));
  assert.equal(body[20],65,'the encrypted body carries a 65-byte uncompressed ECDH key');
});

function makeD1(){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  sqlite.exec(readFileSync(new URL('../migrations/0001_push.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0002_telegram.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0003_webpush_ready.sql',import.meta.url),'utf8'));
  function statement(sql,args=[]){
    const query=sqlite.prepare(sql);
    return {
      bind:(...values)=>statement(sql,values),
      first:async()=>query.get(...args)??null,
      all:async()=>({results:query.all(...args)}),
      run:async()=>({meta:query.run(...args)})
    };
  }
  return {
    prepare:sql=>statement(sql),
    async batch(statements){
      sqlite.exec('BEGIN');
      try{
        const results=[];
        for(const query of statements)results.push(await query.run());
        sqlite.exec('COMMIT');
        return results;
      }catch(error){sqlite.exec('ROLLBACK');throw error;}
    },
    close:()=>sqlite.close()
  };
}

test('Cloudflare endpoint authenticates, atomically replaces reminders and delivers only current jobs',async()=>{
  const db=makeD1();
  const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const env={PUSH_DB:db,PUSH_ORIGIN:'https://list.example.org',PUSH_CONTACT:'mailto:test@example.org',
    PUSH_ENROLLMENT_KEY:'fixture-key',PUSH_VAPID_JWK:JSON.stringify(privateKey.export({format:'jwk'}))};
  let now=Date.now(),token,fail;
  const calls=[];
  const clock=()=>now;
  const send=async(_config,subscription,payload,ttl,topic)=>{
    if(fail)return fail;
    calls.push({subscription,payload,ttl,topic});
    return 201;
  };
  function request(path,method='GET',data,extraHeaders={}){
    return new Request('https://reminders.example.org/api/push/'+path,{method,body:data&&JSON.stringify(data),headers:{
      'Content-Type':'application/json',Origin:env.PUSH_ORIGIN,...(token?{Authorization:'Bearer '+token}:{}),...extraHeaders
    }});
  }
  const api=(...args)=>handlePushRequest(request(...args),env,now);
  const subscription={endpoint:'https://web.push.apple.com/fixture',keys:{
    p256dh:Buffer.alloc(65,1).toString('base64url'),auth:Buffer.alloc(16,2).toString('base64url')+'=='
  }};
  const job=(id,offset,title)=>({id,sendAt:now+offset,title,dueLabel:'明天 09:00'});
  const sync=async reminders=>assert.equal((await api('reminders','PUT',{reminders})).status,200);
  try{
    const config=await worker.fetch(request('config'),env,{});
    const {publicKey,requiresKey}=await config.json();
    assert.equal(Buffer.from(publicKey,'base64url').length,65);
    assert.equal(requiresKey,true);
    assert.equal((await api('devices','OPTIONS')).status,204);
    assert.equal((await api('config','GET',undefined,{Origin:'https://other.example.org'})).status,403);
    assert.equal((await api('devices','POST',{key:'wrong',subscription})).status,403);
    assert.equal((await api('reminders','PUT',{reminders:[]})).status,401);
    const response=await api('devices','POST',{key:env.PUSH_ENROLLMENT_KEY,subscription});
    assert.equal(response.status,201);
    ({token}=await response.json());
    const first=job('a',5000,'第一期'),canceled=job('b',500,'刪掉的待辦'),change=job('c',1000,'舊日期'),moved=job('c',9000,'新日期');
    await sync([first,canceled,change]);
    await sync([first,moved]);
    now+=5500;
    await Promise.all([dispatchReminders(env,send,clock),dispatchReminders(env,send,clock)]);
    assert.deepEqual(calls.map(call=>call.payload.title),['第一期']);
    assert.equal(calls[0].subscription.endpoint,subscription.endpoint);
    assert.equal(calls[0].topic,calls[0].payload.tag);
    assert.ok(calls[0].ttl>0);
    const past=job('past',-10,'已逾期');
    await sync([first,moved,past]);
    await dispatchReminders(env,send,clock);
    assert.equal(calls.length,1,'same or already-past jobs do not send again');
    now+=5000;
    fail=503;
    await dispatchReminders(env,send,clock);
    now+=2*60000;
    fail=undefined;
    await dispatchReminders(env,send,clock);
    assert.deepEqual(calls.map(call=>call.payload.title),['第一期','新日期']);
    const next=job('a',1000,'第二期');
    await sync([next]);
    now+=2000;
    await dispatchReminders(env,send,clock);
    assert.deepEqual(calls.map(call=>call.payload.title),['第一期','新日期','第二期']);
    await sync([job('expire',1000,'訂閱過期')]);
    now+=2000;
    fail=410;
    await dispatchReminders(env,send,clock);
    assert.equal((await api('reminders','PUT',{reminders:[]})).status,401);
  }finally{db.close();}
});

test('public enrollment isolates devices and applies rate and reminder limits',async()=>{
  const db=makeD1();
  const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const usedKeys=[];
  const limiter={async limit({key}){usedKeys.push(key);return {success:true};}};
  const blocked={async limit(){return {success:false};}};
  const env={PUSH_DB:db,PUSH_ORIGIN:'https://list.example.org',PUSH_CONTACT:'mailto:test@example.org',
    PUSH_PUBLIC_ENROLLMENT:'true',PUSH_REGISTER_LIMIT:limiter,PUSH_SYNC_LIMIT:limiter,
    PUSH_VAPID_JWK:JSON.stringify(privateKey.export({format:'jwk'}))};
  let now=Date.now();
  const api=(path,method='GET',body,extraHeaders={})=>handlePushRequest(new Request(
    'https://reminders.example.org/api/push/'+path,{
      method,body:body&&JSON.stringify(body),headers:{'Content-Type':'application/json',
        Origin:env.PUSH_ORIGIN,'CF-Connecting-IP':'192.0.2.1',...extraHeaders}
    }),env,now);
  const subscription=(name,auth=2)=>({endpoint:'https://web.push.apple.com/'+name,keys:{
    p256dh:Buffer.alloc(65,1).toString('base64url'),auth:Buffer.alloc(16,auth).toString('base64url')
  }});
  const enroll=async name=>{
    const response=await api('devices','POST',{subscription:subscription(name)});
    assert.equal(response.status,201);
    return 'Bearer '+(await response.json()).token;
  };
  const job=(id,title)=>({id,title,sendAt:now+1000,dueLabel:'今天 15:00'});
  try{
    assert.equal((await (await api('config')).json()).requiresKey,false);
    const first=await enroll('first-device'),second=await enroll('second-device');
    assert.ok(usedKeys.includes('192.0.2.1'));
    const sendFor=(auth,jobs)=>api('reminders','PUT',{reminders:jobs},{Authorization:auth});
    assert.equal((await sendFor(first,[job('same-id','第一台提醒')])).status,200);
    assert.equal((await sendFor(second,[job('same-id','第二台提醒')])).status,200);
    assert.equal((await api('reminders','PUT',{reminders:[]})).status,401);
    assert.equal((await sendFor(first,Array.from({length:101},(_,i)=>job(String(i),'測試')))).status,400);
    assert.equal((await api('devices','POST',{subscription:subscription('second-device',3)})).status,409);
    assert.equal((await api('reminders','DELETE',undefined,{Authorization:first})).status,204);
    now+=1100;
    const sent=[];
    await dispatchReminders(env,async(_config,target,payload)=>{
      sent.push({endpoint:target.endpoint,title:payload.title});
      return 201;
    },()=>now);
    assert.deepEqual(sent,[{endpoint:subscription('second-device').endpoint,title:'第二台提醒'}]);
    env.PUSH_REGISTER_LIMIT=blocked;
    assert.equal((await api('devices','POST',{subscription:subscription('third-device')})).status,429);
    env.PUSH_SYNC_LIMIT=blocked;
    const rateLimited=await sendFor(second,[]);
    assert.equal(rateLimited.status,429);
    assert.equal(rateLimited.headers.get('Retry-After'),'60');
  }finally{db.close();}
});


test('switching to Web Push resumes only current reminders from synced devices',async()=>{
  const db=makeD1();
  const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const env={PUSH_DB:db,PUSH_ORIGIN:'https://list.example.org',PUSH_CONTACT:'mailto:test@example.org',
    PUSH_ENROLLMENT_KEY:'fixture-key',PUSH_VAPID_JWK:JSON.stringify(privateKey.export({format:'jwk'}))};
  const oldWebPush=randomBytes(32).toString('base64url'),oldTelegram=randomBytes(32).toString('base64url');
  let now=Date.now();
  const original=now+1000;
  const sent=[];
  const dispatch=()=>dispatchReminders(env,async(_config,_device,payload)=>{sent.push(payload.title);return 201;},()=>now);
  const api=(path,token,method,body)=>handlePushRequest(new Request('https://worker.example.org/api/push/'+path,{
    method,body:JSON.stringify(body),headers:{Origin:env.PUSH_ORIGIN,'Content-Type':'application/json',Authorization:'Bearer '+token}
  }),env,now);
  try{
    for(const [token,channel] of [[oldWebPush,'webpush'],[oldTelegram,'telegram']]){
      const endpoint='https://web.push.apple.com/'+channel;
      await db.prepare('INSERT INTO devices(token,endpoint,subscription,channel) VALUES (?,?,?,?)')
        .bind(digest(token),endpoint,JSON.stringify({endpoint}),channel).run();
      await db.prepare('INSERT INTO reminders(device,id,title,due_label,send_at,retry_at) VALUES (?,?,?,?,?,?)')
        .bind(digest(token),'legacy',channel,'舊時間',original,original).run();
    }
    now+=2000;
    await dispatch();
    assert.deepEqual(sent,[]);
    const snapshot={reminders:[
      {id:'legacy',title:'舊時間',dueLabel:'舊時間',sendAt:original},
      {id:'current',title:'目前的待辦',dueLabel:'新時間',sendAt:now+1000}
    ]};
    assert.equal((await api('telegram/link',oldTelegram,'POST',{})).status,404);
    assert.equal((await api('telegram/webhook',oldTelegram,'POST',{})).status,404);
    assert.equal((await api('reminders',oldTelegram,'PUT',snapshot)).status,401);
    assert.equal((await api('reminders',oldWebPush,'PUT',snapshot)).status,200);
    now+=2000;
    await dispatch();
    assert.deepEqual(sent,['目前的待辦']);
  }finally{db.close();}
});
