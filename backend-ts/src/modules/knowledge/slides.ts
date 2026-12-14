import {posix} from 'node:path';
import {DOMParser} from '@xmldom/xmldom';
import {strFromU8,unzipSync} from 'fflate';
import {invalid} from './models.js';
import {raster} from './preview.js';

const all=(node:Element,tag:string)=>Array.from(node.getElementsByTagName(tag));
const first=(node:Element|undefined,tag:string)=>node?.getElementsByTagName(tag).item(0)??undefined;
const number=(node:Element|undefined,key:string)=>Number(node?.getAttribute(key))||0;

// Only package-local relationships are resolved. Coordinates are fractions of the slide.
export function slides(buffer:Buffer,includeImages=true){
 let size=0,remaining=50*1024*1024;
 const files=unzipSync(buffer,{filter:f=>{
  size+=f.originalSize;
  if(size>80*1024*1024||f.originalSize>20*1024*1024)throw invalid('文档解压内容超过限制');
  return /^ppt\/(presentation\.xml|_rels\/presentation\.xml.rels|slides\/(?:_rels\/)?slide\d+\.xml(?:\.rels)?|media\/[^/]+)$/.test(f.name);
 }});
 function xml(path:string){
  const bytes=files[path];
  if(!bytes)return;
  const source=strFromU8(bytes);
  if(/<!DOCTYPE/i.test(source))throw invalid('不支持的演示文稿');
  return new DOMParser().parseFromString(source,'application/xml').documentElement;
 }
 function rels(path:string){
  const root=xml(posix.join(posix.dirname(path),'_rels',posix.basename(path)+'.rels'));
  const map=new Map<string,string>();
  if(root)for(const link of all(root,'Relationship')){
   const target=link.getAttribute('Target'),id=link.getAttribute('Id');
   if(id&&target&&link.getAttribute('TargetMode')!=='External')
    map.set(id,posix.resolve('/',posix.dirname(path),target).slice(1));
  }
  return map;
 }
 const presentation=xml('ppt/presentation.xml'),links=rels('ppt/presentation.xml');
 const dim=first(presentation,'p:sldSz'),width=number(dim,'cx')||12192000,height=number(dim,'cy')||6858000;
 const paths=presentation?all(presentation,'p:sldId').map(s=>links.get(s.getAttribute('r:id')||'')||''):[];
 if(!paths.length)paths.push(...Object.keys(files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).sort((a,b)=>a.localeCompare(b,'en',{numeric:true})));
 if(!paths.length||paths.length>500||new Set(paths).size!==paths.length)throw invalid('请检查幻灯片，最多支持 500 页');
 return paths.map(path=>{
  const root=xml(path),images=rels(path);
  if(!root)throw invalid('找不到幻灯片');
  const shapes=all(root,'*').filter(n=>['p:sp','p:pic','p:graphicFrame'].includes(n.tagName));
  const items=(shapes.length?shapes:[root]).map(shape=>{
   const transform=first(shape,'a:xfrm')||first(shape,'p:xfrm');
   const off=first(transform,'a:off'),extent=first(transform,'a:ext');
   const x=number(off,'x')/width,y=number(off,'y')/height,w=number(extent,'cx')/width,h=number(extent,'cy')/height;
   const image=images.get(first(shape,'a:blip')?.getAttribute('r:embed')||'');
   const bytes=includeImages&&image?.startsWith('ppt/media/')?files[image]:undefined;
   if(bytes&&(remaining-=bytes.length)<0)throw invalid('幻灯片图片过多，请拆分后预览');
   const paragraphs=all(shape,'a:p');
   const text=(paragraphs.length?paragraphs:[shape]).map(p=>all(p,'a:t').map(t=>t.textContent).join('')).join('\n');
   const rows=all(shape,'a:tr').map(row=>all(row,'a:tc').map(c=>all(c,'a:t').map(t=>t.textContent).join('')));
   const font=number(first(shape,'a:rPr'),'sz')||number(first(shape,'a:defRPr'),'sz')||1800;
   return {x,y,w,h,font:font*127/width,text,rows,src:bytes?raster(bytes):''};
  }).filter(i=>i.text||i.src);
  return {width,height,items};
 });
}
