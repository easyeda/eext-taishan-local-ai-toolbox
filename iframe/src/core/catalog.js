for(const [key,m] of Object.entries(catalog)){
  if(names[key])continue;
  if(m.kind==='embedding'){
    names[key]=['文本相似度 · '+m.repo.split('-ONNX')[0],'分两行输入两段文字，计算向量余弦相似度。越接近 1，语义越相似。'];
  }else if(key.startsWith('cpu_')){
    names[key]=[...names[key.slice(4)]];
    if(key==='cpu_silk') names[key][1]+=' 使用 CPU 进行构图，不含文生图。';
  }
}
function badges(row,m){
  const node=document.createElement('div'); node.className='labels';
  for(const label of [...(m===catalog.flux?["CPU","NPU"]:[m.device]),...m.chips.map(x=>x.toUpperCase())]){
    const el=document.createElement('span');el.textContent=label;
    el.className=label==='CPU'?'cpuTag':label==='NPU'?'npuTag':label.toLowerCase()===metrics.chip?'chipTag':'';
    node.append(el);
  }
  row.querySelector('.name').append(node);
}

// Keep the unapplied form separate from the address and credentials currently in use.
const modelApi=(()=>{
  const toggle=$('#apiToggle'),port=$('#apiPort'),lan=$('#apiLan'),choices=$('#apiChoices');
  const https=$('#apiHttps'),warning=$('#apiWarning');
  const apply=$('#apiApply'),base=$('#apiBase'),model=$('#apiModelId'),keyField=$('#apiToken');
  let live,host='',revision=0,pending=false,configKey='',choicesKey='',revealed=false;
  let keyRequest=0,readingKey=false,hideTimer;
  const reveal=$('#apiReveal'),copyToken=$('#apiCopyToken');
  const selection=()=>all('#apiChoices input:checked').map(x=>x.value);
  function mask(){
    keyRequest++;
    clearTimeout(hideTimer);
    readingKey=revealed=false;
    keyField.value=live?.instance?'••••••••••••':'';
    reveal.textContent='显示';
    keyControls();
  }
  function keyControls(){
    reveal.disabled=copyToken.disabled=readingKey||pending||!session||demo||!live?.instance;
  }
  function feedback(text='',failure=false){
    const note=$('#apiFeedback');
    note.textContent=text;note.hidden=!text;
    note.classList.toggle('failure',failure);
  }
  function reset(address=''){
    revision++;
    host=address;
    live=null;pending=false;configKey=choicesKey='';
    mask();feedback();
    choices.replaceChildren();model.replaceChildren();base.value='';
    $('#apiConfig').hidden=$('#apiAccess').hidden=true;
    toggle.checked=false;toggle.disabled=true;
    $('#apiStatus').classList.remove('ready');
  }
  function offline(){
    reset(host);
    $('#apiStatus').textContent='状态未知';
    $('#apiHint').textContent='连接已中断。板端 API 可能仍在运行，请重新连接后查看。';
  }
  function controls(){
    if(!live)return;
    const locked=pending||busy||demo||!session;
    const selected=selection();
    const changed=port.valueAsNumber!==live.port||lan.checked!==live.lan||(lan.checked&&https.checked!==live.https)||
      selected.length!==live.models.length||selected.some(key=>!live.models.includes(key));
    toggle.disabled=locked||(!live.enabled&&!choices.childElementCount);
    $('#apiCount').textContent=choices.childElementCount?'已选模型 '+selected.length+' / '+choices.childElementCount:'';
    apply.hidden=!live.enabled||live.legacy;
    apply.disabled=locked||!changed;
    for(const input of all('#apiConfig input:not([readonly])'))input.disabled=locked||!!live.legacy;
    https.disabled=locked||!!live.legacy||!lan.checked;
    const plain=live.enabled&&live.lan&&!live.https;
    warning.hidden=!!live.legacy||(!lan.checked&&!plain);
    warning.classList.toggle('warning',plain||(lan.checked&&!https.checked));
    warning.textContent=lan.checked&&!https.checked?'HTTP 会明文传输密钥和请求内容。仅在可信局域网使用，勿映射至公网。':
      plain?'当前仍在使用 HTTP。请应用更改以停止明文传输。':
      'HTTPS 需要板端 ~/.config/tsp-eda/ 下的 tls.crt 和 tls.key。请使用证书覆盖的地址，并在客户端信任签发机构。';
    $('#apiStatus').textContent=pending?'正在更新…':live.legacy?'旧服务运行中':live.enabled?(live.lan?(live.https?'HTTPS 已开启':'HTTP 明文'):'仅板端可用'):'已关闭';
    $('#apiStatus').classList.toggle('ready',live.enabled&&!live.legacy&&!plain);
    keyControls();
  }
  function renderChoices(keys,selected){
    choices.replaceChildren();
    for(const key of keys){
      const label=document.createElement('label'),box=document.createElement('input');
      const title=document.createElement('span'),id=document.createElement('small');
      box.type='checkbox';box.value=key;box.checked=selected.includes(key);
      title.textContent=names[key][0];
      id.textContent=key+' · '+(key==='flux'?'CPU + NPU':catalog[key].device);
      title.append(id);label.append(box,title);choices.append(label);
    }
    $('#apiEmpty').hidden=keys.length>0;
  }
  function endpoint(){
    const path=live?.endpoints?.[model.value];
    $('#apiEndpoint').textContent=path?'POST /v1/'+path+'　·　GET /v1/models':'GET /v1/models';
  }
  function update(data,stamp=revision){
    // A status request sent before a switch or restart can arrive after its reply.
    if(pending||stamp!==revision)return;
    const hint=$('#apiHint');
    if(data?.protocol!==2||!Array.isArray(data.supported)||!Array.isArray(data.models)){
      if(live)reset(host);
      hint.textContent='请更新并重启'+(direct?'板端连接服务 tsp-eda':'Windows SSH 助手')+'，再重新连接以使用 API。';
      $('#apiStatus').textContent='连接端待更新';
      return;
    }
    hint.textContent=data.legacy?'检测到升级前的 API，可能仍在使用明文传输。请关闭开关后重新启用，更新客户端地址和密钥。':
      demo?'预览模式仅展示设置，连接开发板后可启用。':
      '勾选允许访问的模型，默认仅限泰山派本机调用。断开连接后服务继续运行，关闭开关或重启开发板可停止。';
    $('#apiConfig').hidden=false;
    const keys=data.supported.filter(key=>Object.hasOwn(catalog,key)&&readyOnBoard(key));
    const next=JSON.stringify([data.enabled,data.port,data.lan,data.https,data.models,data.instance]);
    const available=keys.join(',');
    const resetToken=live?.instance!==data.instance;
    live=data;
    if(next!==configKey||available!==choicesKey){
      if(next!==configKey){
        port.value=data.port;lan.checked=data.lan;https.checked=!data.lan||data.https!==false;
        feedback();
      }
      let selected=data.models;
      if(next===configKey&&choices.childElementCount)selected=selection();
      else if(!selected.length&&!data.enabled&&keys.length)selected=[keys.includes('qwen_eda_s')?'qwen_eda_s':keys[0]];
      renderChoices(keys,selected);
      const current=model.value;
      model.replaceChildren(...data.models.filter(k=>keys.includes(k)).map(k=>new Option(k,k)));
      if([...model.options].some(o=>o.value===current))model.value=current;
      $('#apiCopyId').disabled=!model.value;
      configKey=next;choicesKey=available;
      endpoint();
    }
    if(resetToken)mask();
    toggle.checked=data.enabled;
    $('#apiAccess').hidden=!data.enabled||!!data.legacy;
    const address=host&&!/^(localhost$|127\.|0\.0\.0\.0$)/i.test(host)&&!host.includes(':')?host:metrics.network?.ip;
    const target=data.lan?address:'127.0.0.1';
    base.value=data.enabled&&!data.legacy&&target?(data.lan&&data.https?'https://':'http://')+target+':'+data.port+'/v1':'';
    base.placeholder='请检查开发板的 IPv4 地址';
    $('#apiCopyBase').disabled=!base.value;
    controls();
  }
  async function send(enabled){
    if(!live||pending||demo||busy||!session||(enabled&&live.legacy)){
      toggle.checked=!!live?.enabled;
      return;
    }
    const models=selection();
    if(enabled&&(!port.validity.valid||!models.length)){
      toggle.checked=live.enabled;
      if(!port.validity.valid){
        port.focus();return feedback('端口须为 1024–65535 之间的整数。',true);
      }
      return feedback('请至少勾选一个允许访问的模型。',true);
    }
    const params=enabled?{enabled,port:port.valueAsNumber,lan:lan.checked,https:https.checked,models}:{enabled};
    const stamp=++revision;
    pending=true;mask();controls();feedback();
    try{
      if(enabled&&params.lan&&!params.https&&(!live.enabled||!live.lan||live.https)){
        const ok=await ask('允许局域网 HTTP 访问？','密钥、提示词、图纸和模型结果将以明文传输。请仅在可信局域网内使用。','使用 HTTP');
        if(stamp!==revision)return;
        if(!ok){toggle.checked=live.enabled;https.checked=true;return;}
      }
      const result=await api('api',params);
      if(stamp!==revision)return;
      pending=false;configKey='';
      update(result);
      feedback(enabled?'API 已启用，请将当前地址、密钥和模型 ID 填入客户端。':'API 已关闭。');
    }catch(e){
      if(stamp===revision){toggle.checked=live.enabled;feedback(e.message,true);}
    }finally{
      if(stamp===revision){revision++;pending=false;controls();}
    }
  }
  async function copy(value){
    const stamp=revision;
    if(!value)return;
    try{
      await navigator.clipboard.writeText(value);
      if(stamp===revision)feedback('已复制到剪贴板。');
    }catch{
      if(stamp===revision)feedback('无法访问剪贴板，请手动复制。',true);
    }
  }
  toggle.onchange=()=>send(toggle.checked);
  apply.onclick=()=>send(true);
  lan.onchange=()=>{if(!lan.checked)https.checked=true;feedback();controls();};
  port.oninput=https.onchange=choices.onchange=()=>{feedback();controls();};
  model.onchange=endpoint;
  async function readKey(toClipboard){
    if(!live?.instance||pending||readingKey||demo||!session||document.hidden)return;
    const id=++keyRequest;
    readingKey=true;keyControls();feedback();
    try{
      const data=await api('api_key');
      if(id!==keyRequest||document.hidden)return;
      if(!data?.token||data.instance!==live?.instance)throw Error('API 状态已变化，请刷新后重试。');
      if(toClipboard)return await copy(data.token);
      revealed=true;
      keyField.value=data.token;
      reveal.textContent='隐藏';
      hideTimer=setTimeout(mask,30000);
    }catch(e){
      if(id===keyRequest)feedback(e.message,true);
    }finally{
      if(id===keyRequest){readingKey=false;keyControls();}
    }
  }
  reveal.onclick=()=>revealed?mask():readKey(false);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)mask();});
  window.addEventListener('pagehide',mask);
  $('#apiCopyBase').onclick=()=>copy(base.value);
  $('#apiCopyId').onclick=()=>copy(model.value);
  copyToken.onclick=()=>readKey(true);
  return {reset,offline,mask,controls,update,get revision(){return revision;}};
})();
