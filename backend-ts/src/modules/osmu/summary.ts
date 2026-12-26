import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {promisify} from 'node:util';
import {crc32,createGunzip,inflateRaw} from 'node:zlib';

const mib=1024*1024;
const maxArchive=64*mib,maxEntries=512,maxFile=8*mib,maxExpanded=32*mib,maxLines=200000;
const inflate=promisify(inflateRaw);
const logName=/(?:\.(?:log|txt|out|trace|jsonl)|^(?:messages|syslog|stdout|stderr))(?:[._-][\d._-]+)?(?:\.gz)?$/i;

class ScanLimit extends Error{
 readonly statusCode=413;
 constructor(){super('日志文件数量、大小或解压后的内容超出限制，请缩小范围');}
}

async function readArchive(path:string,signal:AbortSignal){
 const file=await open(resolve(path),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const stat=await file.stat(),size=stat.size;
  if(!stat.isFile()||stat.nlink!==1||size<22||size>maxArchive)throw Error();
  // Bound the actual read even if the archive grows after stat().
  const data=Buffer.allocUnsafe(size);
  for(let pos=0;pos<size;){
   signal.throwIfAborted();
   const {bytesRead}=await file.read(data,pos,Math.min(mib,size-pos),pos);
   if(!bytesRead)throw Error();
   pos+=bytesRead;
  }
  return data;
 }finally{await file.close();}
}

// Walk the ZIP32 directory, including ZIPs written with data descriptors.
// Only regular log entries are decoded. Names are never used as local paths.
function entries(zip:Buffer){
 let end=zip.length-22;
 while(end>=0&&end>=zip.length-22-65535){
  if(zip.readUInt32LE(end)===0x06054b50&&end+22+zip.readUInt16LE(end+20)===zip.length)break;
  end--;
 }
 if(end<0||end<zip.length-22-65535||zip.readUInt32LE(end+4)!==0)throw Error();
 const count=zip.readUInt16LE(end+10),directory=zip.readUInt32LE(end+16);
 if(count>maxEntries)throw new ScanLimit();
 if(count!==zip.readUInt16LE(end+8)||directory+zip.readUInt32LE(end+12)!==end)throw Error();
 const selected=[];
 let pos=directory,total=0,compressed=0,knownOnly=true;
 for(let i=0;i<count;i++){
  if(pos+46>end||zip.readUInt32LE(pos)!==0x02014b50||zip.readUInt16LE(pos+34)!==0)throw Error();
  const flags=zip.readUInt16LE(pos+8),method=zip.readUInt16LE(pos+10),crc=zip.readUInt32LE(pos+16);
  const packed=zip.readUInt32LE(pos+20),size=zip.readUInt32LE(pos+24),length=zip.readUInt16LE(pos+28);
  const attrs=zip.readUInt32LE(pos+38),mode=attrs>>>28,local=zip.readUInt32LE(pos+42);
  const name=zip.subarray(pos+46,pos+46+length);
  pos+=46+length+zip.readUInt16LE(pos+30)+zip.readUInt16LE(pos+32);
  if(pos>end||length>4096)throw Error();
  const path=name.toString('latin1').replaceAll('\\','/');
  const folder=path.endsWith('/')||mode===4||!!(attrs&16);
  if(!path||/^\/|^[a-z]:|\x00|(?:^|\/)\.\.(?:\/|$)/i.test(path)||
     (mode&&mode!==(folder?4:8))||(folder?size!==0:!logName.test(path.slice(path.lastIndexOf('/')+1)))){
   knownOnly=false;
   continue;
  }
  total+=size;compressed+=packed;
  if(size>maxFile||total>maxExpanded||compressed>maxArchive)throw new ScanLimit();
  if((flags&~0x080e)||(method!==0&&method!==8))throw Error();
  // Some streaming writers set the data-descriptor bit only in the local header.
  if(local+30>directory||zip.readUInt32LE(local)!==0x04034b50||((zip.readUInt16LE(local+6)^flags)&~8)!==0||
     zip.readUInt16LE(local+8)!==method||zip.readUInt16LE(local+26)!==length||
     !zip.subarray(local+30,local+30+length).equals(name))throw Error();
  const start=local+30+length+zip.readUInt16LE(local+28);
  if(start+packed>directory||(!method&&packed!==size))throw Error();
  let stop=start+packed,fields=local+14;
  if((flags|zip.readUInt16LE(local+6))&8){
   fields=stop+(zip.readUInt32LE(stop)===0x08074b50?4:0);
   stop=fields+12;
  }
  if(stop>directory||zip.readUInt32LE(fields)!==crc||zip.readUInt32LE(fields+4)!==packed||zip.readUInt32LE(fields+8)!==size)throw Error();
  selected.push({local,stop,data:zip.subarray(start,start+packed),method,crc,size,gzip:!folder&&/\.gz$/i.test(path)});
 }
 if(pos!==end)throw Error();
 // Gaps, overlaps or undeclared data prevent the archive being treated as empty.
 let offset=0;
 for(const entry of selected.sort((a,b)=>a.local-b.local)){
  if(entry.local!==offset)knownOnly=false;
  offset=entry.stop;
 }
 if(offset!==directory)knownOnly=false;
 return {selected,total,knownOnly};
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
 const {selected,total,knownOnly}=entries(zip);
 budget.bytes-=total;
 budget.entries-=selected.length;
 if(budget.bytes<0||budget.entries<0)throw new ScanLimit();
 let remaining=maxExpanded-total,empty=knownOnly;
 for(const entry of selected){
  signal.throwIfAborted();
  let data=entry.method===8?await inflate(entry.data,{maxOutputLength:Math.max(1,entry.size)}):entry.data;
  if(data.length!==entry.size||crc32(data)!==entry.crc)throw Error();
  if(entry.gzip){
   if(!remaining)throw new ScanLimit();
   data=await decompress(data,Math.min(remaining,maxFile),budget,signal);
   remaining-=data.length;
  }
  if(!await countText(data,result,budget,signal))empty=false;
 }
 return !result.files&&empty;
}

// Only fixed labels and counts leave this module. A failed scan never returns
// partial evidence, archive errors, entry names or excerpts from the logs.
export async function inspectArchive(path:string,signal:AbortSignal):Promise<{summary:string;empty:boolean}>{
 signal.throwIfAborted();
 try{
  const zip=await readArchive(path,signal);
  signal.throwIfAborted();
  const result=totals(),budget={bytes:maxExpanded,lines:maxLines,entries:maxEntries};
  const empty=await countArchive(zip,result,budget,signal);
  signal.throwIfAborted();
  return {summary:summary('OSMU 日志摘要',result),empty};
 }catch{
  signal.throwIfAborted();
  return {summary:'',empty:false};
 }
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
