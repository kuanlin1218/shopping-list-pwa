import { randomBytes } from 'node:crypto';
import { digest,HttpError,minute,secretMatches } from './push-protocol.js';

const linkLifetime=10*minute;

export function telegramConfiguration(env){
  const {TELEGRAM_BOT_TOKEN:token,TELEGRAM_BOT_USERNAME:username,TELEGRAM_WEBHOOK_SECRET:secret}=env;
  if(!/^\d+:[\w-]+$/.test(token??'')||!/^\w{5,32}$/.test(username??'')||!/^[\w-]{32,256}$/.test(secret??'')){
    throw new HttpError(503,'Telegram 通知服務尚未設定完成');
  }
  return {token,username,secret};
}

export async function telegramApi(token,method,body,fetcher=(...args)=>globalThis.fetch(...args)){
  let response;
  try{
    response=await fetcher(`https://api.telegram.org/bot${token}/${method}`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
      redirect:'error',signal:AbortSignal.timeout(8000)
    });
  }catch(error){
    const describe=value=>String(value??'')
      .replaceAll(token,'[Token]').replace(/https?:\/\/[^\s]+/gi,'[網址]')
      .replace(/\b\d+:[\w-]{8,}\b/g,'[Token]').replace(/[\r\n]/g,' ').slice(0,160);
    return {status:0,transportError:{name:describe(error?.name),message:describe(error?.message),
      cause:describe(error?.cause?.code??error?.cause?.message)}};
  }
  const result=await response.json().catch(()=>null);
  if(response.ok&&result?.ok)return {status:200,result:result.result};
  return {status:result?.error_code??(response.ok?502:response.status),retryAfter:result?.parameters?.retry_after};
}

export async function sendTelegramReminder(config,subscription,payload){
  return telegramApi(config.telegram.token,'sendMessage',{
    chat_id:subscription.chatId,text:`待辦提醒：${payload.title}\n${payload.body}`
  });
}

export async function startTelegramLink(db,username,now){
  const code=randomBytes(24).toString('base64url');
  const token=randomBytes(32).toString('base64url');
  await db.prepare('INSERT INTO telegram_links(code_hash,device_token,expires_at) VALUES(?,?,?)')
    .bind(digest(code),digest(token),now+linkLifetime).run();
  return {token,url:`https://t.me/${username}?start=${code}`};
}

export async function telegramLinkStatus(db,device,now){
  if(!device)throw new HttpError(401,'缺少裝置綁定資料');
  const result=await db.prepare(`SELECT CASE WHEN EXISTS (
    SELECT 1 FROM devices WHERE token=? AND channel='telegram'
  ) THEN 'linked' WHEN EXISTS (
    SELECT 1 FROM telegram_links WHERE device_token=? AND expires_at>?
  ) THEN 'pending' ELSE 'expired' END AS status`).bind(device,device,now).first();
  return result.status;
}

export async function acceptTelegramWebhook(request,db,config,now,readJson){
  if(!secretMatches(request.headers.get('X-Telegram-Bot-Api-Secret-Token'),config.secret)){
    throw new HttpError(403,'Webhook 驗證失敗');
  }
  const {message}=await readJson(request);
  const code=typeof message?.text==='string'&&message.text.match(/^\/start(?:@\w+)?\s+([\w-]{32})$/)?.[1];
  const chatId=message?.chat?.id;
  if(!code||message.chat?.type!=='private'||!Number.isSafeInteger(chatId)||chatId<1||message.from?.id!==chatId)return;
  const hash=digest(code);
  await db.batch([
    db.prepare(`INSERT INTO devices(token,endpoint,subscription,channel)
      SELECT device_token,'telegram:'||device_token,?,'telegram' FROM telegram_links
      WHERE code_hash=? AND expires_at>? ON CONFLICT(token) DO NOTHING`)
      .bind(JSON.stringify({chatId}),hash,now),
    db.prepare('DELETE FROM telegram_links WHERE code_hash=?').bind(hash)
  ]);
}
