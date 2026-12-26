import {createHash} from 'node:crypto';
import sanitize from 'sanitize-html';
import {rasterType} from '../knowledge/preview.js';

const dtsHost='dts-szv.clouddragon.huawei.com';
const dtsImageHost='s3-kp-szv-gen.hics.huawei.com';
const maxBytes=5*1024*1024,maxImages=5,maxTags=50;
export {maxBytes as maxScreenshotBytes,maxImages as maxScreenshots};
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
 if(url.protocol==='blob:')return skip('截图仅有浏览器临时地址（blob），请在 DTS 正文重新粘贴原图');
 if(url.protocol==='cid:')return skip('截图仅有附件引用（cid），请在 DTS 正文重新粘贴原图');
 if(url.protocol==='file:')return skip('截图指向本地文件，请在 DTS 正文重新粘贴原图');
 if(url.protocol!=='https:'&&url.protocol!=='http:')return skip('截图地址协议不受支持，请提供 HTTPS 链接或内嵌图片');
 if(url.username||url.password)return skip('截图地址包含登录凭据');
 const extra=(process.env.OPS_DTS_IMAGE_HOSTS||'').split(',').map(host=>host.trim().toLowerCase());
 // A hostname alone must never grant access to every service on that machine.
 if(url.port&&!extra.includes(url.host))return skip('截图链接使用了非默认端口，请核对 OPS_DTS_IMAGE_HOSTS 中的主机名和端口');
 // URL.host includes any non-default port. Only this DTS object store may
 // use the original HTTP origin on port 80. No HTTPS request is downgraded.
 const originalStore=url.host===dtsImageHost;
 if(url.hostname!==dtsHost&&!originalStore&&!extra.includes(url.host))return skip('截图来源未列入可信主机，请核对 OPS_DTS_IMAGE_HOSTS');
 if(url.protocol==='http:'&&!originalStore)url.protocol='https:';
 url.hash='';
 return {kind:'url',href:url.href};
}

export function screenshotImage(data:Buffer):Image|undefined{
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
 const picture=screenshotImage(data);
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
  const lazy=[attrs['data-src'],attrs['data-original']];
  // Prefer the original over inline placeholders and legacy HTTP links.
  const candidates=src&&!inline.test(src)&&!/^http:/i.test(src)?[src,...lazy]:[...lazy,src];
  let source:ScreenshotSource|undefined,href='';
  for(const candidate of candidates){
   const value=candidate?.trim();
   if(!value)continue;
   const parsed=inline.test(value)?embedded(value):checkedUrl(value);
   if(!source||parsed.kind!=='skip'){source=parsed;href=value;}
   if(parsed.kind!=='skip')break;
  }
  if(!source){sources.push(skip('图片标签缺少截图地址'));return;}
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

// Never surface the exception message. It may contain the full signed URL.
function downloadFailure(error:unknown){
 const cause=error instanceof Error?error.cause:undefined;
 const code=cause&&typeof cause==='object'&&'code' in cause?cause.code:undefined;
 switch(code){
  case 'ENOTFOUND':case 'EAI_AGAIN':return '截图下载失败，图片服务域名解析失败';
  case 'ECONNREFUSED':return '截图下载失败，图片服务拒绝连接，请核对 HTTPS 端口';
  case 'ETIMEDOUT':case 'UND_ERR_CONNECT_TIMEOUT':return '截图下载超时';
  case 'ERR_SSL_WRONG_VERSION_NUMBER':case 'ERR_SSL_PACKET_LENGTH_TOO_LONG':return '截图下载失败，请确认图片服务端口支持 HTTPS';
  case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':case 'SELF_SIGNED_CERT_IN_CHAIN':
  case 'DEPTH_ZERO_SELF_SIGNED_CERT':case 'CERT_HAS_EXPIRED':case 'ERR_TLS_CERT_ALTNAME_INVALID':
   return '截图下载失败，图片服务的 HTTPS 证书校验失败';
  default:return '截图下载失败，请检查内网连接或证书';
 }
}

export async function readScreenshot(source:ScreenshotSource,signal:AbortSignal):Promise<Result>{
 signal.throwIfAborted();
 if(source.kind==='skip')return {state:'skipped',reason:source.reason};
 if(source.kind==='inline')return {data:source.data,mime:source.mime};
 const url=checkedUrl(source.href);
 if(url.kind==='skip')return {state:'skipped',reason:url.reason};
 const timeout=AbortSignal.timeout(120000);
 try{
  const options={redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.any([signal,timeout])} as const;
  const visited=new Set([url.href]);
  let href=url.href,res=await fetch(href,options);
  while([301,302,303,307,308].includes(res.status)){
   await res.body?.cancel();
   signal.throwIfAborted();
   const location=res.headers.get('location');
   const target=location&&URL.parse(location,href);
   if(!target||target.protocol!=='https:')return {state:'failed',reason:'截图下载重定向缺少有效的 HTTPS 地址'};
   const next=checkedUrl(target.href);
   if(next.kind==='skip')return {state:'failed',reason:'截图下载重定向被拒绝，'+next.reason};
   if(visited.size>=4||visited.has(next.href))return {state:'failed',reason:'截图下载重定向过多或发生循环'};
   visited.add(next.href);
   href=next.href;
   res=await fetch(href,options);
  }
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
  return screenshotImage(Buffer.concat(chunks))??{state:'failed',reason:size?unsupported:'截图响应为空'};
 }catch(error){
  signal.throwIfAborted();
  return {state:'failed',reason:timeout.aborted?'截图下载超时':downloadFailure(error)};
 }
}
