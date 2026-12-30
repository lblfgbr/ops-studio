import {zipDirectory} from '../../infrastructure/zip.js';
import {createHash} from 'node:crypto';
import {constants,type Stats} from 'node:fs';
import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {promisify} from 'node:util';
import {crc32,createGunzip,inflateRaw} from 'node:zlib';
import {maxArchiveBytes} from './browser.js';

const mib=1024*1024;
const maxArchive=64*mib,maxEntries=512,maxFile=8*mib,maxExpanded=32*mib,maxLines=200000;
const inflate=promisify(inflateRaw);
const logName=/(?:\.(?:log|txt|out|trace|jsonl)|^(?:messages|syslog|stdout|stderr))(?:[._-][\d._-]+)?(?:\.gz)?$/i;

class ScanLimit extends Error{
 readonly statusCode=413;
 constructor(){super('日志文件数量、大小或解压后的内容超出限制，请缩小范围');}
}

export function sameArchive(a:Stats,b:Stats){
 return a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.ctimeMs===b.ctimeMs;
}

async function readArchive(path:string,signal:AbortSignal,expected?:Stats,extract=false){
 signal.throwIfAborted();
 const file=await open(resolve(path),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const stat=await file.stat(),size=stat.size;
  if(!stat.isFile()||stat.nlink!==1||!size||size>(expected?maxArchiveBytes:maxArchive)||expected&&!sameArchive(stat,expected))throw Error();
  signal.throwIfAborted();
  // 采集时，超过摘要上限的问题单原包只流式计算指纹，等选定产品并分析时再读入。
  const keep=extract||size<=maxArchive;
  const data=Buffer.allocUnsafe(keep?size:mib),hash=expected?createHash('sha256'):undefined;
  for(let pos=0;pos<size;){
   signal.throwIfAborted();
   const offset=keep?pos:0;
   const {bytesRead}=await file.read(data,offset,Math.min(mib,size-pos),pos);
   if(!bytesRead)throw Error();
   hash?.update(data.subarray(offset,offset+bytesRead));
   pos+=bytesRead;
  }
  if(!sameArchive(stat,await file.stat()))throw Error();
  signal.throwIfAborted();
  return {data:keep?data:undefined,digest:hash?.digest('hex')};
 }finally{await file.close();}
}

