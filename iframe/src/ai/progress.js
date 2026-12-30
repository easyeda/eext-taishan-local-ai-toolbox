// One record per operation. The task tab owns the list, the compact meter is
// just a projection of the current studio or board job. Switching tabs never
// changes job ownership, cancellation IDs or local document operations.
const jobProgress=(()=>{
  const box=$('#jobProgress'),bar=box.querySelector('progress'),stage=box.querySelector('.jobStage');
  const clock=box.querySelector('.jobTime'),percent=box.querySelector('.jobPercent');
  const cancel=$('#jobCancel'),source=box.querySelector('.jobSource'),error=$('#jobError');
  const running=new Set(),recent=[],list=$('#taskList'),history=$('#recentTasks');
  const actions={deploy:'下载与部署',check:'检查与修复',remove:'移除模型'};
  let revision=0,board=null,external=null,shown=null,completed=null,tick,hide;
  function formatTime(ms){
    const n=Math.max(0,Math.floor(ms/1000)),parts=[Math.floor(n/60)%60,n%60];
    if(n>=3600)parts.unshift(Math.floor(n/3600));
    return parts.map(x=>String(x).padStart(2,'0')).join(':');
  }
  function stageName(raw){
    return String(raw||'板端处理中')
      .replace(/^FLUX\.2\s*·\s*/i,'')
      .replace(/^Qwen3\.5-4B · NPU 文本生成$/,'正在生成文本')
      .replace(/^采样完成\s*/,'采样 ')
      .replace(/^板端去噪\s*/,'去噪 ')
      .replace(/^RKNN 构图及 CPU 生图 · /,'准备生图 · ');
  }
  function toolName(key){
    if(key==='symbol')return 'AI 智能建库 · 符号';
    if(key==='footprint')return 'AI 智能建库 · 封装';
    if(key==='single')return '单模型推理';
    if(key==='models')return '模型管理';
    return suiteList.find(x=>x[0]===key)?.[1]||'插件任务';
  }
  function modelName(key){
    return key==='flux'?'FLUX.2':key==='qwen_text'?'Qwen3.5-4B':names[key]?.[0]||key;
  }
  function taskName(t){
    if(t.origin==='API')return ({embedding:'文本向量',sd:'图像生成'})[catalog[t.key]?.kind]||'对话补全';
    return actions[t.op]||toolName(t.tool);
  }
  function detail(t){
    return [...new Set([t.local?t.initial:t.model,t.location].filter(x=>x&&x!==t.title&&x!=='本机'))].join(' · ');
  }
  function renderHistory(){
    $('#taskHistory').hidden=!recent.length;
    history.replaceChildren();
    for(const item of recent){
      const row=document.createElement('div');
      row.className='recentTask';
      for(const value of [item.title,item.info,item.time,item.result]){
        const el=document.createElement('span');
        el.textContent=value;row.append(el);
      }
      row.lastChild.className=item.result==='已完成'?'taskSuccess':item.result==='未完成'?'taskFailure':'';
      history.append(row);
    }
  }
  $('#taskClear').onclick=()=>{recent.length=0;renderHistory();};
  $('#taskRefresh').onclick=async()=>{
    $('#taskRefresh').disabled=true;
    try{await refresh();}finally{$('#taskRefresh').disabled=false;}
  };
  $('#taskResume').onclick=()=>{
    if(!studioKey)return;
    tab('suite');
    $('#studio').hidden=false;place();
  };

  function updateClocks(){
    const now=performance.now();
    for(const t of running){
      t.time=formatTime(now-t.start);
      t.row.querySelector('.taskTime').textContent=t.time;
    }
    if(shown)clock.textContent=shown.time;
  }
  function summary(){
    const device=[...running].filter(t=>!t.local).length;
    $('#tasksEmpty').hidden=!!running.size;
    $('#taskSummary').textContent=running.size?'板端 '+device+'　·　本机 '+(running.size-device):'暂无任务';
    for(const badge of all('.taskBadge')){
      badge.hidden=!running.size;badge.textContent=String(running.size);
    }
    if(!running.size){clearInterval(tick);tick=null;}
    else if(!tick)tick=setInterval(updateClocks,1000);
    updateClocks();
  }
  function updateButton(t,button){
    const waiting=!t.local&&!t.id&&(!t.batch||t.submitted);
    button.hidden=!!t.finished;
    button.disabled=!!(t.pending||t.cancelled||t.offline||waiting||!t.cancellable||(!t.local&&(!session||demo)));
    button.textContent=t.pending||t.cancelled?'正在结束…':!t.cancellable?'不可中断':'结束任务';
    button.title=t.offline?'请先重新连接开发板':!t.cancellable?'此操作需要执行完毕':
      waiting?'等待板端返回任务编号，旧版连接端请先升级':t.batch?'结束当前任务及后续分段':'结束此任务';
  }
  function progressValue(el,t){
    if(t.value===null)el.removeAttribute('value');else el.value=t.value;
  }
  function compact(t){
    box.querySelector('.jobModel').textContent=t.model;
    box.querySelector('.jobModel').title=t.title+' · '+t.model;
    box.querySelector('.jobDevice').textContent=t.location;
    source.textContent=t.origin;
    source.classList.toggle('external',t.origin==='API');
    stage.textContent=stage.title=t.stage;
    clock.textContent=t.time;
    percent.hidden=t.value===null;
    percent.textContent=t.value===null?'':'总进度 '+t.value+'%';
    progressValue(bar,t);
    error.hidden=!t.error;error.textContent=t.error||'';
    updateButton(t,cancel);
  }
  function paint(t){
    if(!running.has(t))return;
    const row=t.row;
    row.querySelector('.taskDetail').textContent=detail(t);
    row.querySelector('.taskPhase span').textContent=t.stage;
    row.querySelector('.taskPhase strong').textContent=t.value===null?'':t.value+'%';
    progressValue(row.querySelector('progress'),t);
    const warn=row.querySelector('.taskError');
    warn.hidden=!t.error;warn.textContent=t.error||'';
    updateButton(t,row.querySelector('.taskCancel'));
    if(shown===t)compact(t);
  }
  function place(){
    const inStudio=!$('#studio').hidden;
    const page=!inStudio&&!$('#tasks').hidden;
    $('#taskResume').hidden=!studioKey;
    if(studioKey)$('#taskResume').textContent='返回'+toolName(studioKey);
    const selected=inStudio&&[...running].find(t=>t.tool===studioKey&&!t.local);
    const local=inStudio&&[...running].find(t=>t.tool===studioKey);
    shown=selected||local||board||external||running.values().next().value||completed;
    $('#studioMsg').hidden=!!(inStudio&&shown);
    box.hidden=!shown||page;
    if(!box.hidden){
      const anchor=inStudio?$('#studioMsg'):$('#notice');
      if(box.previousElementSibling!==anchor)anchor.after(box);
      compact(shown);
    }
  }
  function buttons(){
    for(const t of running)paint(t);
  }
  function reset(){
    revision++;
    for(const t of running){
      t.cancelled=true;
      if(t.local||t.batch){try{t.onCancel?.();}catch{}}
    }
    clearTimeout(hide);completed=board=external=shown=null;
    running.clear();list.replaceChildren();recent.length=0;
    renderHistory();summary();
    box.hidden=cancel.hidden=error.hidden=true;
    $('#studioMsg').hidden=false;
  }
  function finish(t,result){
    if(!running.delete(t))return;
    if(!t.local)revision++;
    if(board===t)board=null;
    if(external===t)external=null;
    t.finished=true;
    t.row.remove();
    t.time=formatTime(performance.now()-t.start);
    if(t.cancelled||t.pending)result='已停止';
    recent.unshift({title:t.title,info:[t.origin,detail(t)].filter(Boolean).join(' · '),time:t.time==='00:00'?'< 1 秒':t.time,result});
    if(recent.length>10)recent.pop();
    renderHistory();
    clearTimeout(hide);completed=null;
    if(result==='已完成'){
      t.stage=result;t.value=100;t.error='';
      completed=t;
      hide=setTimeout(()=>{completed=null;place();},2000);
    }
    summary();place();
    if(t.batch&&session&&!busy)renderModels();
  }
  function offline(){
    for(const t of running)if(!t.local){
      t.offline=true;t.error='连接中断，请重新连接后确认任务状态。';paint(t);
    }
  }
  async function stop(t){
    if(!running.has(t)||t.pending||t.cancelled||!t.cancellable||t.offline)return false;
    const id=t.id;
    if(!id&&!t.local&&(!t.batch||t.submitted)){
      t.deferredStop=true;return false;
    }
    if(!t.local)revision++;
    t.pending=true;t.error='';paint(t);
    try{
      // Stop a native review loop before it can retry a cancelled inference.
      if(!t.local&&!t.batch)t.onCancel?.();
      if(id){
        const reply=await api('cancel',{id});
        if(!reply?.cancelled)throw Error('任务状态已改变，请刷新后重试。');
      }
      if(!running.has(t)||t.id!==id)return true;
      t.cancelled=true;
      if(t.local||t.batch)t.onCancel?.();
      if(t.remote){
        finish(t,'已停止');renderModels();
        if(studioKey==='talk'&&!talking)talkStatus();
      }
      return true;
    }catch(e){
      if(running.has(t))t.error=e.message;
      return false;
    }finally{
      if(!t.local)revision++;
      t.pending=false;paint(t);
      if(t.remote)refresh();
    }
  }
  cancel.onclick=()=>stop(shown);
  window.rkCancelTool=async tool=>board?.tool===tool?stop(board):false;
  function bind(t,event){
    if(!running.has(t))return;
    if(event.taskId)t.id=event.taskId;
    if(typeof event.cancellable==='boolean')t.cancellable=event.cancellable;
    if(t.offline){t.offline=false;t.error='';}
    if(t.id&&t.deferredStop){t.deferredStop=false;stop(t);}
  }
  function update(t,event){
    if(!running.has(t))return;
    bind(t,event);
    if(event.done){finish(t,'已完成');return;}
    if(event.stage)t.stage=stageName(event.stage);
    if('progress' in event){
      const known=Number.isFinite(event.progress)&&(event.progress>0||event.counted);
      t.value=known?Math.max(0,Math.min(99,Math.floor(event.progress))):null;
    }
    paint(t);
  }
  function meter(t){
    const check=()=>{
      if(t.cancelled||t.pending)throw Error('任务已结束');
    };
    return {
      get cancelled(){return !!(t.cancelled||t.pending);},
      throwIfCancelled:check,
      setCancel(fn){
        t.onCancel=fn;t.cancellable=typeof fn==='function';
        paint(t);
      },
      update:event=>update(t,event),
      done:()=>finish(t,'已完成'),
      count(stage,completed,total){
        check();update(t,{stage,progress:100*completed/total,counted:true});
      },
      fail(err){finish(t,err?.message==='任务已结束'||err?.name==='AbortError'?'已停止':'未完成');}
    };
  }
  function create(options){
    const t={start:performance.now(),value:null,time:'00:00',cancellable:true,origin:'插件',...options};
    t.title=taskName(t);
    if(t.local&&t.title==='插件任务')t.title=t.model;
    if(t.local&&t.title!==t.model&&!t.title.includes(t.model))t.location=t.model;
    t.stage=t.initial;
    t.row=$('#taskRow').content.firstElementChild.cloneNode(true);
    const row=t.row;
    row.dataset.tool=t.tool||'api';
    row.querySelector('.taskTitle').textContent=t.title;
    const badge=row.querySelector('.jobSource');
    badge.textContent=t.origin;badge.classList.toggle('external',t.origin==='API');
    const iconId=suiteList.find(x=>x[0]===t.tool)?.[3];
    row.querySelector('.tile').innerHTML=icon(iconId||({models:'models',footprint:'layout',single:'npu'}[t.tool])||'network');
    row.querySelector('.taskCancel').onclick=()=>stop(t);
    list.append(row);
    if(!t.local){
      revision++;
      if(t.remote)external=t;
      else board=t;
    }
    running.add(t);summary();paint(t);place();
    return t;
  }
  function start(key,args,tool,op='infer',extra={}){
    const device=key==='flux'?(args.image?'NPU':'CPU + NPU'):catalog[key]?.device;
    const panel=!extra.remote&&['device','shell'].includes(tool)?
      $('#panelSpace iframe[data-key="'+tool+'"]')?.contentWindow:null;
    return meter(create({
      tool:tool||(op==='infer'?'single':'models'),op,key,model:modelName(key),
      location:[metrics.chip?.toUpperCase(),device].filter(Boolean).join(' · '),
      onCancel:panel?()=>panel.rkCancelReview?.():null,
      initial:actions[op]||'正在提交',cancellable:op!=='remove',...extra
    }));
  }
  function sync(task,stamp=revision){
    if(stamp!==revision||demo||!session)return;
    // A local submission owns the exact taskId returned by its job poll.
    // Never assign a different session's task to the local stop button.
    if(busy||board?.submitted){
      if(task?.id&&task.id===board?.id){
        bind(board,{taskId:task.id,cancellable:task.cancellable});paint(board);
      }
      return;
    }
    if(external&&external.id!==task?.id)finish(external,'已结束');
    if(!task?.id)return;
    if(!external){
      const viaAPI=task.source==='api';
      start(task.key,{},task.tool||null,task.op,{
        remote:true,origin:viaAPI?'API':'插件',id:task.id,
        tool:viaAPI?'':task.tool||(task.op==='infer'?'single':'models')
      });
    }
    if(Number.isFinite(task.elapsed))external.start=performance.now()-Math.max(0,task.elapsed)*1000;
    update(external,task);updateClocks();
  }
  const batching=()=>!!board?.batch;
  function part(key){
    const t=board;
    if(!t?.batch||t.tool!==studioKey||t.cancelled||t.pending)throw Error('任务已结束');
    t.model=modelName(key);t.id=null;t.submitted=true;
    paint(t);
    const controls=meter(t);
    return {
      update(job){
        if(!running.has(t))return;
        if(job.done){
          controls.throwIfCancelled();
          t.id=null;t.submitted=false;
        }else bind(t,job);
        paint(t);
      },
      fail:controls.fail
    };
  }
  function sequence(key,title,onCancel){
    if(boardBusy())throw Error('请先等待当前板端任务完成，或在任务栏中结束它。');
    const t=create({key,model:modelName(key),location:metrics.chip.toUpperCase()+' · '+title,
      tool:studioKey,initial:'正在读取原文',onCancel,batch:true});
    renderModels();
    return meter(t);
  }
  function local(title,stage,onCancel,tool=studioKey){
    return meter(create({model:title,tool,location:'本机',initial:stage,origin:'本机',
      local:true,onCancel,cancellable:typeof onCancel==='function'}));
  }
  return {start,place,reset,stageName,sequence,batching,local,part,sync,remote:()=>!!external,offline,buttons,
    get revision(){return revision;},globalTask:()=>!board||['models','single'].includes(board.tool)};
})();
function boardBusy(){return busy||jobProgress.remote()||jobProgress.batching();}
window.rkLocalProgress=jobProgress.local;
