// Only model output and local documents go through this renderer. Preserve raw content separately.
const markdownSource=new WeakMap();
const md=window.markdownit({html:false,linkify:false,breaks:true,typographer:false,maxNesting:18});
md.validateLink=url=>/^https?:\/\/[^\s/]/i.test(url);
// Allow only bare line breaks and simple electrical subscripts in regular
// text. Keep code spans, code blocks, raw source and all other HTML literal.
md.renderer.rules.text=(tokens,i)=>md.utils.escapeHtml(tokens[i].content)
 .replace(/&lt;br\s*\/?&gt;/gi,'<br>')
 .replace(/\$((?:\d+(?:\/\d+)?\s*)?[A-Za-z]{1,5})_\{([A-Za-z0-9]{1,12})\}\$/g,'$1<sub>$2</sub>');
md.renderer.rules.image=(tokens,i)=>md.utils.escapeHtml(tokens[i].content||'[图片]');
md.renderer.rules.link_open=(tokens,i,options,env,self)=>{
 tokens[i].attrSet('rel','noopener noreferrer nofollow');
 tokens[i].attrSet('target','_blank');
 return self.renderToken(tokens,i,options);
};
function renderMarkdown(el,value){
 const raw=String(value??'');
 markdownSource.set(el,raw);
 el.classList.add('md');
 el.innerHTML=md.render(raw).trimEnd();
 for(const block of el.querySelectorAll('pre')){
  const button=el.ownerDocument.createElement('button');
  button.type='button';button.className='mdCopy';button.textContent='复制代码';
  button.onclick=()=>copyReply(block.querySelector('code').textContent,button);
  block.prepend(button);
 }
}
function saveMd(name,raw){
 if(raw.trim())return exportLocalFile(new Blob([raw],{type:'text/markdown;charset=utf-8'}),name+'.md');
}
$('#talkExport').onclick=()=>saveMd('泰山派问答',talkTurns.map(([q,a])=>'## 你\n\n'+q+'\n\n## 泰山派\n\n'+a).join('\n\n---\n\n'));
$('#answerExport').onclick=()=>saveMd('本地问答',markdownSource.get($('#answer'))||'');
for(const prefix of ['lang','extract']){
 const result=$('#'+prefix+'Result'),preview=$('#'+prefix+'Preview'),toggle=$('#'+prefix+'Toggle');
 toggle.onclick=()=>{
  if(!result.value.trim()&&preview.hidden){$('#'+prefix+'Status').textContent='暂无可预览的结果';return}
  preview.hidden=!preview.hidden;result.hidden=!preview.hidden;
  toggle.textContent=preview.hidden?'预览 MD':'查看原文';
  if(!preview.hidden)renderMarkdown(preview,result.value);
 };
 $('#'+prefix+'Md').onclick=()=>{
  const value=prefix==='lang'?translatedText():result.value;
  if(!value.trim()){$('#'+prefix+'Status').textContent='暂无可保存的结果';return}
  saveMd(prefix==='lang'?'译文':'提取文本',value);
 };
}
function resetPreview(prefix){
 $('#'+prefix+'Toggle').textContent='预览 MD';
 $('#'+prefix+'Result').hidden=false;
 const box=$('#'+prefix+'Preview');box.hidden=true;box.replaceChildren();markdownSource.delete(box);
}
