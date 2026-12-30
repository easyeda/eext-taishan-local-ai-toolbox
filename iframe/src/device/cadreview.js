// Dimensions can be checked and corrected without running another model.
const field=id=>document.getElementById(id);
const reviewShape=field('reviewShape'),shapeForm=field('shapeForm'),kindMenu=field('shapeKind');
const shapeDimensions={width:'本体宽 X',length:'本体长 Y',height:'总高 Z',gap:'离板高度',span:'引脚总跨距',n:'总脚数',e:'同排脚距',b:'触点宽度',thick:'引脚厚度',cols:'列数 X',rows:'行数 Y',px:'列距 X',py:'行距 Y',depth:'触点长度'};
const modes={body:'width length height',wing:'width length height gap span n e b thick',array:'width length height gap cols rows px py b depth'};
let lastSketch,dimensionHints,reviewEpoch=0;
const reviewDrafts=new Map();
function renderShapeFields(){
 const kind=kindMenu.value,manual=kind==='json',fields=field('shapeFields');
 field('shapeData').hidden=!manual;fields.hidden=manual;fields.replaceChildren();
 field('shapeHint').textContent=manual?'单位 mm。size 为整体长宽高，at 为实体起点，Z = 0 为板面。可编辑上次结果或粘贴自定义实体和引脚阵列。':
  (kind==='wing'&&dimensionHints?'已读取图纸标注，范围采用中值，高度取上限。请补齐空项并对照图纸复核。':'请对照机械图填写尺寸。')+' 单位 mm，外形用于装配预览。'+(kind==='wing'?'弯脚轮廓和一脚标记为近似形状。':'');
 if(manual)return;
 for(const key of modes[kind].split(' ')){
  const item=document.createElement('label'),input=document.createElement('input');
  item.textContent=shapeDimensions[key];input.id='measure-'+key;input.type='number';input.min='0';input.step='any';
  const storageKey=field('shapePage').value+'-'+kind+'-'+key;
  input.value=reviewDrafts.get(storageKey)??(kind==='wing'?dimensionHints?.[key]:null)??'';
  input.oninput=()=>reviewDrafts.set(storageKey,input.value);
  item.append(input);fields.append(item);
 }
}
async function loadMeasurePage(){
 const epoch=++reviewEpoch,page=Number(field('shapePage').value);
 dimensionHints=null;
 if(pdfDocument?.pdf&&page>=1&&page<=pdfDocument.pdf.numPages&&Number.isInteger(page)){
  const text=await pdfDocument.pdf.getPage(page).then(p=>parent.pdfText(p)).catch(()=>'');
  if(epoch!==reviewEpoch)return;
  dimensionHints=drawingHints(text);
 }
 if(dimensionHints&&!lastSketch)kindMenu.value='wing';
 renderShapeFields();
}
kindMenu.onchange=renderShapeFields;
field('shapePage').onchange=loadMeasurePage;
reviewShape.onclick=async()=>{
 if(busy)return;
 if(lastSketch)field('shapeData').value=JSON.stringify(lastSketch,null,2);
 field('shapeError').textContent='';
 await loadMeasurePage();
 if(!busy&&!shapeForm.open)shapeForm.showModal();
};
field('buildChecked').onclick=async()=>{
 const error=field('shapeError');
 try{
  if(!pdfDocument?.pdf)throw Error('请先打开对应器件的数据手册 PDF');
  const page=Number(field('shapePage').value),kind=kindMenu.value;
  if(!Number.isInteger(page)||page<1||page>pdfDocument.pdf.numPages)throw Error('请核对机械图页码');
  let raw;
  if(kind==='json')raw=JSON.parse(field('shapeData').value);
  else{
   const fields={};
   for(const key of modes[kind].split(' ')){
    const input=field('measure-'+key);
    if(input.value===''){input.focus();throw Error('请填写'+shapeDimensions[key])}
    fields[key]=input.valueAsNumber;
   }
   raw=checkedGeometry(kind,fields);
   raw.name=field('pdf').files[0]?.name.replace(/\.pdf$/i,'').slice(0,72)||raw.name;
  }
  const plan=geometryPlan(raw);
  field('buildChecked').disabled=true;
  const images=await drawingPageImages(pdfDocument,{pages:[page]});
  lastSketch=raw;field('shapeData').value=JSON.stringify(raw,null,2);
  shapeForm.close();
  await run('正在按校对后的尺寸重建…',()=>fastBuild(plan,images,page,'已校对尺寸',performance.now()));
 }catch(e){error.textContent=e instanceof SyntaxError?'请填写完整的 JSON，或选择上方的尺寸表单。':e.message}
 finally{field('buildChecked').disabled=false}
};
field('pdf').addEventListener('change',()=>{reviewEpoch++;lastSketch=null;dimensionHints=null;kindMenu.value='json';reviewDrafts.clear();field('shapeData').value='';field('shapePage').value=1});
