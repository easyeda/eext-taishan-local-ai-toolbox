function pixelUrl(raw){
 const canvas=document.createElement('canvas');canvas.width=canvas.height=512;
 canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(raw),512,512),0,0);
 return canvas.toDataURL();
}

async function readInkBoard(){
 const controller=new AbortController();
 const meter=parent.rkLocalProgress('彩色丝印','读取 PCB 板框',()=>controller.abort(),'ink');
 const controls=['scanBtn','demoBtn','generateBtn','applyBtn','reprocessBtn'].map($);
 const disabled=controls.map(button=>button.disabled);
 controls.forEach(button=>button.disabled=true);
 try{
  const scene=await readEasyEdaScene((done,total)=>{
   controller.signal.throwIfAborted();
   meter.count('读取器件 · '+done+'/'+total,done,total);
  });
  controller.signal.throwIfAborted();
  meter.done();
  return scene;
 }catch(error){
  meter.fail(error);
  throw error;
 }finally{
  controls.forEach((button,i)=>button.disabled=disabled[i]);
 }
}

function cancelGeneration(){
 if(!state.controller||state.controller.signal.aborted)return;
 $('cancelBtn').disabled=true;
 status('正在结束丝印生成…');
 state.controller.abort();
}

// Only the active inference step owns the board task. Cancelling a file
// read or PNG decode must not stop another card's work.
async function inkJob(key,args,signal){
 signal.throwIfAborted();
 const stop=()=>{void parent.rkCancelTool('ink')};
 signal.addEventListener('abort',stop,{once:true});
 try{
  const result=await parent.rkJob(key,args);
  signal.throwIfAborted();
  return result;
 }catch(error){
  if(signal.aborted||error.message==='任务已结束')throw new DOMException('已结束丝印生成','AbortError');
  throw error;
 }finally{
  signal.removeEventListener('abort',stop);
 }
}

// A hidden workbench keeps its previous artwork. Components may have changed
// sides in the PCB editor since the last scan, even on the same document.
function topArtworkGeometry(scene){
 const boxes=scene.keepouts.map(({id,minX,minY,maxX,maxY,points})=>[id,minX,minY,maxX,maxY,points]);
 boxes.sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
 return JSON.stringify([scene.sourceBounds,scene.boardPath,boxes]);
}
async function withTopScene(applying){
 if(!state.scene||$('generateBtn').disabled)return;
 const controls=['scanBtn','demoBtn','generateBtn','applyBtn','reprocessBtn'].map($);
 const disabled=controls.map(button=>button.disabled);
 const previous={scene:state.scene,view:state.view,manufacturingMask:state.manufacturingMask};
 const artwork=currentArtwork();
 const rainbow=!applying&&currentConfig().artworkStyle==='rainbow-circuit';
 const meter=applying||rainbow?parent.rkLocalProgress('彩色丝印',applying?'写入顶层丝印':'生成彩虹电路',undefined,'ink'):null;
 controls.forEach(button=>button.disabled=true);
 try{
  if(!state.demo){
   meter?.update({stage:'核对顶层器件'});
   status('正在核对顶层器件…');
   const fresh=await readEasyEdaScene();
   if(topArtworkGeometry(fresh)!==topArtworkGeometry(state.scene)){
    if(applying)throw Error('板框或顶层器件已变化，请重新生成丝印后再应用');
    state.scene=fresh;
    state.view={x:0,y:0,w:fresh.viewBox.width,h:fresh.viewBox.height};
    state.manufacturingMask=createManufacturingMask(fresh);
   }
  }
  if(applying){
   meter.update({stage:'渲染并写回顶层彩色丝印'});
   await applyToPcb();
  }else if(rainbow){
   meter.update({stage:'生成彩虹电路'});
   await generateCircuit();
  }
  else if(['flux','flux-art'].includes($('artworkStyle').value))await generateFlux();
  else await generateLocalArtwork();
  meter?.done();
 }catch(error){
  meter?.fail(error);
  status(error.name==='AbortError'?'已结束丝印生成，保留原预览':'未能完成顶层丝印操作：'+error.message);
 }finally{
  // Keep the previous artwork paired with its original mask on read errors,
  // cancellation and inference failure.
  if(currentArtwork()===artwork){
   Object.assign(state,previous);
   if(artwork)render();
  }
  controls.forEach((button,i)=>button.disabled=disabled[i]);
  $('applyBtn').disabled=!currentArtwork();
  $('reprocessBtn').disabled=!state.raster||!!state.raster.flux;
 }
}
function generate(){return withTopScene(false)}
function applyTopArtwork(){return withTopScene(true)}

globalThis.EdaLocalOnnx={
 isInpainting:m=>m.id==='cpu_paint',
 processLocalRaster:(rgba,mask,opts)=>pixelUrl(processRgba(rgba,mask,opts)),
 async saveArtworkImages(id,raw,processed){try{localStorage.setItem("tsai-ink-"+id,JSON.stringify([raw,processed]))}catch{}},
 async deleteArtworkImages(id){localStorage.removeItem("tsai-ink-"+id)},
 async generateLocal(o){
  const {id}=o.source.manifest,signal=state.controller.signal;
  status('顶层丝印 · '+(id==='cpu_paint'?'局部补绘':'普通生图')+' · 种子 '+o.seed);
  const data=await inkJob(id,{prompt:o.prompt,negative:o.negativePrompt,seed:o.seed,steps:o.steps,guidance:o.guidance,mask:id==='cpu_paint'?parent.rkEncode(o.mask):undefined},signal);
  const rawDataUrl='data:image/png;base64,'+data.png,img=new Image();
  img.src=rawDataUrl;await img.decode();signal.throwIfAborted();
  const canvas=document.createElement('canvas');canvas.width=canvas.height=512;
  const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
  return {seed:o.seed,steps:o.steps,rgba:ctx.getImageData(0,0,512,512).data,rawDataUrl,backend:'泰山派 CPU',scheduler:'DDIM'};
 }
};
