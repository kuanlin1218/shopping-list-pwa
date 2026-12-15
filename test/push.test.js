import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { reminderSchedule } from '../push.js';
import { createReminderServer } from '../server.js';

test('configured local time determines the reminder instant',()=>{
  const due=new Date(2028,2,1,0,30);
  const task={date:'2028-03-01',time:'00:30',reminderMinutes:60};
  assert.equal(reminderSchedule(task).sendAt,due.getTime()-3600000);
  assert.equal(reminderSchedule({...task,reminderMinutes:0}).sendAt,due.getTime());
  assert.equal(reminderSchedule({...task,time:''}),null);
});

test('subscriptions, dispatch after close, changes, cancellations and expiration',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'shopping-push-test-'));
  const database=join(directory,'reminders.sqlite');
  const origin='https://list.example.org';
  const payloads=[];
  let time=Date.now(),responseCode;
  const options={database,publicKey:'test-key',enrollmentKey:'test-enrollment-code',
    allowedOrigins:new Set([origin]),now:()=>time,send:async(subscription,payload,delivery)=>{
      if(responseCode)throw {statusCode:responseCode};
      payloads.push({subscription,payload:JSON.parse(payload),delivery});
    }
  };
  let app=createReminderServer(options),base,token;
  async function listen(){
    await new Promise((resolve,reject)=>app.server.once('error',reject).listen(0,'127.0.0.1',resolve));
    base=`http://127.0.0.1:${app.server.address().port}/api/push/`;
  }
  async function close(){
    if(app.server.listening)await new Promise(resolve=>app.server.close(resolve));
    await app.close();
  }
  function request(path,method='GET',body,extraHeaders={}){
    return fetch(base+path,{method,body:body&&JSON.stringify(body),headers:{
      Origin:origin,...(body?{'Content-Type':'application/json'}:{}),
      ...(token?{Authorization:'Bearer '+token}:{}),...extraHeaders
    }});
  }
  const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/fixture',keys:{
    p256dh:Buffer.alloc(65,1).toString('base64url'),auth:Buffer.alloc(16,2).toString('base64url')
  }};
  async function enroll(){
    const response=await request('devices','POST',{key:'test-enrollment-code',subscription});
    assert.equal(response.status,201);
    token=(await response.json()).token;
  }
  const job=(id,sendAt)=>({id,title:'繳電費',dueLabel:'2026/12/15 15:00',sendAt});
  const sync=async reminders=>assert.equal((await request('reminders','PUT',{reminders})).status,200);
  try{
    await listen();
    assert.equal((await request('config')).headers.get('access-control-allow-origin'),origin);
    assert.equal((await request('config','GET',undefined,{Origin:'https://other.example.org'})).status,403);
    assert.equal((await request('devices','POST',{key:'wrong',subscription})).status,403);
    const invalid={...subscription,endpoint:'https://fcm.googleapis.com.other.example.org/path'};
    assert.equal((await request('devices','POST',{key:'test-enrollment-code',subscription:invalid})).status,400);
    assert.equal((await request('reminders','PUT',{reminders:[]})).status,401);
    await enroll();
    const first=job('a',time+1000),canceled=job('b',time+500),old=job('c',time+600),moved=job('c',time+4000);
    await sync([first,canceled,old]);
    await sync([first,moved]);
    await close();
    app=createReminderServer(options);
    await listen();
    time+=1500;
    await Promise.all([app.runDue(),app.runDue()]);
    assert.equal(payloads.length,1);
    assert.equal(payloads[0].payload.title,'繳電費');
    assert.match(payloads[0].payload.body,/15:00 到期/);
    assert.equal(payloads[0].subscription.endpoint,subscription.endpoint);
    await sync([first,moved]);
    await app.runDue();
    assert.equal(payloads.length,1,'a delivered schedule is not sent again after a sync');
    time+=3000;
    responseCode=503;
    await app.runDue();
    assert.equal(payloads.length,1);
    responseCode=undefined;
    time+=60000;
    await app.runDue();
    assert.equal(payloads.length,2,'temporary delivery failures are retried');
    assert.equal((await request('reminders','DELETE')).status,204);
    assert.equal((await request('reminders','PUT',{reminders:[]})).status,401);
    await enroll();
    await sync([job('expired-device',time+10)]);
    time+=20;
    responseCode=410;
    await app.runDue();
    assert.equal((await request('reminders','PUT',{reminders:[]})).status,401);
  }finally{
    await close();
    rmSync(directory,{recursive:true,force:true});
  }
});

