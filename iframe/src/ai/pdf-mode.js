// Render each original PDF page with PDF.js. Keep translations in memory per
// page, language and selected model so a page flip never shows another page's text.
let translatedDoc=null,pdfTurn=0,translatedPage=1,queueStop=false;
const translatedPages=new Map();
function closeTranslationPdf(){
 pdfTurn++;translatedDoc?.destroy();translatedDoc=null;translatedPages.clear();
 $('#langDoc').hidden=true;$('#langInputMode').hidden=false;$('#openPdf').textContent='打开 PDF';
 $('#pdfMode').value='both';$('#langCanvas').width=1;$('#pdfTranslation').replaceChildren();$('#langFileName').textContent='';
 $('#langStart').textContent='开始翻译';$('#fromSheet').hidden=false;$('#langFile').value='';
 $('#langAll').disabled=false;$('#langStop').hidden=true;
}
function pageView(){
 const mode=$('#pdfMode').value;
 $('#langDocView').dataset.mode=mode;
 $('#langPageOriginal').hidden=mode==='translated';$('#langPageResult').hidden=mode==='original';
 $('#langPageTitle').textContent='第 '+translatedPage+' 页 · '+$('#langTo').value;
}
function pdfControls(locked){
 for(const id of ['langStart','langAll','langModel','langTo','langNext','langPrev','langNumber','closePdf','openPdf','fromSheet'])$('#'+id).disabled=locked;
 $('#langStop').hidden=!locked||!translatedDoc;
 if(!locked&&translatedDoc){
  $('#langPrev').disabled=translatedPage===1;$('#langNext').disabled=translatedPage===translatedDoc.numPages;
 }
}
async function renderTranslationPage(index,epoch,op,meter){
 const doc=translatedDoc,canvas=document.createElement('canvas');
 if(!doc||!Number.isInteger(index)||index<1||index>doc.numPages)throw Error('请输入有效页码');
 const pg=await doc.getPage(index),view=pg.getViewport({scale:1});
 const viewport=pg.getViewport({scale:Math.min(2.5,1700/Math.max(view.width,view.height))});
 canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
 await op.draw(pg,canvas,viewport,meter);
 const raw=await pdfText(pg);
 meter.throwIfCancelled();
 if(epoch!==pdfTurn)return '';
 const target=$('#langCanvas');target.width=canvas.width;target.height=canvas.height;target.getContext('2d').drawImage(canvas,0,0);
 translatedPage=index;$('#langNumber').value=index;$('#langPageTotal').textContent='/ '+doc.numPages;
 $('#langPageOriginal').scrollTop=$('#langPageResult').scrollTop=0;
 pageView();return raw;
}
function translationKey(page){return [$('#langTo').value,autoText($('#langModel').value),page].join('/')}
function pdfOutput(text,final){
 const node=$('#pdfTranslation');
 if(final)renderMarkdown(node,text);else node.textContent=text;
}
async function translatePdf(index,all=false,force=false){
 if(!translatedDoc||langBusy)return;
 const epoch=++pdfTurn,doc=translatedDoc,note=$('#langStatus'),lang=$('#langTo').value;
 const key=autoText($('#langModel').value);
 const op=pdfOperation();
 const local=!key||demo||boardBusy();
 langBusy=true;queueStop=false;pdfControls(true);
 const meter=local?jobProgress.local('翻译','读取 PDF',op.cancel):jobProgress.sequence(key,'PDF 翻译',op.cancel);
 const pages=all?doc.numPages:1;
 try{
  for(let n=all?1:index;n<=(all?doc.numPages:index);n++){
   if(epoch!==pdfTurn)return;
   meter.throwIfCancelled();
   const complete=all?n-1:0;
   const at=all?n+' / '+pages+' 页':'第 '+n+' 页';
   meter.count('读取 '+at,complete,pages);
   note.textContent='正在读取第 '+n+' 页…';pdfOutput('正在读取页面…');
   let raw=await renderTranslationPage(n,epoch,op,meter);
   meter.throwIfCancelled();
   if(epoch!==pdfTurn)return;
   if(queueStop){note.textContent='已停止';return}
   const cache=translationKey(n),done=[];
   if(!force&&translatedPages.has(cache)){
    pdfOutput(translatedPages.get(cache),true);
    if(queueStop){note.textContent='已停止';return}
    continue;
   }
   if(!key||demo)throw Error('请连接泰山派并安装文本翻译模型');
   if(local)throw Error('请先等待或结束正在运行的板端任务。');
   if(!raw.trim()){
    meter.count('识别 '+at,complete,pages);
    note.textContent='扫描页 · 正在板端识别文字…';
    const vision=visionKey('extract');
    if(!vision)throw Error('扫描页需在模型依赖安装读图模型');
    const ocr=await imageJob(vision,[{type:'text',text:ocrPrompt},{type:'image_url',image_url:{url:visionUrl($('#langCanvas'),boardProfile().edge)}}],{limit:1536});
    meter.throwIfCancelled();
    raw=ocr.text||'';
    if(epoch!==pdfTurn)return;
    if(!raw.trim())throw Error('未识别到可翻译的文字');
   }
   if(raw.length>50000)throw Error('单页文本过长，请在文本提取中选择需要的段落');
   const chunks=langChunks(raw);
   for(const [i,part] of chunks.entries()){
    meter.throwIfCancelled();
    if(queueStop||epoch!==pdfTurn)break;
    meter.count(at+' · '+(i+1)+' / '+chunks.length+' 段',complete+i/chunks.length,pages);
    note.textContent='正在翻译为'+lang;
    const answer=await translationPart(key,part,lang,partial=>{
     if(epoch===pdfTurn&&!meter.cancelled)pdfOutput([...done,partial].join('\n\n'));
    });
    meter.throwIfCancelled();
    if(epoch!==pdfTurn)return;
    done.push(answer);pdfOutput(done.join('\n\n'));
   }
   if(epoch!==pdfTurn)return;
   if(done.length===chunks.length){
    const text=done.join('\n\n');translatedPages.set(cache,text);pdfOutput(text,true);
   }
   if(queueStop){note.textContent='已停止 · 已完成的页面保留在本次会话';return}
  }
  note.textContent=(all?'全文 '+doc.numPages+' 页':'第 '+translatedPage+' 页')+'已译为'+lang+' · 译文按阅读顺序排版，请对照原图核对数值。';
  meter.done();
 }catch(e){
  const reason=meter.cancelled?'任务已结束':e.message;
  meter.fail(e);
  if(epoch===pdfTurn){note.textContent='第 '+translatedPage+' 页 · '+reason;if($('#pdfTranslation').textContent.includes('正在读取页面'))pdfOutput(reason)}
 }finally{
  if(queueStop||epoch!==pdfTurn)meter.fail(Error('任务已结束'));
  if(epoch===pdfTurn){langBusy=false;pdfControls(false)}
 }
}
function translatedText(){
 if(!translatedDoc)return $('#langResult').value;
 const done=[];
 for(let n=1;n<=translatedDoc.numPages;n++){
  const v=translatedPages.get(translationKey(n));
  if(v)done.push('## 第 '+n+' 页\n\n'+v);
 }
 return done.join('\n\n');
}
$('#openPdf').onclick=()=>$('#langFile').click();
$('#langFile').onchange=async e=>{
 const file=e.target.files[0];if(!file||langBusy)return;e.target.value='';
 const saved=++pdfTurn;langBusy=true;pdfControls(true);
 const op=pdfOperation(),meter=jobProgress.local('翻译','打开 PDF',op.cancel);
 try{
  const doc=await op.open(file,meter);
  if(saved!==pdfTurn||meter.cancelled){doc.destroy();throw Error('任务已结束')}
  translatedDoc?.destroy();translatedPages.clear();translatedDoc=doc;translatedPage=1;
  $('#langNumber').max=doc.numPages;$('#langFileName').textContent=file.name;
  $('#langDoc').hidden=false;$('#langInputMode').hidden=true;$('#openPdf').textContent='更换 PDF';$('#fromSheet').hidden=true;
  $('#langStart').textContent='重译本页';$('#pdfMode').value='both';$('#langToggle').hidden=true;
  meter.done();
 }catch(e){meter.fail(e);if(saved===pdfTurn)$('#langStatus').textContent=meter.cancelled?'任务已结束':'PDF 打开失败 · '+e.message;return}
 finally{if(saved===pdfTurn){langBusy=false;pdfControls(false)}}
 await translatePdf(1);
};
$('#pdfMode').onchange=pageView;
$('#langAll').onclick=()=>translatePdf(1,true);
$('#langStop').onclick=()=>{queueStop=true;$('#langStatus').textContent='当前段完成后停止'};
$('#langPrev').onclick=()=>translatePdf(translatedPage-1);
$('#langNext').onclick=()=>translatePdf(translatedPage+1);
$('#langNumber').onchange=e=>{const n=Math.trunc(Number(e.target.value));if(n>0&&n<=translatedDoc?.numPages)translatePdf(n);else e.target.value=translatedPage};
$('#langModel').onchange=$('#langTo').onchange=()=>{if(translatedDoc)translatePdf(translatedPage)};
$('#closePdf').onclick=()=>{closeTranslationPdf();$('#langToggle').hidden=false;$('#langStatus').textContent=langDefault};
