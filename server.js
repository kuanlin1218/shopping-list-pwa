import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const appDir=dirname(fileURLToPath(import.meta.url));
const minute=60000, deliveryWindow=15*minute;
const assets=new Map([
  ['index.html','text/html; charset=utf-8'],['sw.js','text/javascript; charset=utf-8'],
  ['photos.js','text/javascript; charset=utf-8'],['push.js','text/javascript; charset=utf-8'],
  ['manifest.webmanifest','application/manifest+json'],['icon-192.png','image/png'],['icon-512.png','image/png']
]);
const digest=value=>createHash('sha256').update(value).digest('hex');
const secretMatches=(a,b)=>typeof a==='string'&&timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));

class HttpError extends Error{
  constructor(status,message){super(message);this.status=status;}
}

async function readJson(req){
  if(req.headers['content-type']?.split(';')[0]!=='application/json')throw new HttpError(415,'需要 JSON 資料');
  const chunks=[];
  let size=0;
  for await(const chunk of req){
    size+=chunk.length;
    if(size<=262144)chunks.push(chunk);
  }
  if(size>262144)throw new HttpError(413,'通知資料超過上限');
  try{return JSON.parse(Buffer.concat(chunks));}catch{throw new HttpError(400,'通知資料格式錯誤');}
}

function validateSubscription(value){
  const endpoint=value?.endpoint;
  const validKey=(key,length)=>typeof key==='string'&&/^[\w-]+$/.test(key)&&Buffer.from(key,'base64url').length===length;
  if(typeof endpoint!=='string'||endpoint.length>2048||!validKey(value.keys?.p256dh,65)||!validKey(value.keys?.auth,16)){
    throw new HttpError(400,'推播訂閱資料無效');
  }
  let url;
  try{url=new URL(endpoint);}catch{throw new HttpError(400,'推播訂閱網址無效');}
  const host=url.hostname;
  const knownHost=host==='fcm.googleapis.com'||host==='updates.push.services.mozilla.com'
    ||host.endsWith('.push.apple.com')||host.endsWith('.notify.windows.com');
  if(url.protocol!=='https:'||!knownHost||url.port||url.username||url.password||url.hash){
    throw new HttpError(400,'此瀏覽器的推播服務未受到支援');
  }
  return {endpoint,keys:{p256dh:value.keys.p256dh,auth:value.keys.auth}};
}

function validateReminders(reminders,now){
  if(!Array.isArray(reminders)||reminders.length>500)throw new HttpError(400,'每台裝置最多可排程 500 筆提醒');
  const ids=new Set();
  return reminders.map(job=>{
    if(typeof job?.id!=='string'||!job.id||job.id.length>96||ids.has(job.id)
      ||typeof job.title!=='string'||job.title.length>120||typeof job.dueLabel!=='string'||job.dueLabel.length>80
      ||!Number.isSafeInteger(job.sendAt)||job.sendAt<0||job.sendAt>now+100*366*24*60*minute){
      throw new HttpError(400,'提醒資料無效');
    }
    ids.add(job.id);
    return job;
  });
}

