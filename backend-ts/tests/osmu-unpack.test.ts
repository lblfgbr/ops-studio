import assert from 'node:assert/strict';
import test from 'node:test';
import {Readable} from 'node:stream';
import {buffer} from 'node:stream/consumers';
import {gzipSync,zstdCompressSync} from 'node:zlib';
import {zipSync} from 'fflate';
import {pack,type Headers} from 'tar-stream';
import {ZipFile} from 'yazl';
import {zipDirectory} from '../src/infrastructure/zip.js';
import {unpackArchive,unpackBudget} from '../src/modules/osmu/unpack.js';

const signal=new AbortController().signal;
const zip=(files:Record<string,Uint8Array>)=>Buffer.from(zipSync(files));
async function tar(...files:[Headers,string|Buffer][]){
 const output=pack(),chunks:Buffer[]=[];
 for(const [header,body] of files)output.entry(header,body);
 output.finalize();
 for await(const chunk of output)chunks.push(chunk);
 return Buffer.concat(chunks);
}
async function unpack(data:Buffer,budget=unpackBudget()){
 const files=new Map<string,Buffer>();
 await unpackArchive(data,signal,async(path,body)=>{
  assert.ok(!files.has(path),'不得覆盖同名文件');
  files.set(path,body);
 },budget);
 return {files,budget};
}

test('解压带 ZIP64 尾记录的普通 ZIP，旧摘要与上传仍只接受 ZIP32',async()=>{
 const input=zip({'app.log':Buffer.from('text')}),end=input.length-22,wide=Buffer.alloc(76);
 wide.writeUInt32LE(0x06064b50,0);wide.writeBigUInt64LE(44n,4);
 wide.writeBigUInt64LE(1n,24);wide.writeBigUInt64LE(1n,32);
 wide.writeBigUInt64LE(BigInt(input.readUInt32LE(end+12)),40);
 wide.writeBigUInt64LE(BigInt(input.readUInt32LE(end+16)),48);
 wide.writeUInt32LE(0x07064b50,56);wide.writeBigUInt64LE(BigInt(end),64);wide.writeUInt32LE(1,72);
 const data=Buffer.concat([input.subarray(0,end),wide,input.subarray(end)]);
 assert.equal((await unpack(data)).files.get('app.log')?.toString(),'text');
 assert.throws(()=>zipDirectory(data,{maxEntries:10,maxArchive:10000,maxExpanded:10000,maxFile:10000,
  accept:()=>true,tooLarge:()=>Error()}));
 data.writeBigUInt64LE(0xffffffffffffffffn,end+64);
 assert.equal((await unpack(data)).budget.skipped,1);
});

test('ZIP64 本地扩展字段、中央目录和流式数据描述符按实际长度校验',async()=>{
 const data=zip({'local.log':Buffer.from('small')}),start=30+data.readUInt16LE(26);
 const extra=Buffer.alloc(20);
 extra.writeUInt16LE(1);extra.writeUInt16LE(16,2);
 extra.writeBigUInt64LE(BigInt(data.readUInt32LE(22)),4);
 extra.writeBigUInt64LE(BigInt(data.readUInt32LE(18)),12);
 data.writeUInt16LE(45,4);data.fill(0xff,18,26);data.writeUInt16LE(extra.length,28);
 data.writeUInt32LE(data.readUInt32LE(data.length-6)+extra.length,data.length-6);
 const local=Buffer.concat([data.subarray(0,start),extra,data.subarray(start)]);
 assert.equal((await unpack(local)).files.get('local.log')?.toString(),'small');
 const output=new ZipFile();
 output.addBuffer(local,'inner.zip',{forceZip64Format:true});
 output.addReadStream(Readable.from([Buffer.from('stream')]),'stream.log',{forceZip64Format:true});
 output.end({forceZip64Format:true,comment:'test'});
 const archive=await buffer(output.outputStream),result=await unpack(archive);
 assert.equal(result.files.get('inner.zip/local.log')?.toString(),'small');
 assert.equal(result.files.get('stream.log')?.toString(),'stream');
 assert.equal(result.budget.skipped,0);
 const descriptor=archive.lastIndexOf(Buffer.from('504b0708','hex'));
 assert.ok(descriptor>0);
 archive.writeUInt32LE(1,descriptor+12);
 const partial=await unpack(archive);
 assert.deepEqual([...partial.files.keys()],['inner.zip/local.log']);
 assert.equal(partial.budget.skipped,1);
});

