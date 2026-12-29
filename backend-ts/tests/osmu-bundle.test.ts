import assert from 'node:assert/strict';
import {once} from 'node:events';
import {PassThrough,Readable} from 'node:stream';
import {buffer} from 'node:stream/consumers';
import test from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {unzipSync,zipSync} from 'fflate';
import {bundleLogs} from '../src/modules/osmu/bundle.js';
import {maxProducts} from '../src/modules/osmu/product-name.js';

const created='2026-12-28T09:15:00.123456Z',root='probe_20261228_171500_123456/';
const filename='log_20261228171501.123.zip',diagnostic='运行日志\narchive_saved\n';
function entry(content:string){
 const zip=zipSync({'file.log':Buffer.from(content)});
 return {filename,size:zip.length,open:async()=>Readable.from([zip.subarray(0,7),zip.subarray(7)])};
}

test('OSMU 单产品下载按北京时间建目录，包含脱敏诊断和未重新压缩的原包',async()=>{
 const file=entry('one');
 const bundle=await buffer(bundleLogs('2026-12-27T18:00:59.001Z',diagnostic,[file]));
 const paths=unzipSync(bundle),folder='probe_20261228_020059_001000/';
 assert.deepEqual(Object.keys(paths),[folder+'diagnostic.txt',folder+filename]);
 assert.equal(Buffer.from(paths[folder+'diagnostic.txt']!).toString(),diagnostic);
 const original=await buffer(await file.open());
 assert.deepEqual(Buffer.from(paths[folder+filename]!),original);
 assert.ok(bundle.includes(original));
});

test('OSMU 多产品隔离同名原包，保留平台名和产品名',async()=>{
 const first=entry('first'),second=entry('second');
 const files=unzipSync(await buffer(bundleLogs(created,diagnostic,[{...first,product:'MAE-1'},{...second,product:'MAE-2'}])));
 assert.deepEqual(Object.keys(files),[root+'diagnostic.txt',root+'MAE-1/'+filename,root+'MAE-2/'+filename]);
 assert.deepEqual(Buffer.from(files[root+'MAE-1/'+filename]!),await buffer(await first.open()));
 assert.deepEqual(Buffer.from(files[root+'MAE-2/'+filename]!),await buffer(await second.open()));
});

test('OSMU 下载在打开任何原包前拒绝不安全的名称、冲突路径和超限条目',()=>{
 let calls=0;
 const file={filename,open:async()=>{calls++;return Readable.from([]);}};
 const first={...file,product:'MAE-1'};
 for(const product of ['','..','../A','a/b','a\\b','a:b','MAE-1','mae-1','diagnostic.txt','Diagnostic.TXT']){
  assert.throws(()=>bundleLogs(created,diagnostic,[first,{...file,product}]));
 }
 for(const name of ['../'+filename,'logs.zip/other','report.txt','log_20261228171501.zip\\..','D:logs.zip']){
  assert.throws(()=>bundleLogs(created,diagnostic,[{...file,filename:name}]));
 }
 for(const size of [0,-1,NaN,512*1024*1024+1])assert.throws(()=>bundleLogs(created,diagnostic,[{...file,size}]));
 assert.throws(()=>bundleLogs(created,diagnostic,[]));
 assert.throws(()=>bundleLogs(created,diagnostic,[first,file]));
 assert.throws(()=>bundleLogs(created,diagnostic,Array.from({length:maxProducts+1},(_,i)=>({...file,product:'MAE-'+i}))));
 assert.equal(calls,0);
});

test('OSMU 下载中打开失败、读取失败或原包大小变化时中止且不泄漏路径',async()=>{
 const broken=async function*(){yield Buffer.from('1');throw Error('private-path');};
 for(const open of [async()=>{throw Error('private-path');},async()=>Readable.from(broken()),
  async()=>Readable.from([]),async()=>Readable.from([Buffer.from('1')]),async()=>Readable.from([Buffer.from('123')])]){
  await assert.rejects(buffer(bundleLogs(created,diagnostic,[{filename,open,size:2}])),error=>{
   assert.ok(error instanceof Error);
   assert.doesNotMatch(error.message,/private-path/);
   return true;
  });
 }
});

test('OSMU 下载按需打开原包，客户端断开时关闭当前流，未开始的文件不读取',async()=>{
 const source=new PassThrough();
 let opened=false;
 const stream=bundleLogs(created,diagnostic,[
  {filename,product:'MAE-1',open:async()=>source},
  {filename,product:'MAE-2',open:async()=>{opened=true;return Readable.from([]);}}
 ]);
 const closed=once(source,'close');
 source.write('first bytes');
 await new Promise<void>(resolve=>stream.on('data',(chunk:Buffer)=>{
  if(chunk.includes('first bytes'))resolve();
 }));
 stream.destroy();
 await closed;
 assert.ok(source.destroyed);
 assert.equal(opened,false);
});

test('OSMU 客户端在打开文件期间断开，稍后打开的原包也及时关闭',async()=>{
 const source=new PassThrough();
 const closed=once(source,'close');
 let release!:(value:Readable)=>void;
 const pending=new Promise<Readable>(resolve=>{release=resolve;});
 let opening!:()=>void;
 const opened=new Promise<void>(resolve=>{opening=resolve;});
 const stream=bundleLogs(created,diagnostic,[{filename,open:()=>{opening();return pending;}}]);
 stream.resume();
 await opened;
 stream.destroy();
 release(source);
 await closed;
 assert.ok(source.destroyed);
});

test('OSMU 客户端暂停下载时不预读整个原包',async()=>{
 let reads=0;
 const chunk=Buffer.alloc(128*1024);
 function* chunks(){
  for(;reads<128;reads++)yield chunk;
 }
 const source=Readable.from(chunks());
 const stream=bundleLogs(created,diagnostic,[{filename,open:async()=>source}]);
 await once(stream,'readable');
 await setImmediate();
 assert.ok(reads<128);
 const closed=once(source,'close');
 stream.destroy();
 await closed;
});
