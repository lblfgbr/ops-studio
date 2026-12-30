import {setImmediate} from 'node:timers/promises';
import {constants,crc32,createGunzip,createInflateRaw,createZstdDecompress} from 'node:zlib';
import {extract} from 'tar-stream';
import {zipDirectory} from '../../infrastructure/zip.js';
import {maxArchiveBytes} from './browser.js';

const mib=1024*1024,maxFile=256*mib,maxExpanded=1024*mib,maxEntries=20000,maxDepth=8;
// Shared across services. Count intermediate expansions, including failed CRCs,
// separately from leaf files actually accepted by the caller.
export function unpackBudget(){
 return {entries:0,bytes:0,skipped:0,files:0,written:0,directories:0};
}
type Budget=ReturnType<typeof unpackBudget>;

function format(data:Buffer){
 const magic=data.length>=4?data.readUInt32LE(0):0;
 if(magic===0x04034b50||magic===0x06054b50)return 'zip';
 if(data[0]===0x1f&&data[1]===0x8b)return 'gzip';
 if(magic===0xfd2fb528)return 'zstd';
 if(data.length>=512&&data.toString('latin1',257,262)==='ustar')return 'tar';
 if(magic===0x21726152||magic===0xafbc7a37||magic===0x587a37fd||magic===0x184d2204||
    (magic&0xffffff)===0x685a42)return 'unsupported';
}

function zipName(bytes:Buffer){
 for(const encoding of ['utf-8','gb18030']){
  try{return new TextDecoder(encoding,{fatal:true}).decode(bytes);}
  catch{/* Try legacy names only if they are not UTF-8. */}
 }
 return '';
}

// Reserve both files and archive directories. An explicit directory and a
// nested archive of the same name must never merge, including on Windows.
function destinations(budget:Budget){
 const used=new Set<string>(),folders=new Map<string,string>(),next=new Map<string,number>();
 function unique(parent:string,name:string){
  const prefix=parent?parent+'/':'',key=(prefix+name).toUpperCase();
  let n=next.get(key)??1,path=prefix+name;
  while(used.has(path.toUpperCase())){
   const dot=name.lastIndexOf('.'),stem=dot>0?name.slice(0,dot):name;
   path=prefix+stem+'-'+(++n)+name.slice(stem.length);
  }
  next.set(key,n);used.add(path.toUpperCase());
  return path;
 }
 return (parent:string,raw:string)=>{
  const name=raw.normalize('NFC').replaceAll('\\','/');
  if(name.startsWith('/')||name.length>1024)return;
  const parts=name.split('/').filter(part=>part&&part!=='.');
  if(!parts.length||parts.length>32||Buffer.byteLength(parent+'/'+name)>1024)return;
  for(const part of parts){
   if(/[<>:"|?*\x00-\x1f\x7f\ufffd\u202a-\u202e\u2066-\u2069]|[. ]$/.test(part)||Buffer.byteLength(part)>240||
      /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?:\.|$)/i.test(part))return;
  }
  const last=parts.pop()!;
  for(const part of parts){
   const key=parent+'/'+part;
   const existing=folders.get(key);
   if(existing){parent=existing;continue;}
   // A ZIP may imply many directories without including directory entries.
   if(budget.directories>=maxEntries)return;
   budget.directories++;
   parent=unique(parent,part);
   folders.set(key,parent);
  }
  return unique(parent,last);
 };
}

// Bound real output while it is produced. In particular, do not trust a gzip
// trailer or a ZIP entry's claimed size as an allocation request.
async function decode(data:Buffer,type:'deflate'|'gzip'|'zstd',limit:number,budget:Budget,signal:AbortSignal){
 const stream=type==='deflate'?createInflateRaw():type==='gzip'?createGunzip():
  createZstdDecompress({params:{[constants.ZSTD_d_windowLogMax]:26}});
 const chunks:Buffer[]=[];
 let length=0;
 stream.end(data);
 for await(const chunk of stream){
  signal.throwIfAborted();
  if(!Buffer.isBuffer(chunk))throw Error();
  length+=chunk.length;
  const remaining=maxExpanded-budget.bytes;
  budget.bytes+=Math.min(remaining,chunk.length);
  if(length>limit||chunk.length>remaining)throw Error();
  chunks.push(chunk);
 }
 return Buffer.concat(chunks,length);
}

