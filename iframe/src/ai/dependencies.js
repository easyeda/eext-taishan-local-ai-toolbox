// Installation is scoped to the action the user wants to perform.
const unifiedKeys=['qwen_eda_m','qwen_eda_s'];
const textKeys=['qwen_text','cpu_onnx','cpu_chat',...qwenVisionKeys];
const visualKeys=[...unifiedKeys,'qwen_vl_m','qwen_vl_s','cpu_chat'];
const rankModels=['cpu_small','cpu_base','cpu_large','cpu_e5'];
const readyOnBoard=key=>!!models[key]?.ready&&supported(key);
function needsHelper(key){
 const m=models[key];
 // 2.0.6 can use already installed models; its downloader still targets the old repositories.
 return !m || (isUnified(key)&&!m.ready&&m.version!==catalog[key].rev.slice(0,8));
}
function canInstall(key){
 return supported(key)&&!needsHelper(key)&&!models[key]?.ready;
}
function updateTextMenus(){
 for(const menu of [$('#talkModel'),$('#textModel'),$('#langModel')]){
  const chosen=menu.value;
  menu.replaceChildren(menu.options[0]);
  for(const key of textKeys.filter(readyOnBoard)){
   const label=key==='cpu_onnx'?'Qwen2.5 ONNX':names[key][0].split(' · ')[0];
   menu.add(new Option(label+' · '+catalog[key].device,key));
  }
  menu.value=textKeys.includes(chosen)&&readyOnBoard(chosen)?chosen:'auto';
 }
}
function dependencyPlan(tool){
 const required=(title,keys)=>({title,keys,required:true});
 const optional=(title,keys)=>({title,keys,required:false});
 const visual=required('单图识别',visualKeys);
 const chat=required('文本问答',textKeys);
 const ranking=optional('检索重排',rankModels);
 const plans={
  single:['按任务选择模型。其他工具已安装的模型可以直接复用。',[
    optional('引脚、焊盘、机械尺寸和 PCB 方案比较',unifiedKeys),
    optional('PCB 彩印构图',['silk','cpu_silk']),optional('机器人指令',['robot'])]],
  symbol:['符号和封装共用读图模型。单图提取任选一款，处理多图或搜索器件位置需要 Qwen3-VL。',[visual]],
  talk:['基础问答安装一款即可。RKLLM 支持流式输出。',[chat]],
  lang:['选择一款文本模型用于分段翻译。',[required('文本翻译',textKeys),optional('扫描版 PDF 识别',visualKeys)]],
  extract:['读取 PDF 文字层无需模型。仅扫描件和图片需要读图模型。',[optional('扫描件和图片识别',visualKeys)]],
  sheet:['阅读、提取文字和检索无需模型。多模态模型可同时用于文字问答和读图。',[
    optional('文字问答与翻译',['qwen_text','cpu_onnx']),optional('看图、问答及翻译',visualKeys),ranking]],
  book:['关键词检索无需模型。问答和检索重排可分别启用。',[optional('知识库问答',textKeys),ranking]],
  device:['手动校对尺寸无需模型。AI 读图任选一款，多页、精细建模和追问需要 Qwen3-VL。',[
    optional('单图识别',visualKeys),optional('带尺寸文字的 PDF 快速规划',['qwen_text'])]],
  shell:['手动设计无需模型。快速参数规划可用 NPU，精细模式使用 Qwen3-VL。',[
    optional('精细外壳设计',['cpu_chat']),optional('参数规划',['qwen_text',...qwenVisionKeys])]],
  ink:['彩虹电路无需模型。FLUX.2 和 SD 1.5 可独立使用。普通生图和局部补绘按需安装，各自只用一个模型。',[
    optional('FLUX.2 文生图与构图 · CPU 生图，NPU 构图',['flux']),
    optional('SD 1.5 普通生图',['cpu_draw']),
    optional('SD 1.5 局部补绘',['cpu_paint']),
    optional('导入插画构图 · 已装 FLUX.2 完整版可跳过',['silk','cpu_silk']),
    optional('提示词扩写',['qwen_text'])]]
 };
 return plans[tool];
}
let depTool='';
$('#studioModels').onclick=()=>showDependencies(studioKey);
$('#inferenceDeps').onclick=()=>showDependencies('single');
$('#depClose').onclick=()=>{$('#deps').hidden=true;depTool='';$('#depRows').replaceChildren()};
function showDependencies(key){
 rkMinimize();
 depTool=key==='footprint'?'symbol':key;
 $('#deps').hidden=false;
 renderDependencies();
 $('#deps').scrollIntoView({block:'start'});
}
function renderDependencies(){
 if(!depTool)return;
 const [hint,groups]=dependencyPlan(depTool);
 const title=depTool==='single'?'单模型推理':suiteList.find(r=>r[0]===depTool)[1];
 $('#depTitle').textContent=title+' · 模型依赖';
 $('#depHint').textContent=hint+(demo?' 演示模式下无法下载。':'');
 const list=$('#depRows');list.replaceChildren();
 for(const {title,keys,required} of groups){
  const chips=keys.filter(supported);
  if(!chips.length&&!required)continue;
  const group=document.createElement('div');group.className='depGroup';
  const header=document.createElement('div');header.className='depGroupTitle';
  const type=document.createElement('span');
  type.className=required?'need':'extra';
  type.textContent=required?'必需':'可选';
  header.append(type,document.createTextNode(title+(chips.length>1?' · 任选一款':'')));
  if(chips.some(readyOnBoard)){
   const ok=document.createElement('span');ok.className='met';ok.textContent='已满足';header.append(ok);
  }
  group.append(header);
  if(!chips.length){
   const note=document.createElement('p');
   note.textContent='当前芯片或架构不支持。';
   group.append(note);
  }
  for(const key of chips){
   const m=models[key],meta=catalog[key],row=document.createElement('div');
   row.className='depRow';
   const label=document.createElement('b'),info=document.createElement('small'),btn=document.createElement('button');
   label.textContent=meta.repo;
   info.textContent=(m?.compatible?'复用已有权重 · ':'')+meta.device+' · '+metrics.chip.toUpperCase()+' · '+size(m?.size||meta.sample);
   btn.textContent=m?.ready?'已部署':needsHelper(key)?'需更新连接端':m.exists?'继续下载':'下载并部署';
   btn.dataset.download=key;
   btn.disabled=boardBusy()||demo||!canInstall(key);
   if(!btn.disabled)btn.className='primary';
   btn.onclick=()=>deployModel(key);
   row.append(label,info,btn);group.append(row);
  }
  list.append(group);
 }
 if(groups.some(g=>g.keys.some(k=>supported(k)&&needsHelper(k))))
  $('#depHint').textContent+=' 新增下载需更新'+(direct?'板端 tsp-eda':'电脑 SSH 助手')+'至 __BRIDGE_VERSION__。已安装的兼容模型可继续使用。';
 if(!list.children.length)list.textContent='当前设备没有适用的模型。';
}
