import {el} from './index.js';
import {getDocument,GlobalWorkerOptions,TextLayer} from 'pdfjs-dist/build/pdf.mjs';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?raw';

export async function pdf(ctx){
 GlobalWorkerOptions.workerSrc||=URL.createObjectURL(new Blob([worker],{type:'text/javascript'}));
 const base=new URL(import.meta.env?.DEV?'/node_modules/pdfjs-dist/':'/assets/pdf/',location.href).href;
 const resources=location.protocol==='file:'?{useWasm:false}:{
  cMapUrl:base+'cmaps/',cMapPacked:true,standardFontDataUrl:base+'standard_fonts/',wasmUrl:base+'wasm/'
 };
 const task=getDocument({data:new Uint8Array(ctx.bytes),isEvalSupported:false,...resources});
 ctx.clean.push(()=>task.destroy());
 const pdf=await task.promise;
 if(pdf.numPages>500)throw Error('PDF 页数超过预览上限');
 let stopped=false;
 const observer=new IntersectionObserver(entries=>{
  for(const {target,isIntersecting} of entries){
   const item=ctx.items[Number(target.dataset.page)];
   if(isIntersecting)item.show();
   else item.release();
  }
 },{root:ctx.stage,rootMargin:'650px'});
 ctx.clean.push(()=>{stopped=true;observer.disconnect();});
 const first=(await pdf.getPage(1)).getViewport({scale:1});
 ctx.width=first.width;ctx.height=first.height;
 for(let i=0;i<pdf.numPages;i++){
  const node=el(ctx.pages,'div','paper');
  node.dataset.page=i;
  node.style.cssText='width:'+first.width+'px;height:'+first.height+'px';
  let pending,version=0,render,layer;
  async function show(v){
   const page=await pdf.getPage(i+1);
   if(stopped||version!==v)return;
   const viewport=page.getViewport({scale:1});
   const {width,height}=viewport;
   node.style.cssText='width:'+width+'px;height:'+height+'px;--total-scale-factor:'+viewport.scale;
   const canvas=el(node,'canvas');
   const density=Math.min(Math.max(2,devicePixelRatio*ctx.zoom()),Math.sqrt(12000000/(width*height)));
   canvas.width=Math.ceil(width*density);canvas.height=Math.ceil(height*density);
   canvas.style.cssText='width:100%;height:100%';
   render=page.render({canvas,viewport,transform:[density,0,0,density,0,0]});
   layer=new TextLayer({container:el(node,'div','textLayer'),textContentSource:page.streamTextContent(),viewport});
   await Promise.all([render.promise,layer.render()]);
   if(!entry.link.querySelector('img')){
    const thumb=document.createElement('canvas');thumb.width=135;thumb.height=135*height/width;
    thumb.getContext('2d').drawImage(canvas,0,0,thumb.width,thumb.height);
    el(entry.link,'img').src=thumb.toDataURL('image/jpeg');
   }
  }
  const entry=ctx.add(node,async()=>{
   const page=await pdf.getPage(i+1);
   return (await page.getTextContent()).items.map(t=>t.str).join('');
  },()=>{
   const v=version;
   return pending??=show(v).catch(()=>{if(!stopped&&version===v)node.textContent='本页加载失败，请下载原件查看';});
  });
  entry.release=()=>{
   version++;render?.cancel();layer?.cancel();pending=render=layer=null;node.replaceChildren();
  };
  observer.observe(node);
 }
 await ctx.items[0].show();
}
