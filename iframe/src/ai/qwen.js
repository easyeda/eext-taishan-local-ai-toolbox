// RKNN accepts exactly one image, with its aspect ratio preserved by the board runner.
const visionTools=['symbol','footprint','device','sheet','extract'];
const visionChoices=new Map();
function updateVisionMenu(tool){
 const menu=$('#visionModel');
 menu.hidden=!visionTools.includes(tool);
 if(menu.hidden)return;
 menu.replaceChildren(new Option('读图 · 自动','auto'));
 for(const key of [...qwenVisionKeys,'cpu_chat']){
  if(!supported(key)||!models[key]?.ready)continue;
  menu.add(new Option(names[key][0].split(' · ')[0]+' · '+catalog[key].device,key));
 }
 const prior=visionChoices.get(tool)||'auto';
 menu.value=[...menu.options].some(opt=>opt.value===prior)?prior:'auto';
 if(menu.value!==prior)visionChoices.delete(tool);
}
$('#visionModel').onchange=()=>{
 const key=$('#visionModel').value;
 visionChoices.set(studioKey,key);
 studioMsg(key==='auto'?'单图优先使用已部署的 NPU 模型':names[key][0]+' · '+catalog[key].device);
};
function visionKey(tool){
 const choice=visionChoices.get(tool)||'auto';
 if(choice!=='auto'){
  if(!models[choice]?.ready||!supported(choice))throw Error('请先部署 '+names[choice][0]+' 或改用自动选择');
  return choice;
 }
 const trained=['symbol','footprint'].includes(tool);
 const order=boardProfile().fast?['s','m']:['m','s'];
 const choices=(trained?['qwen_eda_','qwen_vl_']:['qwen_vl_','qwen_eda_'])
  .flatMap(prefix=>order.map(suffix=>prefix+suffix));
 return [...choices,'cpu_chat'].find(key=>models[key]?.ready&&supported(key));
}
async function imageJob(key,content,{task='',limit=512,reuse=true,jsonMode=false}={}){
 if(!key)throw Error('请在模型依赖中部署一款可读图的模型');
 if(key==='cpu_chat')return rkJob(key,{messages:[{role:'user',content}],limit,reuse,jsonMode});
 const photos=content.filter(c=>c.type==='image_url');
 if(photos.length!==1)throw Error('RKNN 读图每次仅支持一张图片，请只框选一张图');
 let url=photos[0].image_url.url;
 if(!/^data:image\/(?:png|jpeg);base64,/i.test(url)){
  if(!/^(?:blob:|data:image\/(?:webp|jpg);base64,)/i.test(url))throw Error('请输入本地图片');
  const image=new Image();image.src=url;await image.decode();url=visionUrl(image,896);
 }
 const prompt=task?'':content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
 if(!task&&(!prompt.trim()||prompt.length>1200))throw Error('请将单图问题限制在 1200 字内');
 return rkJob(key,{image:url.split(',')[1],task,prompt,limit:Math.min(limit,512),reuse});
}
function qwenRecord(raw){
 const clean=raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
 // Some RKLLM runners repeat the same object until max_tokens. Only accept
 // complete, identical records and an optional prefix of that same record.
 const payload=clean.slice(clean.indexOf('{'));
 let obj,remaining=payload;
 for(let end=payload.indexOf('}');end>=0;end=payload.indexOf('}',end+1)){
  const record=payload.slice(0,end+1);
  try{obj=JSON.parse(record)}catch{continue}
  remaining=payload.slice(end+1).trim();
  while(remaining.startsWith(record))remaining=remaining.slice(record.length).trim();
  if(remaining&&!record.startsWith(remaining)&&remaining.includes('{'))throw Error('识别到多组不同的尺寸或引脚，请重新框选单个图表。');
  break;
 }
 if(!obj)throw Error('没有得到完整 JSON，请重新框选清晰的图纸。');
 return obj;
}
function qwenLibraryOutput(task,raw,locked){
 const obj=qwenRecord(raw);
 if(task==='symbol'){
  if(!Array.isArray(obj?.pins)||!obj.pins.length||obj.pins.length>512||
     obj.pins.some(p=>typeof p!=='string'||!p.trim()))throw Error('引脚名称不完整，请按脚号复核原图');
  return parseLibrary('pins',JSON.stringify({pins:obj.pins.map((value,i)=>[String(i+1),value])}));
 }
 if(!Number.isInteger(obj?.n)||obj.n<2||obj.n>512||obj.n%2||
    ![obj.pitch,obj.rows,obj.w,obj.l].every(x=>Number.isFinite(x)&&x>0&&x<500)||
    obj.w>=obj.pitch||obj.l>=obj.rows)throw Error('无法确认双排焊盘的数量或间距，请重新框选尺寸标注或改用通用模型。');
 // Dimensions cannot determine a package family. Only keep a family chosen by the user.
 return parseLibrary('pads',JSON.stringify({package_type:locked||'',kind:'land',pin_count:obj.n,
    pin_pitch:obj.pitch,lead_span:obj.rows,pin_width:obj.w,pin_length:obj.l}));
}
async function libraryVision(key,lib,content,locked){
 const task=lib==='pins'?'symbol':'footprint';
 const trained=catalog[key].tasks.includes(task)&&(lib==='pins'||!locked||!['BGA','QFP','QFN','DIP','SOT23','SOT223','SOD'].includes(locked));
 if(trained&&lib==='pins'&&key==='qwen_eda_m'){
  const prompt='逐行转写器件图中的引脚名和编号，从上往下读，每一行左到右依次为：左侧脚名 左脚号 右脚号 右侧脚名。只输出各行，保留原顺序，不解释。';
  const direct=await imageJob(key,[{type:'text',text:prompt},...content.filter(c=>c.type==='image_url')],{limit:256});
  const matched=readPinPairs(direct.text);
  if(matched){
   studioMsg(names[key][0]+' · NPU · 按脚号配对，请核对图纸');
   return matched;
  }
 }
 const result=await imageJob(key,content,{task:trained?task:'',limit:lib==='pins'?512:trained?96:256});
 const parsed=trained?qwenLibraryOutput(task,result.text,locked):parseLibrary(lib,result.text);
 studioMsg(names[key][0]+' · NPU · '+(trained?'专项读图':'通用读图')+'，请核对原图');
 return parsed;
}
function hasExplicitVision(tool){return (visionChoices.get(tool)||'auto')!=='auto'}
function visionTitle(key){return names[key][0]}
const easyedaGuide={
 symbol:'上传单个器件的引脚图。结果按脚号排列，请逐个核对引脚顺序和名称。',
 footprint:'上传双排推荐焊盘图。输出焊盘数、同排节距、两排中心距、宽度和长度。',
 callouts:'上传带尺寸引线的焊盘图。核对引线指向的内距、外距和中心距。',
 dual:'双排鸥翼器件。机械图和尺寸表请放在同一张图中，尺寸用 mm。',
 small:'SOT / SC 小型鸥翼器件。请保留引脚数量、同排间距和脚厚标注。',
 quad:'适用于四边等脚数的方形 QFP。请保留本体边长、引脚外跨和总高。',
 route:'上图 A、下图 B。白线为候选走线，橙色为禁入区。都碰到障碍时选 C。',
 layout:'上图 A、下图 B。白框为待放器件，橙色为禁入区。都冲突时选 C。',
 via:'上图 A、下图 B。绿色为焊盘，白色为候选孔环，橙色为禁入区。都冲突时选 C。',
 pair:'上图 A、下图 B。白线与青线为差分对。比较同步转弯、等长和间距。都不合格时选 C。',
 layer:'上图 A、下图 B。每幅左顶层、右底层，金色过孔换层。两者都冲突时选 C。',
 style:'上图 A、下图 B。比较折弯、绕行和平行程度，只选 A 或 B。',
 '':'可输入纯文本，或附上一张图片提问。'
};
function updateTaskHelp(key){
 const unified=isUnified(key);
 $('#taskHelp').hidden=!unified;
 $('#taskHelp').textContent=unified?easyedaGuide[$('#task').value]||'':'';
}
function outputNotice(task,text){
 if(!task)return '';
 if(['layout','route','via','layer','pair','style'].includes(task)){
  const choices=task==='style'?/^[AB]$/:/^[ABC]$/;
  return choices.test(text)?'仅为候选方案判断，请在 PCB 中复核。':'未返回有效的单一选项，请复核输入图。';
 }
 let data;
 try{data=JSON.parse(text)}catch{return '输出不是完整 JSON，请对照原图复核。'}
 if(Array.isArray(data)&&data.length===1)data=data[0];
 if(task==='symbol')return Array.isArray(data?.pins)&&data.pins.length?'':'引脚清单不完整，请核对原图。';
 if(task==='callouts')return '';
 const keys=task==='footprint'?['n','pitch','rows','w','l']:['n','D','E','H','A','e','b','L','c','A1'];
 return keys.every(k=>Number.isFinite(data?.[k])&&(k==='A1'?data[k]>=0:data[k]>0))&&Number.isInteger(data.n)?'':'尺寸字段缺失或数值异常，请对照原图复核。';
}
