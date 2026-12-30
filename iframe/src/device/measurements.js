// Only suggest dimensions for a drawing that identifies its units, lead family,
// pitch, count and all three body spans. Nothing is bound from a suggestion.
function drawingHints(text){
 const s=text.replace(/\s+/g,' ').replace(/[−–]/g,'-');
 if(!/package outline/i.test(s)||!/\b(?:[TM]?SSOP|SOIC|MSOP|SOP)\b/i.test(s)||!/\[\s*millimeters?\s*\]/i.test(s))return;
 const dim=/\[\s*(\d+\.\d+)\s*-\s*(\d+\.\d+)\s*\]/g;
 const mean=m=>Math.round((+m[1]+ +m[2])*500)/1000;
 const spans=[...s.matchAll(dim)].map(mean).filter(x=>x>1.6).sort((a,b)=>a-b);
 const height=Number(s.match(/([\d.]+)\s*mm\s*max height/i)?.[1]);
 const groups=[...s.matchAll(/(\d+)\s*[xX]\s*[\d.-]+\s*\[\s*([\d.]+)(?:\s*-\s*([\d.]+))?\s*\]/g)];
 const pin=groups.find(m=>+m[1]>=4&&+m[1]%2===0&&m[3]);
 const pitch=pin&&groups.find(m=>+m[1]===+pin[1]-2&&!m[3]);
 if(!pin||!pitch||spans.length!==3||!(height>0))return;
 const [width,length,span]=spans;
 // A second independent check keeps wide, long and ambiguous outlines manual.
 const n=+pin[1],e=+pitch[2],b=Math.round((+pin[2]+ +pin[3])*500)/1000;
 if(!((n/2-1)*e+b<length&&length-(n/2-1)*e<2*e&&span>width&&b<e))return;
 return {width,length,span,height,n,e,b};
}

function checkedGeometry(kind,v){
 const {width:x,length:y,height:z,gap:g=0}=v;
 if(!(x>0&&y>0&&z>g&&g>=0)||Object.values(v).some(n=>!Number.isFinite(n)||n>2000))throw Error('请确认本体尺寸和离板高度');
 const body={role:'body',kind:'box',at:[-x/2,-y/2,g],size:[x,y,z-g]};
 const sketch={name:'Component',size:[x,y,z],parts:[body],pins:0,mounting:'other'};
 if(kind==='body')return sketch;
 sketch.mounting='surface';
 const {n,e,b,span,thick:t,cols,rows,px,py,depth}=v;
 if(kind==='array'){
  if(![cols,rows].every(n=>Number.isInteger(n)&&n>0)||cols*rows>512||!(b>0&&depth>0&&g>0&&px>=b&&py>=depth&&x>=(cols-1)*px+b&&y>=(rows-1)*py+depth))throw Error('请检查触点长宽、行列间距及离板高度，阵列需位于本体下方');
  const repeats=[{count:cols,step:[px,0,0]},{count:rows,step:[0,py,0]}].filter(r=>r.count>1);
  sketch.pins=cols*rows;
  sketch.parts.push({role:'terminal',kind:'box',at:[-(px*(cols-1)+b)/2,-(py*(rows-1)+depth)/2,0],size:[b,depth,g],repeats});
  return sketch;
 }
 if(kind!=='wing'||!Number.isInteger(n)||n<4||n>512||n%2||!(e>b&&b>0&&span>x+2*t&&t>0&&t<(z-g)/2&&(n/2-1)*e+b<=y))throw Error('请核对偶数脚数、脚距、脚宽、厚度和总跨距');
 sketch.size[0]=span;sketch.pins=n;
 const r=x/2,run=(span-x)/2,m=(z+g)/2,mark=Math.min(x,y,z-g)/10;
 body.cuts=[{kind:'cylinder',at:[-x*.34,y*.37,z-mark*.5],size:[mark,mark]}];
 for(const sign of [-1,1]){
  const profile=[[0,m+t/2],[.28,m+t/2],[.58,t],[1,t],[1,0],[.48,0],[.18,m-t/2],[0,m-t/2]].map(([u,v])=>[sign*(r+u*run),v]);
  sketch.parts.push({role:'terminal',kind:'prism',plane:'XZ',profile,size:[b],at:[0,((n/2-1)*e+b)/2,0],repeats:n===2?[]:[{count:n/2,step:[0,-e,0]}]});
 }
 return sketch;
}
