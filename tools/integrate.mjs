// Adapt the six pinned EasyEDA panels. No model provider or browser inference worker is bundled.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
const root=path.resolve('.research'), dest=path.resolve(process.argv[2] || 'iframe/modules');
const require=createRequire(path.join(root,'package.json')), {build}=require('esbuild');
const read=p=>fs.readFileSync(path.resolve(root,p),'utf8');
const write=(p,data)=>{const f=path.join(dest,p);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,data)};
const copy=(p,out)=>write(out,fs.readFileSync(path.join(root,p)));
const lib='ai-library-builder', device='device-model-generator', shell='pcb-enclosure-generator', silk='color-silkscreen-generator';
const origins=[lib,device,shell,silk,'knowledge-base','datasheet-helper'];
const notes=origins.map(n=>{
 const rev=execFileSync('git',['rev-parse','HEAD'],{cwd:path.join(root,n),encoding:'utf8'}).trim();
 for(const name of ['LICENSE','NOTICE'])if(fs.existsSync(path.join(root,n,name)))copy(n+'/'+name,'notices/'+n+'-'+name);
 return 'https://github.com/easyeda/eext-'+n+' @ '+rev;
});
write('notices/UPSTREAM.txt','EasyEDA / JLCEDA · Apache-2.0 per extension.json\n'+notes.join('\n')+'\nModified for TaiShan AI: RK transport, offline assets, document search, translation, inference and UI. The shell package.json also says UNLICENSED; review upstream before redistribution.\n');
for(const dep of ['three','pdfjs-dist','replicad','replicad-opencascadejs','flatbush','opentype.js','jszip','pako','esbuild','markdown-it','entities','linkify-it','mdurl','punycode.js','uc.micro']){
 const dir='node_modules/'+dep;
 for(const f of fs.readdirSync(path.join(root,dir)).filter(f=>/^licen[sc]e/i.test(f)))copy(dir+'/'+f,'notices/'+dep+'-'+f);
}
for(const f of ['license.occt-import-js.txt','license.occt.txt'])copy('node_modules/occt-import-js/dist/'+f,'notices/'+f);
const opts={bundle:true,format:'iife',platform:'browser',target:'chrome120',minify:true,write:false,legalComments:'inline',external:['node:*','fs','path','crypto'],define:{'import.meta.url':'globalThis.location.href'},loader:{'.py':'text'}};
const bundle=async(file,change=x=>x,more={})=>{
 const p=path.resolve(root,file);
 const result=await build({...opts,stdin:{contents:change(read(file)),sourcefile:p,resolveDir:path.dirname(p),loader:file.endsWith('.ts')?'ts':'js'},...more});
 return result.outputFiles[0].text;
};
const esc=js=>js.replace(/<\/script/gi,'<\\/script');
const panelTheme=fs.readFileSync('iframe/src/shared/panels.css','utf8');
function panel(name,html,style=''){
 if(name==='device'||name==='shell'){
  html+='<style>'+fs.readFileSync('iframe/src/shared/cadchat.css','utf8')+fs.readFileSync('iframe/src/ai/markdown.css','utf8')+'</style>';
  if(name==='device')html+=sc("document.getElementById('chat-input').addEventListener('keydown',e=>{if(e.ctrlKey&&e.key==='Enter'&&!e.isComposing){e.preventDefault();document.getElementById('chat-form').requestSubmit()}})");
 }
 const start='<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="connect-src blob: data:; img-src blob: data:; script-src \'unsafe-inline\' \'unsafe-eval\' blob:; worker-src blob:; object-src \'none\'; form-action \'none\'"><style>'+style+'</style><script>if(parent.eda)window.eda=parent.eda;Object.assign(window,parent.rkEnums);window.fetch=async(url,init)=>{if(!init?.body||!String(url).endsWith("/chat/completions"))throw Error("仅支持板端模型");return parent.rkCompletion(JSON.parse(init.body),init.signal)}</script>';
 if(!/<head>/i.test(html))html=html.replace(/<html[^>]*>/i,tag=>tag+'<head>');
 html=html.replace(/<html(?=[\s>])/i,tag=>tag+' data-tsp-panel="'+name+'"');
 write(name+'.html',html.replace(/<head>/i,tag=>tag+start)+'<style>'+panelTheme+'</style>');
}
const sc=s=>'<script>'+esc(s)+'</script>';
const jszip=read('node_modules/jszip/dist/jszip.min.js');
const pdf=read(lib+'/iframe/assets/pdf.min.js'), worker=read(lib+'/iframe/assets/pdf.worker.min.js');
write('docs/pdf.js',pdf+'\n'+worker);
write('docs/search.js',await bundle('datasheet-helper/iframe/src/document.ts',s=>s.replace('.slice(0, 6);','.slice(0, 20);'),{globalName:'docTools'}));
write('docs/jszip.js',jszip);
write('docs/md.js',read('node_modules/markdown-it/dist/browser/markdown-it.umd.min.js'));
const docs=[];
function walk(d){for(const item of fs.readdirSync(path.join(root,d),{withFileTypes:true})){
 const f=d+'/'+item.name;
 if(item.isDirectory())walk(f);else if(f.endsWith('.md'))docs.push([f.split('/docs/')[1],read(f)]);
}}
walk('knowledge-base/iframe/docs');write('docs/manual.json',JSON.stringify(docs));
for(const name of ['symbol','footprint']){
 let html=read(lib+'/iframe/'+name+'.html')
 .replace(/<script src="\/iframe\/assets\/.*?<\/script>/g,'')
 .replace('<script>',()=>sc(jszip)+sc(pdf)+sc(worker)+'<script>')
 .replace(/if \(edaObj && edaObj\.sys_I18n\).*?;\s*return tag;/,()=> 'const dict='+read(lib+'/locales/zh-Hans.json')+';return (dict[tag]||tag).replace(/\\$\\{(\\d+)\\}/g,(_,n)=>args[n-1]??"");')
 .replace(/async function callAPI\(data\) \{[\s\S]*?\n\t\t\t\}/,'async function callAPI(data){return parent.rkCompletion(data)}')
 .replace(/await eda\.sys_ClientUrl\.request\(customApiUrl,.*?;/,'await parent.rkCompletion(requestData);')
 .replace(/eda\.sys_IFrame\.hideIFrame\([^)]*\)/g,'parent.rkMinimize()')
 .replace(/function loadSettings\(\) \{[\s\S]*?\n\t\t\t\}/, 'function loadSettings(){apiKey=apiKeyInput.value="local";selectedProvider=providerSelect.value="custom";customModel=customModelInput.value=selectedModel="Qwen3-VL";apiUrl=apiUrlInput.value="http://127.0.0.1/v1/chat/completions";updateModelOptions()}')
 .replace("从芯片封装手册的符号图中提取以下信息:{['type'],['pinNumber','pinName',]}，图像 type 包括:SOP、QFN、BGA。严格输出JSON",'识别全部引脚。仅输出 JSON 对象，type 为封装名，pins 为数组，每个元素含字符串 pinNumber 和 pinName。按引脚编号升序，保留原名，勿猜测。')
 .replace("type: 'pdf-page',","type:'pdf-page',rkPageText:(await page.getTextContent()).items.map(i=>i.str).join(' '),")
 .replace("'SOT223': [","'SOT223': [{name:'宽引脚宽度',key:'pin_width1',unit:'mm'},")
 .replaceAll('pdfjsLib.getDocument(arrayBuffer)','pdfjsLib.getDocument({data:arrayBuffer,isEvalSupported:false})')
 .replace('<button id="manual-select"', '<button id="rkWhole" title="整页参与板端提取">框选整页</button><button id="manual-select"')
 .replaceAll('eda.sys_ToastMessage.showMessage(', 'rkToast(')
 .replaceAll('left: box.style.left,','imageBox:rkCropInfo(),left: box.style.left,')
 .replaceAll('url: imageData.image.src', 'url: await rkCropped(imageData)')
 .replace("const packageParams = {","const packageParams = {SOP:[{key:'pin_count',name:'引脚数量',unit:'个'},{key:'lead_span',name:'两排焊盘中心距',unit:'mm'},{key:'pin_length',name:'焊盘长度',unit:'mm'},{key:'pin_width',name:'焊盘宽度',unit:'mm'},{key:'pin_pitch',name:'同排间距',unit:'mm'}],")
 .replace('let extractionCount = 2;', 'let extractionCount = parent.boardProfile().full ? 2 : 1;')
 .replace("t('Successfully extracted package parameters from "+"$"+"{1} images (package type selected)', imagesWithSelections.length)","'已提取封装参数，请对照图纸复核'")

 .replace(/\$\{(pin\.pinNumber|pin\.pinName|param\.name|param\.unit|param\.value \|\| '')\}/g,(_,v)=>'$'+'{rkText('+v+')}')
 .replaceAll('BGA、DIP、QFN、QFP、SOD、SOT23、SOT223','BGA、DIP、QFN、QFP、SOP、SOD、SOT23、SOT223')
 .replace(/console\.log\(/g,'void(');
 if(html.includes('sys_ClientUrl.request'))throw Error(name);
 html+=sc(fs.readFileSync('iframe/src/library/library.js','utf8'))+sc(fs.readFileSync('iframe/src/library/library-write.js','utf8'));
 panel(name,html,'.controls-section .control-row.single-row,.controls-section .control-buttons{height:auto!important;flex-wrap:wrap!important;gap:5px!important}.controls-section .control-buttons button{white-space:nowrap;padding:5px 8px!important;min-height:27px}#rkEntry{margin:auto;padding:24px;border:1px solid #d2e1df;border-radius:14px;max-width:470px;width:86%;box-shadow:0 12px 46px #14354b25;color:#153646}#rkEntry::backdrop{background:#19354460}#rkEntry p{font-size:14px;line-height:1.7;margin:14px 0;max-height:128px;overflow:auto;overflow-wrap:anywhere}#rkEntry input{width:100%;padding:8px;border-radius:6px;border:1px solid #9fbcba;margin-top:6px}#rkEntry button{padding:8px 15px;border:1px solid #c6d7d7;border-radius:6px;color:#17695a;background:#f3f9f9}#rkEntry #rkWrite{background:#047c70;color:white}#rkEntry #rkWrite:disabled{opacity:.42}#rkEntry .rkActions{display:flex;gap:10px;margin-top:14px;justify-content:flex-end}#open-settings,#open-settings-control,#settings-modal{display:none!important}');
}
const cadProgress=fs.readFileSync('iframe/src/shared/cad-progress.js','utf8');
function cadSource(text,replacements){
 let src=text.replace(/\r\n?/g,'\n');
 for(const [before,after] of replacements){
  if(!src.includes(before))throw Error('CAD 进度适配缺少入口 '+before);
  src=src.replace(before,after);
 }
 return cadProgress+'\n'+src;
}
const studio=await bundle(shell+'/iframe/src/studio.js',s=>cadSource(s,[
 ["async function job(op, data, signal, onProgress)", "async function shellWorkerJob(op, data, signal, onProgress)"],
 ["\n\t\tawait fn();\n\t} catch (e) {","\n\t\tawait runShellTask(message, fn);\n\t} catch (e) {"],
 ])
 .replace("const p = document.createElement('p');\n\tp.className = role;", "const p = document.createElement('div');\n\tp.className = role;")
 .replace("el('transcript').append(p);","if(role==='assistant')parent.renderMarkdown(p,content);el('transcript').append(p);")
 .replace(/async function asset\(name\)[\s\S]*?\n}/,"async function asset(name){return parent.rkAsset('shell/'+name)}")
 .replace("async function freeDesign(request, chat = false) {","async function freeDesign(request,chat=false,forceFree=false){if(!forceFree&&!parent.boardProfile().full)return parameterDesign(request,chat);")
 .replace("尽量保留已有的其余几何。',","尽量保留已有的其余几何。',false,true,")
 .replace(/if \(ed\) await ed\.sys_FileSystem\.saveFile\(blob, name\);[\s\S]*?20000\);\s*}/, "await parent.exportLocalFile(blob,name);")
 .replace("step: facts,", "step: compactStep(facts,state),")
 .replace("previousProgram = old.program;", "previousProgram = old.program;if(old.cfg){state.cfg=old.cfg;setSource(old.free)}")
 .replace("const images = view.images(labeled, state.profile.holes.slice(0, 24));","const images = view.images(labeled, state.profile.holes.slice(0, 24));if(parent.boardProfile().fast)images.splice(2);")
 .replace("const history = dialogue.slice();","const history = dialogue.slice(parent.boardProfile().full ? -8 : -4);")
 .replace('void restore();',"el('base').value='http://127.0.0.1/v1';el('model').value='Qwen3-VL';el('protocol').value='chat';")
 .replace(/const getCfg = \(\) => \(\{[\s\S]*?\}\);/,"const getCfg=()=>({base:'http://127.0.0.1/v1',protocol:'chat',model:'Qwen3-VL',key:'',maxOutput:'4096'});")+'\n'+fs.readFileSync('iframe/src/enclosure/enclosure.js','utf8'));
