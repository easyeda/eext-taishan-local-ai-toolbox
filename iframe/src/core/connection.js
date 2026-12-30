// Keep the editable form separate from the active transport. Cancelling an
// edit must not switch a live SSH session to WSS or clear unfinished work.
;(()=>{
  const limit=15000;
  const form=$('#connect'),toggle=$('#remember');
  const placeholders=new Map(['code','password','phrase','wsInfo'].map(id=>[id,$('#'+id).placeholder]));
  let saved=null, last=null, ws=false, auth='password', editing=false, attempt=null;
  let invalidCode=false,invalidWS=false,unreadable=false,legacy=false,oldWS=false;

  function downloadButton(button,notice,asset,name,type){
    button.onclick=async()=>{
      button.disabled=true;
      notice.hidden=false;
      notice.classList.remove('failure');
      notice.textContent='正在读取插件内的文件…';
      try{
        const file=await rkAsset(asset);
        await saveLocalFile(new Blob([file],{type}),name);
        notice.textContent='已请求保存 '+name;
      }catch(e){
        notice.classList.add('failure');
        notice.textContent='下载失败，请重试。'+e.message;
      }finally{
        button.disabled=false;
      }
    };
  }
  downloadButton($('#downloadExe'),$('#exeFeedback'),'__EXE_NAME__','__EXE_NAME__','application/octet-stream');
  downloadButton($('#downloadDeb'),$('#debFeedback'),'__DEB_ASSET__','__DEB_NAME__','application/vnd.debian.binary-package');

  function address(){
    return {host:$('#host').value.trim(),port:Number($('#port').value),user:$('#user').value.trim(),auth};
  }
  function sameTarget(){
    const a=address(), b=saved?.ssh;
    return b && a.host===b.host && a.port===b.port && a.user===b.user && a.auth===b.auth;
  }
  function rememberInfo(note=''){
    const fields=ws?'WSS 地址和配对密钥':auth==='key'?'配对码、SSH 私钥和口令':
      auth==='agent'?'配对码和 SSH 连接参数':'配对码和 SSH 密码';
    $('#rememberHint').textContent='开启后，'+fields+'将在本机加密保存，下次自动连接。';
    $('#forget').hidden=!saved&&!legacy&&!unreadable;
    $('#loadLegacy').hidden=!legacy||!!saved||oldWS;
    if(!note){
      if(oldWS)note='旧版 WS 记录已停用。请更新板端服务，填写新的 wss:// 连接信息。';
      else if(unreadable)note='无法读取本机保存的连接，请检查存储权限或忘记连接。';
      else if(legacy)note=toggle.checked?'连接成功后，新设置将替换旧版记录。':saved?
        '旧配置仅供本次连接使用。开启开关并连接成功后才会自动连接。':'旧版配置已暂停自动连接，可手动载入或删除。';
      else if(saved)note='关闭开关将立即删除已保存的连接，当前会话不受影响。';
      else if(toggle.checked)note='连接成功后保存。共用电脑请保持关闭。';
    }
    $('#rememberNote').textContent=note;
    $('#rememberNote').hidden=!note;
  }
  function credentials(){
    const reuse=sameTarget();
    const key=reuse && auth==='key' && !$('#privateKey').files.length;
    const code=saved?.code && !invalidCode;
    const endpoint=!invalidWS && saved?.endpoint;
    $('#code').required=!code;
    $('#password').required=auth==='password' && !reuse;
    $('#privateKey').required=auth==='key' && !reuse;
    $('#wsInfo').required=!endpoint;
    $('#code').placeholder=code?'已保存，助手重启后请填写新配对码':placeholders.get('code');
    $('#password').placeholder=reuse?'已保存，留空沿用原密码':placeholders.get('password');
    $('#phrase').placeholder=key?'已保存私钥，留空沿用原口令':placeholders.get('phrase');
    $('#wsInfo').placeholder=endpoint?'已保存 '+new URL(endpoint).host+'，留空沿用':placeholders.get('wsInfo');
  }
  function setMode(useWS,method){
    ws=useWS;auth=method;
    $('#wsFields').hidden=!ws; $('#sshFields').hidden=ws;
    all('#sshFields input').forEach(x=>x.disabled=ws);
    $('#wsInfo').disabled=!ws;
    $('#sshTab').classList.toggle('active',!ws);
    $('#wsTab').classList.toggle('active',ws);
    $('#exeFeedback').hidden=$('#debFeedback').hidden=true;
    all('[data-mode]').forEach(b=>b.classList.toggle('active',b.dataset.mode===auth));
    $('#pw').hidden=auth!=='password';
    $('#keys').hidden=auth!=='key';
    $('#agent').hidden=auth!=='agent';
    $('#error').textContent='';
    rememberInfo();
    credentials();
  }
  $('#sshTab').onclick=()=>setMode(false,auth);
  $('#wsTab').onclick=()=>setMode(true,auth);
  all('[data-mode]').forEach(b=>b.onclick=()=>setMode(false,b.dataset.mode));
  for(const node of all('#host,#port,#user,#privateKey'))node.oninput=credentials;

  function clearInputs(){
    for(const id of ['password','privateKey','phrase','code','wsInfo'])$('#'+id).value='';
  }
  function displayForm(modify=false,error='',useLegacy=false){
    modelApi.mask();
    editing=modify;
    if(legacy&&!useLegacy)saved=null;
    const profile=saved||last;
    clearInputs();
    $('#host').value=profile?.ssh?.host||'';
    $('#port').value=profile?.ssh?.port||22;
    $('#user').value=profile?.ssh?.user||'';
    toggle.checked=!!saved&&!legacy;
    setMode(!!profile?.ws,profile?.ssh?.auth||'password');
    $('#console').hidden=$('header').hidden=true;
    $('#login').hidden=false;
    $('#cancelSettings').hidden=!modify;
    $('#demo').hidden=modify;
    $('#connectTitle').textContent=modify?'连接设置':'连接开发板';
    $('#submit').textContent=modify?'保存并连接':'连接开发板  →';
    $('#error').textContent=error;
  }
  async function values(){
    if(ws){
      const endpoint=$('#wsInfo').value.trim()||(!invalidWS && saved?.endpoint);
      if(!endpoint)throw Error('请填写新的 WSS 连接信息');
      return {ws:true,endpoint:wsEndpoint(endpoint).href};
    }
    const code=$('#code').value.trim()||(!invalidCode && saved?.code);
    if(!/^[a-f0-9]{16}$/.test(code))throw Error('请输入助手窗口中的 16 位配对码');
    const ssh=address(),previous=sameTarget()?saved.ssh:null;
    if(auth==='password'){
      ssh.password=$('#password').value||previous?.password;
      if(!ssh.password)throw Error('请输入 SSH 密码');
    }
    if(auth==='key'){
      const file=$('#privateKey').files[0];
      if(file?.size>65536) throw Error('请选择 SSH 私钥文件');
      ssh.privateKey=file?await file.text():previous?.privateKey;
      ssh.phrase=$('#phrase').value||(!file && previous?.phrase)||'';
      if(!ssh.privateKey)throw Error('请选择 SSH 私钥文件');
    }
    return {ws:false,code,ssh};
  }
  function closeConnection(){
    clearInterval(timer);
    modelApi.reset();
    if(session)api('disconnect').catch(()=>{});
    socket=null;session=token=''; demo=busy=refreshing=false;
    closeStudio();resetDashboard();
    $('#link').textContent='未连接'; $('#link').className='';
    $('#prompt').value=$('#image').value=$('#board').value='';
    $('#image').onchange();clearOutput();selected='';
  }
  function waiting(show){
    $('#overview').classList.toggle('connecting',show);
    $('#connecting').hidden=!show;
    for(const button of all('nav button'))button.disabled=show;
    if(show){
      $('#login').hidden=true;$('#console').hidden=$('header').hidden=false;
      tab('overview');
      $('#link').textContent=(saved.ws?'WSS':'SSH')+' 连接中';
      $('#exit').textContent='取消';
    }
  }

  async function handshake(profile,automatic,signal,pause){
    const {code,ssh,endpoint}=profile;
    if(profile.ws){
      const s=await pair(endpoint,signal);
      const state=await wsRequest('status',{},s);
      return {s,sid:'ws-'+(++serial),state};
    }
    const connect=data=>sshRequest('connect',data,code,'',signal);
    let reply=await connect(ssh);
    if(reply.fingerprint){
      if(automatic)throw Error('需要重新核对 SSH 主机指纹，请手动连接。');
      pause(true);
      if(!await ask('核对 SSH 主机指纹',ssh.host+' · '+ssh.port+'\n\n'+reply.fingerprint+
        '\n\n请与板端公钥指纹核对。确认后会在本机记住此主机。','信任并连接'))throw Error('已取消连接');
      pause(false);
      reply=await connect({...ssh,fingerprint:reply.fingerprint});
    }
    const sid=reply.session;
    if(!sid) throw Error('指纹不一致，连接已取消');
    try{
      signal.throwIfAborted();
      const state=await sshRequest('status',{},code,sid,signal);
      return {sid,state};
    }catch(e){
      sshRequest('disconnect',{},code,sid).catch(()=>{});
      throw e;
    }
  }
  async function open(profile,automatic,signal,pause){
    // Retry only transient transport failures. Never repeat rejected credentials.
    while(!signal.aborted){
      try{return await handshake(profile,automatic,signal,pause);}
      catch(e){
        if(!automatic||!e.retry||signal.aborted)throw e;
        await new Promise(resolve=>setTimeout(resolve,1200));
      }
    }
    signal.throwIfAborted();
  }
  async function start(profile,automatic){
    const controller=new AbortController(), signal=controller.signal;
    attempt=controller;
    const deadline=performance.now()+limit;
    const expired=()=>controller.abort(Error('15 秒内未能连接开发板，请检查连接端和网络后重试。'));
    let countdown,timeout=setTimeout(expired,limit);
    const pause=stop=>{clearTimeout(timeout);if(!stop)timeout=setTimeout(expired,limit);};
    if(automatic){
      waiting(true);
      countdown=setInterval(()=>{
        const left=Math.max(0,deadline-performance.now());
        $('#connectSeconds').textContent=Math.ceil(left/1000);
        $('#connectWait').value=limit-left;
      },250);
    }
    try{
      const stopped=new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
      const result=await Promise.race([open(profile,automatic,signal,pause),stopped]);
      if(automatic && performance.now()>=deadline)expired();
      signal.throwIfAborted();
      clearTimeout(timeout);
      session=result.sid;token=profile.code||'';socket=result.s;direct=profile.ws;
      if(!result.state?.metrics?.cpu||!result.state.models)throw Error('未收到完整的开发板状态，请检查连接端。');
      let warning='';
      if(!automatic&&toggle.checked){
        try{await remember(profile);}
        catch{
          warning='已连接，但未能保存本次配置。请检查本机存储权限。'+(saved&&!legacy?'原配置可能仍会自动连接。':'');
        }
      }
      if(legacy)saved=null;
      waiting(false);
      enter(result.state,profile.ws?new URL(profile.endpoint).hostname:profile.ssh.host);
      if(warning)message(warning);
    }catch(err){
      controller.abort();
      if(session)closeConnection();
      if(automatic)waiting(false);
      if(err.status===403)invalidCode=true;
      if(err.status===4003)invalidWS=true;
      if(automatic)displayForm(false,err.name==='AbortError'?'':err.message);
      else throw err;
    }finally{
      clearInterval(countdown);clearTimeout(timeout);
      attempt=null;
    }
  }

  async function remember(profile){
    await connectionStore.write(profile);
    saved=profile;legacy=oldWS=unreadable=false;
  }
  form.onsubmit=async e=>{
    e.preventDefault();
    if(attempt||form.inert)return;
    form.inert=true;
    $('#submit').disabled=true; $('#submit').textContent='正在连接…'; $('#error').textContent='';
    try{
      const profile=await values();
      if(editing){
        if(busy && !await ask('切换连接','当前任务可能中断。','切换'))return;
        closeConnection();
        editing=false;$('#cancelSettings').hidden=true;$('#demo').hidden=false;
        $('#connectTitle').textContent='连接开发板';
      }
      await start(profile,false);
      clearInputs();
      last=profile.ws?{ws:true}:{ws:false,ssh:address()};
      invalidCode=invalidWS=false;
    }catch(err){
      $('#error').textContent=err.message;
    }finally{
      form.inert=false;
      $('#submit').disabled=false;$('#submit').textContent=editing?'保存并连接':'连接开发板  →';
      credentials();
    }
  };
  async function forget(clearForm){
    form.inert=true;
    try{
      await remember(null);last=null;invalidCode=invalidWS=false;
      toggle.checked=false;
      if(clearForm)displayForm(editing);
      else credentials();
      $('#error').textContent='';
      rememberInfo('本机保存的连接和凭据已删除。');
    }catch{
      toggle.checked=!!saved&&!legacy;
      rememberInfo();
      $('#error').textContent='删除失败，凭据可能仍保存在本机。请检查存储权限后重试。';
    }finally{form.inert=false;toggle.focus();}
  }
  toggle.onchange=()=>{
    if(!toggle.checked&&saved&&!legacy)return forget(false);
    rememberInfo();
  };
  $('#forget').onclick=async()=>{
    if(await ask('忘记连接','删除本机保存的连接信息和凭据，当前会话不受影响。','忘记连接'))await forget(true);
  };
  $('#loadLegacy').onclick=async()=>{
    const keep=toggle.checked;
    form.inert=true;
    try{
      const item=await connectionStore.read(true);
      if(!item?.profile)throw Error('未找到旧版连接');
      if(item.profile.ws&&!/^wss:\/\//i.test(item.profile.endpoint)){
        oldWS=true;setMode(true,auth);
        return;
      }
      if(item.profile.ws)wsEndpoint(item.profile.endpoint);
      saved=item.profile;
      displayForm(editing,'',true);
      toggle.checked=keep;rememberInfo();
    }catch{
      saved=null;unreadable=true;legacy=false;
      rememberInfo();
    }finally{form.inert=false;toggle.focus();}
  };
  $('#connectionSettings').onclick=()=>{
    if(attempt){attempt.abort();return;}
    displayForm(true);
  };
  $('#cancelSettings').onclick=()=>{
    if(legacy)saved=null;
    clearInputs();editing=false;
    $('#login').hidden=true;$('#console').hidden=$('header').hidden=false;
  };
  $('#exit').onclick=async()=>{
    if(attempt){attempt.abort();return;}
    if(busy && !await ask('断开连接','任务可能中断，板端进程可能继续运行。','断开'))return;
    closeConnection();displayForm();
  };
  $('#demo').onclick=()=>{if(legacy)saved=null;clearInputs();demo=true;enter(example());};

  async function init(){
    try{
      const item=await connectionStore.read();
      legacy=!!item?.legacy;
      saved=item?.profile||null;
      if(saved?.ws&&!/^wss:\/\//i.test(saved.endpoint)){
        saved=null;oldWS=legacy=true;
      }
      if(saved?.ws)wsEndpoint(saved.endpoint);
    }
    catch{
      saved=null;unreadable=true;
      return displayForm();
    }
    if(saved)await start(saved,true);
    else displayForm();
  }
  init();
})();
