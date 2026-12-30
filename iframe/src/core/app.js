'use strict';
const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)];
const catalog = /*CATALOG*/{};
const isQwenVision = key => catalog[key]?.kind==='qwen_vl';
const isRKText = key => key==='qwen_text'||isQwenVision(key);
const isUnified = key => catalog[key]?.family==='easyeda';
const qwenVisionKeys = ['qwen_eda_s','qwen_eda_m','qwen_vl_s','qwen_vl_m'];
const names = {
  cpu_onnx:['Qwen2.5-0.5B · ONNX','板端 CPU · FP16 纯文本问答，支持普通对话和连续追问。'],
  qwen_text:['Qwen3.5-4B · NPU 文本问答','RKLLM 2.0 · 仅文本，建议短问题。上下文 2048 token，最多生成 512 token。'],
  cpu_chat:['Qwen3-VL · 工作台视觉问答','板端通用文本与视觉模型，支持知识库、手册、外壳、3D 和建库。'],
  cpu_draw:['SD 1.5 · 文生图','在 AI 增强 → 彩色丝印中使用。建议英文提示词。'],
  cpu_paint:['SD 1.5 · 补绘','在 AI 增强 → 彩色丝印中按器件区域补绘。'],
  symbol:['引脚识别','上传带编号的芯片引脚图，按脚号识别引脚名。'],
  footprint:['封装读数','上传推荐焊盘图，提取焊盘数、节距、排距和尺寸。'],
  component:['器件 3D 尺寸','将机械图和尺寸表裁在同一张图里，提取尺寸（mm）。'],
  layout:['PCB 方案比较','按模型图例准备 448 × 448 的 RGB PNG，A 在上、B 在下。部分任务返回 C 表示均不选。'],
  flux:['FLUX.2 Klein 4B','板端 CPU 文生图，NPU 构图。可直接导入插画。'],
  silk:['FLUX.2 插画构图','上传板图 JSON 和不透明插画，生成避开禁区的透明 PNG。'],
  robot:['机器人助手','文字问答，可附带图片。仅输出回复与计划，不驱动电机。']
};
for(const key of qwenVisionKeys){
 const item=catalog[key];
 names[key]=[item.repo.replace('-RKNN-RKLLM',''),item.tasks.length?
  '一套权重支持引脚、焊盘、机械尺寸和 PCB 方案比较。一次上传一张图，尺寸单位为 mm。':
  'RKNN + RKLLM · 单张图片或纯文本。图片保持比例缩放至 448 × 448。'];
}
const titles = {footprint:'双排焊盘尺寸',callouts:'焊盘引线标注',symbol:'按脚号识别',direct:'直接读数',measured:'尺寸标注',scaled:'缩放后读数',scaled_measured:'缩放后读标注',quad:'四边 QFP',dual:'双排鸥翼',small:'SOT / SC',style:'风格',route:'布线',layout:'布局',via:'过孔',pair:'线对',layer:'层选择'};
const icons = {
  overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  tasks:'M9 5h12M9 12h12M9 19h12M2 5l1.5 1.5L6 3M2 12l1.5 1.5L6 10M3 19h2',
  models:'M3 7l9-4 9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4',
  suite:'M10 3Q11 12 19 12Q11 13 10 21Q9 13 2 12Q9 11 10 3Z M19 2v6m-3-3h6 M19 16v4m-2-2h4',
  network:'M8 3h8v6H8z M2 15h8v6H2z M14 15h8v6h-8z M12 9v3M6 15v-3h12v3',
  rx:'M12 4v16m-6-6 6 6 6-6',
  tx:'M12 20V4m-6 6 6-6 6 6',
  gpu:'M2 5h20v12H2z M5 17v2h10v-2 M2 3v17 M11 11a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M15 9h4m-4 4h4',
  cpu:'M4 4h16v16H4z M9 9h6v6H9z M9 1v3m6-3v3M9 20v3m6-3v3M1 9h3m-3 6h3m16-6h3m-3 6h3',
  ram:'M2 5h20v12H2z M6 17v3m4-3v3m4-3v3m4-3v3M7 9v4m5-4v4m5-4v4',
  disk:'M2 14h20v6H2z M2 14l4-10h12l4 10 M6 17h1m3 0h1',
  npu:'M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5M12 12v10M8 5l9 5v5',
  symbol:'M7 3h10v18H7z M3 7h4m-4 5h4m-4 5h4M17 7h4m-4 5h4m-4 5h4',
  footprint:'M4 4h16v16H4zM7 8h2m6 0h2M7 12h2m6 0h2M7 16h2m6 0h2',
  layout:'M3 3h6v6H3zM15 15h6v6h-6zM9 6h9v5M6 9v9h5',
  silk:'M3 3h18v18H3zM3 17l6-7 5 5 3-3 4 4M15 8h1',
  robot:'M3 7h18v13H3zM12 3v4M8 12v2m8-2v2M10 17h4'
};
function icon(k) {
  return '<svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" fill="none"><path d="'+(icons[k]||icons.npu)+'"/></svg>';
}
let token='', session='', demo=false, busy=false, timer, metrics, models, refreshing=false;
let lastModels='', failCount=0, selected='', outputKey='', previewUrl;
function ask(title,body,action) {
  const d=$('dialog');
  $('dialog h3').textContent=title; $('dialog p').textContent=body;
  $('#yes').textContent=action; d.returnValue='';
  return new Promise(resolve=>{
    d.onclose=()=>resolve(d.returnValue==='yes');
    $('#yes').onclick=()=>d.close('yes'); $('#no').onclick=()=>d.close('no');
    d.showModal();
  });
}
function api(op,params={}) {
  return direct ? wsRequest(op,params) : sshRequest(op,params,token,session);
}
async function sshRequest(op,params,code,sid,signal) {
  const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),50000);
  const abort=()=>controller.abort();
  signal?.addEventListener('abort',abort,{once:true});
  try {
    const res=await fetch('http://127.0.0.1:49378/'+op,{
      method:'POST',headers:{'Content-Type':'application/json','X-TaiShan':code},
      body:JSON.stringify({...params,session:sid}),signal:controller.signal,redirect:'error',credentials:'omit'
    });
    const data=await res.json();
    if(!res.ok) throw Object.assign(Error(data.error || '本机请求失败'),{status:res.status});
    return data;
  } catch(e) {
    if(e instanceof TypeError || e.name==='AbortError') throw Object.assign(
      Error('无法访问本机助手，请启动 TaiShanBridge.exe 并允许本地网络访问。'),{retry:true});
    throw e;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort',abort);
  }
}
function message(text,ok=false) {
  $('#notice').hidden=!text; $('#notice').textContent=text;
  $('#notice').classList.toggle('ok',ok);
}
function tab(name) {
  if(name!=='models')modelApi.mask();
  if(name==='tasks')$('#studio').hidden=true;
  for(const s of all('#console section')) s.hidden=s.id!==name;
  for(const b of all('nav button')){
    const current=b.dataset.tab===(name==='ai'?'suite':name);
    b.classList.toggle('active',current);
    if(current)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
  }
  jobProgress.place();
  if(name==='tasks')window.scrollTo(0,0);
}
all('[data-tab]').forEach(b=>b.onclick=()=>tab(b.dataset.tab));
function enter(state,host) {
  modelApi.reset(host);
  $('#login').hidden=true; $('#console').hidden=$('header').hidden=false;
  $('#link').textContent=demo?'演示数据':(direct?'WSS 已连接':'SSH 已连接'); $('#link').className=demo?'demo':'live';
  $('#exit').textContent=demo?'退出预览':'断开';
  cfg=null; resetDashboard(); lastModels=''; failCount=0;
  message(''); tab('overview'); render(state);
  clearInterval(timer); timer=setInterval(refresh,3000);
}
async function refresh(){
  if(refreshing||(!demo&&!session))return;
  refreshing=true;
  const sid=session, revision=modelApi.revision, taskRevision=jobProgress.revision;
  try {
    const state=demo?example():await api('status');
    if(sid!==session)return;
    if(failCount){$('#link').className='live'; $('#link').textContent=(direct?'WSS 已连接':'SSH 已连接'); message('');}
    failCount=0;
    render(state,revision,taskRevision);
  } catch(err){
    if(sid!==session)return;
    failCount++; $('#link').className=''; $('#link').textContent='数据中断';
    if(failCount===1){modelApi.mask();jobProgress.offline();}
    if(failCount===3)modelApi.offline();
    message(err.message+' · 当前显示上次采样。');
  } finally {refreshing=false;}
}
function example(){
  const rnd=()=>Math.round(Math.random()*52+10);
  const cpu=Array.from({length:8},rnd);
  const metrics={chip:'rk3588',arch:'aarch64',python:'3.11.2',kernel:'6.1.75',host:'taishan-4m',model:'泰山派 4M',
    cpu:[Math.round(cpu.reduce((a,b)=>a+b)/8),...cpu],memory:[9.5*2**30,15.5*2**30],
    gpu:{load:rnd(),freq:600000000,temp:44},
    network:{name:'eth0',ip:'192.0.2.10',up:true,speed:1000,time:performance.now()/1000,
      rx:Math.floor(performance.now()*1450)+2**30,tx:Math.floor(performance.now()*326)+2**28},
    disk:[74*2**30,116*2**30],npu:[rnd(),rnd(),rnd()],uptime:25384,temp:47,freq:800000000};
  const models=Object.fromEntries(Object.keys(names).map((k,i)=>[k,{ready:i<2,exists:i<2,size:catalog[k].sample,version:catalog[k].rev.slice(0,8)}]));
  return {metrics,models,api:{protocol:2,enabled:false,port:8000,lan:false,models:[],supported:['cpu_onnx','qwen_text']}};
}
const gib=n=>(n/2**30).toFixed(1);
const size=n=>!n?'—':n>=1e9?(n/1e9).toFixed(2)+' GB':(n/1e6).toFixed(2)+' MB';
function supported(key){return (key?catalog[key].chips:['rk3566','rk3576','rk3588']).includes(metrics.chip)&&['aarch64','arm64'].includes(metrics.arch);}
function render(state,revision,taskRevision) {
  showSettings(state.settings);
  metrics=state.metrics; models=state.models;
  const m=metrics,soc=m.chip.toUpperCase()||'芯片未识别';
  renderDashboard(m,soc);
  $('#platform').textContent=supported()?soc+' · '+gib(m.disk[0])+' GiB 可用':'需要 RK3566 / RK3576 / RK3588 和 ARM64 系统';
  const wasRemote=jobProgress.remote();
  jobProgress.sync(state.task,taskRevision);
  if(wasRemote!==jobProgress.remote()&&studioKey==='talk'&&!talking)talkStatus();
  const signature=JSON.stringify([models,boardBusy(),demo,metrics.chip,supported()]);
  if(signature!==lastModels){lastModels=signature; renderModels();}
  modelApi.update(state.api,revision);
}

