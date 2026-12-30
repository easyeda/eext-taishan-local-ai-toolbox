// Only draw into a newly created library document in the current project.
function rkFootprintPlan(type,p){
 const aliases={pin_count:'pins',lead_span:'leadSpan',lead_span1:'leadSpan',lead_span2:'leadSpan2',body_length:'bodyLength',
 body_width:'bodyWidth',pin_length:'pinLength',pin_width:'pinWidth',pin_pitch:'pinPitch',pin_rows:'rowsPins',pin_cols:'columnsPins',
 pin_count_lr:'rowsPins',pin_count_tb:'columnsPins',pin_diameter:'pinDiameter',pin_spacing:type==='BGA'?'pinSpacing':'pinPitch',
 hole_diameter:'drill',pad_diameter:'land',LS:'leadSpan',BL:'bodyLength',BW:'bodyWidth',PD:'pinDiameter',PS:'pinPitch',pin_width1:'pinWidth1'};
 const w={type,generate3D:false};
 for(const [k,v] of Object.entries(p)){
  if(!aliases[k])continue;
  if(!(Number(v)>0&&Number(v)<=2000))throw Error('请检查尺寸和数量，所有参数均需填写正数');
  w[aliases[k]]=Number(v);
 }
 const required={BGA:'rowsPins columnsPins bodyWidth bodyLength pinDiameter pinPitch pinSpacing',
  DIP:w.drill||w.land?'pins leadSpan pinPitch drill land':'pins leadSpan bodyWidth bodyLength pinDiameter pinPitch',SOP:'pins leadSpan pinPitch pinWidth pinLength',
  QFN:'rowsPins columnsPins bodyWidth bodyLength pinLength pinWidth pinPitch',
  QFP:'rowsPins columnsPins bodyWidth bodyLength leadSpan leadSpan2 pinLength pinWidth pinPitch',
  SOD:'leadSpan bodyWidth bodyLength pinLength pinWidth',
  SOT23:'pins leadSpan bodyWidth bodyLength pinLength pinWidth pinPitch',
  SOT223:'pins leadSpan bodyWidth bodyLength pinLength pinWidth pinPitch pinWidth1'};
 if(!required[type]||required[type].split(' ').some(k=>!w[k]))throw Error('缺少封装所需参数，请选择类型并补齐尺寸');
 for(const k of ['pins','rowsPins','columnsPins'])if(k in w&&!Number.isInteger(w[k]))throw Error('引脚数必须为整数');
 const count=type==='BGA'?w.rowsPins*w.columnsPins:type==='SOD'?2:w.pins||2*(w.rowsPins+w.columnsPins);
 if(count<2||count>2000||(['DIP','SOP'].includes(type)&&count%2))throw Error('引脚数量不合理');
 if(type==='SOP'&&(w.pinPitch<=w.pinWidth||w.leadSpan<=w.pinLength))throw Error('焊盘存在重叠，请核对尺寸');
 if(type==='DIP'&&w.drill){
  if(!(w.land>w.drill&&w.pinPitch>w.land&&w.leadSpan>w.land))throw Error('请检查焊盘、孔径和间距');
  w.pinWidth=w.pinLength=w.land;
 }
 return {w,count};
}
async function writeProjectLibrary(host,input,meter){
 const symbol=input.kind==='symbol',kind=symbol?'符号':'封装',lib=symbol?host?.lib_Symbol:host?.lib_Footprint;
 const name=input.name.trim();
 if(!name||/[\\/:*?"<>|\u0000-\u001F]/.test(name)||name.length>100)throw Error('请填写有效的库名称');
 if(!lib?.create||!lib?.openInEditor||!lib?.getGeometry)throw Error('需要支持工程库和几何回读的嘉立创 EDA 专业版');
 const project=await host.dmt_Project.getCurrentProjectInfo(),library=project?.uuid;
 if(!library||library!==input.project)throw Error('当前工程已变化，请重新打开建库确认窗口');
 const pins=symbol?input.pins.map(p=>({n:String(p.pinNumber??'').trim(),s:String(p.pinName??'').trim(),t:p.pinType})):null;
 const plan=symbol?null:rkFootprintPlan(input.type,input.params);
 const count=symbol?pins.length:plan.count;
 if(symbol&&(!count||count>2000||pins.some(p=>!p.n||!p.s)||new Set(pins.map(p=>p.n)).size!==count))throw Error('请补齐引脚名称并确保脚号唯一');
 const editor=host.dmt_EditorControl;
 const id=await lib.create(library,name,[],...(symbol?[2]:[]));
 if(!id)throw Error('工程库创建失败，请检查名称和写入权限');
 let tab=await lib.openInEditor(id,library);
 if(!tab)throw Error('已新建库条目，打开编辑页失败，请检查工程库');
 const current=async()=>{
  const d=await host.dmt_SelectControl.getCurrentDocumentInfo();
  if(d?.uuid!==id||d.tabId!==tab)throw Error('编辑页已切换，已停止写入。请检查新建的'+kind);
 };
 if(await editor.waitForDocumentReady?.(tab,8000)===false)throw Error('库文档加载超时，请在工程库中检查');
 const settle=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 if(symbol)await settle(350);
 await current();
 if(symbol){
  const n=Math.ceil(count/2),x=10*Math.max(6,Math.ceil(Math.max(...pins.map(p=>p.s.length))*.7)+3),y=(n+1)*10;
  const border=await host.sch_PrimitivePolygon.create([-x,y,x,y,x,-y,-x,-y,-x,y]);
  if(!border)throw Error('符号边框创建失败');
  const types={'输入':'IN','输出':'OUT','高阻':'HIZ','开集电极':'Open Collector','开发射极':'Open Emitter','双向':'BI','信号终端':'Terminator','电源':'Power','地':'Ground','无源':'Passive'};
  for(const [i,p] of pins.entries()){
   meter?.count('写入引脚 '+(i+1)+' / '+count,i,count);
   await current();
   const left=i<n,py=y-20*(left?i+1:count-i);
   if(!await host.sch_PrimitivePin.create(left?-x-20:x+20,py,p.n,p.s,left?180:0,20,undefined,undefined,types[p.t]||'Undefined'))
    throw Error('引脚 '+p.n+' 创建失败，请检查新建的符号');
  }
 }else if((input.type==='SOP'||input.type==='DIP'&&plan.w.drill)){
  // These are land dimensions, not package lead dimensions for an IPC wizard.
  const {pinLength:l,pinWidth:b,pinPitch:p,leadSpan:r}=plan.w,mm=1/.0254,n=count/2;
  for(let i=0;i<count;i++){
   meter?.count('写入焊盘 '+(i+1)+' / '+count,i,count);
   await current();
   const x=(i<n?-1:1)*r/2,y=((n-1)/2-(i<n?i:count-1-i))*p;
   const drill=plan.w.drill;
   const pad=drill?await host.pcb_PrimitivePad.create(12,String(i+1),x*mm,y*mm,0,i?['ELLIPSE',l*mm,b*mm]:['RECT',l*mm,b*mm,0],'',['ROUND',drill*mm],0,0,0,true)
    :await host.pcb_PrimitivePad.create(1,String(i+1),x*mm,y*mm,0,['RECT',l*mm,b*mm,0]);
   if(!pad)
    throw Error('焊盘 '+(i+1)+' 创建失败');
  }
  const x=(r+l)*mm/2,y=((n-1)*p+b+.65)*mm/2;
  for(const line of [[-x,y+10,'L',-x,y,x,y],[-x,-y,'L',x,-y]]){
   await current();
   const path=host.pcb_MathPolygon.createPolygon(line);
   await host.pcb_PrimitivePolyline.create('',3,path,5);
  }
 }else{
  if(!lib.generateFootprintByWizard)throw Error('请更新 EDA 到支持封装向导的版本');
  meter?.update({stage:'生成封装'});
  await lib.generateFootprintByWizard(plan.w);
 }
 meter?.update({stage:'保存并回读验证'});
 await current();
 if(symbol)await settle(300);
 await current();
 if(!await (symbol?host.sch_Document:host.pcb_Document).save())throw Error('未保存，请在新建的'+kind+'编辑器中检查');
 const geometry=await lib.getGeometry(id,'project')||await lib.getGeometry(id,library);
 let rows=symbol?geometry?.pins:geometry?.pads;
 if(symbol&&!rows?.length){
  await current();
  if(!await editor.closeDocument(tab))throw Error('未能关闭已保存的符号，请手动复核');
  const reopened=await lib.openInEditor(id,library);
  if(!reopened||await editor.waitForDocumentReady?.(reopened,8000)===false)throw Error('无法重新打开符号，请检查工程库');
  tab=reopened;
  await settle(350);
  await current();
  rows=(await host.sch_PrimitivePin.getAll()).map(p=>({pinName:p.getState_PinName(),pinNumber:p.getState_PinNumber()}));
 }
 if(!rows||rows.length!==count)throw Error('已保存，但'+kind+'回读数量不符。需要 '+count+'，读到 '+(rows?.length??0)+'，请在编辑器检查');
 if(symbol&&pins.some(p=>!rows.some(r=>String(r.pinNumber)===p.n&&r.pinName===p.s)))throw Error('引脚名称与编号回读不符，请检查新建符号');
 if(!symbol&&new Set(rows.map(p=>p.padNumber)).size!==rows.length)throw Error('回读到重复焊盘编号，请核对封装');
 if(!symbol&&(input.type==='SOP'||input.type==='DIP'&&plan.w.drill)){
  const {pinLength:l,pinWidth:w,pinPitch:p,leadSpan:r}=plan.w,n=count/2;
  for(let i=0;i<count;i++){
   const pad=rows.find(x=>String(x.padNumber)===String(i+1));
   const values=[(i<n?-1:1)*r/2,((n-1)/2-(i<n?i:count-1-i))*p,l,w];
   if(!pad||plan.w.drill&&(!pad.plated||pad.holeType!=="ROUND"||!(Math.abs(pad.holeDiameter*.0254-plan.w.drill)<.002))||[pad.x,pad.y,pad.width,pad.height].some((v,k)=>!Number.isFinite(v)||Math.abs(v*.0254-values[k])>.002))
    throw Error('第 '+(i+1)+' 号焊盘位置或尺寸回读不一致，请检查封装');
  }
 }
 await editor.zoomToAllPrimitives?.(tab);
 return {id,library,tab,count,name};
}