// EDA STEP includes zero-thickness solder-mask sheets spanning both board faces.
// Keep all real solids and reject only named, flush coatings on the PCB.
const shellReader={name:'pcb-coatings',setup(ctx){
 ctx.onLoad({filter:/[\\/]pcb-enclosure-generator[\\/]iframe[\\/]src[\\/]assembly\.js$/},({path:file})=>{
  const src=fs.readFileSync(file,'utf8'),anchor='return { parts, bounds: combineBounds(parts.map((p) => p.bounds)), boardId: board.id };';
  if(!src.includes(anchor))throw Error('STEP assembly hook missing');
  return {contents:src.replace(anchor, String.raw`
    const solids=parts.filter(p=>{
     if(p===board||!/(?:solder[\s_-]*mask|阻焊)/i.test(p.name)||span(p.bounds)[2]>.05)return true;
     return !board.bounds.some(face=>p.bounds.every(pt=>Math.abs(pt[2]-face[2])<.08));
    });
    return {parts:solids,bounds:combineBounds(solids.map(p=>p.bounds)),boardId:board.id};
   `),loader:'js'};
 });
}};
write('shell/engine.js',await bundle(shell+'/iframe/src/worker.js',s=>s,{plugins:[shellReader]}));
copy('node_modules/occt-import-js/dist/occt-import-js.wasm','shell/reader.wasm');
copy('node_modules/replicad-opencascadejs/dist/replicad_single.wasm','shell/builder.wasm');
panel('shell',read(shell+'/iframe/index.html').replace('AI 自由设计外壳','AI 设计外壳').replace('将 STEP 装配尺寸和三面视图发送至配置的模型','自动和快速模式规划尺寸，精细模式自由设计').replace('AI 设计会将装配尺寸与三面视图发送至所选模型。','自动 / 快速调整壁厚、留隙与上下余量。开孔和固定点沿用当前选择。自由设计请用精细模式。').replace(/<link\s+rel="stylesheet"\s+href="studio\.css"\s*\/?>/,()=>'<style>'+read(shell+'/iframe/studio.css')+'</style>').replace(/<script\s+type="module"\s+src="\.\/src\/studio\.js"\s*><\/script>/,()=>sc(studio)),'#configBtn,#config{display:none!important}');
const component=await bundle(device+'/src/panel/index.js',s=>cadSource(s,[
 ["async function generateModel(plan, signal = lifetime.signal)", "async function buildDeviceModel(plan, signal = lifetime.signal, meter)"],
 ["tell(t(data.progress));","tell(t(data.progress));meter?.update({stage:t(data.progress)});"],
 ["await openPdf(file, await loadWorker('/assets/pdf.worker.min.mjs', 'module'))", "await rkCadTask('打开 PDF',async()=>openPdf(file,await loadWorker('/assets/pdf.worker.min.mjs', 'module')))"],
 ["await readPcbTargets(host)", "await rkCadTask('读取 PCB 器件',()=>readPcbTargets(host))"],
 ["await createLibraryModel(host, file)", "await rkCadTask('导入 3D 模型库',()=>createLibraryModel(host,file))"],
 ["await bindPcbModel(host, document, target, model, transform)", "await rkCadTask('写入并核对 PCB 模型',()=>bindPcbModel(host,document,target,model,transform))"],
 ["save.addEventListener('click', () => {", "save.addEventListener('click', async () => {"],
 ])
 .replace(/import \{ bindPcbModel,.*?from '\.\/pcb-binding\.js';/,()=>fs.readFileSync('iframe/src/device/pcb-binding.js','utf8').replace("import { t } from './i18n.js';","").replaceAll('export ',''))
 .replace("    if (document?.documentType !== 3) return;", "    if (document?.documentType !== 3){pcbBinding.hidden=false;pcbStatus.textContent='请切换到 PCB 并刷新器件列表';return;}")
 .replace("pcbBind.addEventListener('click', () => {","pcbBind.addEventListener('click', async () => {")
 .replace("const { document } = pcbTargets;","const { document } = pcbTargets;if(!await parent.ask(target.model?.uuid?'替换 3D 模型':'绑定 3D 模型','将当前 STEP 导入 3D 库并关联到 PCB 器件 '+target.designator+'。请检查方向和尺寸后保存 PCB。','确认写入'))return;")
 .replace("已将 3D 模型绑定到 "+"$"+"{1}。","已回读 "+"$"+"{1} 的新模型。请检查 3D 预览后保存 PCB。")
 .replace("loadWorker('/assets/pdf.worker.min.mjs', 'module')","loadWorker('/assets/pdf.worker.min.mjs', 'classic')")
 .replace("    return new Worker(url, { type });","    const w=new Worker(url,{type});w.addEventListener('error',()=>tell('本地组件加载失败，请重新打开面板并检查扩展版本'));return w;")
 .replaceAll('个人 3D 库','3D 模型库').replaceAll('个人库','3D 模型库')
 .replace(/analyze\.addEventListener\('click',[\s\S]*?\n\)\)\);/,"analyze.addEventListener('click',()=>void run('正在读取机械尺寸…',quickOrGeneral));")
 .replace("tell(t('PDF 已打开。配置模型服务后可开始识别。'));","tell('已打开 PDF。自动模式按图纸内容选择模型，精细模式可逐视图复核。');")
 .replace(/const link = document.createElement\('a'\);\s*const url = URL.createObjectURL\(exported\);[\s\S]*?5000\);/,"await rkCadTask('导出 STEP',()=>parent.exportLocalFile(exported,exported.name));")
 .replace("if (!location) {", "if(!location&&!pending&&!review&&pdfDocument.pdf.numPages===1&&!parent.boardProfile().full)location={page:1,pages:[1],partNumber:'',packageName:''};if (!location) {")
 .replace('audit = await auditDrawingCallouts(', 'if(!parent.boardProfile().fast||review||visualReview.checked) audit = await auditDrawingCallouts(')
 .replace('history: modelingHistory, current: working, custom, drawingImage, comparison', "history: modelingHistory, current: working, custom, drawingImage:parent.boardProfile().fast && !visualReview.checked ? undefined : drawingImage, comparison")
 .replaceAll('continuous || !generatedFirst', 'continuous || (!generatedFirst && !parent.boardProfile().fast)')
 .replace("const lastAttempt = 2;", "const lastAttempt = parent.boardProfile().fast ? 1 : 2;")
 .replace("const entry = document.createElement('p');","const entry = document.createElement('div');")
 .replace("chatLog.append(entry);","if(role==='assistant')parent.renderMarkdown(entry,message);chatLog.append(entry);")
 .replace(/async function asset\(path\)[\s\S]*?\n}/,"async function asset(path){return parent.rkAsset('device'+path)}")
 .replace('...restoreOpenAiSettings(saved)',"apiBase:'http://127.0.0.1/v1',customModel:'Qwen3-VL',customKey:''")+"\n"+fs.readFileSync('iframe/src/device/fastcad.js','utf8')+'\n'+fs.readFileSync('iframe/src/device/measurements.js','utf8')+'\n'+fs.readFileSync('iframe/src/device/cadreview.js','utf8'));