function textLog(data:Buffer){
 const bom=data.length>=2?data.readUInt16BE(0):0;
 const encodings=bom===0xfffe?['utf-16le']:bom===0xfeff?['utf-16be']:['utf-8','gb18030'];
 for(const encoding of encodings){
  try{
   const text=new TextDecoder(encoding,{fatal:true}).decode(data);
   return /[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(text)?undefined:text;
  }catch{/* Try the next supported text encoding. */}
 }
 return undefined;
}

const categories=[
 ['ERROR',/\bERROR\b/i],
 ['异常',/exception\b|异常/i],
 ['超时',/timeout|timed?[ -]out|etimedout|超时/i],
 ['连接故障',/connection (?:refused|reset|failed)|unknownhostexception|econn(?:refused|reset)|no route to host|网络不可达|连接(?:失败|被拒绝|重置)/i],
 ['内存不足',/out[ ]?of[ ]?memory|oomkilled|cannot allocate memory|内存不足/i],
 ['磁盘空间不足',/no space left on device|enospc|disk full|磁盘(?:空间不足|已满)/i],
 ['认证或权限错误',/permission denied|access denied|authentication failed|unauthorized|forbidden|eacces|权限不足|认证失败/i],
 ['证书或握手错误',/sslhandshakeexception|certificate (?:has expired|verify failed)|证书过期|握手失败/i],
 ['死锁',/deadlock|死锁/i]
] as const;

type Budget={bytes:number;lines:number;entries:number};
function totals(){
 return {files:0,lines:0,counts:categories.map(()=>0)};
}
type Totals=ReturnType<typeof totals>;

function summary(title:string,{files,lines,counts}:Totals){
 if(!files)return '';
 const stats=categories.flatMap(([name],i)=>i<3||counts[i]?[name+' '+counts[i]+' 行']:[]);
 return title+'（'+files+' 个文本文件，共 '+lines+' 个非空行）。'+stats.join('，')+'。同一行可命中多类。';
}

async function countText(data:Buffer,result:Totals,budget:Budget,signal:AbortSignal){
 signal.throwIfAborted();
 const text=textLog(data),before=result.lines;
 if(text===undefined)return false;
 for(const match of text.matchAll(/[^\r\n]+/g)){
  const line=match[0];
  if(--budget.lines<0||line.length>256*1024)throw new ScanLimit();
  if(budget.lines%4096===0)await setImmediate(undefined,{signal});
  if(!line.trim())continue;
  result.lines++;
  categories.forEach(([,pattern],i)=>{if(pattern.test(line))result.counts[i]!++;});
 }
 if(result.lines>before)result.files++;
 return true;
}

// Charge expanded bytes as they arrive, even if the gzip trailer turns out to be corrupt.
async function decompress(data:Buffer,limit:number,budget:Budget,signal:AbortSignal){
 const stream=createGunzip();
 const chunks:Buffer[]=[];
 let size=0;
 stream.end(data);
 for await(const chunk of stream){
  signal.throwIfAborted();
  if(!Buffer.isBuffer(chunk))throw Error();
  size+=chunk.length;
  budget.bytes-=chunk.length;
  if(size>limit||budget.bytes<0)throw new ScanLimit();
  chunks.push(chunk);
 }
 return Buffer.concat(chunks,size);
}

async function countArchive(zip:Buffer,result:Totals,budget:Budget,signal:AbortSignal){
 const {selected,total,knownOnly}=zipDirectory(zip,{maxEntries,maxFile,maxExpanded,maxArchive,
  accept:name=>logName.test(name),tooLarge:()=>new ScanLimit()});
 budget.bytes-=total;
 budget.entries-=selected.length;
 if(budget.bytes<0||budget.entries<0)throw new ScanLimit();
 let remaining=maxExpanded-total,empty=knownOnly;
 for(const entry of selected){
  signal.throwIfAborted();
  let data=entry.method===8?await inflate(entry.data,{maxOutputLength:Math.max(1,entry.size)}):entry.data;
  signal.throwIfAborted();
  if(data.length!==entry.size||crc32(data)!==entry.crc)throw Error();
  if(!entry.folder&&/\.gz$/i.test(entry.name.toString('latin1'))){
   if(!remaining)throw new ScanLimit();
   data=await decompress(data,Math.min(remaining,maxFile),budget,signal);
   remaining-=data.length;
  }
  if(!await countText(data,result,budget,signal))empty=false;
 }
 return !result.files&&empty;
}

// 问题单原包的指纹独立于可选统计。嵌套压缩包或超出统计限制也保留指纹。
export async function inspectArchive(path:string,signal:AbortSignal,expected?:Stats){
 signal.throwIfAborted();
 const inspected:{summary:string;empty:boolean;digest?:string}={summary:'',empty:false};
 try{
  const {data,digest}=await readArchive(path,signal,expected);
  if(digest)inspected.digest=digest;
  if(data&&data.length>=22){
   const result=totals(),budget={bytes:maxExpanded,lines:maxLines,entries:maxEntries};
   inspected.empty=await countArchive(data,result,budget,signal);
   inspected.summary=summary('OSMU 日志摘要',result);
  }
 }catch{
  // 无法统计不能视为空包，未完成读取的文件也不会获得指纹。
 }
 signal.throwIfAborted();
 return inspected;
}

export async function readEvidenceArchive(path:string,signal:AbortSignal,info:Stats,digest:string){
 const archive=await readArchive(path,signal,info,true);
 signal.throwIfAborted();
 if(!archive.data||archive.digest!==digest)throw Error();
 return archive.data;
}

export async function summarizeArchive(path:string,signal:AbortSignal):Promise<string>{
 return (await inspectArchive(path,signal)).summary;
}

// Each submitted file counts once, regardless of how many text logs it contains.
// Keep a single budget for the entire request, but discard counts from broken archives.
export async function summarizeUploads(files:AsyncIterable<{name:string;data:Buffer}>,signal:AbortSignal):Promise<{summary:string;files:number;skipped:number}>{
 signal.throwIfAborted();
 const result=totals(),budget={bytes:maxArchive,lines:500000,entries:2048};
 let received=0,bytes=0,accepted=0;
 for await(const {name,data} of files){
  signal.throwIfAborted();
  bytes+=data.length;
  if(++received>100||bytes>maxArchive)throw new ScanLimit();
  if(!name||name.length>4096||/[\x00-\x1f:/\\]/.test(name))continue;
  const item=totals();
  try{
   if(/\.zip$/i.test(name))await countArchive(data,item,budget,signal);
   else if(/\.gz$/i.test(name))await countText(await decompress(data,maxArchive,budget,signal),item,budget,signal);
   else if(logName.test(name)){
    budget.bytes-=data.length;
    if(budget.bytes<0)throw new ScanLimit();
    await countText(data,item,budget,signal);
   }
  }catch(error){
   signal.throwIfAborted();
   if(error instanceof ScanLimit)throw error;
   continue;
  }
  if(!item.files)continue;
  accepted++;
  result.files+=item.files;
  result.lines+=item.lines;
  item.counts.forEach((count,i)=>{result.counts[i]!+=count;});
 }
 signal.throwIfAborted();
 return {summary:summary('本地日志摘要',result),files:accepted,skipped:received-accepted};
}