export function createReminderServer({database,publicKey,send,allowedOrigins,enrollmentKey='',now=Date.now}){
  const db=new DatabaseSync(database);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS devices (
      token TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, subscription TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminders (
      device TEXT NOT NULL REFERENCES devices(token) ON DELETE CASCADE,
      id TEXT NOT NULL, title TEXT NOT NULL, due_label TEXT NOT NULL,
      send_at INTEGER NOT NULL, retry_at INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(device,id)
    );
    CREATE INDEX IF NOT EXISTS reminder_due ON reminders(delivered,retry_at);`);
  const addDevice=db.prepare('INSERT INTO devices VALUES (?,?,?)');
  const deleteEndpoint=db.prepare('DELETE FROM devices WHERE endpoint=?');
  const findDevice=db.prepare('SELECT token FROM devices WHERE token=?');
  const deleteDevice=db.prepare('DELETE FROM devices WHERE token=?');
  const findReminders=db.prepare('SELECT id, send_at FROM reminders WHERE device=?');
  const removeReminder=db.prepare('DELETE FROM reminders WHERE device=? AND id=?');
  const upsert=db.prepare(`INSERT INTO reminders(device,id,title,due_label,send_at,retry_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(device,id) DO UPDATE SET title=excluded.title,due_label=excluded.due_label,
    retry_at=CASE WHEN send_at=excluded.send_at THEN retry_at ELSE excluded.retry_at END,
    delivered=CASE WHEN send_at=excluded.send_at THEN delivered ELSE 0 END,send_at=excluded.send_at`);
  const dueJobs=db.prepare(`SELECT device,id,send_at FROM reminders WHERE delivered=0 AND retry_at<=? ORDER BY retry_at LIMIT 50`);
  const getJob=db.prepare(`SELECT r.*, d.subscription FROM reminders r JOIN devices d ON d.token=r.device
    WHERE r.device=? AND r.id=? AND r.send_at=? AND r.delivered=0 AND r.retry_at<=?`);
  const markDone=db.prepare('UPDATE reminders SET delivered=1 WHERE device=? AND id=? AND send_at=?');
  const retry=db.prepare('UPDATE reminders SET retry_at=? WHERE device=? AND id=? AND send_at=?');
  function transaction(action){
    db.exec('BEGIN IMMEDIATE');
    try{action();db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
  }

  let dispatching;
  async function dispatch(){
    for(const candidate of dueJobs.all(now())){
      const job=getJob.get(candidate.device,candidate.id,candidate.send_at,now());
      if(!job)continue;
      const expiration=job.send_at+deliveryWindow;
      if(expiration<=now()){markDone.run(job.device,job.id,job.send_at);continue;}
      const tag=digest(`${job.id}:${job.send_at}`).slice(0,32);
      try{
        await send(JSON.parse(job.subscription),JSON.stringify({title:job.title,body:`${job.due_label} 到期`,tag}),{
          TTL:Math.max(1,Math.floor((expiration-now())/1000)),topic:tag,urgency:'normal',timeout:8000
        });
        markDone.run(job.device,job.id,job.send_at);
      }catch(error){
        if([404,410].includes(error.statusCode))deleteDevice.run(job.device);
        else if([400,401,403,413].includes(error.statusCode))markDone.run(job.device,job.id,job.send_at);
        else retry.run(now()+minute,job.device,job.id,job.send_at);
      }
    }
  }
  function runDue(){
    dispatching??=dispatch().finally(()=>{dispatching=undefined;});
    return dispatching;
  }

  async function api(req,res,path){
    const method=req.method,origin=req.headers.origin;
    if(origin){
      if(!allowedOrigins.has(origin))throw new HttpError(403,'此網頁來源未允許使用推播');
      res.setHeader('Access-Control-Allow-Origin',origin);
      res.setHeader('Vary','Origin');
    }else if(method!=='GET')throw new HttpError(403,'缺少網頁來源');
    res.setHeader('Cache-Control','no-store');
    if(method==='OPTIONS'){
      res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST, PUT, DELETE','Access-Control-Allow-Headers':'Authorization, Content-Type'}).end();
      return;
    }
    if(method==='GET'&&path==='/api/push/config')return json(res,200,{publicKey,requiresKey:Boolean(enrollmentKey)});
    if(method==='POST'&&path==='/api/push/devices'){
      const body=await readJson(req);
      if(enrollmentKey&&!secretMatches(body?.key,enrollmentKey))throw new HttpError(403,'通知啟用碼不正確');
      const subscription=validateSubscription(body?.subscription),token=randomBytes(32).toString('base64url');
      transaction(()=>{
        deleteEndpoint.run(subscription.endpoint);
        addDevice.run(digest(token),subscription.endpoint,JSON.stringify(subscription));
      });
      return json(res,201,{token});
    }
    if(path==='/api/push/reminders'&&['PUT','DELETE'].includes(method)){
      const bearer=req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
      const token=bearer&&digest(bearer);
      if(!token||!findDevice.get(token))throw new HttpError(401,'請重新啟用此裝置的通知');
      if(method==='DELETE'){
        deleteDevice.run(token);
        res.writeHead(204).end();
        return;
      }
      const body=await readJson(req),received=now();
      const jobs=validateReminders(body?.reminders,received);
      if(!findDevice.get(token))throw new HttpError(401,'請重新啟用此裝置的通知');
      const existing=new Map(findReminders.all(token).map(job=>[job.id,job.send_at]));
      const upcoming=jobs.filter(job=>job.sendAt>received||existing.get(job.id)===job.sendAt);
      const keep=new Set(upcoming.map(job=>job.id));
      transaction(()=>{
        for(const id of existing.keys())if(!keep.has(id))removeReminder.run(token,id);
        for(const job of upcoming)upsert.run(token,job.id,job.title,job.dueLabel,job.sendAt,job.sendAt);
      });
      return json(res,200,{scheduled:upcoming.filter(job=>job.sendAt>received).length});
    }
    throw new HttpError(404,'找不到通知功能');
  }
  const server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(path.startsWith('/api/')){await api(req,res,path);return;}
      const name=path==='/'?'index.html':path.slice(1);
      if(!['GET','HEAD'].includes(req.method)||!assets.has(name))throw new HttpError(404,'找不到檔案');
      res.writeHead(200,{'Content-Type':assets.get(name),'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});
      res.end(req.method==='HEAD'?undefined:readFileSync(resolve(appDir,name)));
    }catch(error){
      if(res.headersSent){res.destroy();return;}
      if(!error.status)console.error('通知服務發生錯誤',error.code??error.name);
      json(res,error.status??500,{error:error.status?error.message:'通知服務暫時無法使用'});
    }
  });
  return {server,runDue,close:async()=>{await dispatching;db.close();}};
}

function json(res,status,data){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(data));
}

async function start(){
  const {default:webPush}=await import('web-push');
  const port=Number(process.env.PORT??8000),host=process.env.HOST??'127.0.0.1';
  const origin=process.env.PUSH_ORIGIN, enrollmentKey=process.env.PUSH_ENROLLMENT_KEY;
  const isPublic=Boolean(origin)||!['127.0.0.1','localhost','::1'].includes(host);
  if(isPublic&&!enrollmentKey){
    throw new Error('對外開放推播服務前請設定 PUSH_ENROLLMENT_KEY。');
  }
  if(isPublic&&!process.env.PUSH_CONTACT)throw new Error('對外使用時請設定 PUSH_CONTACT 為維護者的聯絡信箱或 HTTPS 網址。');
  const dataDir=resolve(process.env.PUSH_DATA_DIR??resolve(appDir,'.push-data'));
  mkdirSync(dataDir,{recursive:true});
  const keyPath=resolve(dataDir,'vapid.json');
  let keys;
  try{keys=JSON.parse(readFileSync(keyPath,'utf8'));}catch(error){
    if(error.code!=='ENOENT')throw error;
    writeFileSync(keyPath,JSON.stringify(webPush.generateVAPIDKeys()),{flag:'wx',mode:0o600});
    keys=JSON.parse(readFileSync(keyPath,'utf8'));
  }
  const subject=process.env.PUSH_CONTACT??'https://example.com';
  const app=createReminderServer({
    database:resolve(dataDir,'reminders.sqlite'),publicKey:keys.publicKey,enrollmentKey,
    allowedOrigins:new Set([`http://127.0.0.1:${port}`,`http://localhost:${port}`,...(origin?[origin]:[])]),
    send:(subscription,payload,options)=>webPush.sendNotification(subscription,payload,{
      ...options,vapidDetails:{...keys,subject}
    })
  });
  app.server.listen(port,host,()=>console.log(`待辦清單服務 http://${host}:${port}/`));
  const timer=setInterval(()=>app.runDue().catch(error=>console.error('提醒排程暫時無法執行',error.code??error.name)),5000);
  function stop(){clearInterval(timer);app.server.close(()=>{void app.close();});}
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await start();
