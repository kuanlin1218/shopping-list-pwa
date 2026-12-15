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

export async function connectReminders({apiUrl,getRegistration,button,status,keyField,keyInput,getReminders}){
  const storageKey='shopping-push-device:'+apiUrl.href;
  let token,config,registration,subscription;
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
    button.setAttribute('aria-pressed',String(Boolean(token)));
    button.disabled=busy||!config;
    if(!config?.requiresKey||token)keyField.hidden=true;
  }

  function setStatus(message,state){
    status.textContent=message;
    button.dataset.state=state;
    button.title=state==='on'?'停用通知':state==='off'?'啟用通知':message;
  }

  function setToken(value){
    token=value;
    if(value)localStorage.setItem(storageKey,value);
    else localStorage.removeItem(storageKey);
    lastSnapshot=undefined;
    updateControls();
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
        setStatus('此裝置已啟用背景通知','on');
      }
    }catch(error){
      if(deviceToken===token){
        if(error.status===401){
          setToken(null);
          setStatus('通知訂閱已失效，請重新啟用。','error');
        }else if(error.status===400){
          setStatus(error.message,'error');
        }else{
          dirty=true;
          setStatus('通知設定尚未同步，連線後會重試。','error');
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
      registration=await getRegistration();
      if(!registration||!('pushManager' in registration)||!('Notification' in window)){
        setStatus('此瀏覽器無法使用背景通知。iPhone 請從主畫面開啟。','error');
        return;
      }
      if(typeof available.publicKey!=='string'||pushKey(available.publicKey).length!==65)throw new Error('通知服務尚未設定');
      config=available;
      token=localStorage.getItem(storageKey);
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
      if(token)setStatus('正在同步通知設定…','pending');
      else setStatus('背景通知已停用。','off');
      updateControls();
      queue();
    }catch{
      setStatus('通知服務尚未連線','error');
      updateControls();
    }
  }

  button.onclick=async()=>{
    if(busy||!config)return;
    if(!token&&config.requiresKey&&!keyInput.value.trim()){
      keyField.hidden=false;
      setStatus('請輸入通知啟用碼。','off');
      keyInput.focus();
      return;
    }
    busy=true;
    updateControls();
    setStatus(token?'正在停用通知…':'正在啟用通知…','pending');
    try{
      if(token){
        await request('reminders',{method:'DELETE',deviceToken:token}).catch(error=>{
          if(error.status!==401)throw error;
        });
        setToken(null);
        await subscription?.unsubscribe().catch(()=>{});
        subscription=null;
        setStatus('此裝置已停用背景通知','off');
      }else{
        if(Notification.permission==='denied')throw new Error('請先在瀏覽器或手機設定中允許通知。');
        subscription??=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:pushKey(config.publicKey)});
        const data=await request('devices',{
          method:'POST',body:{subscription:subscription.toJSON(),key:keyInput.value.trim()}
        });
        setToken(data.token);
        keyInput.value='';
        setStatus('正在同步通知設定…','pending');
        queue();
      }
    }catch(error){
      setStatus(window.Notification?.permission==='denied'?'請先在瀏覽器或手機設定中允許通知。':error.message,'error');
    }finally{busy=false;updateControls();}
  };
  addEventListener('online',()=>{if(config)queue();else void recover();});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)void flush();
    else if(config&&(!token||Notification.permission==='granted')){
      lastSnapshot=undefined;
      queue();
    }
    else void recover();
  });
  await recover();
  return queue;
}
