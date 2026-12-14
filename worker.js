import { randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { deliveryWindow,digest,HttpError,minute,secretMatches,validateReminders,validateSubscription } from './push-protocol.js';

const maxBody=262144;
const maxBatch=6;

function configuration(env){
  let privateJWK;
  try{privateJWK=JSON.parse(env.PUSH_VAPID_JWK);}catch{}
  const fields=['x','y','d'];
  if(!env.PUSH_DB||!env.PUSH_ORIGIN||!env.PUSH_CONTACT||!env.PUSH_ENROLLMENT_KEY||privateJWK?.crv!=='P-256'
    ||privateJWK.kty!=='EC'||!fields.every(key=>typeof privateJWK[key]==='string'&&/^[\w-]{43}$/.test(privateJWK[key]))){
    throw new HttpError(503,'Cloudflare 通知服務尚未設定完成');
  }
  const publicKey=Buffer.concat([Buffer.from([4]),Buffer.from(privateJWK.x,'base64url'),Buffer.from(privateJWK.y,'base64url')]).toString('base64url');
  return {db:env.PUSH_DB,privateJWK,publicKey,contact:env.PUSH_CONTACT,key:env.PUSH_ENROLLMENT_KEY};
}

async function readJson(request){
  if(request.headers.get('Content-Type')?.split(';')[0]!=='application/json')throw new HttpError(415,'需要 JSON 資料');
  if(!request.body)throw new HttpError(400,'缺少通知資料');
  if(Number(request.headers.get('Content-Length'))>maxBody)throw new HttpError(413,'通知資料超過上限');
  const reader=request.body.getReader(),decoder=new TextDecoder();
  let content='',size=0;
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.byteLength;
    if(size>maxBody){await reader.cancel();throw new HttpError(413,'通知資料超過上限');}
    content+=decoder.decode(value,{stream:true});
  }
  try{return JSON.parse(content+decoder.decode());}catch{throw new HttpError(400,'通知資料格式錯誤');}
}

function respond(data,status,headers){
  return Response.json(data,{status,headers});
}

async function replaceReminders(db,device,jobs,now){
  const snapshot=JSON.stringify(jobs);
  await db.batch([
    db.prepare(`DELETE FROM reminders WHERE device=? AND NOT EXISTS (
      SELECT 1 FROM json_each(?) WHERE json_extract(value,'$.id')=reminders.id
      AND (json_extract(value,'$.sendAt')>? OR json_extract(value,'$.sendAt')=reminders.send_at)
    )`).bind(device,snapshot,now),
    db.prepare(`INSERT INTO reminders(device,id,title,due_label,send_at,retry_at)
      SELECT ?,json_extract(job.value,'$.id'),json_extract(job.value,'$.title'),json_extract(job.value,'$.dueLabel'),
        json_extract(job.value,'$.sendAt'),json_extract(job.value,'$.sendAt') FROM json_each(?) job
      WHERE EXISTS (SELECT 1 FROM devices WHERE token=?) AND (json_extract(job.value,'$.sendAt')>? OR EXISTS (
        SELECT 1 FROM reminders WHERE device=? AND id=json_extract(job.value,'$.id') AND send_at=json_extract(job.value,'$.sendAt')
      ))
      ON CONFLICT(device,id) DO UPDATE SET title=excluded.title,due_label=excluded.due_label,
        retry_at=CASE WHEN send_at=excluded.send_at THEN retry_at ELSE excluded.retry_at END,
        delivered=CASE WHEN send_at=excluded.send_at THEN delivered ELSE 0 END,send_at=excluded.send_at`
    ).bind(device,snapshot,device,now,device)
  ]);
}

