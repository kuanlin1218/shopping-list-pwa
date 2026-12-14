import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import worker,{ dispatchReminders,handlePushRequest } from '../worker.js';

function makeD1(){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  sqlite.exec(readFileSync(new URL('../migrations/0001_push.sql',import.meta.url),'utf8'));
  function statement(sql,args=[]){
    const query=sqlite.prepare(sql);
    return {
      bind:(...values)=>statement(sql,values),
      first:async()=>query.get(...args)??null,
      all:async()=>({results:query.all(...args)}),
      run:async()=>query.run(...args)
    };
  }
  return {
    prepare:sql=>statement(sql),
    async batch(statements){
      sqlite.exec('BEGIN');
      try{
        for(const query of statements)await query.run();
        sqlite.exec('COMMIT');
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
