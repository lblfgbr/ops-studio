import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFileSync,lstatSync,mkdtempSync,readdirSync,rmSync,truncateSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {gzipSync} from 'node:zlib';
import {Zip,ZipDeflate,zipSync} from 'fflate';
import {maxArchiveBytes} from '../src/modules/osmu/browser.js';
import {inspectArchive,readEvidenceArchive,summarizeArchive} from '../src/modules/osmu/summary.js';

function fixture(t:TestContext){
 const dir=mkdtempSync(join(tmpdir(),'osmu-summary-')),file=join(dir,'private-test.zip');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const inspect=(archive:Uint8Array,signal=new AbortController().signal)=>{
  writeFileSync(file,archive);
  return inspectArchive(file,signal);
 };
 const read=async(archive:Uint8Array,signal?:AbortSignal)=>(await inspect(archive,signal)).summary;
 return {dir,file,read,inspect};
}

test('OSMU 按非空行统计本地多份日志，仅返回固定类别与计数',async t=>{
 const {dir,read}=fixture(t);
 const archive=zipSync({
  'private-host/app.log':Buffer.from('ERROR ERROR user=private-user secret=synthetic\r\njava.net.SocketTimeoutException: private-source\n  at PrivateClass.run(/path:90)\n'),
  'messages-20261220.gz':gzipSync('error connection refused 192.0.2.10\nINFO timed out\n'),
  'web/secret-name.LOG.1': [Buffer.from('异常 超时 超时\n  \nINFO 启动完成'),{level:0}],
  'notes.json':Buffer.from('ERROR secret'),
  'binary.log':Buffer.from('ERROR\x00hidden')
 },{comment:'private-comment'});
 const summary=await read(archive);
 assert.equal(summary,'OSMU 日志摘要（3 个文本文件，共 7 个非空行）。ERROR 2 行，异常 2 行，超时 3 行，连接故障 1 行。同一行可命中多类。');
 assert.deepEqual(readdirSync(dir),['private-test.zip']);
});

test('OSMU 支持流式 ZIP、UTF-16 和 GB18030，统计同一行的多类故障',async t=>{
 const {read}=fixture(t);
 const parts:Uint8Array[]=[];
 const zip=new Zip((error,data)=>{if(error)throw error;parts.push(data);});
 const first=new ZipDeflate('svc/STDERR');
 zip.add(first);
 first.push(Buffer.from('\ufeffERROR OutOfMemoryError\nENOSPC permission denied\nSSLHandshakeException deadlock\n','utf16le'),true);
 const second=new ZipDeflate('osmu.txt');
 zip.add(second);
 second.push(Buffer.from('d2ecb3a3b3accab1','hex'),true);
 zip.end();
 const summary=await read(Buffer.concat(parts));
 assert.equal(summary,'OSMU 日志摘要（2 个文本文件，共 4 个非空行）。ERROR 1 行，异常 2 行，超时 1 行，内存不足 1 行，磁盘空间不足 1 行，认证或权限错误 1 行，证书或握手错误 1 行，死锁 1 行。同一行可命中多类。');
});

test('OSMU 不使用条目名写文件，不跟随软链接，不展开嵌套 ZIP 或多层压缩',async t=>{
 const {dir,read}=fixture(t);
 const error=Buffer.from('ERROR synthetic');
 const nested=zipSync({'private.log':error});
 const archive=zipSync({
  'logs/../escape.log':error,'/absolute.txt':error,'C:\\test.log':error,
  'link.log':[error,{attrs:0xa1ff0000,os:3}],
  'inner.zip':nested,'other.log':nested,'nested.log.gz.gz':gzipSync(gzipSync(error)),
  'regular.out':Buffer.from('INFO service ready')
 });
 assert.equal(await read(archive),'OSMU 日志摘要（1 个文本文件，共 1 个非空行）。ERROR 0 行，异常 0 行，超时 0 行。同一行可命中多类。');
 assert.deepEqual(readdirSync(dir),['private-test.zip']);
});

test('OSMU 只对明确没有日志、全目录或全为空白日志的有效 ZIP 标记跳过',async t=>{
 const {inspect}=fixture(t);
 for(const data of [zipSync({}),zipSync({},{comment:'archive comment'}),zipSync({logs:{service:{}}}),
  zipSync({'empty.log':Buffer.alloc(0),'nested/messages':Buffer.from(' \t\r\n'),'app.log.1.gz':gzipSync('\n')})]){
  assert.deepEqual(await inspect(data),{summary:'',empty:true});
 }
 const present=await inspect(zipSync({'empty.log':Buffer.alloc(0),'ok.log':Buffer.from('INFO ready')}));
 assert.equal(present.empty,false);assert.ok(present.summary);
});