export async function handlePushRequest(request,env,now=Date.now()){
  const {method}=request;
  const path=new URL(request.url).pathname;
  const origin=request.headers.get('Origin');
  const headers={'Cache-Control':'no-store','Vary':'Origin'};
  try{
    if(origin===env.PUSH_ORIGIN&&origin)headers['Access-Control-Allow-Origin']=origin;
    else if(origin||method!=='GET')throw new HttpError(403,'此網頁來源未允許使用推播');
    if(method==='OPTIONS')return new Response(null,{status:204,headers:{
      ...headers,'Access-Control-Allow-Methods':'GET, POST, PUT, DELETE','Access-Control-Allow-Headers':'Authorization, Content-Type'
    }});
    const {db,publicKey,key}=configuration(env);
    if(method==='GET'&&path==='/api/push/config')return respond({publicKey,requiresKey:true},200,headers);
    if(method==='POST'&&path==='/api/push/devices'){
      const body=await readJson(request);
      if(!secretMatches(body?.key,key))throw new HttpError(403,'通知啟用碼不正確');
      const subscription=validateSubscription(body?.subscription),token=randomBytes(32).toString('base64url');
      await db.batch([
        db.prepare('DELETE FROM devices WHERE endpoint=?').bind(subscription.endpoint),
        db.prepare('INSERT INTO devices(token,endpoint,subscription) VALUES(?,?,?)')
          .bind(digest(token),subscription.endpoint,JSON.stringify(subscription))
      ]);
      return respond({token},201,headers);
    }
    if(path==='/api/push/reminders'&&['PUT','DELETE'].includes(method)){
      const bearer=request.headers.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
      const device=bearer&&digest(bearer);
      if(!device||!await db.prepare('SELECT token FROM devices WHERE token=?').bind(device).first()){
        throw new HttpError(401,'請重新啟用此裝置的通知');
      }
      if(method==='DELETE'){
        await db.prepare('DELETE FROM devices WHERE token=?').bind(device).run();
        return new Response(null,{status:204,headers});
      }
      const body=await readJson(request);
      const jobs=validateReminders(body?.reminders,now);
      await replaceReminders(db,device,jobs,now);
      return respond({scheduled:jobs.filter(job=>job.sendAt>now).length},200,headers);
    }
    throw new HttpError(404,'找不到通知功能');
  }catch(error){
    if(!error.status)console.error('通知 API 發生錯誤',error.code??error.name);
    return respond({error:error.status?error.message:'通知服務暫時無法使用'},error.status??500,headers);
  }
}

async function sendPush(config,subscription,payload,ttl,topic){
  const {buildPushHTTPRequest}=await import('@pushforge/builder');
  const {endpoint,headers,body}=await buildPushHTTPRequest({
    privateJWK:config.privateJWK,subscription,message:{
      payload,adminContact:config.contact,options:{ttl,topic,urgency:'normal'}
    }
  });
  headers.delete('content-length');
  const response=await fetch(endpoint,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(8000)});
  await response.body?.cancel();
  return response.status;
}

export async function dispatchReminders(env,send=sendPush,clock=Date.now){
  const config=configuration(env),{db}=config;
  const candidates=await db.prepare(`SELECT device,id,send_at FROM reminders
    WHERE delivered=0 AND retry_at<=? ORDER BY retry_at LIMIT ?`).bind(clock(),maxBatch).all();
  for(const candidate of candidates.results){
    const current=clock();
    const lease=current+2*minute;
    const job=await db.prepare(`UPDATE reminders SET retry_at=? WHERE device=? AND id=? AND send_at=?
      AND delivered=0 AND retry_at<=? RETURNING *`).bind(lease,candidate.device,candidate.id,candidate.send_at,current).first();
    if(!job)continue;
    const finish=db.prepare(`UPDATE reminders SET delivered=1 WHERE device=? AND id=? AND send_at=? AND retry_at=?`)
      .bind(job.device,job.id,job.send_at,lease);
    const ttl=Math.floor((job.send_at+deliveryWindow-clock())/1000);
    if(ttl<1){await finish.run();continue;}
    const device=await db.prepare('SELECT subscription FROM devices WHERE token=?').bind(job.device).first();
    if(!device)continue;
    const topic=digest(`${job.device}:${job.id}:${job.send_at}`).slice(0,32);
    let status;
    try{
      status=await send(config,JSON.parse(device.subscription),{
        title:job.title,body:`${job.due_label} 到期`,tag:topic
      },ttl,topic);
    }catch(error){console.error('推播傳送待重試',error.code??error.name);}
    if(status===404||status===410)await db.prepare('DELETE FROM devices WHERE token=?').bind(job.device).run();
    else if((status>=200&&status<300)||[400,413].includes(status))await finish.run();
  }
}

export default {
  fetch(request,env){return handlePushRequest(request,env);},
  scheduled(_event,env,ctx){ctx.waitUntil(dispatchReminders(env));}
};
