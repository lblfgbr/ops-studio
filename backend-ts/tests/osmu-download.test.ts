import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {zipSync} from 'fflate';
import {archiveResponse,archiveStatus,verifyDownload} from '../src/modules/osmu/download.js';

const origin='https://management.invalid:31945';
const zip='log_20261224155424.006.zip',other='log_20261224155424.007.zip';
const direct=origin+'/files/'+zip+'?token=private',blob='blob:'+origin+'/private';
const mismatch={error:'file_mismatch'};

test('下载事件只接受管理面本身的 HTTPS 直链和有标识的同源 Blob',()=>{
 for(const url of [direct,blob]){
  assert.deepEqual(verifyDownload(url,origin,zip,zip,[]),{blob:url===blob,name:'exact'});
 }
 for(const prefix of ['','blob:']){
  for(const url of ['https://foreign.invalid:31945/id','https://management.invalid/id','https://management.invalid:31945.evil.invalid/id',
   'https://user:pass@management.invalid:31945/id','http://management.invalid:31945/id','file:///private','data:application/zip,private']){
   assert.deepEqual(verifyDownload(prefix+url,origin,zip,zip,[]),{error:'download_origin'});
  }
 }
 for(const url of ['blob:null/id','blob:'+origin+'/','blob:'+blob,'about:blank','']){
  assert.deepEqual(verifyDownload(url,origin,zip,zip,[]),{error:'download_origin'});
 }
});

test('下载允许编码、大小写和浏览器副本后缀，不模糊匹配任务时间戳',()=>{
 for(const value of [zip.toUpperCase(),zip.replace('.006','%2E006'),zip.replace('.zip',' (1).zip'),zip.replace('.zip','%20(212).ZIP')]){
  assert.deepEqual(verifyDownload(blob,origin,value,zip,[]),{blob:true,name:'renamed'});
 }
 assert.deepEqual(verifyDownload(blob,origin,'e%CC%81.zip','é.zip',[]),{blob:true,name:'renamed'});
 for(const value of [other,zip.replace('.006',''),zip.replace('.zip',' (0).zip'),zip+'.exe','other.zip','%2F'+zip,zip+'%00','%FE.zip','']){
  assert.deepEqual(verifyDownload(direct,origin,value,zip,[{matches:true,size:64}]),mismatch);
  assert.deepEqual(verifyDownload(blob,origin,value,zip,[{matches:true,size:64}]),mismatch);
 }
});

function response(url:string,headers:Record<string,string>,status=200){
 return archiveResponse({url:()=>url,status:()=>status,headers:()=>headers},origin,zip);
}

test('通用名直链必须匹配路径，Blob 必须有且只有一份匹配文件响应',()=>{
 const proof={matches:true,size:1234};
 for(const name of ['download.zip','file','47fd3edf-c341-4787-8c00-6b5b4fd9bc32.zip']){
  assert.deepEqual(verifyDownload(direct,origin,name,zip,[]),{blob:false,name:'generic'});
  assert.deepEqual(verifyDownload(origin+'/get?file='+zip,origin,name,zip,[proof]),mismatch);
  assert.deepEqual(verifyDownload(blob,origin,name,zip,[proof]),{blob:true,name:'generic',size:1234});
  for(const evidence of [[],[proof,proof],[{matches:false,size:1234}]]){
   assert.deepEqual(verifyDownload(blob,origin,name,zip,evidence),mismatch);
  }
 }
});

test('同源响应只保留包名核对结果和未压缩传输长度，忽略网页、重定向和其他来源',()=>{
 const endpoint=origin+'/api?token=private';
 const headers={'content-type':'application/zip; charset=utf-8','content-length':'1234'};
 assert.deepEqual(response(direct,headers),{matches:true,size:1234});
 for(const disposition of ['attachment; filename="'+zip+'"',"attachment; filename*=UTF-8''"+zip.replace('.006','%2E006')]){
  assert.deepEqual(response(endpoint,{'content-disposition':disposition,'content-length':'1234'}),{matches:true,size:1234});
 }
 assert.deepEqual(response(direct,{...headers,'content-disposition':'attachment; filename='+other}),{matches:false,size:1234});
 assert.deepEqual(response(endpoint,{...headers,'content-disposition':"attachment; filename="+other+"; filename*=UTF-8''"+zip}),{matches:false,size:1234});
 assert.deepEqual(response(direct,{...headers,'content-encoding':'gzip'}),{matches:true,size:undefined});
 assert.deepEqual(response(direct,{...headers,'content-length':'invalid'}),{matches:true,size:undefined});
 assert.equal(response(direct,headers,302),undefined);
 assert.equal(response(direct,{'content-type':'text/html'}),undefined);
 assert.equal(response('https://foreign.invalid/'+zip,headers),undefined);
 assert.equal(response(blob,headers),undefined);
});

test('容器下载检查 ZIP 目录，不解压条目，拒绝伪包和残缺目录',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'osmu-zip-')),path=join(dir,'archive');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const verify=(bytes:Uint8Array,signal=new AbortController().signal)=>{
  writeFileSync(path,bytes);
  return archiveStatus(path,bytes.length,signal);
 };
 const valid=Buffer.from(zipSync({'inner.zip':Buffer.from('nested archive')},{comment:'private'}));
 assert.equal(await verify(valid),'valid');
 assert.equal(await verify(zipSync({})),'empty');
 const many=Object.fromEntries(Array.from({length:1400},(_,i)=>['service/'+i+'.log',Buffer.alloc(0)]));
 assert.equal(await verify(zipSync(many)),'valid');
 // Add a ZIP64 end record in front of the legacy directory trailer.
 const end=valid.length-22,wide=Buffer.alloc(76);
 wide.writeUInt32LE(0x06064b50,0);
 wide.writeBigUInt64LE(44n,4);
 wide.writeBigUInt64LE(1n,24);
 wide.writeBigUInt64LE(1n,32);
 wide.writeBigUInt64LE(BigInt(valid.readUInt32LE(end+12)),40);
 wide.writeBigUInt64LE(BigInt(valid.readUInt32LE(end+16)),48);
 wide.writeUInt32LE(0x07064b50,56);
 wide.writeBigUInt64LE(BigInt(end),64);
 wide.writeUInt32LE(1,72);
 const zip64=Buffer.concat([valid.subarray(0,end),wide,valid.subarray(end)]);
 assert.equal(await verify(zip64),'valid');
 zip64.writeBigUInt64LE(0xffffffffffffffffn,end+64);
 assert.equal(await verify(zip64),'invalid');
 const bad=Buffer.from(valid);
 bad[bad.indexOf(Buffer.from('504b0102','hex'))]=0;
 for(const bytes of [Buffer.from('no zip'),Buffer.alloc(50),valid.subarray(0,-1),bad]){
  assert.equal(await verify(bytes),'invalid');
 }
 await assert.rejects(verify(valid,AbortSignal.abort()),{name:'AbortError'});
});
