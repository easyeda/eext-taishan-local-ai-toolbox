const suiteList=[
 ['talk','文本问答','直接提问或连续追问，使用泰山派上的本地模型。','robot','开始对话'],
 ['lang','翻译','直接打开 PDF，切换原文和译文，或粘贴文本分段翻译。','layout','翻译文本'],
 ['extract','文本提取','提取 PDF 文字层，识别扫描页或图片，可编辑、导出或转到翻译。','component','提取文字'],
 ['book','本地知识库','导入 Markdown 和文本，检索内置 EDA 文档，查看回答依据。','symbol','检索与问答'],
 ['sheet','数据手册助手','阅读 PDF、按页翻译、图表问答，跳转至引用页。','footprint','打开手册'],
 ['shell','PCB 外壳生成','读取当前 PCB 或 STEP，调整孔位与外壳，导出 STEP 和 STL。','npu','设计外壳'],
 ['device','器件 3D 建模','从机械图和尺寸表建立模型，预览、导出 STEP 或绑定器件。','component','生成模型'],
 ['symbol','AI 智能建库','提取引脚与焊盘尺寸，核对后创建工程库符号或封装。','layout','符号','封装'],
 ['ink','彩色丝印','按板框生成顶层丝印，局部补绘和彩虹电路仅避让顶层器件。','silk','设计丝印']
];
const assets=/*ASSETS*/{};
let studioKey='', readerKey='', libraryDocs, imports=[], sheetChunks=[], pdfDoc,pageNum=1,renderPageTask, docReady=false;
window.rkEnums={
 EPCB_LayerId:typeof EPCB_LayerId!=='undefined'?EPCB_LayerId:undefined,
 EPCB_PrimitivePadShapeType:typeof EPCB_PrimitivePadShapeType!=='undefined'?EPCB_PrimitivePadShapeType:undefined,
 EPCB_PrimitivePadHoleType:typeof EPCB_PrimitivePadHoleType!=='undefined'?EPCB_PrimitivePadHoleType:undefined
};
const edaHost=typeof eda!=='undefined'?eda:null;
if(edaHost&&!window.eda)window.eda=edaHost;
async function rkAsset(path){
 if(!Object.hasOwn(assets,path))throw Error('组件资源未登记 '+path);
 if(!edaHost?.sys_FileSystem)throw Error('请在嘉立创 EDA 内使用本扩展');
 const file=await edaHost.sys_FileSystem.getExtensionFile('/iframe/modules/'+path);
 if(!file)throw Error('扩展缺少资源 '+path+'，请重新导入安装包');
 return file;
}
function rkInstalled(keys){return keys.filter(readyOnBoard).map(id=>({id,revision:catalog[id].rev,label:names[id][0]}))}
function studioMsg(msg){$('#studioMsg').textContent=msg}
function rkMinimize(){
 $('#studio').hidden=true;jobProgress.place();tab('suite');
 if(!$('#jobProgress').hidden)window.scrollTo(0,0);
}
$('#studioBack').onclick=rkMinimize;
const readerDrafts=new Map();
function closeStudio(){
 jobProgress.reset();
 nativeCompletions.clear();
 visionChoices.clear();inferenceMemo.clear();$('#visionModel').disabled=$('#boardProfile').disabled=false;
 resetTextTools();
 resetReaderLog();
 resetTalk();$('#talkModel').value='auto';$('#talkThink').checked=false;
 $('#depClose').click();
 readerDrafts.clear();
 $('#studio').hidden=true;$('#panelSpace').replaceChildren();studioKey='';
 pdfDoc?.destroy();pdfDoc=null;sheetChunks=[];readerKey='';
 $('#answer').textContent=$('#question').value=$('#pdf').value='';
 $('#refList').replaceChildren();$('#paper canvas').width=1;
}
function rkEncode(bytes){
 let s='';
 for(let i=0;i<bytes.length;i+=16384)s+=String.fromCharCode(...bytes.subarray(i,i+16384));
 return btoa(s);
}
function rkSilk(preset){
 const id=preset==='standard'?'cpu_draw':'cpu_paint';return {id,revision:catalog[id].rev};
}
async function rkJob(key,args,progress){
 if(demo||!session)throw Error('请先连接泰山派，演示模式不运行模型');
 if(!models[key]?.ready)throw Error('请打开模型依赖安装 '+names[key][0]);
 if(busy||jobProgress.remote())throw Error('请等待当前板端任务完成，或在任务栏中结束它。');
 const tool=studioKey||'single',native=nativeCompletions.get(tool);
 native?.check();
 busy=true;const sid=session,started=performance.now(),label=key==='flux'?'FLUX.2':inferenceLabel(key);
 let meter;
 $('#visionModel').disabled=$('#boardProfile').disabled=true;
 try{
  const {reuse,...params}=args;
  const id=reuse?await memoKey(key,params):null;
  if(sid!==session)throw Error('会话已断开');
  native?.check();
  if(id&&inferenceMemo.has(id)){studioMsg(label+' · 复用本次连接的结果');return inferenceMemo.get(id)}
  const payload={...params,key,tool};
  if(new Blob([JSON.stringify(payload)]).size>17*2**20)throw Error('资料过大，请减少图片或页数');
  meter=jobProgress.batching()?jobProgress.part(key):jobProgress.start(key,args,studioKey);
  await api('infer',payload);
  while(sid===session){
   const job=await api('job');
   if(sid!==session)throw Error('会话已断开');
   if(job.error)throw Error(job.error);
   meter?.update(job);
   if(args.stream&&!native?.signal?.aborted)progress?.(job.partial?{...job,partial:modelText(key,job.partial)}:job);
   if(job.done){
    native?.check();
    const elapsed=Math.round((performance.now()-started)/1000)+' 秒';
    studioMsg(label+' · 完成 · '+elapsed);
    if(job.result.text)job.result.text=modelText(key,job.result.text);
    remember(id,job.result);return job.result;
   }
   if(!args.stream)progress?.(jobProgress.stageName(job.stage));
   await new Promise(r=>setTimeout(r,args.stream?120:850));
  }
  throw Error('会话已断开');
 }catch(e){meter?.fail(e);if(sid===session)studioMsg(e.message);throw e}
 finally{if(session===sid){busy=false;$('#visionModel').disabled=$('#boardProfile').disabled=false;renderModels()}}
}
const nativeCompletions=new Map();
async function rkCompletion(body,signal){
 const tool=studioKey,sid=session;
 if(nativeCompletions.has(tool)||boardBusy())throw Error('请先等待或结束正在运行的板端任务。');
 function check(){
  if(signal?.aborted||studioKey!==tool||sid!==session)throw Error('任务已结束');
 }
 const request={signal,check};
 const stop=()=>{
  if(sid===session&&nativeCompletions.get(tool)===request)window.rkCancelTool(tool).catch(e=>studioMsg(e.message));
 };
 check();
 nativeCompletions.set(tool,request);
 signal?.addEventListener('abort',stop,{once:true});
 try{
  const response=await completePanelRequest(body,tool,check);
  check();
  return response;
 }finally{
  signal?.removeEventListener('abort',stop);
  if(nativeCompletions.get(tool)===request)nativeCompletions.delete(tool);
 }
}
async function completePanelRequest(body,tool,check){
 const conversation=body.messages?.slice()||[];
 if(body.context?.chat){
  const {input_text,base64_images=[]}=body.context.chat;
  conversation.push({role:'user',content:[{type:'text',text:input_text},...base64_images.map(url=>({type:'image_url',image_url:{url}}))]});
 }
 const messages=conversation.map(m=>({role:m.role,content:m.content}));
 for(const m of messages){
  if(!Array.isArray(m.content))continue;
  if(m.content.every(part=>part.type==='text')){m.content=m.content.map(p=>p.text).join('\n');continue;}
 }
 if(tool==='shell'){
  const size=messages.reduce((n,m)=>n+(typeof m.content==='string'?m.content.length:m.content.reduce((k,p)=>k+(p.text?.length||0),0)),0);
  if(size>10500)throw Error('当前装配和修改历史超出精细模式的输入预算。请减少约束，或切到自动模式做尺寸规划。');
 }
 const info={},lib=libraryInstruction(tool,messages,info);
 if(['symbol','footprint','device'].includes(tool)){
  const choice=visionChoices.get(tool);
  if(lib&&isQwenVision(visionKey(tool))){
   const content=await libraryVision(visionKey(tool),lib,messages.at(-1).content,info.locked);
   return new Response(JSON.stringify({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content}}]}),{headers:{'Content-Type':'application/json'}});
  }
  if(isQwenVision(choice))throw Error('当前操作涉及多轮或整页定位。单图 NPU 请使用框选提取或单页建模，复杂操作可选择通用 CPU 模型。');
 }
 await prepareVision(messages,tool);
 check();
 const jsonMode=['shell','device','symbol','footprint'].includes(tool);
 const limit=Math.min(Number(body.max_tokens||body.max_completion_tokens)||6144,
   ({symbol:3072,footprint:2048,device:4096,shell:4608})[tool]||2048);
 try{
  const pairs=lib==='pins'?await tryPinText(messages):null;
  check();
  const data=pairs?null:await rkJob('cpu_chat',{messages,limit,jsonMode,reuse:['symbol','footprint'].includes(tool)});
  return new Response(JSON.stringify({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:pairs||(lib?parseLibrary(lib,data.text):data.text)}}]}),{headers:{'Content-Type':'application/json'}});
 }catch(e){studioMsg(e.message);throw e}
}
async function openStudio(key,title){
 try{
  const native=['talk','lang','extract'].includes(key);
  if(studioKey!==key&&(jobProgress.batching()||busy&&!jobProgress.globalTask()))throw Error('请等待当前板端任务完成');
  if(studioKey!==key){
   const reading=['book','sheet'].includes(key);
   if(reading)await initReader(key);
   const space=$('#panelSpace');
   let frame=space.querySelector('iframe[data-key="'+key+'"]');
   if(!reading&&!native&&!frame){
    const html=await (await rkAsset(key+'.html')).text();
    frame=document.createElement('iframe');frame.title=title;frame.dataset.key=key;frame.srcdoc=html;space.append(frame);
   }
   for(const item of space.children)item.hidden=item!==frame;
   space.hidden=reading||native;$('#reader').hidden=!reading;$('#talk').hidden=key!=='talk';
   $('#lang').hidden=key!=='lang';$('#extract').hidden=key!=='extract';
   studioKey=key;
  }
  updateVisionMenu(key);
  $('#studioTitle').textContent=title;
  studioMsg(demo?'预览模式 · 模型不可用':key==='ink'?'泰山派 · 彩色丝印':['book','sheet'].includes(key)?'泰山派 · 本地问答':'泰山派 · 单图识别');
  $('#studio').hidden=false;
  jobProgress.place();
  if(['shell','device'].includes(key))studioMsg('泰山派 · 自动选择 NPU / CPU');
  if(key==='extract'||key==='lang')studioMsg(key==='extract'?'本地解析 · 板端识别':'板端翻译');
  if(key==='talk'){studioMsg('仅本次连接保留对话');talkStatus();$('#talkInput').focus()}
 }catch(e){message(e.message)}
}
for(const [key,title,description,symbol,...buttons] of suiteList){
 const a=document.createElement('article');
 a.innerHTML='<h3><span class="tile">'+icon(symbol)+'</span>'+title+'</h3><p>'+description+'</p><small>'+(key==='ink'?'SD 1.5 · 彩虹电路无需模型':key==='book'||key==='sheet'?'文本优先 NPU · 可选 BGE / E5':'Qwen3-VL · ARM64')+'</small>';
 const footer=document.createElement('footer');
 if(key==='talk')a.querySelector('small').textContent='NPU / CPU · RKLLM、ONNX、GGUF';
 if(key==='symbol')a.querySelector('small').textContent='单图识别 · NPU / CPU';
 if(key==='shell')a.querySelector('small').textContent='参数规划优先 NPU · 精细设计 CPU';
 if(key==='device')a.querySelector('small').textContent='通用建模 · 单图可用 NPU';
 if(key==='lang')a.querySelector('small').textContent='文本翻译 · 优先 NPU';
 if(key==='extract')a.querySelector('small').textContent='本地 PDF 解析 · NPU / CPU 读图';
 buttons.forEach((label,i)=>{const b=document.createElement('button');b.textContent=label;b.onclick=()=>openStudio(i?'footprint':key,i?'封装生成':title);footer.append(b)});
 const deps=document.createElement('button');deps.textContent='模型依赖';deps.className='depOpen';deps.onclick=()=>showDependencies(key);
 footer.append(deps);a.append(footer);$('#cardsSuite').append(a);
}
async function scriptAsset(path){
 const tag=document.createElement('script');
 tag.textContent=await (await rkAsset('docs/'+path+'.js')).text();
 document.head.append(tag);tag.remove();
}
function docsStore(mode,items){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open('tsp-eda-knowledge-v2',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('docs');
  req.onerror=()=>reject(req.error);
  req.onsuccess=()=>{
   const db=req.result,tx=db.transaction('docs',mode),s=tx.objectStore('docs');
   const r=items?s.put(items,'imports'):s.get('imports');
   tx.oncomplete=()=>{db.close();resolve(r.result||[])};tx.onabort=()=>reject(tx.error);
  };
 });
}
function readCount(){
 $('#readCount').textContent=readerKey==='sheet'?(pdfDoc?pdfDoc.numPages+' 页 · '+sheetChunks.length+' 个文本片段':'请选择 PDF'):(libraryDocs?.length||0)+' 篇内置文档 · 已导入 '+imports.length+' 篇';
}
async function initReader(key){
 if(!docReady){
  await scriptAsset('search'); if(!window.pdfjsLib)await scriptAsset('pdf');
  try{imports=await docsStore('readonly')}catch{}
  docReady=true;
 }
 const sheet=key==='sheet';
 if(!sheet&&!libraryDocs)libraryDocs=JSON.parse(await (await rkAsset('docs/manual.json')).text());
 if(readerKey===key)return;
 if(readerKey)readerDrafts.set(readerKey,{q:$('#question').value,a:markdownSource.get($('#answer')),refs:[...$('#refList').childNodes],history:[...$('#readerHistory').childNodes],prompt:$('#readerPrompt').textContent,model:$('#answerModel').textContent});
 readerKey=key;$('#readTitle').textContent=sheet?'数据手册':'检索范围';
 for(const id of ['#useBook','#importText','#clearDocs'])$(id).hidden=sheet;
 $('#pdfTools').hidden=!sheet;$('#paper').hidden=!sheet||!pdfDoc;
 const draft=readerDrafts.get(key);
 resetReaderLog();
 $('#readerHistory').append(...(draft?.history||[]));
 $('#readerPrompt').textContent=draft?.prompt||'';$('#readerPrompt').hidden=!draft?.prompt;
 $('#answerModel').textContent=draft?.model||'本地问答';$('#answerExport').hidden=$('#answerCopy').hidden=!draft?.a;
 renderMarkdown($('#answer'),draft?.a||'');$('#refList').replaceChildren(...(draft?.refs||[]));$('#question').value=draft?.q||'';readCount();
}
async function storeDocs(items){
 imports=items;readCount();
 try{await docsStore('readwrite',items)}catch{studioMsg('存储不可用，仅本次窗口保留')}
}
$('#md').onchange=async e=>{
 const files=[...e.target.files];
 const items=new Map(imports);
 if(!files.length)return;
 const meter=jobProgress.local('本地知识库','读取文档',()=>{});
 e.target.disabled=$('#clearDocs').disabled=true;
 try{
  for(const [i,f] of files.entries()){
   meter.throwIfCancelled();
   meter.count('导入 '+(i+1)+' / '+files.length+' 份',i,files.length);
   if(f.size<=8*2**20)items.set(f.name,await f.text());else studioMsg('已跳过超过 8 MiB 的文件');
  }
  meter.throwIfCancelled();
  // Commit only after every selected document has been read.
  meter.done();
  await storeDocs([...items]);
 }catch(err){meter.fail(err);studioMsg(err.message)}
 finally{e.target.value='';e.target.disabled=false;$('#clearDocs').disabled=readerPending}
};
$('#clearDocs').onclick=async()=>{if(await ask('移除导入文档','仅清除工作台中导入的文本副本。','移除')){await storeDocs([]);$('#refList').replaceChildren();resetReaderLog()}};
let pageRequest=0;
async function page(n){
 if(!pdfDoc)return;
 const doc=pdfDoc,request=++pageRequest;
 let render;
 const meter=jobProgress.local('数据手册','显示 PDF 页面',()=>render?.cancel());
 pageNum=Math.max(1,Math.min(pdfDoc.numPages,Number(n)||1));$('#pageNumber').value=pageNum;
 try{
  const p=await doc.getPage(pageNum),c=$('#paper canvas');
  meter.throwIfCancelled();
  if(doc!==pdfDoc||request!==pageRequest)throw Error('任务已结束');
  const v=p.getViewport({scale:Math.min(2,1600/Math.max(...p.view.map(Math.abs)))});
  renderPageTask?.cancel(); c.width=v.width;c.height=v.height;$('#paper').hidden=false;
  render=renderPageTask=p.render({canvasContext:c.getContext('2d'),viewport:v});
  await render.promise;
  meter.throwIfCancelled();meter.done();
 }catch(e){
  meter.fail(e);
  if(renderPageTask===render)renderPageTask=null;
  if(doc===pdfDoc&&request===pageRequest)studioMsg(meter.cancelled?'任务已结束':e.message);
 }
}
$('#prevPage').onclick=()=>page(pageNum-1);$('#nextPage').onclick=()=>page(pageNum+1);
$('#pageNumber').onchange=e=>page(e.target.value);
$('#pdf').onchange=async e=>{
 const f=e.target.files[0];if(!f)return;
 const op=pdfOperation(),meter=jobProgress.local('数据手册','打开 PDF',op.cancel);
 let doc;
 e.target.disabled=true;
 try{
  doc=await op.open(f,meter);
  const chunks=[];
  for(let i=1;i<=doc.numPages;i++){
   meter.throwIfCancelled();
   meter.count('解析 '+i+' / '+doc.numPages+' 页',i-1,doc.numPages);
   const p=await doc.getPage(i);
   meter.throwIfCancelled();
   const content=await p.getTextContent();
   meter.throwIfCancelled();
   const text=content.items.map(t=>t.str+(t.hasEOL?'\n':' ')).join('');
   chunks.push(...docTools.chunksFor([{number:i,text}]));
  }
  pdfDoc?.destroy();pdfDoc=doc;sheetChunks=chunks;
  if(readerKey==='sheet'){resetReaderLog();$('#refList').replaceChildren();}
  readCount();
  $('#pageCount').textContent='/ '+doc.numPages;
  meter.done();await page(1);
 }catch(err){
  if(doc&&doc!==pdfDoc)doc.destroy();
  meter.fail(err);studioMsg(meter.cancelled?'任务已结束':err.message);
 }finally{e.target.disabled=false;e.target.value=''}
};
async function findMatches(q,meter){
 meter.throwIfCancelled();
 if(readerKey==='sheet')return docTools.retrieve(sheetChunks,q);
 const allDocs=[...imports,...($('#builtins').checked?libraryDocs:[])];
 const chunks=[];
 let slice=performance.now();
 for(const [i,[name,raw]] of allDocs.entries()){
  for(let pos=0;pos<raw.length;pos+=560){
   chunks.push({id:i+'-'+pos,name,text:name+'\n'+raw.slice(pos,pos+640)});
   if(performance.now()-slice>15){
    meter.count('检索 '+(i+1)+' / '+allDocs.length+' 篇',i,allDocs.length);
    await new Promise(resolve=>setTimeout(resolve,0));
    meter.throwIfCancelled();
    slice=performance.now();
   }
  }
 }
 const hits=docTools.retrieve(chunks,q);
 const apiName=q.match(/[a-zA-Z]+_[a-zA-Z0-9_]+\.[a-zA-Z0-9_]+/)?.[0].toLowerCase();
 if(!apiName){
  // A directly named manual section takes precedence over incidental mentions.
  const question=q.toLowerCase();
  const ranked=[];
  allDocs.forEach(([name,raw],i)=>{
   const title=raw.match(/^#\s+([^\r\n]+)/)?.[1];
   if(!title)return;
   const score=Math.max(0,...title.toLowerCase().split(/[\/|／、]/).map(part=>{
    const term=part.trim();
    if(term.length<2||/^(pcb|eda|设计|编辑|工具|简介|概述|设置|文件|操作|功能|帮助)$/.test(term)||!question.includes(term))return 0;
    return term.length+(/\/pcb\//i.test(name)&&question.includes('pcb')?1:0);
   }));
   if(score)ranked.push({score,id:i+'-0'});
  });
  ranked.sort((a,b)=>b.score-a.score);
  if(!ranked.length||ranked[0].score===ranked[1]?.score)return hits;
  const first=chunks.find(c=>c.id===ranked[0].id);
  return first?[{...first,exact:true},...hits.filter(c=>c.id!==first.id)].slice(0,20):hits;
 }
 const exact=chunks.find(c=>c.name.toLowerCase().endsWith('.'+apiName+'.md'));
 if(!exact)return hits;
 const clean=exact.text.replace(/\r/g,'').replace(/^[\s\S]*?\n# /,'').replace(/\\_/g,'_').replace(/<[^>]*>/g,' ').trim();
 return [{...exact,exact:true,text:clean},...hits.filter(c=>c.id!==exact.id)].slice(0,20);
}
function resetReaderLog(){
 renderMarkdown($('#answer'),'');markdownSource.delete($('#sourceExcerpt'));
 $('#readerHistory').replaceChildren();$('#sourceExcerpt').hidden=true;
 $('#sourceExcerpt').textContent=$('#readerPrompt').textContent='';
 $('#readerPrompt').hidden=$('#answerExport').hidden=$('#answerCopy').hidden=true;$('#answerModel').textContent='本地问答';
}
async function copyReply(text,button){
 const old=button.textContent;
 try{await navigator.clipboard.writeText(text);button.textContent='已复制'}
 catch{button.textContent='请选中文字复制'}
 setTimeout(()=>button.textContent=old,1800);
}
$('#answerCopy').onclick=e=>copyReply(markdownSource.get($('#answer')),e.currentTarget);
function newReaderTurn(prompt){
 const prev=markdownSource.get($('#answer'));
 if(prev){
  const turn=document.createElement('details'),title=document.createElement('summary'),body=document.createElement('div');
  title.textContent=$('#readerPrompt').textContent||'上一次回答';
  renderMarkdown(body,prev);turn.append(title,body);$('#readerHistory').append(turn);
 }
 $('#sourceExcerpt').hidden=true;$('#answerExport').hidden=$('#answerCopy').hidden=true;
 $('#readerPrompt').textContent=prompt;$('#readerPrompt').hidden=false;
 $('#answerModel').textContent='资料检索';$('#readerLog').scrollTop=$('#readerLog').scrollHeight;
}
let readerPending=false;
async function respond(mode){
 const q=$('#question').value.trim(),answer=$('#answer'),refs=$('#refList');
 if(readerPending)return;
 if(!q&&mode!=='translate'){$('#question').focus();return}
 const epoch=textEpoch,owner=studioKey;
 let mdResult='';
 const display=text=>{
  const log=$('#readerLog'),follow=log.scrollHeight-log.scrollTop-log.clientHeight<56;
  mdResult=text;renderMarkdown(answer,text);
  if(follow)log.scrollTop=log.scrollHeight;
 };
 readerPending=true;
 let translation;
 const lookup=jobProgress.local(readerKey==='sheet'?'数据手册':'本地知识库',
   mode==='translate'||mode==='look'?'读取当前页':'检索资料',()=>{});
 function checkLookup(){
  lookup.throwIfCancelled();
  if(epoch!==textEpoch||studioKey!==owner)throw Error('任务已结束');
 }
 for(const b of all('#reader button:not(#answerCopy)'))b.disabled=true;
 newReaderTurn(mode==='translate'?'翻译 · 第 '+pageNum+' 页':q);
 try{
  answer.textContent='正在检索…';refs.replaceChildren();
  let content,excerpts;
  if(mode==='translate'||mode==='look'){
   if(!pdfDoc)throw Error('请先导入 PDF');
   await renderPageTask?.promise;
   checkLookup();
   const raw=mode==='translate'?await pdfText(await pdfDoc.getPage(pageNum)):'';
   checkLookup();lookup.done();
   if(raw.length>12){
    const choice=$('#textModel').value;
    const key=choice==='auto'?autoText():choice;
    if(!key)throw Error('请先在模型依赖部署文本模型');
    $('#answerModel').textContent=names[key][0];
    const done=[],target=/[\u3400-\u9fff]{3}/.test(raw)?'英语':'简体中文';
    const chunks=langChunks(raw);
    if(boardBusy())throw Error('请先等待或结束正在运行的板端任务。');
    translation=jobProgress.sequence(key,'手册翻译',()=>{});
    for(const [i,part] of chunks.entries()){
     translation.throwIfCancelled();
     translation.count('第 '+pageNum+' 页 · '+(i+1)+' / '+chunks.length+' 段',i,chunks.length);
     const prompt='翻译成'+target+'。只输出译文，保留型号、引脚编号和单位。原文如下：\n'+part;
     const args=isRKText(key)?{prompt}:{messages:[{role:'user',content:prompt}],limit:1024};
     const r=await rkJob(key,{...args,reuse:true,stream:!!metrics.chatStream},j=>{
      if(epoch===textEpoch&&!translation.cancelled&&j?.partial)display([...done,j.partial].join('\n'));
     });
     translation.throwIfCancelled();
     if(epoch!==textEpoch)return;
     done.push(r.text);display(done.join('\n'));
    }
    translation.done();
    return;
   }
   content=[{type:'text',text:mode==='translate'?'Translate the entire page into Simplified Chinese. 只输出简体中文译文。保留器件名、表格、数值及单位。':q},
    {type:'image_url',image_url:{url:visionUrl($('#paper canvas'),boardProfile().edge)}}];
  }else{
   let hits=await findMatches(q,lookup);
   checkLookup();lookup.done();
   const emb=rankModels.find(k=>models[k]?.ready&&supported(k));
   if(!hits.length)throw Error('未检索到文本。可换用文档原文关键词，扫描页请用看图问答。');
   if(mode!=='search'&&emb&&!demo&&hits.length>1&&!hits[0].exact){
    hits=hits.slice(0,boardProfile().refs*2);
    const {scores}=await rkJob(emb,{prompt:q,reuse:true,rank:hits.map(h=>h.text.slice(0,720))});
    if(epoch!==textEpoch||studioKey!==owner)throw Error('任务已结束');
    hits=hits.map((h,i)=>({...h,score:scores[i]})).sort((a,b)=>b.score-a.score);
   }
   if(hits[0].exact&&mode==='ask')hits=hits.slice(0,1);
   const citations=hits.slice(0,mode==='search'?5:boardProfile().refs).map((hit,i)=>{
    const title='['+(i+1)+'] '+(hit.name||'第 '+hit.page+' 页');
    const button=document.createElement('button');button.textContent=title;
    button.onclick=()=>{if(hit.page)page(hit.page);const box=$('#sourceExcerpt');box.hidden=false;renderMarkdown(box,hit.text);box.scrollIntoView({block:'nearest'})};refs.append(button);
    return title+'\n'+hit.text;
   }).join('\n\n');
   if(mode==='search'){display(citations);return}
   excerpts=hits;
  }
  answer.textContent='正在泰山派上生成…';
  const choice=$('#textModel').value;
  const key=excerpts?autoText(choice,choice==='auto'&&q.length>=400):visionKey('sheet');
  if(!excerpts&&isQwenVision(key)){
   $('#answerModel').textContent=names[key][0]+' · NPU';
   const r=await imageJob(key,content);if(epoch===textEpoch)display(r.text);return;
  }
  if(!key)throw Error('请部署可用的文本模型，或缩短问题至 400 字以内');
  if(isRKText(key)&&q.length>=400)throw Error('请缩短问题至 400 字以内，或选择 CPU 模型');
  if(excerpts)content=citationPrompt(q,excerpts,key);
  $('#answerModel').textContent=names[key][0];
  const args=isRKText(key)?{prompt:content}:{messages:[{role:'user',content}],limit:1024};
  const r=await rkJob(key,{...args,reuse:true,stream:!!metrics.chatStream},j=>{
   if(epoch===textEpoch&&j?.partial)display(j.partial);
  });
  if(epoch===textEpoch)display(r.text);
 }catch(e){
  lookup.fail(e);translation?.fail(e);
  if(epoch===textEpoch&&studioKey===owner)display(mdResult?mdResult+'\n\n> 输出中断 · '+e.message:e.message);
 }
 finally{
  readerPending=false;
  for(const b of all('#reader button'))b.disabled=false;
  $('#clearDocs').disabled=$('#md').disabled;
  if(epoch===textEpoch&&studioKey===owner){
   const raw=mdResult||answer.textContent;
   if(!mdResult)renderMarkdown(answer,raw);
   $('#answerExport').hidden=$('#answerCopy').hidden=!raw;
  }
 }
}
for(const [id,mode] of Object.entries({askDoc:'ask',searchOnly:'search',look:'look',translate:'translate'}))$('#'+id).onclick=()=>respond(mode);
$('#question').onkeydown=e=>{if(e.ctrlKey&&e.key==='Enter')respond('ask')};

const talkTurns=[];
let talking=false,talkEpoch=0;
function resetTalk(){
 $('#talkExport').hidden=true;
 $('#talkRetry').hidden=true;
 talkEpoch++;talking=false;talkTurns.length=0;
 $('#talkLog').replaceChildren();$('#talkInput').value='';$('#talkHint').textContent='';
}
function talkKey(){
 const choice=$('#talkModel').value;
 return autoText(choice);
}
function talkStatus(note){
 const k=talkKey();
 $('#talkThink').disabled=talking||!isRKText(k)||!metrics.chatStream;
 if(!isRKText(k)||!metrics.chatStream)$('#talkThink').checked=false;
 if(!note&&k&&!demo&&!metrics.chatStream)note='当前可普通问答，流式输出需升级'+(direct?'板端 tsp-eda':'电脑 SSH 助手')+' 至 2.0.3';
 $('#thinkLabel').title=isRKText(k)?'增加思考时间，最多生成 1024 token':'仅 Qwen3.5 NPU 支持思考';
 $('#talkSend').disabled=demo||!k||boardBusy()||talking;
 $('#talkModel').disabled=$('#talkClear').disabled=talking;
 $('#talkHint').textContent=note||(demo?'演示模式，连接泰山派后可提问':!k?'请点击右上角「模型依赖」部署适配模型':isRKText(k)?($('#talkThink').checked?'思考已开启 · 建议简短提问，生成时间较长':names[k][0]+' · 每次最多 1200 字，自动带入近期上下文'):k==='cpu_onnx'?'Qwen2.5 ONNX · CPU · 最多输入 4096 token，仅支持直接回答':'Qwen3-VL · CPU · 每次最多 4000 字，仅支持直接回答');
}
function talkLine(who,text,mine){
 const box=document.createElement('article'),label=document.createElement('small'),body=document.createElement('div');body.className='bubbleBody';
 box.classList.toggle('mine',mine);label.textContent=who;body.textContent=text;box.append(label,body);
 $('#talkLog').append(box);box.scrollIntoView({block:'end'});
 return box;
}
function talkRequest(k,text,retry){
 const npu=isRKText(k);
 let remaining=(npu?($('#talkThink').checked?680:1100):4300)-text.length;
 const messages=[{role:'user',content:text}];
 for(const [q,a] of talkTurns.slice(-10,retry?-1:undefined).reverse()){
  if(remaining<q.length+60)break;
  const part=a.slice(0,remaining-q.length-25);
  messages.unshift({role:'user',content:q},{role:'assistant',content:part});
  remaining-=q.length+part.length+25;
  if(part.length<a.length)break;
 }
 if(!npu)return {messages,limit:1536};
 return {prompt:messages.length===1?text:messages.map(m=>(m.role==='user'?'用户：':'助手：')+m.content).join('\n')+'\n助手：'};
}
async function sendTalk(retry=false){
 const k=talkKey(),input=$('#talkInput'),text=input.value.trim(),epoch=talkEpoch;
 if(!k||demo||boardBusy()||talking)return;
 if(!text)return talkStatus('请先输入问题');
 const max=isRKText(k)?1200:4000;
 if(text.length>max)return talkStatus('问题过长，请缩短至 '+max+' 字以内');
 talking=true;input.value='';talkStatus('正在生成回答…');
 $('#talkRetry').hidden=true;
 const pending=talkLine('你',text,true);
 const thinking=isRKText(k)&&$('#talkThink').checked;
 const reply=talkLine(isRKText(k)?(k==='qwen_text'?'Qwen3.5-4B':names[k][0])+' · NPU':k==='cpu_onnx'?'Qwen2.5 ONNX · CPU':'Qwen3-VL · CPU','正在加载模型…',false);
 reply.classList.add('writing');
 const body=reply.querySelector('.bubbleBody'),log=$('#talkLog');
 let received=false;
 function show(text){
  if(epoch!==talkEpoch||markdownSource.get(body)===text)return;
  const follow=log.scrollHeight-log.scrollTop-log.clientHeight<48;
  renderMarkdown(body,text);
  if(follow)log.scrollTop=log.scrollHeight;
 }
 let error='';
 try{
  const result=await rkJob(k,{...talkRequest(k,text,retry),stream:!!metrics.chatStream,thinking},job=>{
   if(!metrics.chatStream)return;
   if(job.partial){received=true;show(job.partial)}
   else if(!received&&!job.done)show(job.thinking?'正在思考…':job.stage||'等待回答…');
  });
  if(epoch!==talkEpoch)return;
  const answer=result.text?.trim();
  if(!answer)throw Error('模型没有返回文本，请重试');
  talkTurns.push([text,answer]);$('#talkExport').hidden=false;
  show(answer);
  const copy=document.createElement('button');copy.className='copyBubble';copy.textContent='复制';
  copy.onclick=()=>copyReply(answer,copy);reply.append(copy);
  $('#talkRetry').hidden=false;
  $('#talkRetry').onclick=async()=>{
   if(talking||boardBusy()||input.value.trim())return talkStatus('请先发送或移走输入框中的草稿');
   input.value=text;await sendTalk(true);
  };
 }catch(e){
  if(epoch!==talkEpoch)return;
  if(received)reply.querySelector('small').textContent+=' · 输出中断';
  else {reply.remove();if(!input.value){pending.remove();input.value=text}else pending.querySelector('small').textContent='发送失败'}
  error=e.message;
 }finally{
  reply.classList.remove('writing');
  if(epoch===talkEpoch){talking=false;talkStatus(error);input.focus()}
 }
}
$('#talkSend').onclick=()=>sendTalk();
for(const item of all('.welcome button'))item.onclick=()=>{$('#talkInput').value=item.textContent;$('#talkInput').focus()};
$('#talkModel').onchange=()=>talkStatus();
$('#talkThink').onchange=()=>talkStatus();
$('#talkInput').onkeydown=e=>{if(e.ctrlKey&&e.key==='Enter'&&!e.isComposing){e.preventDefault();sendTalk()}};
$('#talkClear').onclick=async()=>{
 if((talkTurns.length||$('#talkInput').value)&&!await ask('清空对话','将清除当前问答记录及草稿。','清空'))return;
 resetTalk();talkStatus();
};
