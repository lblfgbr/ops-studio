import {el} from './index.js';
import {unzipSync} from 'fflate';
import purify from 'dompurify';

export function checkArchive(bytes){
 let size=0,count=0;
 unzipSync(new Uint8Array(bytes),{filter(file){
  size+=file.originalSize;
  if(++count>10000||size>100*1024*1024)throw Error('文件解压后过大');
  return false;
 }});
}
async function frame(target,w,h){
 const f=el(target,'iframe','paper');
 f.sandbox='allow-same-origin';
 f.width=w;f.height=h;
 const loaded=new Promise(resolve=>{f.onload=resolve;});
 f.srcdoc='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data: blob:"><style>body{margin:0;overflow:hidden}.hit{background:#ffe19b99!important;outline:2px solid #eeb338}</style>';
 await loaded;
 return f;
}
function lock(doc){
 doc.querySelectorAll('a,area').forEach(a=>{a.removeAttribute('href');a.removeAttribute('xlink:href');});
 doc.querySelectorAll('iframe,object,embed,form,script,base,meta[http-equiv=refresh]').forEach(n=>n.remove());
}
export async function office(ctx){
 const {bytes,ext,pages,add}=ctx;
 checkArchive(bytes);
 if(ext==='pptx'){
  const {renderToHtml,BASE_CSS}=await import('@meshesha/pptxjs');
  const {slides,width,height,css}=await renderToHtml(bytes,{mediaProcess:false,externalMedia:false});
  ctx.width=width;ctx.height=height;
  if(!slides.length||slides.length>300||slides.some(s=>s.error))throw Error('幻灯片解析失败');
  for(const slide of slides){
   const f=await frame(pages,width,height),doc=f.contentDocument;
   el(doc.head,'style','',BASE_CSS+'\n'+css);
   doc.body.className='pptxjs';
   doc.body.append(purify.sanitize(slide.html,{RETURN_DOM_FRAGMENT:true,FORBID_TAGS:['style','iframe','object','embed','form','foreignObject']}));
   lock(doc);
   const entry=add(f,()=>doc.body.textContent);
   const thumb=await frame(entry.link,width,height);
   thumb.style.cssText='zoom:'+Math.min(130/width,1)+';pointer-events:none';
   thumb.contentDocument.head.append(doc.head.lastChild.cloneNode(true));
   thumb.contentDocument.body.replaceWith(doc.body.cloneNode(true));
  }
 }else{
  const {renderAsync}=await import('docx-preview');
  const first=await frame(pages,816,1056),doc=first.contentDocument;
  await renderAsync(bytes,doc.body,doc.head,{inWrapper:false,breakPages:true,ignoreLastRenderedPageBreak:false,renderAltChunks:false,useBase64URL:true});
  lock(doc);
  const sections=[...doc.querySelectorAll('section.docx')];
  if(!sections.length||sections.length>300)throw Error('Word 文档为空');
  for(const [i,node] of sections.entries()){
   const f=i?await frame(pages,816,1056):first,d=f.contentDocument;
   if(i){
    for(const sheet of doc.querySelectorAll('head style'))d.head.append(sheet.cloneNode(true));
    d.body.append(node);
   }
   for(const img of d.querySelectorAll('img')){
    img.style.cursor='zoom-in';
    img.addEventListener('click',()=>{
     const dialog=el(ctx.stage.getRootNode().querySelector('.reader'),'dialog','lightbox');
     const preview=el(dialog,'img');
     preview.src=img.src;
     dialog.onclick=()=>dialog.close();
     dialog.onclose=()=>dialog.remove();
     dialog.showModal();
    });
   }
   const measure=()=>{
    f.width=Math.ceil(Math.max(node.offsetWidth,node.scrollWidth));
    f.height=Math.ceil(Math.max(node.offsetHeight,node.scrollHeight));
    ctx.width=Math.max(ctx.width||0,+f.width);
    ctx.height=Math.max(ctx.height||0,+f.height);
   };
   measure();
   const observer=new ResizeObserver(measure);
   observer.observe(node);ctx.clean.push(()=>observer.disconnect());
   const {link}=add(f,()=>node.textContent);
   el(link,'div','',node.innerText.trim().slice(0,30));
  }
 }
}
