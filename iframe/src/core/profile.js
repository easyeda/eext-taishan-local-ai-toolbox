// EDA owns a random per-user binding. The encrypted record and non-exportable
// key stay in this browser profile. Neither store alone contains a usable login.
const connectionStore=(()=>{
  const name='taishan-ai-connection-v1';
  const utf8=new TextEncoder();
  async function binding(create){
    const sdk=edaHost?.sys_Storage;
    let id=await sdk?.getExtensionUserConfig(name);
    if(!id && create){
      id=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
      if(!await sdk?.setExtensionUserConfig(name,id))throw Error('无法写入扩展设置');
    }
    if(id && !/^[0-9a-f]{64}$/.test(id))throw Error('无效的配置标识');
    return id;
  }
  function record(op,id,value){
    return new Promise((resolve,reject)=>{
      const open=indexedDB.open(name,1);
      let expired=false,tx;
      const timeout=setTimeout(()=>{
        expired=true;
        reject(Error('本机存储无响应'));
        try{tx?.abort();}catch{}
      },2500);
      const fail=()=>{clearTimeout(timeout);reject(Error('本机存储不可用'));};
      open.onerror=fail;
      open.onupgradeneeded=()=>open.result.createObjectStore('profiles');
      open.onsuccess=()=>{
        const db=open.result;
        try{
          if(expired)return;
          tx=db.transaction('profiles',op==='get'?'readonly':'readwrite');
          const table=tx.objectStore('profiles'), slot=id.slice(0,24);
          const request=op==='put'?table.put(value,slot):table[op](slot);
          tx.oncomplete=()=>{clearTimeout(timeout);resolve(request.result);};
          tx.onabort=fail;
        }catch{fail();}
        finally{db.close();}
      };
    });
  }
  async function read(allowLegacy=false){
    const id=await binding(false);
    if(!id)return null;
    const item=await record('get',id);
    if(!item)return null;
    // Earlier releases remembered credentials by default. Don't decrypt or
    // reuse such a record until its owner explicitly chooses to load it.
    const legacy=item.optIn!==true;
    if(legacy&&!allowLegacy)return {legacy};
    const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:item.iv,additionalData:utf8.encode(id)},item.key,item.data);
    return {legacy,profile:JSON.parse(new TextDecoder().decode(bytes))};
  }
  async function write(profile){
    const id=await binding(!!profile);
    if(!id)throw Error('无法确认当前用户的配置标识');
    if(!profile)return record('delete',id);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:utf8.encode(id)},key,utf8.encode(JSON.stringify(profile)));
    await record('put',id,{key,iv,data,optIn:true});
  }
  return {read,write};
})();
