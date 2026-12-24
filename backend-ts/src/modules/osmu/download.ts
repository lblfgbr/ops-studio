import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {MIMEType} from 'node:util';
import type {Response} from 'playwright-core';

export type ArchiveResponse={matches:boolean;size:number|undefined};
type Identity={error:'download_origin'|'file_mismatch'}|{
 blob:boolean;name:'exact'|'renamed'|'generic';size?:number|undefined;
};

// Blob URLs inherit the creator's origin. Check the inner HTTPS URL explicitly:
// URL.username on the outer blob: URL never reveals nested credentials.
function source(url:string,origin:string){
 const blob=url.startsWith('blob:'),inner=blob?url.slice(5):url;
 if(!inner.startsWith('https://')||!URL.canParse(inner))return;
 const parsed=new URL(inner);
 if(parsed.origin!==origin||parsed.username||parsed.password||blob&&!/[^/]/.test(parsed.pathname))return;
 return {blob,pathName:parsed.pathname.split('/').at(-1)??''};
}

// Comparison only. A remote name is never used to form a local path.
function normalized(name:string){
 try{
  const value=decodeURIComponent(name).trim().normalize('NFC').toLowerCase();
  return /[/\\:\x00-\x1f\x7f\ufffd]/.test(value)?'':value;
 }catch{return '';}
}

const logName=/^log_\d{14}(?:\.\d+)?\.zip$/;
const generic=/^(?:download|file|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?:\.zip)?$/;

// Keep only the match result and an optional size, never headers, URLs or bodies.
export function archiveResponse(response:Pick<Response,'url'|'status'|'headers'>,origin:string,expected:string):ArchiveResponse|undefined{
 const from=source(response.url(),origin);
 if(!from||from.blob||response.status()!==200)return;
 const headers=response.headers(),disposition=headers['content-disposition'];
 const mime=headers['content-type']?.split(';')[0]?.trim().toLowerCase()??'';
 if(!disposition&&!['application/zip','application/octet-stream','application/x-zip-compressed'].includes(mime))return;
 const wanted=normalized(expected),names=[normalized(from.pathName)];
 if(disposition){
  // Content-Disposition uses the same quoted parameter syntax as MIME types.
  const params=new MIMEType('application/'+disposition).params;
  const encoded=params.get('filename*')?.replace(/^utf-8'[^']*'/i,'');
  names.push(normalized(encoded??''),normalized(params.get('filename')??''));
 }
 const conflict=names.some(name=>logName.test(name)&&name!==wanted);
 const length=headers['content-length']??'';
 const size=!headers['content-encoding']&&/^\d{1,12}$/.test(length)?Number(length):undefined;
 return {matches:!!wanted&&!conflict&&names.includes(wanted),size};
}

export function verifyDownload(url:string,origin:string,suggested:string,expected:string,responses:ArchiveResponse[]):Identity{
 const from=source(url,origin);
 if(!from)return {error:'download_origin'};
 const {blob}=from,wanted=normalized(expected),actual=normalized(suggested);
 if(!actual||!wanted.endsWith('.zip'))return {error:'file_mismatch'};
 if(actual===wanted)return {blob,name:expected===suggested?'exact':'renamed'};
 const base=actual.replace(/ \([1-9]\d{0,5}\)(?=\.zip$)/,'');
 if(base===wanted)return {blob,name:'renamed'};
 // A generic suggestion needs independent evidence. Never replace a conflicting
 // task name with the requested name, even if its URL contains that name.
 if(generic.test(base)){
  if(!blob&&normalized(from.pathName)===wanted)return {blob,name:'generic'};
  if(blob&&responses.length===1&&responses[0]?.matches)
   return {blob,name:'generic',size:responses[0].size};
 }
 return {error:'file_mismatch'};
}

// Check the ZIP directory without expanding the archive or reading the whole
// 512 MiB download. The later summary pass has a smaller, separate size limit.
export async function archiveStatus(path:string,size:number,signal:AbortSignal){
 if(size<22)return 'invalid';
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 const read=async(offset:number,length:number)=>{
  signal.throwIfAborted();
  const data=Buffer.alloc(length);
  const {bytesRead}=await file.read(data,0,length,offset);
  return data.subarray(0,bytesRead);
 };
 try{
  const start=Math.max(0,size-22-65535),tail=await read(start,size-start);
  if(tail.length!==size-start)return 'invalid';
  let end=tail.length-22;
  while(end>=0&&(tail.readUInt32LE(end)!==0x06054b50||end+22+tail.readUInt16LE(end+20)!==tail.length))end--;
  if(end<0||tail.readUInt32LE(end+4)!==0||tail.readUInt16LE(end+8)!==tail.readUInt16LE(end+10))return 'invalid';
  let count=tail.readUInt16LE(end+10),dirSize=tail.readUInt32LE(end+12),directory=tail.readUInt32LE(end+16);
  let limit=start+end;
  // A ZIP64 writer can emit a wide directory even below the 512 MiB limit.
  // Offsets and record counts must still fit the actual single-volume file.
  if(directory+dirSize!==limit&&limit>=76){
   const locator=await read(limit-20,20);
   if(locator.length!==20||locator.readUInt32LE(0)!==0x07064b50||locator.readUInt32LE(4)||locator.readUInt32LE(16)!==1)return 'invalid';
   const offset=Number(locator.readBigUInt64LE(8));
   if(offset>limit-76)return 'invalid';
   const header=await read(offset,56);
   if(header.length!==56||header.readUInt32LE(0)!==0x06064b50||header.readBigUInt64LE(16)!==0n||
      offset+Number(header.readBigUInt64LE(4))+32!==limit||header.readBigUInt64LE(24)!==header.readBigUInt64LE(32))return 'invalid';
   count=Number(header.readBigUInt64LE(32));
   dirSize=Number(header.readBigUInt64LE(40));
   directory=Number(header.readBigUInt64LE(48));
   limit=offset;
  }
  if(directory+dirSize!==limit)return 'invalid';
  if(!count)return directory===0&&dirSize===0?'empty':'invalid';
  if(directory<30||dirSize<count*46)return 'invalid';
  const first=await read(0,4);
  if(first.length!==4||first.readUInt32LE(0)!==0x04034b50)return 'invalid';
  let pos=directory,buffer=Buffer.alloc(0),index=0;
  for(let i=0;i<count;i++){
   if(index+46>buffer.length){
    buffer=await read(pos,Math.min(65536,limit-pos));
    index=0;
   }
   if(index+46>buffer.length||buffer.readUInt32LE(index)!==0x02014b50||
      buffer.readUInt32LE(index+42)+30>directory)return 'invalid';
   const length=46+buffer.readUInt16LE(index+28)+buffer.readUInt16LE(index+30)+buffer.readUInt16LE(index+32);
   pos+=length;
   index+=length;
   if(pos>limit)return 'invalid';
  }
  return pos===limit?'valid':'invalid';
 }finally{await file.close();}
}
