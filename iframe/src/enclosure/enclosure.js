// Keep full CAD topology in the existing local solver. Summarize STEP only for the inference request.
function compactStep(facts,state){
 const bounds=b=>b.map(row=>row.map(round));
 const {board,assembly,parts,holes}=facts;
 const ids=new Set([state.focus,...state.ports.filter(p=>p.enabled).map(p=>p.id)]);
 const important=parts.filter(p=>ids.has(p.id));
 const pool=parts.filter(p=>!ids.has(p.id)).sort((a,b)=>Math.max(...span(b.bounds))-Math.max(...span(a.bounds)));
 const keep=[...important,...pool.slice(0,Math.max(0,18-important.length))];
 return {unit:'mm',assembly:bounds(assembly),board:{id:board.id,bounds:bounds(board.bounds)},
  holeCount:holes.length,holes:holes.slice(0,20),omittedSmallParts:parts.length-keep.length,
  parts:keep.map(p=>({id:p.id,name:String(p.name||'').slice(0,28),bounds:bounds(p.bounds)}))};
}
// Only explicit absolute dimensions bypass inference. Unknown text keeps the model route.
function requestedDims(request,current){
 const values={...current},seen=new Set();
 const map={'壁厚':['wall'],'板边间隙':['gap'],'板边留隙':['gap'],'顶部余量':['over'],'底部余量':['under'],'上下余量':['under','over']};
 const rest=request.normalize('NFKC').replace(/(壁厚|板边间隙|板边留隙|顶部余量|底部余量|上下余量)\s*(?:修改为|调整为|改为|调到|设为|设置为|各|为|=|:)?\s*(\d+(?:\.\d+)?)\s*(?:mm|毫米)\s*(保持不变|不变)?/gi,(_,key,num,keep)=>{
  for(const k of map[key]){
   if(seen.has(k)||keep&&current[k]!==+num)throw Error('尺寸要求不一致，请核对'+key+'的当前值');
   seen.add(k);values[k]=+num;
  }
  return '';
 }).replace(/(?:只需|只|仅|将|把|请|其他不变|其余不变|[。.,、;\s])/g,'');
 return seen.size&&!rest?values:null;
}
async function parameterDesign(request,chat){
 if(chat)chatLine('user',request);
 const start=performance.now();
 await aiTask('正在规划间隙、壳壁和上下余量…',async()=>{
  const keys=['wall','gap','under','over'];
  const cfg={...state.cfg};delete cfg.autoJoint;
  const summary={board:span(state.board.bounds).map(round),assembly:span(state.model.bounds).map(round),
   ports:state.ports.filter(p=>p.enabled).length,mounts:state.mounts.filter(p=>p.enabled).length,
   current:Object.fromEntries(keys.map(k=>[k,cfg[k]])),locked:state.manualParams.filter(k=>keys.includes(k))};
  const prompt='请为 PCB 上下壳选择尺寸，单位 mm。仅输出 JSON 对象，包含四个数字字段 wall 壁厚 1 到 8，gap 板边间隙 1 到 8，under 底部余量 1 到 30，over 顶部余量 1 到 30。优先保留已锁定参数，留出装配空间。不得生成代码或虚构开孔。若无法满足要求，请在 question 字段明确说明原因。\n装配数据 '+JSON.stringify(summary)+'\n要求 '+request.slice(0,450);
  const npu=parent.canUseTextPlan(),model=npu?parent.textPlanner():'cpu_chat';
  const args=npu?{prompt,stream:true,thinking:false}:{messages:[{role:'user',content:prompt}],jsonMode:true,limit:240};
  const explicit=chat&&requestedDims(request,summary.current);
  let values=explicit;
  if(!explicit){
  const {text}=await parent.rkJob(model,args);
  try{values=JSON.parse(text.slice(text.indexOf('{'),text.lastIndexOf('}')+1))}
  catch{throw Error('板端未返回有效的尺寸方案，请调整要求后重试')}
  if(values.question)throw Error(String(values.question).slice(0,220));
  }
  for(const k of keys){
   if(summary.locked.includes(k)){
    if(explicit&&values[k]!==cfg[k])throw Error('该参数已在手动设置中锁定，请先解除锁定');
    continue;
   }
   const v=values[k];
   if(v==null||!Number.isFinite(+v)||+v<=0)throw Error('模型未给出完整尺寸，请调整要求或使用精细模式。');
   cfg[k]=+v;
  }
  chatProgress('本地 CAD 正在检查开孔、安装位置与装配间隙…');
  const design=plan(state.model,state.board,state.profile,state.ports,state.mounts,cfg);
  const output=await job('build',{design});
  undoEdit={...snapshot(),cfg:{...state.cfg},free:freeMode};
  state.cfg=cfg;previousProgram=null;setSource(false);
  showDesign(design,output);
  const label=explicit?'指定尺寸':npu?'NPU':'CPU';
  chatLine('assistant','**'+label+' 参数方案** · '+((performance.now()-start)/1000).toFixed(1)+' 秒\n\n壁厚 '+cfg.wall+' mm，板边留隙 '+cfg.gap+' mm，底部与顶部余量 '+cfg.under+' / '+cfg.over+' mm。\n\n沿用当前开孔、固定点和装配形式。'+(design.warnings.length?'请复核：'+design.warnings.join(' '):'请对照装配预览检查间隙。'));
  if(chat)el('command').value='';
 });
}
// The editor serializes STEP imports, exports and manual builds through run().
// AI designs instead start their CAD worker after board inference has finished.
let shellMeter;
window.rkCancelReview=()=>cancelReview?.abort();
async function runShellTask(message,fn){
 if(!message)return fn();
 return rkCadTask(message,async meter=>{
  shellMeter=meter;
  try{return await fn()}finally{shellMeter=null}
 });
}
async function job(op,data,signal,onProgress){
 const stage={read:'解析 STEP 装配','read-fallback':'逐个解析 STEP 实体',build:'构建并校验上下壳',free:'计算外壳实体与装配间隙'}[op]||'执行 CAD 计算';
 const work=async meter=>{
  meter.throwIfCancelled();
  const task=new AbortController();
  const scope=signal?AbortSignal.any([signal,task.signal]):task.signal;
  meter.setCancel(()=>{task.abort();window.rkCancelReview()});
  try{
   return await shellWorkerJob(op,data,scope,(label,done,total)=>{
    if(total>0&&Number.isFinite(done))meter.count(label+' · '+done+'/'+total,done,total);
    else meter.update({stage:label});
    onProgress?.(label,done,total);
   });
  }finally{meter.setCancel(null)}
 };
 if(!shellMeter)return rkCadTask(stage,work);
 shellMeter.update({stage});
 return work(shellMeter);
}