test('按内容递归解包，保留每个叶子的路径和字节，不按日志扩展名或文本格式筛选',async()=>{
 const binary=Buffer.from([0,255,31,10,13,56]);
 const layer=await tar([{name:'./pod/原始数据'},binary],[{name:'other/empty.txt'},''],
  [{name:'inside'},zip({'a.json':Buffer.from('{}')})]);
 const archive=zip({
  'group/service.zip':zip({'pod/data.tgz':gzipSync(layer),'pod/app.log.gz':gzipSync('ERROR 原文')}),
  'group/metrics.zst':zstdCompressSync('metrics'),
  'group/trace':Buffer.from('plain')
 });
 const {files,budget}=await unpack(archive);
 assert.deepEqual([...files.keys()],['group/service.zip/pod/data.tgz/pod/原始数据','group/service.zip/pod/data.tgz/other/empty.txt',
  'group/service.zip/pod/data.tgz/inside/a.json','group/service.zip/pod/app.log.gz/app.log','group/metrics.zst/metrics','group/trace']);
 assert.deepEqual([...files.values()],[binary,Buffer.alloc(0),Buffer.from('{}'),Buffer.from('ERROR 原文'),Buffer.from('metrics'),Buffer.from('plain')]);
 assert.equal(budget.files,6);
 assert.equal(budget.skipped,0);
 assert.equal(budget.written,[...files.values()].reduce((sum,body)=>sum+body.length,0));
 assert.ok(budget.bytes>budget.written);
 assert.equal((await unpack(gzipSync(layer))).files.size,3);
 assert.equal((await unpack(zstdCompressSync(layer))).files.size,3);
 assert.equal((await unpack(gzipSync('outer'))).files.get('content')?.toString(),'outer');
});

test('每层都限制相对路径，跳过盘符、跨目录、设备名、链接与特殊文件，正常兄弟仍解开',async()=>{
 const bytes=Buffer.from('skip');
 const inner=await tar([{name:'../bad'},'bad'],[{name:'./C:/outside'},'bad'],
  [{name:'sym',type:'symlink',linkname:'/etc/shadow'},''],[{name:'hard',type:'link',linkname:'safe'},''],
  [{name:'fifo',type:'fifo'},''],[{name:'./valid/name. '},'bad'],[{name:'safe'},'safe']);
 const archive=zip({'../outside':bytes,'/absolute':bytes,'C:\\drive':bytes,'a\\..\\bad':bytes,
  'foo/nul.txt':bytes,'foo/ads:name':bytes,'ok\\inner.tar':inner,'regular':Buffer.from('safe')});
 const {files,budget}=await unpack(archive);
 assert.deepEqual([...files.keys()],['ok/inner.tar/safe','regular']);
 assert.equal(budget.skipped,12);
});

test('同名内包、大小写冲突及同名文件和目录不会覆盖或合并',async()=>{
 const one=zip({'a.log':Buffer.from('A')}),two=zip({'a.log':Buffer.from('B')});
 const {files,budget}=await unpack(await tar([{name:'log.zip'},one],[{name:'log.zip'},two],
  [{name:'log.zip/a.log'},'C'],[{name:'a'},'D'],[{name:'A'},'E'],[{name:'a/b'},'F']));
 assert.equal(new Set([...files.keys()].map(name=>name.toUpperCase())).size,6);
 assert.deepEqual([...files.values()].map(body=>body.toString()),['A','B','C','D','E','F']);
 assert.ok(!files.has('a/b'));
 assert.equal(budget.skipped,0);
});

