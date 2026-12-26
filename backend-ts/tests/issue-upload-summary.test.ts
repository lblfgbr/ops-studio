import assert from 'node:assert/strict';
import test from 'node:test';
import {gzipSync} from 'node:zlib';
import {zipSync} from 'fflate';
import {summarizeUploads} from '../src/modules/osmu/summary.js';

const read=(...parts:[string,Uint8Array][])=>summarizeUploads((async function*(){
 for(const [name,data] of parts)yield {name,data:Buffer.from(data.buffer,data.byteOffset,data.byteLength)};
})(),new AbortController().signal);

test('本地日志按上传项报告成功数量，按压缩包内文本统计，任何名称、路径或原文均不进入摘要',async()=>{
 const zip=zipSync({
  'private-host/STDERR':Buffer.from('SSLHandshakeException private-certificate\n'),
  'rotated/service.LOG.1.gz':gzipSync('ERROR ERROR timeout secret=private-value'),
  '../escape.log':Buffer.from('ERROR'),
  'payload.bin':Buffer.from('ERROR')
 });
 const result=await read(['private-user.ZIP',zip],['messages-20261220.gz',gzipSync('INFO\nconnection refused')],
  ['stdout',Buffer.from('\ufeff异常 超时\n','utf16le')],['task.jsonl',Buffer.from('{"level":"ERROR","account":"private-name"}')],
  ['query.trace',Buffer.from(' \t\r\n')],['notes.pdf',Buffer.from('ERROR')]);
 assert.deepEqual(result,{files:4,skipped:2,summary:'本地日志摘要（5 个文本文件，共 6 个非空行）。ERROR 2 行，异常 2 行，超时 2 行，连接故障 1 行，证书或握手错误 1 行。同一行可命中多类。'});
});

test('本地日志排除无效文件和危险名称，损坏 ZIP 已扫描的条目不会混入其它文件的摘要',async()=>{
 const bad=Buffer.from(zipSync({'good.log':Buffer.from('ERROR'),'bad.log':Buffer.from('broken')},{level:0}));
 bad[bad.indexOf('broken')]=0;
 const unknown:[string,Uint8Array][]=[['broken.zip',bad],['blob.out',Buffer.from('ERROR\x00')],
  ['../escaped.txt',Buffer.from('ERROR')],['broken.log.gz',Buffer.from('ERROR')],['empty.zip',zipSync({})]];
 assert.deepEqual(await read(...unknown),{summary:'',files:0,skipped:5});
 assert.deepEqual(await read(...unknown,['current.txt',Buffer.from('INFO')]),
  {summary:'本地日志摘要（1 个文本文件，共 1 个非空行）。ERROR 0 行，异常 0 行，超时 0 行。同一行可命中多类。',files:1,skipped:5});
});

test('本地日志跨上传项限制总量和解压预算，普通日志不受 ZIP 单条目限制',async()=>{
 const limit={statusCode:413};
 const large=Buffer.alloc(9*1024*1024,10);
 large.write('INFO ready');
 assert.equal((await read(['app.log',large])).files,1);
 await assert.rejects(read(...Array<[string,Buffer]>(101).fill(['test.log',Buffer.alloc(0)])),limit);
 await assert.rejects(read(...Array<[string,Buffer]>(8).fill(['binary.bin',large])),limit);
 await assert.rejects(read(['long.out',Buffer.alloc(256*1024+1,65)]),limit);
 const compressed=gzipSync(large);
 await assert.rejects(read(...Array<[string,Buffer]>(8).fill(['large.gz',compressed])),limit);
 const archive=zipSync({'large.log.gz':compressed});
 await assert.rejects(read(['large.zip',archive]),limit);
 const entries=Object.fromEntries(Array.from({length:500},(_,i)=>[i+'.txt',Buffer.alloc(0)]));
 const zip=Buffer.from(zipSync(entries,{level:0}));
 await assert.rejects(read(...Array<[string,Buffer]>(5).fill(['logs.zip',zip])),limit);
});

test('本地日志上传流异常和取消不会生成局部摘要',async()=>{
 const controller=new AbortController();
 const fail=Error('读取中断');
 async function* parts(){
  yield {name:'test.log',data:Buffer.from('INFO')};
  throw fail;
 }
 await assert.rejects(summarizeUploads(parts(),controller.signal),e=>e===fail);
 async function* cancelled(){
  yield {name:'test.log',data:Buffer.from('ERROR')};
  controller.abort();
 }
 await assert.rejects(summarizeUploads(cancelled(),controller.signal),{name:'AbortError'});
 await assert.rejects(summarizeUploads(parts(),controller.signal),{name:'AbortError'});
});
