import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test,{type TestContext} from 'node:test';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import {strToU8,zipSync} from 'fflate';
import {TaskStore} from '../src/platform/store.js';
import {analysisRoutes} from '../src/modules/issues/analysis.js';

const api='/api/issues/analysis',receipts='issue-analysis-log';
const ticket={title:'批量请求超时',moduleName:'查询',dependencies:[{name:'Query'}]};
const item={id:'LOCAL000001',branch:'main',repositories:['Query'],materials:{services:[]}};
const sample=new Blob(['ERROR timeout token=secret-value\nINFO']);
function form(target:object=item){
 const data=new FormData();
 data.append('target',JSON.stringify(target));
 return data;
}
async function fixture(t:TestContext,read=()=>ticket){
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();});
 await app.register(multipart);
 const analysis=analysisRoutes(app,store,read,new AbortController().signal,{logs:undefined});
 const preview=(payload:object)=>app.inject({method:'POST',url:api+'/preview',payload});
 const enable=(logs:boolean)=>app.inject({method:'PUT',url:api,payload:{logs,repository:true,knowledge:true}});
 async function upload(data:FormData){
  const body=new Response(data);
  return app.inject({method:'POST',url:api+'/upload',headers:{'content-type':body.headers.get('content-type')!},
   payload:Buffer.from(await body.arrayBuffer())});
 }
 return {app,store,preview,enable,upload,...analysis};
}

test('本地问题单无需服务、环境或网关即可上传，按上传项统计并只保存聚合摘要',async t=>{
 const {app,preview,upload,store,prepare,collect,collection,enable}=await fixture(t);
 const {canUpload,canFetch,canCollect}=(await preview(item)).json();
 assert.deepEqual([canUpload,canFetch,canCollect],[true,false,false]);
 const data=form();
 data.append('files',sample,'private-folder/local.log');
 const archive=zipSync({'private-a.log':strToU8('INFO'),'private-b.log':strToU8('ERROR')});
 data.append('files',new Blob([new Uint8Array(archive)]),'private.zip');
 data.append('files',sample,'private.png');
 // HTTP closes the incoming stream before the async ZIP inspection finishes.
 const origin=await app.listen({host:'127.0.0.1',port:0});
 const response=await fetch(origin+api+'/upload',{method:'POST',body:data});
 const body=await response.text();
 assert.equal(response.status,200,body);
 assert.equal(response.headers.get('cache-control'),'no-store');
 const {logId,log}=JSON.parse(body);
 assert.deepEqual(log,{source:'upload',files:2,skipped:1,summary:log.summary});
 assert.match(log.summary,/3 个文本文件.*ERROR 2 行.*超时 1 行/);
 const records=store.records<{expires:number}>(receipts);
 assert.equal(records.length,1);
 assert.ok(Math.abs(records[0]!.expires-Date.now()-15*60_000)<5000);
 assert.doesNotMatch(body+JSON.stringify(records),/private|local\.log|secret-value|token=/);
 const choice={...item,materials:{services:[],logId}};
 const plan=prepare({...ticket,environmentLink:{state:'matched',id:1,name:'关联环境',type:'CONTAINER',match:'名称'}},choice);
 assert.deepEqual((await collect(plan)).log,log);
 assert.deepEqual(collection(plan,choice.materials),{source:'upload',included:true,files:2,skipped:1});
 for(const change of [{id:'DTS10001'},{branch:'release/27B'},{repositories:['Other']}]){
  assert.equal((await preview({...choice,...change})).statusCode,409);
 }
 assert.throws(()=>prepare({...ticket,title:'新标题'},choice),/重新获取/);
 await enable(false);
 assert.equal((await preview(item)).json().canUpload,false);
 assert.equal((await preview(choice)).statusCode,409);
 assert.equal((await upload(data)).statusCode,409);
 await enable(true);
 store.putRecord(receipts,logId,{...records[0],expires:0});
 assert.equal((await preview(choice)).statusCode,409);
});

test('日志上传必须先给出合法分析范围，拒绝额外字段、伪造回执和错配服务',async t=>{
 const {app,store,upload}=await fixture(t);
 assert.equal((await app.inject({method:'POST',url:api+'/upload',payload:item})).statusCode,400);
 const reversed=new FormData(),extra=form(),wrong=form(),malformed=new FormData();
 reversed.append('files',sample,'private.log');
 reversed.append('target',JSON.stringify(item));
 extra.append('files',sample,'private.log');
 extra.append('target',JSON.stringify(item));
 wrong.append('other',sample,'private.log');
 malformed.append('target','private');
 for(const data of [reversed,extra,wrong,malformed]){
  const result=await upload(data);
  assert.equal(result.statusCode,400,result.body);
  assert.doesNotMatch(result.body,/private|secret-value/);
 }
 for(const change of [{branch:''},{branch:'../main'},{materials:{}},{materials:{services:[],logId:randomUUID()}},
  {materials:{services:[],logSkip:'environment'}},{log:{source:'upload',files:1}}]){
  const data=form({...item,...change});
  data.append('files',sample,'private.log');
  assert.equal((await upload(data)).statusCode,400);
 }
 const mismatch=form({...item,materials:{services:['未关联服务']}});
 mismatch.append('files',sample,'private.log');
 assert.equal((await upload(mismatch)).statusCode,409);
 assert.deepEqual(store.records(receipts),[]);
});

test('没有可用日志返回 400，超过 100 项整批拒绝，不签发部分摘要',async t=>{
 const {upload,store}=await fixture(t);
 const invalid=form(),batch=form();
 invalid.append('files',new Blob([]),'empty.txt');
 invalid.append('files',sample,'private.zip');
 for(const data of [form(),invalid]){
  const result=await upload(data);
  assert.equal(result.statusCode,400,result.body);
  assert.match(result.json().message,/没有可用的日志/);
 }
 for(let i=0;i<101;i++)batch.append('files',sample,'private.log');
 const result=await upload(batch);
 assert.equal(result.statusCode,413,result.body);
 assert.match(result.json().message,/100/);
 assert.deepEqual(store.records(receipts),[]);
});

test('解析期间问题单变化，拒绝把日志挂到新范围',async t=>{
 let reads=0;
 const {store,upload}=await fixture(t,()=>++reads===1?ticket:{...ticket,title:'新问题'});
 const data=form();
 data.append('files',sample,'private.log');
 assert.equal((await upload(data)).statusCode,409);
 assert.deepEqual(store.records(receipts),[]);
});
