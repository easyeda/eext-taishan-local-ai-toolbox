function syncFlux(){
 const style=$('artworkStyle').value,draw=style==='flux',layout=style==='flux-art';
 document.body.classList.toggle('flux-mode',draw||layout);
 $('fluxBox').hidden=!draw&&!layout;
 $('fluxText').hidden=!draw;
 $('fluxUpload').hidden=$('fluxLayout').hidden=!layout;
 const sel=$('fluxModel'),val=sel.value;
 const entries=parent.rkInstalled(['flux','silk','cpu_silk']);
 sel.replaceChildren(...entries.map(x=>new Option(x.id==='cpu_silk'?'CPU · 插画构图':x.id==='flux'?'RKNN · FLUX.2 完整版':'RKNN · 轻量构图',x.id)));
 if(entries.some(x=>x.id===val))sel.value=val;
 if(!sel.value)sel.add(new Option('请在模型依赖中安装',''));
 $('fluxHint').textContent=draw?'FLUX.2 Klein 4B · CPU 生图，RKNN 构图。快速 / 自动 / 精细分别为 256 / 384 / 512 px，固定 4 步。完整生图需要较长时间。':'仅对导入插画自动取景和避让，无需下载生成权重。';
 if(draw&&!entries.some(m=>m.id==='flux'))$('fluxHint').textContent+=' 请在模型依赖安装完整版，支持 RK3576 / RK3588。';
}
window.chooseInkMode=()=>{
 const key=parent.inkChoice;
 if(key){
  parent.inkChoice='';
  $('artworkStyle').value=key==='flux'?'flux':'ai';
  if(key!=='flux')$('localModelPreset').value=key==='cpu_draw'?'standard':'inpainting';
  syncSettings(currentConfig(),$);
 }
 syncFlux();
};
function fluxBoard(scene){
 const b=scene.sourceBounds, w=(b.maxX-b.minX)*.0254,h=(b.maxY-b.minY)*.0254;
 if(!Number.isFinite(w+h)||w<=0||h<=0)throw Error('请先读取正确的板框');
 const scale=w/scene.viewBox.width;
 const xy=({x,y})=>[x*scale,y*scale];
 const path=document.createElementNS('http://www.w3.org/2000/svg','path');
 path.setAttribute('d',scene.boardPath);
 const length=path.getTotalLength();
 let outline={rect:[0,0,w,h]};
 if(length>0&&(scene.boardPath.match(/[mM]/g)||[]).length===1){
  const points=Array.from({length:512},(_,i)=>xy(path.getPointAtLength(length*i/512)));
  outline={poly:points};
 }
 const components=scene.keepouts.filter(c=>c.maxX>c.minX&&c.maxY>c.minY).map(c=>c.points?.length>=3?
  {poly:c.points.map(xy)}:{rect:[c.minX*scale,c.minY*scale,(c.maxX-c.minX)*scale,(c.maxY-c.minY)*scale]});
 return JSON.stringify({name:'EasyEDA',width_mm:w,height_mm:h,outline,components,pads:[],holes:[],keepouts:[]});
}
async function generateFlux(){
 const layout=$('artworkStyle').value==='flux-art',key=layout?$('fluxModel').value:'flux';
 const model=parent.rkInstalled([key].filter(Boolean))[0];
 if(!model)throw Error('请在彩色丝印的模型依赖中安装对应模型');
 const profile=parent.boardProfile(),args={board:fluxBoard(state.scene),task:profile.full?'fine':profile.fast?'fast':'auto'};
 state.controller=new AbortController();
 const signal=state.controller.signal;
 $('cancelBtn').disabled=false;
 try{
  if(layout){
   const file=$('fluxFile').files[0];
   if(!file||file.size>10*1024*1024)throw Error('请导入 10 MB 以内的 PNG 或 JPEG');
   args.image=parent.rkEncode(new Uint8Array(await file.arrayBuffer()));
  }else{
   args.prompt=$('fluxPrompt').value.trim();
   if(!args.prompt)throw Error('请先填写画面描述');
   args.seed=Number($('fluxSeed').value);
   if(!Number.isInteger(args.seed)||args.seed<0||args.seed>2147483647)throw Error('请检查随机种子');
   if($('fluxExpand').checked){
    status('正在扩写画面描述…');
    const r=await inkJob('qwen_text',{prompt:'请将以下 PCB 彩色丝印插画主题扩写成不超过 100 字的中文画面描述，只给出画面和配色，不要解释。\n'+args.prompt,thinking:false},signal);
    if(!r.text?.trim())throw Error('未收到扩写结果');
    args.prompt=r.text.trim().slice(0,600);
   }
  }
  signal.throwIfAborted();
  status(layout?'正在适配顶层可印区域…':'顶层丝印 · '+(profile.full?512:profile.fast?256:384)+' px · 种子 '+args.seed);
  const result=await inkJob(key,args,signal);
  const url='data:image/png;base64,'+result.png, img=new Image();
  img.src=url;await img.decode();signal.throwIfAborted();
  pushHistory();
  state.raster={kind:'raster',flux:true,title:'FLUX.2',model,rawDataUrl:url,processedDataUrl:url,
   mapping:{drawWidth:512,drawHeight:512,offsetX:0,offsetY:0},avoidKeepouts:true,seed:args.seed,steps:layout?0:4,
   backend:layout?(key==='cpu_silk'?'CPU 构图':'RKNN 构图'):'CPU 生图 · RKNN 构图'};
  state.spec=state.selected=null;render();
  status('FLUX.2 · 已生成 '+img.naturalWidth+' × '+img.naturalHeight+' 透明丝印，请复核后写回');
 }finally{state.controller=null;$('cancelBtn').disabled=true}
}