if(!component.includes('parent.boardProfile()'))throw Error('未应用器件推理策略');
panel('device',read(device+'/iframe/index.html').replace('<button id="analyze"',()=>fs.readFileSync('iframe/src/device/cadreview.html','utf8')+'<button id="analyze"').replace('/* PANEL_CODE */',()=>esc(component)),'#api-settings,label[hidden]{display:none!important}#shapeForm{margin:auto}#shapeForm textarea{min-height:240px;max-height:50vh}#shapeForm::backdrop{background:#15283977}');
write('device/assets/model-worker.js',await bundle(device+'/src/worker/index.js',s=>s
 .replace('const plan = preparePlan(data.plan);','const plan=data.plan===null?null:preparePlan(data.plan);')
 .replace("progress('正在用 build123d", "if(plan===null){self.postMessage({warm:true});return}progress('正在用 build123d")));
write('device/assets/pdf.worker.min.mjs',await bundle('node_modules/pdfjs-dist/build/pdf.worker.min.mjs'));
for(const [i,url] of JSON.parse(read(device+'/config/cad-runtime-urls.json')).entries())copy(device+'/dist/assets/cad-runtime/'+i,'device/assets/cad-runtime/'+i);
for(const f of fs.readdirSync(path.join(root,device,'dist/third-party')))copy(device+'/dist/third-party/'+f,'notices/'+f);
// The pinned checkout predates the top-layer fix. Apply only the two sources
// consumed here, also when the panel cache is rebuilt from a clean checkout.
const silkPatch=path.resolve('tools/patches/color-silkscreen-top.patch');
const applySilkPatch=(...flags)=>execFileSync('git',['apply',...flags,'--include=iframe/app.mjs','--include=iframe/index.html',silkPatch],
 {cwd:path.join(root,silk),stdio:'pipe'});