test('损坏、加密、未支持格式与校验失败都计入跳过，严格 ZIP 调用仍拒绝整包',async()=>{
 const bytes=Buffer.from('data');
 const data=Buffer.from(zipSync({'hidden':bytes,'method':bytes,'crc':bytes,'link':bytes,
  'bad.gz':Buffer.from([31,139,8,0,0]),'bad.zip':Buffer.from('damaged'),
  'rar':Buffer.from('Rar!\x1a\x07\x01\x00'),'ok':bytes},{level:0}));
 const signature=Buffer.from('PK\x01\x02');
 let cursor=data.indexOf(signature);
 const flag=cursor;
 data.writeUInt16LE(1,flag+8);
 cursor=data.indexOf(signature,cursor+4);
 data.writeUInt16LE(99,cursor+10);
 cursor=data.indexOf(signature,cursor+4);
 const local=data.readUInt32LE(cursor+42);
 data[local+30+data.readUInt16LE(local+26)+data.readUInt16LE(local+28)]=88;
 cursor=data.indexOf(signature,cursor+4);
 data.writeUInt32LE(0xa0000000,cursor+38);
 assert.throws(()=>zipDirectory(data,{maxEntries:100,maxArchive:10000,maxExpanded:10000,maxFile:10000,
  accept:()=>true,tooLarge:()=>Error()}));
 const {files,budget}=await unpack(data);
 assert.deepEqual([...files.keys()],['ok']);
 assert.equal(budget.skipped,7);
 assert.equal(budget.entries,9);
});

test('结构损坏的内层 TAR 不影响外层其余文件，宣称超大单文件不会按声明分配内存',async()=>{
 const broken=await tar([{name:'lost'},'bad']);
 broken[0]=0;
 const data=zip({'huge':Buffer.from('small'),'malformed.tar':broken,'regular':Buffer.from('ok')});
 const central=data.indexOf(Buffer.from('PK\x01\x02'));
 data.writeUInt32LE(256*1024*1024+1,central+24);
 const {files,budget}=await unpack(data);
 assert.deepEqual([...files.keys()],['regular']);
 assert.equal(budget.skipped,2);
});

test('所有服务和中间层共享展开总量、条目数和嵌套深度上限',async()=>{
 let data=Buffer.from('nested');
 for(let i=0;i<8;i++)data=zip({'inside':data});
 const allowed=await unpack(data);
 assert.equal(allowed.files.size,1);
 const denied=await unpack(zip({'too-deep':data,'sibling':Buffer.from('keep')}));
 assert.deepEqual([...denied.files.keys()],['sibling']);
 assert.equal(denied.budget.skipped,1);
 const budget=unpackBudget();
 budget.entries=19999;
 await unpack(zip({'last':Buffer.from('last')}),budget);
 await unpack(zip({'overflow':Buffer.from('blocked')}),budget);
 assert.equal(budget.files,1);
 assert.equal(budget.entries,20000);
 assert.equal(budget.skipped,1);
 const shared=unpackBudget();
 shared.bytes=1024*1024*1024-100;
 await unpack(gzipSync(Buffer.alloc(50000)),shared);
 assert.equal(shared.bytes,1024*1024*1024);
 assert.equal(shared.skipped,1);
 assert.equal(shared.files,0);
 const directories=unpackBudget();
 directories.directories=19999;
 const final=await unpack(zip({'dir/a':Buffer.from('A'),'dir/b':Buffer.from('B'),'extra/c':Buffer.from('C')}),directories);
 assert.deepEqual([...final.files.keys()],['dir/a','dir/b']);
 assert.equal(directories.directories,20000);
 assert.equal(directories.skipped,1);
});

test('取消和写入错误会中止整个展开过程，不会被当成损坏条目吞掉',async()=>{
 const archive=zip({'layer':await tar([{name:'first'},'a'],[{name:'second'},'b']),'third':Buffer.from('c')});
 const controller=new AbortController(),budget=unpackBudget();
 await assert.rejects(unpackArchive(archive,controller.signal,async()=>controller.abort(),budget),{name:'AbortError'});
 assert.equal(budget.files,1);
 assert.equal(budget.skipped,0);
 await assert.rejects(unpackArchive(archive,controller.signal,async()=>assert.fail(),budget),{name:'AbortError'});
 await assert.rejects(unpackArchive(archive,signal,async()=>{throw Error('disk-full');},budget),/disk-full/);
 assert.equal(budget.skipped,0);
});