async function deployModel(key){
  const m=models[key],meta=catalog[key],sid=session;
  if(!sid||boardBusy()||demo||!canInstall(key))return;
        if(!await ask('部署'+names[key][0],
          (cfg?.source||'https://huggingface.co')+'/'+(meta.owner||'JasonYANG170')+'/'+meta.repo+'\n版本 '+meta.rev.slice(0,8)+' · '+size(m.size)+' · '+metrics.chip.toUpperCase()+
          '\n\n开发板将下载并运行此仓库的脚本和运行库。请核对来源与许可，建议使用普通用户。'+
          (isQwenVision(key)?'下载当前芯片的视觉编码器、语言权重和 RKNN / RKLLM 运行库。':key==='qwen_text'?'下载当前芯片的权重和 RKLLM 2.0 运行库，需要兼容的 RKNPU 驱动。':meta.kind==='chat'?'下载 GGUF 与视觉投影文件，使用板端 llama-server，缺失时从 GitHub 获取 ARM64 版本。':meta.device==='CPU'?'使用 ARM64 CPU，自动安装独立 Python 依赖。':key==='silk'?'将通过 pip 安装依赖。':key==='robot'?'含解压与安装，请预留两倍以上空间。':'将自动补齐 Pillow 等依赖，首次需访问 GitHub 和 PyPI。')+
          (m.size>metrics.memory[1]*.8?'\n可用内存可能不足以完成推理。':''),'开始部署'))return;
  if(session===sid)await work('deploy',key);
}
function renderModels(){
  const locked=boardBusy();
  modelApi.controls();
  jobProgress.buttons();
  updateVisionMenu(studioKey);
  renderDependencies();
  $('#savePrefs').disabled=locked||demo;
  const list=$('#list'), select=$('#model'), old=select.value;
  list.replaceChildren(); select.replaceChildren();
  const installed=Object.keys(catalog).filter(key=>models[key]?.ready);
  $('#installedCount').textContent='已安装 · '+installed.length;
  $('#none').hidden=installed.length>0;
  for(const key of installed){
    const meta=catalog[key],m=models[key],row=document.createElement('div');
    row.className='model';row.dataset.key=key;
    row.innerHTML='<div class="tile">'+icon(key)+'</div><div class="name"><b></b><p></p></div><small></small>';
    row.querySelector('b').textContent=names[key][0];
    row.querySelector('p').textContent=meta.repo;
    row.querySelector('small').textContent=size(m.size);
    badges(row,meta);
    function button(text,op,primary=false){
      const b=document.createElement('button'); b.textContent=text;
      if(primary)b.className='primary';
      b.disabled=locked||(op!=='use'&&demo);
      b.onclick=async()=>{
        if(op==='use'){
          if(meta.kind==='sd'){window.inkChoice=key;tab('suite');await openStudio('ink','彩色丝印');$('#panelSpace iframe[data-key=ink]')?.contentWindow?.chooseInkMode?.();return;}
          select.value=key;changeModel();tab('ai');return;
        }
        if(op==='remove'&&!await ask('移除'+names[key][0],'将删除板端该模型目录，包括权重、独立环境和下载缓存。','移除'))return;
        work(op,key);
      };
      row.append(b);
    }
    button('移除','remove');
    if(supported(key)){
      button('检查与修复','check');button('使用','use',true);
      if(meta.kind!=='sd')select.add(new Option(names[key][0]+' · '+meta.device,key));
    }
    list.append(row);
  }
  updateTextMenus();
  if(!select.options.length)select.add(new Option('请先从模型依赖安装模型',''));
  if(installed.includes(old)&&supported(old))select.value=old;
  select.disabled=locked; changeModel();
}
function clearOutput(){
  $('#outputNotice').hidden=true;$('#resultInfo').hidden=true;$('#empty').hidden=false; $('#save').hidden=$('#silk').hidden=true;
  $('#silk').removeAttribute('src'); $('#output pre').textContent='';
}
function changeModel(){
  const key=$('#model').value;
  $('#run').disabled=!key||boardBusy()||demo||!supported(key);
  $('#run').textContent=demo?'预览模式 · 连接后可推理':boardBusy()?'板端任务执行中…':'运行推理';
  if(key!==selected){
    const sameFamily=isUnified(selected)&&isUnified(key);
    const previousTask=$('#task').value;
    clearOutput(); selected=key;
    $('#task').replaceChildren();
    if(isUnified(key)){
      const groups={'引脚识别':['symbol'],'焊盘与尺寸标注':['footprint','callouts'],
        '器件机械尺寸':['dual','small','quad'],'PCB 方案比较':['layout','route','via','pair','layer','style']};
      for(const [label,tasks] of Object.entries(groups)){
        const group=document.createElement('optgroup');group.label=label;
        for(const task of tasks)if(catalog[key].tasks.includes(task))group.append(new Option(titles[task]+' · '+task,task));
        if(group.children.length)$('#task').append(group);
      }
    }else for(const t of catalog[key]?.tasks||[]) $('#task').add(new Option(titles[t]+' · '+t,t));
    if(isQwenVision(key)&&catalog[key].tasks.length)$('#task').add(new Option('自定义图文问答',''));
    if(sameFamily)$('#task').value=previousTask;
  }
  $('#usage').textContent=key?names[key][1]:'从当前任务的模型依赖安装一个适配模型后即可推理。';
  updateTaskHelp(key);
  $('#options').hidden=!catalog[key]?.tasks.length;$('#task').disabled=boardBusy();
  const embedding=catalog[key]?.kind==='embedding', custom=isQwenVision(key)&&!$('#task').value;
  $('#robot').hidden=key!=='robot'&&key!=='cpu_chat'&&key!=='qwen_text'&&key!=='cpu_onnx'&&!embedding&&!custom;
  $('#textLabel').textContent=embedding?'两段文字 · 每行一段':'文字指令';
  $('#prompt').placeholder=embedding?'第一段文字\n第二段文字':'输入问题或指令';
  $('#boardLabel').hidden=!['silk','cpu_silk'].includes(key);
  $('#upload').hidden=!key||embedding||key==='qwen_text'||key==='cpu_onnx';
  $('#imgLabel').textContent=(key==='robot'||key==='cpu_chat'||custom?'可选图片':'输入图片')+' · PNG / JPEG，最大 10 MiB';
}
$('#model').onchange=changeModel;
$('#task').onchange=()=>{clearOutput();changeModel()};
$('#image').onchange=()=>{
  clearOutput();
  if(previewUrl)URL.revokeObjectURL(previewUrl);
  const file=$('#image').files[0];
  $('#preview').hidden=!file;
  if(file)$('#preview').src=previewUrl=URL.createObjectURL(file);
  else $('#preview').removeAttribute('src');
};
async function inputs(key){
  const file=$('#image').files[0], args={task:$('#task').value};
  if(key==='cpu_onnx'){const prompt=$('#prompt').value.trim();if(!prompt)throw Error('请输入问题');return {prompt}}
  if(key==='qwen_text'){
    const prompt=$('#prompt').value.trim();
    if(!prompt||prompt.length>1200)throw Error('请输入 1–1200 字文本');
    return {prompt};
  }
  if(catalog[key].kind==='embedding'){
    args.prompt=$('#prompt').value.trim();
    if(args.prompt.split(/\r?\n/).filter(x=>x.trim()).length!==2)throw Error('请分两行输入两段文字');
    return args;
  }
  if(key==='robot'||key==='cpu_chat'||isQwenVision(key)&&!args.task){
    args.prompt=$('#prompt').value.trim();
    if(!args.prompt)throw Error('请输入文字指令');
    if(isQwenVision(key)&&args.prompt.length>1200)throw Error('问题请限制在 1200 字以内');
  }else if(!file)throw Error('请选择输入图片');
  if(file){
    if(file.size>10*2**20)throw Error('图片超过 10 MiB');
    args.image=await new Promise((resolve,reject)=>{
      const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);
      r.onerror=()=>reject(Error('无法读取图片'));r.readAsDataURL(file);
    });
  }
  if(key==='cpu_chat'){
    args.messages=[{role:'user',content:args.image?[{type:'text',text:args.prompt},{type:'image_url',image_url:{url:'data:'+file.type+';base64,'+args.image}}]:args.prompt}];
    if(args.image)await prepareVision(args.messages,'single');
    delete args.image;
  }
  if(key==='silk'||key==='cpu_silk'){
    const board=$('#board').files[0];
    if(!board||board.size>2**20)throw Error('请选择 1 MiB 内的板图 JSON');
    args.board=await board.text(); JSON.parse(args.board);
  }
  return args;
}
function modelText(key,value){
 if(!value||catalog[key]?.device!=='NPU')return value;
 const cleaned=value.split(/\r?\n/).filter(s=>!(/^\s*(?:[IWEVD]\s+)?(?:rkllm|rknn|rknpu)\s*:/i.test(s))).join('\n').trim();
 if(!isQwenVision(key))return cleaned;
 const answer=cleaned.split('</think>').at(-1).trim();
 return answer||'输出未完成，请重新框选或更换模型。';
}
$('#run').onclick=()=>work('infer',$('#model').value);
async function work(op,key){
  if(boardBusy()||demo||!session)return;
  const sid=session;
  busy=true; message(''); renderModels();
  let meter;
  if(op==='infer')clearOutput();
  try {
    const args=op==='infer'?await inputs(key):{},start=performance.now();
    if(sid!==session)return;
    meter=jobProgress.start(key,args,null,op);
    await api(op,{key,...args,tool:op==='infer'?'single':'models'});
    while(sid===session){
      const j=await api('job');
      if(sid!==session)return;
      if(j.error)throw Error(j.error);
      meter?.update(j);
      if(j.done){
        if(op==='infer'){
          outputKey=key; $('#empty').hidden=true;
          const summary=$('#resultInfo');summary.hidden=false;
          summary.textContent=[metrics.chip.toUpperCase(),names[key][0],catalog[key].device,args.task?titles[args.task]:'',((performance.now()-start)/1000).toFixed(1)+' 秒'].filter(Boolean).join(' · ');
          let text=modelText(key,j.result.text);
          if(isUnified(key)&&['symbol','footprint','dual','small','quad'].includes(args.task)){
            try{text=JSON.stringify(qwenRecord(text))}catch{}
          }
          const note=isUnified(key)?outputNotice(args.task,text):'';
          $('#outputNotice').textContent=note;$('#outputNotice').hidden=!note;
          try{text=JSON.stringify(JSON.parse(text),null,2);}catch{}
          $('#output pre').textContent=text||'模型未返回文本';
          if(j.result.png){
            $('#silk').src='data:image/png;base64,'+j.result.png; $('#silk').hidden=false;
          }
          $('#save').hidden=false;
        }else message(j.result.text||'操作完成',true);
        if(op!=='infer')await refresh();
        break;
      }
      await new Promise(r=>setTimeout(r,950));
    }
  } catch(e){meter?.fail(e);if(session===sid){message(e.message);refresh();}}
  finally {if(sid===session){busy=false;renderModels();}}
}
async function saveLocalFile(blob,name){
  if(typeof eda!=='undefined'&&eda.sys_FileSystem?.saveFile){
    return eda.sys_FileSystem.saveFile(blob,name);
  }
  const a=document.createElement('a');
  a.download=name;a.href=URL.createObjectURL(blob);
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
async function exportLocalFile(blob,name){
  try{await saveLocalFile(blob,name);}
  catch(e){message('保存失败：'+e.message)}
}
$('#save').onclick=()=>{
  const img=!$('#silk').hidden;
  const blob=img?new Blob([Uint8Array.from(atob($('#silk').src.split(',')[1]),c=>c.charCodeAt(0))],{type:'image/png'}):
    new Blob([$('#output pre').textContent],{type:'text/plain;charset=utf-8'});
  return exportLocalFile(blob,img?'import.png':outputKey+'.txt');
};