export async function unpackArchive(data:Buffer,signal:AbortSignal,write:(path:string,body:Buffer)=>Promise<void>,budget:Budget):Promise<void>{
 const destination=destinations(budget);
 let writeFailed=false;
 function skip(){budget.skipped++;}
 async function visit(input:Buffer,path:string,depth:number):Promise<void>{
  signal.throwIfAborted();
  const type=format(input);
  if(!type){
   if(!path||/\.(?:zip|gz|gzip|tgz|tar|zst|zstd|tzst|7z|rar|xz|bz2|lz4|lzma|tbz2?|txz)$/i.test(path))return skip();
   try{await write(path,input);}
   catch(error){writeFailed=true;throw error;}
   budget.files++;budget.written+=input.length;
   signal.throwIfAborted();
   return;
  }
  if(type==='unsupported'||depth>=maxDepth||budget.entries>=maxEntries||budget.bytes>=maxExpanded)return skip();
  try{
   if(type==='zip')return await zip(input,path,depth+1);
   if(type==='tar')return await tar(input,path,depth+1);
   budget.entries++;
   const body=await decode(input,type,maxFile,budget,signal);
   const child=format(body);
   // A tar.gz is a single named directory. Ignore gzip FNAME (it need not
   // be a safe name), deriving single-file names from the enclosing entry.
   if(child==='tar'||child==='zip')return await visit(body,path,depth+1);
   const name=path.split('/').at(-1)!.replace(/\.(?:gz|gzip|zst|zstd)$/i,'')||'content';
   const target=destination(path,name);
   if(!target)return skip();
   await visit(body,target,depth+1);
  }catch(error){
   signal.throwIfAborted();
   if(writeFailed)throw error;
   skip();
  }
 }
 async function zip(input:Buffer,parent:string,depth:number){
  const {selected}=zipDirectory(input,{maxEntries:maxEntries-budget.entries,maxArchive:maxArchiveBytes,maxFile,maxExpanded,
   accept:()=>true,tooLarge:()=>Error(),zip64:true,skipInvalid(){budget.entries++;skip();}});
  budget.entries+=selected.length;
  let end=0,index=0;
  for(const entry of selected){
   if(++index%64===0)await setImmediate(undefined,{signal});
   signal.throwIfAborted();
   if(entry.local<end){skip();continue;}
   end=entry.stop;
   if(entry.folder)continue;
   const name=destination(parent,zipName(entry.name));
   if(!name||entry.size>maxExpanded-budget.bytes){skip();continue;}
   let body=entry.data;
   if(entry.method===8){
    try{body=await decode(entry.data,'deflate',entry.size,budget,signal);}
    catch{signal.throwIfAborted();skip();continue;}
   }else budget.bytes+=body.length;
   if(body.length!==entry.size||crc32(body)!==entry.crc){skip();continue;}
   await visit(body,name,depth);
  }
 }
 async function tar(input:Buffer,parent:string,depth:number){
  const reader=extract(),entries=reader[Symbol.asyncIterator]();
  reader.end(input);
  for await(const entry of entries){
   if(budget.entries>=maxEntries)return skip();
   if(++budget.entries%64===0)await setImmediate(undefined,{signal});
   signal.throwIfAborted();
   const {name,size,type,linkname}=entry.header;
   const ordinary=(type==='file'||type==='contiguous-file')&&!linkname;
   const target=ordinary&&destination(parent,name);
   const valid=target&&size!==undefined&&Number.isSafeInteger(size)&&size>=0&&size<=maxFile&&size<=maxExpanded-budget.bytes;
   // Drain even a rejected entry to release tar-stream's next header.
   const chunks:Buffer[]=[];
   let length=0;
   for await(const chunk of entry){
    signal.throwIfAborted();
    if(valid){length+=chunk.length;chunks.push(chunk);}
   }
   if(type==='directory')continue;
   if(!valid||!target||length!==size){skip();continue;}
   budget.bytes+=length;
   await visit(chunks.length===1?chunks[0]!:Buffer.concat(chunks,length),target,depth);
  }
 }
 signal.throwIfAborted();
 if(data.length>maxArchiveBytes)return skip();
 await visit(data,'',0);
}
