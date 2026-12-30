// The original panels keep boxes in display pixels. Convert only after the image has loaded.
function rkToast(text,type){
 if(window.eda?.sys_ToastMessage)return window.eda.sys_ToastMessage.showMessage(text,type);
 parent.studioMsg(String(text));
}
function rkCropInfo(){
 const image=imageDisplay.querySelector('#current-image, img');
 if(!image||!selectionOverlay)return null;
 const box=image.getBoundingClientRect(),layer=selectionOverlay.getBoundingClientRect();
 if(!box.width||!box.height)return null;
 return {left:box.left-layer.left,top:box.top-layer.top,width:box.width,height:box.height};
}
async function rkCropped(item){
 const sel=item.selections;
 const box=item.index===currentImageIndex?rkCropInfo():sel.find(v=>v.imageBox)?.imageBox;
 if(!box||!sel.length)return item.image.src;
 const bounds=sel.map(r=>[parseFloat(r.left),parseFloat(r.top),parseFloat(r.width),parseFloat(r.height)]);
 const pos=(v,start,range)=>Math.min(1,Math.max(0,(v-start)/range));
 const left=pos(Math.min(...bounds.map(b=>b[0])),box.left,box.width);
 const right=pos(Math.max(...bounds.map(b=>b[0]+b[2])),box.left,box.width);
 const top=pos(Math.min(...bounds.map(b=>b[1])),box.top,box.height);
 const bottom=pos(Math.max(...bounds.map(b=>b[1]+b[3])),box.top,box.height);
 if(!(right>left&&bottom>top))throw Error('框选区域无效，请重新框选');
 if(right-left>.995&&bottom-top>.995)return item.image.src;
 const img=new Image();img.src=item.image.src;await img.decode();
 const w=img.naturalWidth,h=img.naturalHeight,c=document.createElement('canvas');
 c.width=Math.ceil(w*(right-left));c.height=Math.ceil(h*(bottom-top));
 c.getContext('2d').drawImage(img,w*left,h*top,c.width,c.height,0,0,c.width,c.height);
 return c.toDataURL('image/png');
}
document.getElementById('rkWhole').onclick=()=>{
 const box=rkCropInfo();if(!box)return rkToast('请先选择 PDF 或图片',2);
 if(manualSelectionMode)toggleManualSelection();
 selectionOverlay.replaceChildren();
 const el=document.createElement('div');el.className='selection-box';
 Object.assign(el.style,{position:'absolute',display:'block',zIndex:12,border:'2px solid #058773',backgroundColor:'#0587730a',pointerEvents:'none'});
 for(const [k,v] of Object.entries(box))el.style[k]=v+'px';
 selectionOverlay.append(el);saveCurrentImageSelection();updateButtons();
 rkToast('已框选整页，点击提取参数',1);
};

function rkText(value){
 return String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
