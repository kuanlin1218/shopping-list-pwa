import { createHash, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

export const minute=60000;
export const deliveryWindow=15*minute;
export const digest=value=>createHash('sha256').update(value).digest('hex');
export const secretMatches=(a,b)=>typeof a==='string'&&timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));

export class HttpError extends Error{
  constructor(status,message){super(message);this.status=status;}
}

export function validateSubscription(value){
  const endpoint=value?.endpoint;
  const validKey=(key,length)=>typeof key==='string'&&/^[\w-]+={0,2}$/.test(key)&&Buffer.from(key,'base64url').length===length;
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

export function validateReminders(reminders,now){
  if(!Array.isArray(reminders)||reminders.length>500)throw new HttpError(400,'每台裝置最多可排程 500 筆提醒');
  const ids=new Set();
  return reminders.map(job=>{
    if(typeof job?.id!=='string'||!job.id||job.id.length>96||ids.has(job.id)
      ||typeof job.title!=='string'||job.title.length>120||typeof job.dueLabel!=='string'||job.dueLabel.length>80
      ||!Number.isSafeInteger(job.sendAt)||job.sendAt<0||job.sendAt>now+100*366*24*60*minute){
      throw new HttpError(400,'提醒資料無效');
    }
    ids.add(job.id);
    return {id:job.id,title:job.title,dueLabel:job.dueLabel,sendAt:job.sendAt};
  });
}
