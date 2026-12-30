// Cross-check dimension groups in dual-row land patterns with a text layer.
// A hint is offered only for an unambiguous repeated dimension scheme.
function landDimensions(text,family='SOP'){
 const s=(text||'').replace(/\s+/g,' ');
 if(family==='DIP'){
  if(!/LAND PATTERN|BOARD LAYOUT/i.test(s)||!/\bTHRU\b/i.test(s)||!/DUAL IN-LINE|\bC?DIP\b/i.test(s))return;
  // All measurements here are explicit lands and drills on a metric drawing.
  if(s.includes('['))return;
  const marks=[...s.matchAll(/(?:(\d+)\s*[xX×]\s*)?\(\s*[⌀Ø]?\s*([\d.]+)\s*\)\s*(THRU)?/ig)];
  const holes=marks.filter(m=>m[3]&&m[1]);
  if(holes.length!==1)return;
  const count=Number(holes[0][1]),drill=Number(holes[0][2]);
  const find=n=>marks.filter(m=>!m[3]&&Number(m[1]||0)===n).map(m=>Number(m[2]));
  const pads=find(count-1),spacing=find(count-2),rest=find(0);
  if(count<4||count%2||pads.length!==1||spacing.length!==1||rest.length!==2||!rest.includes(pads[0]))return;
  const row=Math.max(...rest),pad=pads[0],pitch=spacing[0];
  if(!(pitch>pad&&row>pad&&pad>drill&&drill>0))return;
  return {pin_count:count,LS:row,PS:pitch,hole_diameter:drill,pad_diameter:pad};
 }
 if(family!=='SOP')return;
 if(!/LAND PATTERN|BOARD LAYOUT|焊盘布局/i.test(s)||/THRU|BGA|QFN|QFP|DRILL/i.test(s))return;
 const values=[...s.matchAll(/(?:(\d{1,3})\s*[xX×]\s*)?\(\s*(\d*\.?\d+)\s*\)\s*(?:\[\s*([\d.]+)\s*\])?/g)].map(m=>[Number(m[1]||0),Number(m[3]||m[2])]);
 const repeated=values.filter(([n])=>n),span=values.filter(([n,v])=>!n&&v>0);
 if(repeated.length!==3||span.length!==1)return;
 const count=Math.max(...repeated.map(v=>v[0])),land=repeated.filter(v=>v[0]===count).map(v=>v[1]);
 const pitch=repeated.find(v=>v[0]===count-2)?.[1];
 if(count%2||count<4||land.length!==2||!(pitch>Math.min(...land))||span[0][1]<=Math.max(...land))return;
 return {pin_count:count,pin_pitch:pitch,pin_width:Math.min(...land),pin_length:Math.max(...land),lead_span:span[0][1]};
}
function rkEntryDialog(){
 const sym=!!document.querySelector('#create-symbol');
 const button=document.querySelector(sym?'#create-symbol':'#create-footprint');
 const dialog=document.createElement('dialog');
 dialog.id='rkEntry';
 dialog.innerHTML='<h3>新建工程库'+(sym?'符号':'封装')+'</h3><p id="rkProject"></p><label>库名称<input id="rkName" maxlength="100"></label><p id="rkSummary"></p><p id="rkWarning"></p><button id="rkReview" hidden>采用手册标注并复核</button><div class="rkActions"><button id="rkCancel">返回</button><button id="rkWrite">创建并保存</button></div>';
 document.body.append(dialog);
 const el=id=>dialog.querySelector('#'+id);
 const note=el('rkWarning'),confirm=el('rkWrite');
 const dims=()=>landDimensions(currentImages[currentImageIndex]?.rkPageText,packageTypeSelect.value);
 if(!sym){
  const direct=document.createElement('button');direct.className='btn-success';direct.id='rkDimensions';direct.textContent='读取 PDF 尺寸';
  direct.title='从当前页文字标注核对双排焊盘尺寸';
  document.getElementById('rkWhole').before(direct);
  direct.onclick=()=>{
   const data=dims();
   if(!data)return rkToast('请先选择图纸对应的 SOP 或 DIP。未能读取完整标注时，请用框选提取',2);
   onPackageTypeChange();
   if(packageTypeSelect.value==='DIP'){
    paramData=paramData.filter(p=>p.key in data);
    paramData.push({name:'成品孔径',key:'hole_diameter',unit:'mm'},{name:'焊盘直径',key:'pad_diameter',unit:'mm'});
   }
   for(const p of paramData)if(p.key in data)p.value=String(data[p.key]);
   updateParamTable();updateButtons();rkToast('已读取本页标注，请复核 5 项尺寸后创建',1);
  };
 }
 const read=()=>sym?{kind:'symbol',pins:pinData.map(p=>({...p}))}:{kind:'footprint',type:packageTypeSelect.value,params:Object.fromEntries(paramData.map(p=>[p.key,String(p.value??'').trim()]))};
 let input,writing=false;
 dialog.oncancel=e=>{if(writing)e.preventDefault()};
 el('rkCancel').onclick=()=>dialog.close();
 function prepare(){
  const d=!sym&&(input.type==='SOP'||input.params.hole_diameter!==undefined)&&dims();
  const mismatch=d&&Object.entries(d).some(([k,v])=>Math.abs(Number(input.params[k])-v)>.001||!Number.isFinite(Number(input.params[k])));
  el('rkSummary').textContent=sym?input.pins.map(p=>p.pinNumber+' '+p.pinName).join('  ·  '):input.type+'  '+paramData.map(p=>p.name+' '+p.value+(p.unit||'')).join('  ·  ');
  note.textContent=mismatch&&d.hole_diameter?'请复核手册。孔径 '+d.hole_diameter+'，焊盘直径 '+d.pad_diameter+'，间距 '+d.PS+'，排距 '+d.LS+' mm。':mismatch?'模型或表格与 PDF 不一致。手册为 '+d.pin_count+' 脚，间距 '+d.pin_pitch+'，排距 '+d.lead_span+'，焊盘 '+d.pin_length+' × '+d.pin_width+' mm。请复核当前页。':'仅写入新建条目。请先核对脚号、方向和图纸尺寸。';
  confirm.disabled=!!mismatch;
  el('rkReview').hidden=!mismatch;
  el('rkReview').onclick=()=>{
   for(const param of paramData)if(param.key in d)param.value=String(d[param.key]);
   updateParamTable();input={...input,...read()};prepare();
  };
 }
 button.addEventListener('click',async e=>{
  e.preventDefault();e.stopImmediatePropagation();
  if(writing)return;
  try{
   const project=await window.eda?.dmt_Project?.getCurrentProjectInfo();
   if(!project?.uuid)throw Error('请在嘉立创 EDA 中打开目标工程');
   input={...read(),project:project.uuid};
   if(sym&&!input.pins.length)throw Error('请先提取或填写引脚');
   if(!sym&&!input.type)throw Error('请先选择封装类型');
   el('rkProject').textContent='当前工程 · '+project.friendlyName;
   el('rkName').value=(currentImages[currentImageIndex]?.file?.name||'').replace(/\.[^.]+$/,'')+(sym?'':'-'+input.type);
   confirm.textContent='创建并保存';el('rkCancel').textContent='返回';prepare();dialog.showModal();
  }catch(e){rkToast(e.message,2)}
 },true);
 confirm.onclick=async()=>{
  if(writing||confirm.disabled)return;
  writing=true;el('rkCancel').disabled=confirm.disabled=true;note.textContent='正在创建、保存并回读…';
  const meter=parent.rkLocalProgress(sym?'创建符号':'创建封装','打开工程库',null,sym?'symbol':'footprint');
  try{
   const saved=await parent.writeProjectLibrary(window.eda,{...input,name:el('rkName').value},meter);
   meter.done();
   note.textContent='已保存并验证 '+saved.name+' · '+saved.count+(sym?' 个引脚':' 个焊盘');
   el('rkCancel').textContent='完成';parent.studioMsg(note.textContent);
  }catch(e){meter.fail();note.textContent=e.message;parent.studioMsg(e.message)}
  finally{writing=false;el('rkCancel').disabled=false}
 };
}
rkEntryDialog();