test('service worker shows the push and focuses the existing app',async()=>{
  const listeners=new Map(),scope='https://list.example.org/app/';
  let notification,focused=false;
  const self={addEventListener:(name,listener)=>listeners.set(name,listener),registration:{scope,
    async showNotification(title,options){notification={title,...options};}
  },clients:{async matchAll(){return [{url:scope,focus:()=>{focused=true;}}];}}};
  runInNewContext(readFileSync(new URL('../sw.js',import.meta.url),'utf8'),{self,URL});
  const pushed={title:'繳電費',body:'15:00 到期',tag:'one'};
  await new Promise(resolve=>listeners.get('push')({data:{json:()=>pushed},waitUntil:resolve}));
  assert.equal(notification.title,'繳電費');
  assert.equal(notification.tag,'one');
  assert.equal(notification.icon,scope+'icon-192.png');
  await new Promise(resolve=>listeners.get('notificationclick')({notification:{close(){}},waitUntil:resolve}));
  assert.equal(focused,true);
});


test('browser subscribes to Web Push and syncs its reminders',async()=>{
  const storage=new Map(),calls=[];
  const notification={permission:'granted'};
  const publicKey=Buffer.concat([Buffer.from([4]),Buffer.alloc(64)]).toString('base64url');
  let unsubscribed=false,flush;
  const subscription={toJSON:()=>({endpoint:'https://web.push.apple.com/fixture'}),
    async unsubscribe(){unsubscribed=true;}};
  const registration={pushManager:{
    async getSubscription(){return null;},
    async subscribe({userVisibleOnly,applicationServerKey}){
      assert.equal(userVisibleOnly,true);
      assert.deepEqual(Buffer.from(applicationServerKey),Buffer.from(publicKey,'base64url'));
      return subscription;
    }
  }};
  const ctx={Intl,URL,TextEncoder,atob,window:{Notification:notification},Notification:notification,
    setTimeout(callback){flush=callback;},clearTimeout(){},queueMicrotask,
    document:{hidden:false,addEventListener(){}},addEventListener(){},
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
    async fetch(url,options){
      const method=options.method,path=url.pathname.split('/api/push/')[1];
      calls.push({method,path,token:options.headers.Authorization});
      if(path==='config')return Response.json({channel:'webpush',publicKey,requiresKey:false});
      if(path==='devices'&&method==='POST'){
        assert.deepEqual(JSON.parse(options.body).subscription,subscription.toJSON());
        return Response.json({token:'device-token'});
      }
      if(method==='PUT'){
        assert.deepEqual(JSON.parse(options.body),{reminders:[{id:'first'}]});
        return Response.json({scheduled:1});
      }
      return new Response(null,{status:204});
    }
  };
  const client=readFileSync(new URL('../push.js',import.meta.url),'utf8').replaceAll('export function ','function ').replaceAll('export async function ','async function ');
  runInNewContext(client,ctx);
  const button={},status={},keyField={},keyInput={value:''},apiUrl=new URL('https://fixture.org/api/push/');
  await ctx.connectReminders({apiUrl,getRegistration:async()=>registration,
    button,status,keyField,keyInput,getReminders:()=>[{id:'first'}]});
  assert.equal(button.textContent,'啟用通知');
  assert.equal(keyField.hidden,true);
  await button.onclick();
  await flush();
  assert.equal(button.textContent,'停用通知');
  assert.equal(status.textContent,'此裝置已啟用背景通知');
  assert.equal(storage.get('shopping-push-device:'+apiUrl.href),'device-token');
  assert.ok(calls.some(call=>call.method==='PUT'&&call.path==='reminders'&&call.token==='Bearer device-token'));
  await button.onclick();
  assert.ok(calls.some(call=>call.method==='DELETE'&&call.path==='reminders'));
  assert.equal(unsubscribed,true);
  assert.equal(storage.size,0);
});