test('OSMU 不可读、包含未知文件、损坏或加密时不能误判为无日志',async t=>{
 const {file,inspect}=fixture(t);
 assert.equal(await summarizeArchive(file,new AbortController().signal),'');
 const archive=Buffer.from(zipSync({'one.log':Buffer.from('ERROR'),'two.log':Buffer.from('abc')},{level:0}));
 const damaged=Buffer.from(archive),encrypted=Buffer.from(archive);
 damaged[damaged.indexOf('abc')]=0;
 encrypted.writeUInt16LE(1,encrypted.lastIndexOf(Buffer.from('504b0102','hex'))+8);
 const badHeader=Buffer.from(zipSync({'empty.log':Buffer.alloc(0)}));
 badHeader.writeUInt32LE(1,22);
 const hidden=Buffer.concat([Buffer.from('unknown bytes'),zipSync({})]);
 hidden.writeUInt32LE(hidden.length-22,hidden.length-6);
 for(const data of [zipSync({'empty.log':Buffer.from(' \r\n\t'),'db.bin':Buffer.alloc(0)}),
  zipSync({'binary.log':Buffer.from([0,1,2])}),zipSync({'nested.zip':zipSync({})}),badHeader,hidden,
  zipSync({'logs.log.gz':Buffer.from('private bytes')}),Buffer.from('invalid zip'),damaged,encrypted,archive.subarray(0,-1)]){
  assert.deepEqual(await inspect(data),{summary:'',empty:false});
 }
});

test('OSMU 限制压缩包、目录、条目和行数，解压不能仅依赖声明的大小',async t=>{
 const {file,inspect}=fixture(t);
 const unknown={summary:'',empty:false};
 writeFileSync(file,'');
 truncateSync(file,64*1024*1024+1);
 assert.deepEqual(await inspectArchive(file,new AbortController().signal),unknown);
 const entries=Object.fromEntries(Array.from({length:513},(_,i)=>[i+'.log',Buffer.from('ERROR')]));
 assert.deepEqual(await inspect(zipSync(entries)),unknown);
 const oversized=Buffer.alloc(8*1024*1024+1,65);
 assert.deepEqual(await inspect(zipSync({'large.log.gz':gzipSync(oversized)})),unknown);
 assert.deepEqual(await inspect(zipSync({'lines.log':Buffer.from('INFO\n'.repeat(200001))})),unknown);
 const forged=Buffer.from(zipSync({'log.txt':Buffer.from('ERROR\n'.repeat(5000))}));
 forged.writeUInt32LE(6,22);
 forged.writeUInt32LE(6,forged.lastIndexOf(Buffer.from('504b0102','hex'))+24);
 assert.deepEqual(await inspect(forged),unknown);
});

test('大于 64 MiB 的问题单原包不统计但保留完整指纹，超过下载限制不能读取',async t=>{
 const {file}=fixture(t),signal=new AbortController().signal;
 writeFileSync(file,'PK');
 truncateSync(file,64*1024*1024);
 appendFileSync(file,'tail');
 const info=lstatSync(file);
 const {digest,summary,empty}=await inspectArchive(file,signal,info);
 assert.ok(digest);
 assert.equal(summary,'');
 assert.equal(empty,false);
 const bytes=await readEvidenceArchive(file,signal,info,digest);
 assert.equal(bytes.length,info.size);
 assert.equal(bytes.subarray(0,2).toString(),'PK');
 assert.equal(bytes.subarray(-4).toString(),'tail');
 assert.equal(createHash('sha256').update(bytes).digest('hex'),digest);
 truncateSync(file,maxArchiveBytes+1);
 assert.deepEqual(await inspectArchive(file,signal,lstatSync(file)),{summary:'',empty:false});
 await assert.rejects(readEvidenceArchive(file,signal,lstatSync(file),digest));
});

test('OSMU 调用前及读取途中取消均继续传播中止信号',async t=>{
 const {read}=fixture(t);
 const archive=zipSync({'service.log':Buffer.from('INFO\n')});
 const controller=new AbortController();
 const pending=read(archive,controller.signal);
 controller.abort();
 await assert.rejects(pending,{name:'AbortError'});
 await assert.rejects(read(archive,controller.signal),{name:'AbortError'});
});
