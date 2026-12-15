import { randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { deliveryWindow,digest,HttpError,minute,secretMatches,validateReminders,validateSubscription } from './push-protocol.js';
import { acceptTelegramWebhook,sendTelegramReminder,startTelegramLink,telegramConfiguration,telegramLinkStatus } from './telegram.js';

const maxBody=262144;
const maxBatch=6;
const publicReminderLimit=100;

function configuration(env){
  const {PUSH_DB:db,PUSH_ORIGIN:origin}=env;
  if(!db||!origin)throw new HttpError(503,'Cloudflare 通知服務尚未設定完成');
  if(env.REMINDER_CHANNEL==='telegram'){
    return {db,channel:'telegram',publicEnrollment:true,telegram:telegramConfiguration(env)};
  }
  let privateJWK;
  try{privateJWK=JSON.parse(env.PUSH_VAPID_JWK);}catch{}
  const fields=['x','y','d'];
  const publicEnrollment=env.PUSH_PUBLIC_ENROLLMENT==='true';
  if(!env.PUSH_CONTACT||(!publicEnrollment&&!env.PUSH_ENROLLMENT_KEY)||privateJWK?.crv!=='P-256'
    ||privateJWK.kty!=='EC'||!fields.every(key=>typeof privateJWK[key]==='string'&&/^[\w-]{43}$/.test(privateJWK[key]))){
    throw new HttpError(503,'Cloudflare 通知服務尚未設定完成');
  }
  const publicKey=Buffer.concat([Buffer.from([4]),Buffer.from(privateJWK.x,'base64url'),Buffer.from(privateJWK.y,'base64url')]).toString('base64url');
  return {db,channel:'webpush',privateJWK,publicKey,contact:env.PUSH_CONTACT,key:env.PUSH_ENROLLMENT_KEY,publicEnrollment};
}

async function requireCapacity(limiter,key){
  if(!limiter||!key)throw new HttpError(503,'通知服務的頻率限制尚未就緒');
  const {success}=await limiter.limit({key});
  if(!success)throw new HttpError(429,'通知操作過於頻繁，請稍後再試');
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
        delivered=CASE WHEN send_at=excluded.send_at THEN delivered ELSE 0 END,send_at=excluded.send_at
      WHERE reminders.title<>excluded.title OR reminders.due_label<>excluded.due_label OR reminders.send_at<>excluded.send_at`
    ).bind(device,snapshot,device,now,device)
  ]);
}

export async function handlePushRequest(request,env,now=Date.now()){
  const {method}=request;
  const path=new URL(request.url).pathname;
  const origin=request.headers.get('Origin');
  const headers={'Cache-Control':'no-store','Vary':'Origin'};
  try{
    if(method==='POST'&&path==='/api/push/telegram/webhook'&&env.REMINDER_CHANNEL==='telegram'){
      const {db,telegram}=configuration(env);
      await acceptTelegramWebhook(request,db,telegram,now,readJson);
      return new Response(null,{status:204,headers});
    }
    if(origin===env.PUSH_ORIGIN&&origin)headers['Access-Control-Allow-Origin']=origin;
    else if(origin||method!=='GET')throw new HttpError(403,'此網頁來源未允許使用推播');
    if(method==='OPTIONS')return new Response(null,{status:204,headers:{
      ...headers,'Access-Control-Allow-Methods':'GET, POST, PUT, DELETE','Access-Control-Allow-Headers':'Authorization, Content-Type'
    }});
    const {db,channel,publicKey,key,publicEnrollment,telegram}=configuration(env);
    const bearer=request.headers.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
    const device=bearer&&digest(bearer);
    if(method==='GET'&&path==='/api/push/config')return respond({channel,publicKey,requiresKey:!publicEnrollment},200,headers);
    if(channel==='telegram'&&path==='/api/push/telegram/link'){
      if(method==='POST'){
        await requireCapacity(env.PUSH_REGISTER_LIMIT,request.headers.get('CF-Connecting-IP'));
        return respond(await startTelegramLink(db,telegram.username,now),201,headers);
      }
      if(method==='GET')return respond({status:await telegramLinkStatus(db,device,now)},200,headers);
      if(method==='DELETE'){
        if(!device)throw new HttpError(401,'缺少裝置綁定資料');
        await requireCapacity(env.PUSH_SYNC_LIMIT,device);
        await db.batch([
          db.prepare('DELETE FROM telegram_links WHERE device_token=?').bind(device),
          db.prepare("DELETE FROM devices WHERE token=? AND channel='telegram'").bind(device)
        ]);
        return new Response(null,{status:204,headers});
      }
    }
    if(channel==='webpush'&&method==='POST'&&path==='/api/push/devices'){
      if(publicEnrollment)await requireCapacity(env.PUSH_REGISTER_LIMIT,request.headers.get('CF-Connecting-IP'));
      const body=await readJson(request);
      if(!publicEnrollment&&!secretMatches(body?.key,key))throw new HttpError(403,'通知啟用碼不正確');
      const subscription=validateSubscription(body?.subscription),token=randomBytes(32).toString('base64url');
      const serialized=JSON.stringify(subscription);
      const [,created]=await db.batch([
        db.prepare('DELETE FROM devices WHERE endpoint=? AND subscription=?').bind(subscription.endpoint,serialized),
        db.prepare('INSERT INTO devices(token,endpoint,subscription) VALUES(?,?,?) ON CONFLICT(endpoint) DO NOTHING')
          .bind(digest(token),subscription.endpoint,serialized)
      ]);
      if(!created.meta.changes)throw new HttpError(409,'此推播訂閱已存在，請從原裝置停用後再啟用');
      return respond({token},201,headers);
    }
    if(path==='/api/push/reminders'&&['PUT','DELETE'].includes(method)){
      if(publicEnrollment&&device)await requireCapacity(env.PUSH_SYNC_LIMIT,device);
      if(!device||!await db.prepare('SELECT token FROM devices WHERE token=? AND channel=?').bind(device,channel).first()){
        throw new HttpError(401,'請重新啟用此裝置的通知');
      }
      if(method==='DELETE'){
        await db.prepare('DELETE FROM devices WHERE token=?').bind(device).run();
        return new Response(null,{status:204,headers});
      }
      const body=await readJson(request);
      const jobs=validateReminders(body?.reminders,now);
      if(publicEnrollment&&jobs.length>publicReminderLimit)throw new HttpError(400,`每台裝置最多可排程 ${publicReminderLimit} 筆提醒`);
      await replaceReminders(db,device,jobs,now);
      return respond({scheduled:jobs.filter(job=>job.sendAt>now).length},200,headers);
    }
    throw new HttpError(404,'找不到通知功能');
  }catch(error){
    if(!error.status)console.error('通知 API 發生錯誤',error.code??error.name);
    if(error.status===429)headers['Retry-After']='60';
    return respond({error:error.status?error.message:'通知服務暫時無法使用'},error.status??500,headers);
  }
}

export async function buildReminderRequest(config,subscription,payload,ttl,topic){
  const {default:webPush}=await import('web-push');
  const details=webPush.generateRequestDetails(subscription,JSON.stringify(payload),{
    vapidDetails:{subject:config.contact,publicKey:config.publicKey,privateKey:config.privateJWK.d},
    contentEncoding:'aes128gcm',TTL:ttl,topic,urgency:'normal'
  });
  const headers=new Headers(details.headers);
  headers.delete('content-length');
  return {endpoint:details.endpoint,headers,body:details.body};
}

async function sendPush(config,subscription,payload,ttl,topic){
  const {endpoint,headers,body}=await buildReminderRequest(config,subscription,payload,ttl,topic);
  const response=await fetch(endpoint,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(8000)});
  await response.body?.cancel();
  return response.status;
}

export async function dispatchReminders(env,send,clock=Date.now){
  const config=configuration(env),{db}=config;
  const isTelegram=config.channel==='telegram';
  send??=isTelegram?sendTelegramReminder:sendPush;
  if(isTelegram)await db.prepare('DELETE FROM telegram_links WHERE expires_at<=?').bind(clock()).run();
  const candidates=await db.prepare(`SELECT r.device,r.id,r.send_at FROM reminders r JOIN devices d ON d.token=r.device
    WHERE d.channel=? AND r.delivered=0 AND r.retry_at<=? ORDER BY r.retry_at LIMIT ?`).bind(config.channel,clock(),maxBatch).all();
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
    let status,retryAfter;
    try{
      const result=await send(config,JSON.parse(device.subscription),{
        title:job.title,body:`${job.due_label} 到期`,tag:topic
      },ttl,topic);
      status=result?.status??result;
      retryAfter=result?.retryAfter;
      if(isTelegram&&result?.transportError)console.warn('Telegram 連線失敗，將重試',result.transportError);
    }catch(error){console.error('推播傳送待重試',error.code??error.name);}
    if(status>=400)console.warn('推播服務拒收',status);
    if((isTelegram&&status===403)||(!isTelegram&&[404,410].includes(status))){
      await db.prepare('DELETE FROM devices WHERE token=?').bind(job.device).run();
    }
    else if((status>=200&&status<300)||[400,413].includes(status))await finish.run();
    else if(status===429&&Number.isFinite(retryAfter)&&retryAfter>120){
      await db.prepare('UPDATE reminders SET retry_at=? WHERE device=? AND id=? AND send_at=? AND retry_at=?')
        .bind(clock()+retryAfter*1000,job.device,job.id,job.send_at,lease).run();
    }
  }
}

export default {
  fetch(request,env){return handlePushRequest(request,env);},
  scheduled(_event,env,ctx){ctx.waitUntil(dispatchReminders(env));}
};
