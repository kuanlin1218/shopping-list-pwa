import { randomBytes } from 'node:crypto';
import { existsSync,readFileSync,writeFileSync } from 'node:fs';
import { telegramApi,telegramConfiguration } from './telegram.js';

const secretPath='.push-data/telegram-secrets.json';
const tokenPath='.push-data/telegram-bot-token.txt';

function httpsOrigin(value){
  let url;
  try{url=new URL(value);}catch{}
  if(url?.protocol!=='https:'||url.origin!==value)throw new Error('請輸入完整 HTTPS 網域，結尾不要加斜線或路徑。');
  return url.origin;
}

async function prepare(url){
  const origin=httpsOrigin(url);
  if(existsSync(secretPath))throw new Error('Telegram 設定檔已存在，請沿用原來的檔案。');
  if(!existsSync(tokenPath))throw new Error(`請先把 BotFather 提供的 Bot Token 存在 ${tokenPath}。`);
  const token=readFileSync(tokenPath,'utf8').trim();
  if(!/^\d+:[\w-]+$/.test(token))throw new Error('Bot Token 格式錯誤。');
  const bot=await telegramApi(token,'getMe',{});
  const env={PUSH_ORIGIN:origin,TELEGRAM_BOT_TOKEN:token,TELEGRAM_BOT_USERNAME:bot.result?.username,
    TELEGRAM_WEBHOOK_SECRET:randomBytes(32).toString('base64url')};
  if(bot.status!==200)throw new Error(`Telegram 無法驗證 Bot Token（${bot.status}）。`);
  telegramConfiguration(env);
  writeFileSync(secretPath,JSON.stringify(env,null,2),{mode:0o600,flag:'wx'});
  console.log(`已建立 ${secretPath}，Bot 為 @${env.TELEGRAM_BOT_USERNAME}。`);
}

async function webhook(url){
  const endpoint=new URL('/api/push/telegram/webhook',httpsOrigin(url)).href;
  if(!existsSync(secretPath))throw new Error('請先執行 npm run telegram:prepare。');
  const {token,secret}=telegramConfiguration(JSON.parse(readFileSync(secretPath,'utf8')));
  const result=await telegramApi(token,'setWebhook',{url:endpoint,secret_token:secret,allowed_updates:['message']});
  if(result.status!==200)throw new Error(`Telegram 無法設定 Webhook（${result.status}）。`);
  const check=await telegramApi(token,'getWebhookInfo',{});
  if(check.result?.url!==endpoint)throw new Error('Telegram 回傳的 Webhook 網址與設定不符。');
  console.log(`Telegram Webhook 已連線：${endpoint}`);
}

try{
  const [action,origin]=process.argv.slice(2);
  if(action==='prepare')await prepare(origin);
  else if(action==='webhook')await webhook(origin);
}catch(error){
  // 只顯示已知訊息，避免 HTTP 錯誤物件洩漏包含 Bot Token 的網址。
  const safe=/^(請|Telegram|Bot Token)/.test(error.message)?error.message:'無法連線到 Telegram，請檢查網路後再試。';
  console.error(safe);
  process.exitCode=1;
}
