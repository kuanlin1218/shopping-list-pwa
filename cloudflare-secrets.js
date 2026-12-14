import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';

const [origin,contact]=process.argv.slice(2);
let parsed;
try{parsed=new URL(origin);}catch{}
if(parsed?.protocol!=='https:'||parsed.origin!==origin||!/^mailto:[^\s@]+@[^\s@]+$/.test(contact??'')){
  console.error('用法：npm run push:secrets -- https://你的帳號.github.io mailto:你的信箱');
  process.exit(1);
}

const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const path='.push-data/cloudflare-secrets.json';
mkdirSync('.push-data',{recursive:true});
try{
  writeFileSync(path,JSON.stringify({
    PUSH_ORIGIN:origin,PUSH_CONTACT:contact,PUSH_ENROLLMENT_KEY:randomBytes(24).toString('base64url'),
    PUSH_VAPID_JWK:JSON.stringify(privateKey.export({format:'jwk'}))
  },null,2),{flag:'wx',mode:0o600});
  console.log('已建立 '+path+'。請妥善保管，啟用碼在 PUSH_ENROLLMENT_KEY 欄位。');
}catch(error){
  if(error.code!=='EEXIST')throw error;
  console.error('金鑰檔已存在。請沿用現有金鑰，避免手機訂閱失效。');
  process.exitCode=1;
}