try{applySilkPatch('--check','--reverse')}
catch{applySilkPatch('--check');applySilkPatch()}
const ink=await bundle(silk+'/iframe/app.mjs',s=>{
 s=s.replace(/\r\n?/g,'\n');
 s=s.replace(/async function ensureLocalModel\(config\).*?\n/,"async function ensureLocalModel(config){config.resolvedManifest=await selectedModel(config)}\n")
 .replace(/async function selectedModel\(config\)[\s\S]*?\n}/,"async function selectedModel(config){return parent.rkSilk(config.localModelPreset)}")
 .replace(/async function refreshModelStatus\(\).*?\n/,"async function refreshModelStatus(){$('modelStatus').textContent='需要安装模型时请打开右上角的模型依赖';}\n")
 .replace(/async function generate\(\).*?\n/,'')
 .replace(/function cancelGeneration\(\).*?\n/,'')
 .replace('async function readEasyEdaScene() {','async function readEasyEdaScene(report) {')
 .replace('for (const comp of components) {','let checked=0;for (const comp of components) {report?.(checked++,components.length);')
 .replace('state.scene=useDemo?demoScene():await readEasyEdaScene();',"state.scene=useDemo?demoScene():await readInkBoard();state.demo=useDemo;$('applyBtn').disabled=$('reprocessBtn').disabled=true;")
 .replace('catch(e){status(`读取失败：',"catch(e){if(e.name==='AbortError'){status('已停止读取 PCB');return;}status(`读取失败：")
 .replace('catch(e){status(`彩虹电路生成失败：','catch(e){throw Error(`彩虹电路生成失败：')
 .replace('catch(e){status(`写回失败：','catch(e){throw Error(`写回失败：')
 .replace("$('applyBtn').onclick=applyToPcb;","$('applyBtn').onclick=applyTopArtwork;")
 .replace("bindPan();bindSettings();","bindPan();bindSettings();$('artworkStyle').addEventListener('change',syncFlux);window.chooseInkMode();")
 .replace("else if(state.raster){$('pathList')","else if(state.raster?.flux){$('pathList').replaceChildren();$('pathEditor').hidden=true;$('diagnostics').textContent='FLUX.2 · '+state.raster.backend+'\\n顶层器件避让 '+state.scene.keepouts.length+' 处'+(state.raster.steps?' · 4 步 · seed '+state.raster.seed:'')}else if(state.raster){$('pathList')")
 .replace("function reprocessRaster(){if(!state.raster)","function reprocessRaster(){if(!state.raster||state.raster.flux)")
 .replace('function polygonSourceOutline(source) {',`function polygonSourceOutline(source) {
   if(Array.isArray(source)&&Number.isFinite(source[0])&&source.includes('L')&&source.every(x=>Number.isFinite(x)||x==='L')){
    const a=source.filter(v=>v!=='L');
    if(a.length>=8&&a.length%2===0&&a[0]===a.at(-2)&&a[1]===a.at(-1)){
     const pts=[];for(let i=0;i<a.length-2;i+=2)pts.push({x:a[i],y:a[i+1]});
     return {segments:closedPointSegments(pts),bounds:pointsBounds(pts)};
    }
   }`)
 .replace('器件框 ${state.scene.components.length}', '顶层器件 ${state.scene.components.length}')
 .replace('有效禁区 ${state.scene.keepouts.length}（仅 SVG 可见区域）','顶层避让区 ${state.scene.keepouts.length}')
 .replace('已按 SVG BBOX 绕行','已避让顶层器件')
 .replace('localSteps: 10,','localSteps: parent.boardProfile().steps,')
 .replace('const c={...DEFAULT_CONFIG,...saved}',"const c={...DEFAULT_CONFIG,...saved,engine:'local',localModelSource:'remote',apiKey:'',localModelPreset:saved.localModelPreset==='standard'?'standard':'inpainting'}")
 .replaceAll('可切换云端模型，','').replaceAll('PCB 数据不会离开设备','由泰山派推理');
 if(s.includes('defaultModelStatus')||!s.includes('parent.rkSilk(')||s.includes('generateLocalArtwork():currentConfig()'))throw Error('彩色丝印板端适配失败，请检查上游源码');
 if(!['comp.getState_Layer()===topLayer','components:topBoxes,keepouts:topBoxes','state.demo=useDemo','onclick=applyTopArtwork'].every(token=>s.includes(token)))throw Error('顶层丝印适配失败，请检查图层筛选和刷新逻辑');
 if(s.includes('function cancelGeneration(')||!s.includes('report?.(checked++')||!s.includes('await readInkBoard()')||!s.includes('throw Error(`彩虹电路生成失败')||!s.includes('throw Error(`写回失败'))throw Error('丝印任务栏适配失败，请检查上游入口');
 return "import {processRgba} from './src/local-core.ts';\n"+fs.readFileSync('iframe/src/silkscreen/flux.js','utf8')+'\n'+fs.readFileSync('iframe/src/silkscreen/raster.js','utf8')+'\n'+s;
});
const inkHtml=read(silk+'/iframe/index.html')
 .replace('<option value="rainbow-circuit">','<option value="flux">FLUX.2 文生图</option><option value="flux-art">FLUX.2 插画构图</option><option value="rainbow-circuit">')
 .replace('<section id="circuitSettings"',()=>fs.readFileSync('iframe/src/silkscreen/flux.html','utf8')+'<section id="circuitSettings"')
 .replace('<body>' ,'<body data-silkscreen-layer="top">')
 .replace(/<link rel="stylesheet" href="\/iframe\/styles.css"\s*\/>/,()=>'<style>'+read(silk+'/iframe/styles.css')+'</style>')
 .replace('<script src="/iframe/local-ui.js"></script>','')
 .replace('<script src="/iframe/index.js"></script>',()=>sc(ink))
 .replace('SD 2 Inpainting（BBOX 留白）','SD 1.5 Inpainting（顶层器件留白）')
 .replace('<option value="custom">自定义链接</option>','')
 .replace('按 SVG 器件 BBOX 绕行','仅绕开顶层器件')
 .replace('本地模式不会上传 PCB 数据；只有明确切到云端后才会发起 API 请求。','生成前会核对顶层器件。底层器件所在区域可正常绘制图案。')
 .replace('顶层器件 BBOX 内留白','顶层器件范围内留白')
 .replace('顶层器件 BBOX</label>','顶层器件边框</label>')
 .replace(' 禁绘区</label>',' 顶层避让区</label>');
panel('ink',inkHtml,'.flux-mode :is(#localSettings,#rasterProcessingSettings,#themePromptLabel){display:none!important}#sceneStats{white-space:pre-line}#engineSelector,#cloudSettings,#modelProgress,#downloadModelBtn,#importedModelSettings,label:has(#localModelSource),label:has(#mirrorPreset),label:has(#localBackend){display:none!important}');
console.log(notes,docs.length);

