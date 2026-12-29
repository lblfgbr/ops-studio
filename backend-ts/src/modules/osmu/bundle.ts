import {Readable} from 'node:stream';
import {ZipFile} from 'yazl';
import {maxArchiveBytes} from './browser.js';
import {productList} from './product-name.js';

type Entry={product?:string;filename:string;size?:number;open:()=>Promise<Readable>};
const badArchive=()=>Error('日志包已变化或不可访问，请重新采集');
const safeFile=/^(?:log_\d{14}(?:\.\d{1,6})?|logs)\.zip$/i;

// 一个下载对应一个服务。只有命中多个产品时才按产品建目录。
export function bundleLogs(createdAt:string,diagnostic:string,entries:Entry[]):Readable{
 const mtime=new Date(createdAt);
 const flat=entries.length===1&&entries[0]!.product===undefined;
 if(!entries.length||!Number.isFinite(mtime.getTime())||
   !flat&&!productList.safeParse(entries.map(entry=>entry.product)).success||
   entries.some(({filename,size})=>!safeFile.test(filename)||
    size!==undefined&&(!Number.isSafeInteger(size)||size<=0||size>maxArchiveBytes)))throw badArchive();
 const stamp=new Date(mtime.getTime()+8*3600_000).toISOString().replace(/\D/g,'');
 const micros=(createdAt.match(/\.\d{3}(\d{1,3})/)?.[1]??'').padEnd(3,'0');
 const root='probe_'+stamp.slice(0,8)+'_'+stamp.slice(8,14)+'_'+stamp.slice(14)+micros+'/';

 // yazl 逐项读取且自动处理超过 4 GiB 的 ZIP64 偏移。预先核对所有路径，
 // 直到输出流需要下一个条目时才打开文件，客户端断开时关闭正在读取的文件。
 const zip=new ZipFile(),output=zip.outputStream;
 if(!(output instanceof Readable))throw badArchive();
 let active:Readable|undefined;
 const fail=()=>output.destroy(badArchive());
 zip.on('error',fail);
 output.once('close',()=>active?.destroy());
 const contents=async function*(entry:Entry){
  if(output.destroyed)return;
  const source=await entry.open();
  active=source;
  try{
   if(output.destroyed)return;
   let bytes=0;
   for await(const chunk of source){
    if(!(chunk instanceof Uint8Array))throw badArchive();
    bytes+=chunk.byteLength;
    if(bytes>(entry.size??maxArchiveBytes))throw badArchive();
    yield chunk;
   }
   if(!bytes||entry.size!==undefined&&bytes!==entry.size)throw badArchive();
  }finally{
   active=undefined;
   source.destroy();
  }
 };
 const options={mtime,mode:0o100600,compress:false};
 zip.addBuffer(Buffer.from(diagnostic),root+'diagnostic.txt',options);
 for(const entry of entries){
  const stream=Readable.from(contents(entry),{objectMode:false});
  stream.on('error',fail);
  zip.addReadStream(stream,root+(entry.product?entry.product+'/':'')+entry.filename,options);
 }
 zip.end();
 return output;
}
