// Walk the ZIP32 directory, including ZIPs written with data descriptors.
// Return byte slices only. Callers decide which ordinary files to decode.
interface ZipLimits {
 maxEntries:number;maxFile:number;maxExpanded:number;maxArchive:number;
 accept:(basename:string)=>boolean;tooLarge:()=>Error;
}
export function zipDirectory(zip:Buffer,{maxEntries,maxFile,maxExpanded,maxArchive,accept,tooLarge}:ZipLimits){
 let end=zip.length-22;
 while(end>=0&&end>=zip.length-22-65535){
  if(zip.readUInt32LE(end)===0x06054b50&&end+22+zip.readUInt16LE(end+20)===zip.length)break;
  end--;
 }
 if(end<0||end<zip.length-22-65535||zip.readUInt32LE(end+4)!==0)throw Error();
 const count=zip.readUInt16LE(end+10),directory=zip.readUInt32LE(end+16);
 if(count>maxEntries)throw tooLarge();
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
     (mode&&mode!==(folder?4:8))||(folder?size!==0:!accept(path.slice(path.lastIndexOf('/')+1)))){
   knownOnly=false;
   continue;
  }
  total+=size;compressed+=packed;
  if(size>maxFile||total>maxExpanded||compressed>maxArchive)throw tooLarge();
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
  selected.push({name,folder,local,stop,data:zip.subarray(start,start+packed),method,crc,size});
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
