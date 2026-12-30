// Walk the ZIP directory, including ZIPs written with data descriptors.
// Return byte slices only. Callers decide which ordinary files to decode.
interface ZipLimits {
 maxEntries:number;maxFile:number;maxExpanded:number;maxArchive:number;
 accept:(basename:string)=>boolean;tooLarge:()=>Error;
 // Only for extraction that can report incomplete results. Directory
 // corruption still invalidates the whole ZIP, individual entries may fail.
 skipInvalid?:()=>void;
 zip64?:boolean;
}
// Small single-volume ZIP64 packages only. Every supported offset, length
// and count fits in 32 bits. Reject larger values before converting them.
function wide(data:Buffer,offset:number){
 if(data.readUInt32LE(offset+4))throw Error();
 return data.readUInt32LE(offset);
}
const sentinel=0xffffffff;
function sizes(extra:Buffer,size:number,packed:number,local=0){
 for(let pos=0;pos+4<=extra.length;){
  const id=extra.readUInt16LE(pos),end=pos+4+extra.readUInt16LE(pos+2);
  if(end>extra.length)throw Error();
  if(id===1){
   const fields=extra.subarray(pos+4,end);
   let index=0;
   const read=(value:number)=>value===sentinel?wide(fields,8*index++):value;
   return {size:read(size),packed:read(packed),local:read(local)};
  }
  pos=end;
 }
 throw Error();
}
export function zipDirectory(zip:Buffer,{maxEntries,maxFile,maxExpanded,maxArchive,accept,tooLarge,skipInvalid,zip64}:ZipLimits){
 let end=zip.length-22;
 while(end>=0&&end>=zip.length-22-65535){
  if(zip.readUInt32LE(end)===0x06054b50&&end+22+zip.readUInt16LE(end+20)===zip.length)break;
  end--;
 }
 if(end<0||end<zip.length-22-65535||zip.readUInt32LE(end+4)!==0)throw Error();
 let count=zip.readUInt16LE(end+10),directory=zip.readUInt32LE(end+16),dirSize=zip.readUInt32LE(end+12);
 const sameCount=count===zip.readUInt16LE(end+8);
 if(zip64&&directory+dirSize!==end&&end>=76){
  const locator=end-20,record=wide(zip,locator+8);
  if(zip.readUInt32LE(locator)!==0x07064b50||zip.readUInt32LE(locator+4)||zip.readUInt32LE(locator+16)!==1||
     record+56>locator||zip.readUInt32LE(record)!==0x06064b50||record+12+wide(zip,record+4)!==locator||
     wide(zip,record+16)!==0||wide(zip,record+24)!==wide(zip,record+32))throw Error();
  count=wide(zip,record+32);dirSize=wide(zip,record+40);directory=wide(zip,record+48);end=record;
 }
 if(count>maxEntries)throw tooLarge();
 if(!sameCount||directory+dirSize!==end)throw Error();
 const selected=[];
 let pos=directory,total=0,compressed=0,knownOnly=true;
 for(let i=0;i<count;i++){
  if(pos+46>end||zip.readUInt32LE(pos)!==0x02014b50||zip.readUInt16LE(pos+34)!==0)throw Error();
  const flags=zip.readUInt16LE(pos+8),method=zip.readUInt16LE(pos+10),crc=zip.readUInt32LE(pos+16);
  let packed=zip.readUInt32LE(pos+20),size=zip.readUInt32LE(pos+24),local=zip.readUInt32LE(pos+42);
  const attrs=zip.readUInt32LE(pos+38),mode=attrs>>>28,length=zip.readUInt16LE(pos+28);
  const name=zip.subarray(pos+46,pos+46+length);
  const extra=pos+46+length,extraEnd=extra+zip.readUInt16LE(pos+30);
  pos=extraEnd+zip.readUInt16LE(pos+32);
  if(pos>end)throw Error();
  if(length>4096){
   if(!skipInvalid)throw Error();
   knownOnly=false;skipInvalid();continue;
  }
  const wideSizes=zip64&&(packed===sentinel||size===sentinel);
  if(wideSizes||zip64&&local===sentinel){
   try{({size,packed,local}=sizes(zip.subarray(extra,extraEnd),size,packed,local));}
   catch(error){if(!skipInvalid)throw error;knownOnly=false;skipInvalid();continue;}
  }
  const path=name.toString('latin1').replaceAll('\\','/');
  const folder=path.endsWith('/')||mode===4||!!(attrs&16);
  if(!path||/^\/|^[a-z]:|\x00|(?:^|\/)\.\.(?:\/|$)/i.test(path)||
     (mode&&mode!==(folder?4:8))||(folder?size!==0:!accept(path.slice(path.lastIndexOf('/')+1)))){
   knownOnly=false;skipInvalid?.();
   continue;
  }
  try{
   if(size>maxFile||total+size>maxExpanded||compressed+packed>maxArchive)throw tooLarge();
   if((flags&~0x080e)||(method!==0&&method!==8))throw Error();
   // Some streaming writers set the data-descriptor bit only in the local header.
   if(local+30>directory||zip.readUInt32LE(local)!==0x04034b50||((zip.readUInt16LE(local+6)^flags)&~8)!==0||
      zip.readUInt16LE(local+8)!==method||zip.readUInt16LE(local+26)!==length||
      !zip.subarray(local+30,local+30+length).equals(name))throw Error();
   const start=local+30+length+zip.readUInt16LE(local+28);
   if(start+packed>directory||(!method&&packed!==size))throw Error();
   let stop=start+packed,fields=local+14;
   let localPacked=zip.readUInt32LE(fields+4),localSize=zip.readUInt32LE(fields+8);
   const wideLocal=zip64&&(localPacked===sentinel||localSize===sentinel);
   if((flags|zip.readUInt16LE(local+6))&8){
    fields=stop+(zip.readUInt32LE(stop)===0x08074b50?4:0);
    const large=wideSizes||wideLocal||zip64&&zip.readUInt16LE(local+4)>=45&&fields+20<=directory&&
     zip.readBigUInt64LE(fields+4)===BigInt(packed)&&zip.readBigUInt64LE(fields+12)===BigInt(size);
    stop=fields+(large?20:12);
    if(stop>directory)throw Error();
    localPacked=large?wide(zip,fields+4):zip.readUInt32LE(fields+4);
    localSize=large?wide(zip,fields+12):zip.readUInt32LE(fields+8);
   }else if(wideLocal){
    ({packed:localPacked,size:localSize}=sizes(zip.subarray(local+30+length,start),localSize,localPacked));
   }
   if(zip.readUInt32LE(fields)!==crc||localPacked!==packed||localSize!==size)throw Error();
   selected.push({name,folder,local,stop,data:zip.subarray(start,start+packed),method,crc,size});
   total+=size;compressed+=packed;
  }catch(error){
   if(!skipInvalid)throw error;
   knownOnly=false;skipInvalid();
  }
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
