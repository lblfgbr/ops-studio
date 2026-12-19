import {createHash} from 'node:crypto';
import sanitize from 'sanitize-html';
import {rasterType} from '../knowledge/preview.js';

const dtsHost='dts-szv.clouddragon.huawei.com';
const maxBytes=5*1024*1024,maxImages=5,maxTags=50;
// Five 5 MiB images expand to ~35 MB of base64, before line wraps and surrounding HTML.
export const maxScreenshotHtml=40*1024*1024;
const tooLarge='单张截图超过 5 MB';
const unsupported='仅支持 PNG、JPEG、WebP 截图';
const inline=/^data\s*:/i;
type Image={data:Buffer;mime:'image/png'|'image/jpeg'|'image/webp'};
type Skip={kind:'skip';reason:string};
type Remote={kind:'url';href:string};
// Transient only. The URL can be signed and the bytes may contain sensitive content.
export type ScreenshotSource=Skip|Remote|({kind:'inline'}&Image);
type Result=Image|{state:'skipped'|'failed';reason:string};
const skip=(reason:string):Skip=>({kind:'skip',reason});

function checkedUrl(href:string):Remote|Skip{
 if(href.length>16384)return skip('截图地址过长');
 const url=URL.parse(href,'https://'+dtsHost+'/');
 if(!url)return skip('截图地址无效');
 if(url.protocol!=='https:')return skip('截图链接必须使用 HTTPS');
 if(url.username||url.password)return skip('截图地址包含登录凭据');
 if(url.port)return skip('截图链接使用了非默认端口');
 const extra=(process.env.OPS_DTS_IMAGE_HOSTS||'').split(',').map(host=>host.trim().toLowerCase());
 if(url.hostname!==dtsHost&&!extra.includes(url.hostname))return skip('截图来源未列入可信主机，请核对 OPS_DTS_IMAGE_HOSTS');
 url.hash='';
 return {kind:'url',href:url.href};
}

function image(data:Buffer):Image|undefined{
 const type=rasterType(data);
 if(type==='png'||type==='jpeg'||type==='webp')return {data,mime:`image/${type}`};
}

function embedded(href:string):ScreenshotSource{
 const comma=href.indexOf(',');
 if(comma<0||comma>128)return skip('内嵌截图格式无效');
 const header=href.slice(0,comma).toLowerCase().split(';').map(part=>part.trim());
 const match=/^data\s*:\s*image\/(png|jpe?g|webp)$/.exec(header[0]!);
 if(!match)return skip('内嵌截图仅支持 PNG、JPEG、WebP 格式');
 if(header.pop()!=='base64')return skip('内嵌截图未使用 Base64 编码');
 const encoded=href.slice(comma+1).replace(/[\t\n\f\r ]+/g,'');
 if(encoded.length>4*Math.ceil(maxBytes/3))return skip(tooLarge);
 const bad=skip('内嵌截图 Base64 数据无效');
 if(!encoded||encoded.length%4===1)return bad;
 // Buffer.from alone silently ignores invalid characters and trailing data.
 const data=Buffer.from(encoded,'base64');
 if(data.length>maxBytes)return skip(tooLarge);
 const canonical=data.toString('base64');
 if(encoded!==canonical&&encoded!==canonical.replace(/=+$/,''))return bad;
 const picture=image(data);
 if(!picture||picture.mime!=='image/'+(match[1]==='jpg'?'jpeg':match[1]))return skip('内嵌截图内容与声明格式不符');
 return {kind:'inline',...picture};
}

export function screenshotSources(html:unknown):ScreenshotSource[]{
 if(typeof html!=='string')return [];
 const sources:ScreenshotSource[]=[],seen=new Set<string>();
 let tags=0,selected=0;
 sanitize(html.slice(0,maxScreenshotHtml),{allowedTags:[],allowedAttributes:{},onOpenTag(tag,attrs){
  if(tag!=='img'||++tags>maxTags)return;
  const src=attrs.src?.trim();
  const href=src&&!inline.test(src)?src:attrs['data-src']?.trim()||attrs['data-original']?.trim()||src;
  if(!href){sources.push(skip('图片标签缺少截图地址'));return;}
  let source=inline.test(href)?embedded(href):checkedUrl(href);
  // Some editors keep an unusable lazy URL alongside the actual pasted image.
  if(source.kind==='skip'&&src&&href!==src&&inline.test(src)){
   const fallback=embedded(src);
   if(fallback.kind==='inline')source=fallback;
  }
  const key=source.kind==='url'?source.href:createHash('sha256').update(source.kind==='inline'?source.data:href).digest('hex');
  if(seen.has(key))return;
  seen.add(key);
  if(source.kind!=='skip'&&++selected>maxImages)sources.push(skip('每张问题单最多识别 5 张截图'));
  else sources.push(source);
 }});
 if(tags>maxTags)sources.push(skip('图片标签过多，仅检查前 50 个，其余已省略'));
 else if(html.length>maxScreenshotHtml)sources.push(skip('详细描述过长，超出范围的截图未处理'));
 return sources;
}

export async function readScreenshot(source:ScreenshotSource,signal:AbortSignal):Promise<Result>{
 signal.throwIfAborted();
 if(source.kind==='skip')return {state:'skipped',reason:source.reason};
 if(source.kind==='inline')return {data:source.data,mime:source.mime};
 const url=checkedUrl(source.href);
 if(url.kind==='skip')return {state:'skipped',reason:url.reason};
 const timeout=AbortSignal.timeout(15000);
 try{
  const res=await fetch(url.href,{redirect:'error',signal:AbortSignal.any([signal,timeout])});
  if(!res.ok||!res.body||Number(res.headers.get('content-length'))>maxBytes){
   await res.body?.cancel();
   signal.throwIfAborted();
   if(!res.ok){
    const detail=res.status===401||res.status===403?'无权读取截图':'截图下载失败';
    return {state:'failed',reason:`${detail}（HTTP ${res.status}）`};
   }
   return {state:'failed',reason:res.body?tooLarge:'截图响应为空'};
  }
  const chunks:Uint8Array[]=[];
  let size=0;
  for await(const chunk of res.body){
   signal.throwIfAborted();
   size+=chunk.length;
   if(size>maxBytes)return {state:'failed',reason:tooLarge};
   chunks.push(chunk);
  }
  signal.throwIfAborted();
  return image(Buffer.concat(chunks))??{state:'failed',reason:size?unsupported:'截图响应为空'};
 }catch{
  signal.throwIfAborted();
  return {state:'failed',reason:timeout.aborted?'截图下载超时':'截图下载失败，请检查内网连接或链接是否重定向'};
 }
}
