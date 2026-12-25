import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import Fastify from 'fastify';
import {ZodError} from 'zod';
import {analysisRoutes} from '../src/modules/issues/analysis.js';
import {ScreenshotStore,type ScreenshotBlob} from '../src/modules/issues/screenshot-store.js';
import type {Job} from '../src/modules/osmu/jobs.js';
import {TaskStore} from '../src/platform/store.js';

const id='LOCAL000001';
test('本地单可预览分析资料并发起 OSMU 采集，采集摘要不能跨单使用',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();});
 app.setErrorHandler((error,_req,reply)=>error instanceof ZodError?reply.code(400).send({message:'输入无效'}):reply.send(error));
 const service='demo-service',moduleName='告警模块',repositories=['Demo'];
 const ticket={moduleName,title:'导出失败',occurredAt:'2026-12-24 08:20:00',dependencies:[{name:'Demo'}]};
 const selection={environmentId:1,start:'2026-12-24 08:00:00',end:'2026-12-24 09:00:00'};
 const item={id,branch:'main',repositories,materials:{services:[service]}};
 const job:Job={...selection,id:randomUUID(),createdAt:new Date().toISOString(),status:'finished',environment:'测试环境',
  items:[{service,state:'downloaded',message:'已采集',summary:'ERROR 1 行'}]};
 let scope:string|undefined;
 app.decorate('osmu',{
  available:()=>[{id:1,name:job.environment,url:'https://example.test'}],
  start(input:unknown,key:string){
   assert.deepEqual(input,{...selection,services:[service]});
   assert.ok(key);
   scope=key;
   return job;
  },
  read(jobId:string,key:string){
   assert.equal(jobId,job.id);
   assert.equal(key,scope);
   return job;
  }
 });
 const queried:string[]=[];
 const {prepare,collect}=analysisRoutes(app,store,()=>ticket,new AbortController().signal,{
  logs:async query=>{queried.push(query.id);return {total:1,errors:0,timeouts:0};}
 });
 store.putRecord('issue-analysis-links',moduleName,{moduleName,scopes:[{service,repositories,documents:[],folders:[]}]});
 const post=(route:string,payload:object)=>app.inject({method:'POST',url:'/api/issues/analysis/'+route,payload});
 for(const invalid of ['LOCAL1','LOCAL000001/../','local000001','LOCAL1234567890123']){
  assert.equal((await post('preview',{...item,id:invalid})).statusCode,400);
 }
 const preview=await post('preview',item);
 assert.equal(preview.statusCode,200,preview.body);
 assert.partialDeepStrictEqual(preview.json(),{available:[service],canCollect:true,canFetch:false});
 const gateway={...item,selection:{service,environment:'测试环境',minutes:5}};
 assert.equal((await post('logs',gateway)).statusCode,409);
 assert.equal((await post('logs',{...gateway,id:'DTS12345'})).statusCode,200);
 assert.deepEqual(queried,['DTS12345']);
 assert.equal((await post('osmu',{...item,selection})).statusCode,202);
 const receipt=await post('osmu/summary',{...item,jobId:job.id});
 assert.equal(receipt.statusCode,200,receipt.body);
 const choice={...item,materials:{...item.materials,logId:job.id}};
 assert.equal((await collect(prepare(ticket,choice))).log?.summary,service+' · ERROR 1 行');
 for(const other of ['LOCAL000002','DTS12345'])assert.throws(()=>prepare(ticket,{...choice,id:other}),/分析范围/);
});

test('本地问题单截图只能按所属单号读取，保留任务引用直到清除历史',t=>{
 const store=new TaskStore(':memory:'),screenshots=new ScreenshotStore(store);
 t.after(()=>store.close());
 const image:ScreenshotBlob={id:randomUUID(),mime:'image/png',data:Buffer.from('image')};
 store.putRecord('issue-data',id,{id});
 store.putRecord('issue-fix-input','run',{id});
 screenshots.replace(id,[image]);
 screenshots.capture(id,'run',[image.id]);
 screenshots.replace(id,[]);
 assert.deepEqual(screenshots.read(id,image.id)?.data,image.data);
 assert.equal(screenshots.read('DTS12345',image.id),undefined);
 assert.equal(screenshots.read('LOCAL000002',image.id),undefined);
 store.deleteRecord('issue-fix-input','run');
 assert.equal(screenshots.read(id,image.id),undefined);
});
