let direct=false, socket, serial=0, cfg;
// A closing WebSocket may report errors after a new connection has started.
// Keep requests scoped to the socket that sent them.
function wsEndpoint(endpoint){
  let info;
  try { info=new URL(endpoint); } catch {}
  if(info?.protocol==='ws:')throw Error('已停用未加密的 WS 直连，请升级板端服务并重新粘贴 WSS 地址。');
  if(info?.protocol!=='wss:' || !/^wss:\/\/[a-z0-9.-]+(?::\d{1,5})?\/?#[a-f0-9]{48}$/i.test(endpoint) ||
     !/^#[a-f0-9]{48}$/.test(info.hash) || info.username || info.password || info.search || info.pathname!=='/')
    throw Error('请粘贴 tsp-eda 输出的完整 WSS 连接信息');
  return info;
}
function pair(endpoint, signal){
  const info=wsEndpoint(endpoint);
  if(!crypto.subtle)throw Error('当前环境不支持 WSS 安全配对，请在嘉立创 EDA 中打开扩展');
  const secret=info.hash.slice(1);info.hash='';
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const s=new WebSocket(info.href);
    s.requests=new Map();
    const cancel=()=>s.close();
    signal.addEventListener('abort',cancel,{once:true});
    s.onclose=e=>{
      signal.removeEventListener('abort',cancel);
      const error=Object.assign(Error(e.code===4003?'配对失败，请重新复制连接信息':'WSS 连接中断，请确认板端服务可达、证书受信任且域名或 IP 与证书匹配'),{retry:e.code!==4003,status:e.code});
      reject(error);
      for(const p of s.requests.values()) p.reject(error);
      s.requests.clear();
      if(s===socket && session && !demo){
        modelApi.offline();
        jobProgress.offline();
        message(error.message);$('#link').textContent='已断开';$('#link').className='';
      }
    };
    s.onmessage=async event=>{
      if(signal.aborted)return;
      try{
        const obj=JSON.parse(event.data);
        if(obj.nonce){
          const enc=new TextEncoder();
          const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
          const mac=await crypto.subtle.sign('HMAC',key,enc.encode(obj.nonce));
          if(!signal.aborted)s.send([...new Uint8Array(mac)].map(n=>n.toString(16).padStart(2,'0')).join(''));
        }else if(obj.paired){
          resolve(s);
        }else{
          const p=s.requests.get(obj.id);
          if(p){s.requests.delete(obj.id); obj.error?p.reject(Error(obj.error)):p.resolve(obj.data);}
        }
      }catch(e){reject(e);s.close();}
    };
  });
}
function wsRequest(op,args,s=socket){
  if(op==='disconnect'){s?.close();return Promise.resolve();}
  return new Promise((resolve,reject)=>{
    if(s?.readyState!==WebSocket.OPEN)return reject(Error('WSS 已断开，请重新连接'));
    const id=++serial;
    const deadline=setTimeout(()=>{s.requests.delete(id);reject(Error('板端请求超时'));},50000);
    s.requests.set(id,{resolve:d=>{clearTimeout(deadline);resolve(d);},reject:e=>{clearTimeout(deadline);reject(e);}});
    s.send(JSON.stringify({id,op,args}));
  });
}
function showSettings(data){
  if(!data){$('#prefs').hidden=true; return;}
  $('#prefs').hidden=false;
  if(JSON.stringify(data)===JSON.stringify(cfg))return;
  cfg=data;
  $('#base').value=cfg.base;
  $('#source').replaceChildren(...cfg.sources.map(x=>new Option(x,x)));
  $('#source').value=cfg.source;
  $('#current').textContent=cfg.base+'/taishan-ai · '+cfg.source;
}
$('#addSource').onclick=()=>{
  const url=$('#newSource').value.trim().replace(/\/+$/,'');
  if(!/^https:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[\w.-]+)*$/i.test(url))return message('请填写有效的 HTTPS 仓库根地址');
  const sel=$('#source');
  if(![...sel.options].some(o=>o.value===url))sel.add(new Option(url,url));
  sel.value=url;
  $('#newSource').value='';message('已加入列表，请保存设置。',true);
};
$('#deleteSource').onclick=()=>{
  const sel=$('#source');
  if(sel.value==='https://huggingface.co')return message('默认源需要保留。');
  sel.remove(sel.selectedIndex);sel.selectedIndex=0;
};
$('#savePrefs').onclick=async()=>{
  if(boardBusy()||demo)return;
  const data={base:$('#base').value.trim(),source:$('#source').value,sources:all('#source option').map(o=>o.value)};
  if(!data.base.startsWith('/'))return message('请输入板端绝对路径。');
  try{
    showSettings(await api('settings',data));
    $('#prefs').open=false;
    message('已保存。旧目录中的模型保持原位。',true);
    await refresh();
  }catch(e){message(e.message);}
};

