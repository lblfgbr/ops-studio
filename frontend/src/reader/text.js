import {el} from './index.js';
import purify from 'dompurify';

function decoded(bytes){
 const a=new Uint8Array(bytes);
 if(a[0]===255&&a[1]===254)return 'utf-16le';
 if(a[0]===254&&a[1]===255)return 'utf-16be';
 try{new TextDecoder('utf-8',{fatal:true}).decode(a);return 'utf-8';}catch{return 'gb18030';}
}
async function markdown(area,ctx,text){
 const [{marked},{default:hl},{default:theme}]=await Promise.all([import('marked'),import('highlight.js/lib/common'),import('highlight.js/styles/github.css?raw')]);
 const fragment=purify.sanitize(marked.parse(text),{RETURN_DOM_FRAGMENT:true,USE_PROFILES:{html:true},FORBID_TAGS:['style','form','input','button','video','audio','source','iframe'],ALLOWED_ATTR:['src','alt','class','colspan','rowspan','title']});
 for(const img of fragment.querySelectorAll('img')){
  if(!/^data:image\/(png|gif|jpeg|webp);base64,/i.test(img.src))img.replaceWith(img.alt||'外部图片已阻止');
 }
 area.replaceChildren(fragment);el(ctx.pages,'style','',theme);
 for(const h of area.querySelectorAll('h1,h2,h3,h4')){
  ctx.button(h.textContent,()=>{ctx.stage.scrollTop+=(h.getBoundingClientRect().top-ctx.stage.getBoundingClientRect().top)-12;},ctx.nav);
 }
 for(const code of area.querySelectorAll('pre code')){
  const source=code.textContent;
  if(code.classList.contains('language-mermaid')&&!/%%\{|^\s*---|<|https?:/i.test(source)){
   try{
    const {default:mermaid}=await import('mermaid');
    mermaid.initialize({startOnLoad:false,securityLevel:'strict',htmlLabels:false,suppressErrorRendering:true});
    const {svg}=await mermaid.render('diagram'+crypto.randomUUID(),source);
    code.parentNode.replaceWith(purify.sanitize(svg,{RETURN_DOM_FRAGMENT:true,USE_PROFILES:{svg:true,svgFilters:true}}));
    continue;
   }catch{/* Keep invalid diagrams readable as code. */}
  }
  if(source.length<100000)hl.highlightElement(code);
  const b=ctx.button('复制代码',async btn=>{
   try{await navigator.clipboard.writeText(source);btn.textContent='已复制';}catch{btn.textContent='请手动复制';}
  },code.parentNode);
  code.before(b);
 }
}
export async function article(ctx){
 const {pages,bytes,ext,button,stage}=ctx;
 const area=el(pages,'div','paper');
 if(/^(png|jpg|jpeg|webp|gif)$/.test(ext)){
  ctx.image=true;
  const url=URL.createObjectURL(new Blob([bytes],{type:'image/'+(ext==='jpg'?'jpeg':ext)}));
  ctx.clean.push(()=>URL.revokeObjectURL(url));
  const img=el(area,'img');img.src=url;img.draggable=false;
  await img.decode();
  let angle=0;
  function rotate(){
   const swap=angle%180;
   ctx.width=swap?img.naturalHeight:img.naturalWidth;
   ctx.height=swap?img.naturalWidth:img.naturalHeight;
   area.style.cssText='width:'+ctx.width+'px;height:'+ctx.height+'px';
   img.style.cssText='position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) rotate('+angle+'deg);cursor:grab;touch-action:none';
   ctx.resize();
  }
  rotate();button('旋转',()=>{angle+=90;rotate();});
  img.onpointerdown=e=>{
   img.setPointerCapture(e.pointerId);
   const x=e.clientX+stage.scrollLeft,y=e.clientY+stage.scrollTop;
   img.onpointermove=m=>stage.scrollTo(x-m.clientX,y-m.clientY);
  };
  img.onlostpointercapture=()=>img.onpointermove=null;
  return;
 }
 area.classList.add('text');
 let encoding=decoded(bytes),raw=ext!=='md';
 function lines(){
  const text=ctx.plain??new TextDecoder(encoding).decode(bytes);
  area.replaceChildren();
  const rows=text.split(/\r\n?|\n/);
  const step=Math.max(1,Math.ceil(rows.length/40000));
  for(let i=0;i<rows.length;i+=step)el(area,'div','line',rows.slice(i,i+step).join('\n')||' ').dataset.n=i+1;
 }
 if(ext==='md'){
  const render=()=>markdown(area,ctx,new TextDecoder(encoding).decode(bytes));
  await render();
  button('源码',async b=>{
   raw=!raw;b.textContent=raw?'阅读':'源码';ctx.nav.replaceChildren();ctx.nav.hidden=raw||ctx.stage.clientWidth<850;
   if(raw)lines();else await render();
  });
 }else{
  if(!ctx.plain){
   const select=el(ctx.tools,'select');
   for(const s of ['utf-8','gb18030','utf-16le','utf-16be','big5'])select.add(new Option(s.toUpperCase(),s));
   select.value=encoding;select.onchange=()=>{encoding=select.value;lines();};
  }
  lines();
 }
 button('换行',b=>b.classList.toggle('active',area.classList.toggle('nowrap')));
 ctx.add(area,()=>area.textContent);ctx.nav.lastChild.remove();
 ctx.height=area.offsetHeight;
}
