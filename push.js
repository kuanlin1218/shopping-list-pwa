const dateFormat=new Intl.DateTimeFormat('zh-TW',{
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
});

export function reminderSchedule(store){
  if(!store.date||!store.time||!Number.isInteger(store.reminderMinutes)||store.reminderMinutes<0)return null;
  const [year,month,day]=store.date.split('-').map(Number);
  const [hour,minute]=store.time.split(':').map(Number);
  const due=new Date(0);
  due.setFullYear(year,month-1,day);
  due.setHours(hour,minute,0,0);
  const sendAt=due.getTime()-store.reminderMinutes*60000;
  if(!Number.isFinite(sendAt))return null;
  return {sendAt,sendLabel:dateFormat.format(sendAt),dueLabel:dateFormat.format(due)};
}

function pushKey(publicKey){
  const encoded=publicKey.replaceAll('-','+').replaceAll('_','/');
  return Uint8Array.from(atob(encoded),char=>char.charCodeAt(0));
}

export async function connectReminders({apiUrl,getRegistration,button,status,keyField,keyInput,telegramLink,getReminders}){
  const baseStorageKey='shopping-push-device:'+apiUrl.href;
  const pairingKey='shopping-telegram-pair:'+apiUrl.href;
  const isTelegram=()=>config?.channel==='telegram';
  const deviceKey=()=>baseStorageKey+(isTelegram()?':telegram':'');
  let token,config,registration,subscription,pairing,pairTimer,checking=false;
  let busy=false,syncing=false,dirty=false,lastSnapshot,timeout;

  async function request(path,{method='GET',body,deviceToken,keepalive=false}={}){
    const response=await fetch(new URL(path,apiUrl),{
      method,cache:'no-store',keepalive,
      headers:{...(body?{'Content-Type':'application/json'}:{}),...(deviceToken?{Authorization:'Bearer '+deviceToken}:{})},
      body:body?JSON.stringify(body):undefined
    });
    const data=response.status===204?{}:await response.json().catch(()=>({}));
    if(!response.ok){
      const error=new Error(data.error??'通知服務暫時無法連線');
      error.status=response.status;
      throw error;
    }
    return data;
  }

  function updateControls(){
    if(isTelegram())button.textContent=token?'停用 Telegram 通知':pairing?'取消連結':'連結 Telegram';
    else button.textContent=token?'停用通知':'啟用通知';
    button.disabled=busy;
    button.hidden=!config;
    keyField.hidden=!config?.requiresKey||Boolean(token);
    telegramLink.hidden=!isTelegram()||!pairing;
    if(isTelegram()&&pairing)telegramLink.href=pairing.url;
  }

  function setToken(value){
    token=value;
    if(value)localStorage.setItem(deviceKey(),value);
    else localStorage.removeItem(deviceKey());
    lastSnapshot=undefined;
    updateControls();
  }

  function setPairing(value){
    pairing=value;
    if(value)localStorage.setItem(pairingKey,JSON.stringify(value));
    else localStorage.removeItem(pairingKey);
    updateControls();
  }

  async function checkPairing(){
    clearTimeout(pairTimer);
    if(!pairing||checking||busy||document.hidden)return;
    const pending=pairing;
    checking=true;
    try{
      const result=await request('telegram/link',{deviceToken:pending.token});
      if(pairing!==pending||busy)return;
      if(result.status==='linked'){
        setToken(pending.token);
        setPairing(null);
        status.textContent='Telegram 已連結，正在同步提醒…';
        queue();
      }else if(result.status==='expired'){
        setPairing(null);
        status.textContent='連結已過期，請重新連結 Telegram。';
      }
    }catch{
      if(pairing===pending)status.textContent='暫時無法確認 Telegram，連線後會重試。';
    }finally{
      checking=false;
      if(pairing&&!document.hidden)pairTimer=setTimeout(checkPairing,4000);
    }
  }

  async function flush(){
    clearTimeout(timeout);
    if(!token||busy||syncing||!dirty)return;
    const deviceToken=token;
    const jobs=getReminders();
    const snapshot=JSON.stringify(jobs);
    dirty=false;
    if(snapshot===lastSnapshot)return;
    syncing=true;
    try{
      await request('reminders',{
        method:'PUT',body:{reminders:jobs},deviceToken,keepalive:new TextEncoder().encode(snapshot).length<60000
      });
      if(deviceToken===token){
        lastSnapshot=snapshot;
        status.textContent=isTelegram()?'此裝置已啟用 Telegram 通知':'此裝置已啟用背景通知';
      }
    }catch(error){
      if(deviceToken===token){
        if(error.status===401){
          setToken(null);
          status.textContent='通知訂閱已失效，請重新啟用。';
        }else if(error.status===400){
          status.textContent=error.message;
        }else{
          dirty=true;
          status.textContent='通知設定尚未同步，連線後會重試。';
          timeout=setTimeout(flush,error.status===429?60000:30000);
        }
      }
    }finally{
      syncing=false;
      if(token&&dirty&&deviceToken===token&&snapshot!==JSON.stringify(getReminders()))queueMicrotask(flush);
    }
  }

  function queue(){
    if(!token)return;
    dirty=true;
    clearTimeout(timeout);
    timeout=setTimeout(flush,150);
  }

  async function recover(){
    try{
      const available=await request('config');
      if(available.channel==='telegram'){
        config=available;
        token=localStorage.getItem(deviceKey());
        if(!token){
          try{pairing=JSON.parse(localStorage.getItem(pairingKey));}catch{setPairing(null);}
        }
        status.textContent=token?'正在同步 Telegram 提醒…':pairing
          ?'在 Telegram 點「開始」，再回到清單。':'連結 Telegram 後，可在私聊收到待辦提醒。';
        updateControls();
        if(pairing)void checkPairing();
        queue();
        return;
      }
      registration=await getRegistration();
      if(!registration||!('pushManager' in registration)||!('Notification' in window)){
        status.textContent='此瀏覽器無法使用背景通知。iPhone 請從主畫面開啟。';
        return;
      }
      if(typeof available.publicKey!=='string'||pushKey(available.publicKey).length!==65)throw new Error('通知服務尚未設定');
      config=available;
      token=localStorage.getItem(deviceKey());
      subscription=await registration.pushManager.getSubscription();
      const currentKey=subscription?.options?.applicationServerKey;
      if(currentKey){
        const expected=pushKey(config.publicKey),actual=new Uint8Array(currentKey);
        if(actual.length!==expected.length||!actual.every((byte,index)=>byte===expected[index])){
          await subscription.unsubscribe();
          subscription=null;
        }
      }
      if(token&&(!subscription||Notification.permission!=='granted')){
        await request('reminders',{method:'DELETE',deviceToken:token}).catch(error=>{
          if(error.status!==401)throw error;
        });
        setToken(null);
      }
      status.textContent=token?'正在同步通知設定…':'啟用後，關閉清單也可收到待辦通知。';
      updateControls();
      queue();
    }catch{
      status.textContent='通知服務尚未連線';
      updateControls();
    }
  }

  button.onclick=async()=>{
    if(busy||!config)return;
    if(!token&&config.requiresKey&&!keyInput.value.trim()){
      status.textContent='請輸入通知啟用碼。';
      keyInput.focus();
      return;
    }
    busy=true;
    updateControls();
    try{
      if(token){
        await request('reminders',{method:'DELETE',deviceToken:token}).catch(error=>{
          if(error.status!==401)throw error;
        });
        setToken(null);
        await subscription?.unsubscribe().catch(()=>{});
        subscription=null;
        status.textContent=isTelegram()?'此裝置已停用 Telegram 通知':'此裝置已停用背景通知';
      }else if(isTelegram()){
        if(pairing){
          await request('telegram/link',{method:'DELETE',deviceToken:pairing.token});
          setPairing(null);
          status.textContent='已取消連結 Telegram。';
        }else{
          const data=await request('telegram/link',{method:'POST'});
          setPairing(data);
          status.textContent='點「開啟 Telegram」，在 Bot 私聊點「開始」，再回到清單。';
        }
      }else{
        if(Notification.permission==='denied')throw new Error('請先在瀏覽器或手機設定中允許通知。');
        subscription??=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:pushKey(config.publicKey)});
        const data=await request('devices',{
          method:'POST',body:{subscription:subscription.toJSON(),key:keyInput.value.trim()}
        });
        setToken(data.token);
        keyInput.value='';
        status.textContent='正在同步通知設定…';
        queue();
      }
    }catch(error){
      status.textContent=!isTelegram()&&window.Notification?.permission==='denied'?'請先在瀏覽器或手機設定中允許通知。':error.message;
    }finally{busy=false;updateControls();if(pairing)void checkPairing();}
  };
  addEventListener('online',()=>{if(config){queue();if(pairing)void checkPairing();}else void recover();});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)void flush();
    else if(config&&(isTelegram()||!token||Notification.permission==='granted')){
      lastSnapshot=undefined;
      queue();
      if(pairing)void checkPairing();
    }
    else void recover();
  });
  await recover();
  return queue;
}
