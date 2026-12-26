import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {strToU8,zipSync} from 'fflate';
import Fastify from 'fastify';
import {ZodError} from 'zod';
import {SshOperations} from '../src/infrastructure/ssh.js';
import {EnvironmentService,environmentInput} from '../src/modules/environment/environment.js';
import {osmuRoutes} from '../src/modules/osmu/jobs.js';
import {TaskStore} from '../src/platform/store.js';
import {analysisRoutes} from '../src/modules/issues/analysis.js';
import type {EnvironmentLink} from '../src/modules/issues/issue-environment.js';

test('问题单按服务列表无人值守采集 OSMU 日志，仅可绑定当前分析范围内实际生成的统计摘要',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'analysis-osmu-'));
 const app=Fastify(),store=new TaskStore(':memory:'),environments=new EnvironmentService(store,new SshOperations());
 t.after(async()=>{await app.close();store.close();await rm(directory,{recursive:true,force:true});});
 app.setErrorHandler((error,_req,reply)=>error instanceof ZodError?reply.code(400).send({message:'输入无效'}):reply.send(error));
 const calls:{services:string[];unattended:boolean|undefined}[]=[];
 const osmu=osmuRoutes(app,store,environments,directory,async({services,update,path,unattended})=>{
  calls.push({services,unattended});
  for(const [index,name] of services.entries()){
   if(name==='portal-js')update(index,'skipped','没有匹配的日志');
   else if(name==='missing')update(index,'failed','查询失败');
   else{
    await writeFile(path(index),zipSync({'app.log':strToU8('ERROR timeout PRIVATE_LOG_LINE\n')}));
    update(index,'downloaded','已采集');
   }
  }
 });
 app.decorate('osmu',osmu);
 const link=(id:number):EnvironmentLink=>({state:'matched',match:'手动关联',name:'示例',type:'CONTAINER',id});
 const moduleName='示例模块',ticket={moduleName,environmentLink:link(1),occurredAt:'2026-01-02 03:40:00',versionCode:'27B',title:'异常',dependencies:[{name:'Probe'},{name:'Portal'}]};
 const {prepare,collection,collect}=analysisRoutes(app,store,()=>ticket,new AbortController().signal,{logs:undefined});
 const api='/api/issues/analysis';
 const post=(url:string,body:object)=>app.inject({url:api+url,method:'POST',payload:body});
 const put=(url:string,body:object)=>app.inject({url:api+url,method:'PUT',payload:body});
 const services=['portal-js','service-js','missing'];
 const item={id:'DTS123456',branch:'master',repositories:['Probe','Portal'],materials:{services}};
 const scopes=services.map((service,i)=>({service,repositories:[i===0?'Portal':'Probe'],documents:[],folders:[]}));
 assert.equal((await put('/bindings',{moduleName,scopes})).statusCode,200);
 assert.equal((await post('/preview',item)).json().canCollect,false);
 const env=environments.create(environmentInput.parse({releaseVersionId:1,type:'CONTAINER',name:'容器环境',host:'host.test',sshPort:22,
  password:'fixture',rootPassword:'fixture',managementPlaneUrl:'https://osmu.example.test',managementPlaneUser:'local-user',managementPlanePassword:'local-pwd'}));
 const preview=(await post('/preview',item)).json();
 assert.equal(preview.canCollect,true);
 assert.equal(preview.canFetch,false);
 assert.deepEqual(preview.available,services);
 const selection={environmentId:env.id,start:'2026-01-02 03:10:00',end:'2026-01-02 04:10:00'};
 const request={...item,selection};
 assert.equal((await post('/osmu',{...request,selection:{...selection,unattended:false}})).statusCode,400);
 assert.equal((await post('/osmu',{...request,selection:{...selection,services:['unsupported']}})).statusCode,400);
 assert.equal((await post('/osmu',{...request,materials:{services:['unsupported']}})).statusCode,409);
 assert.equal((await post('/osmu',{...request,repositories:['Probe']})).statusCode,409);
 assert.equal((await post('/osmu',{...request,materials:{services:[]}})).statusCode,409);
 assert.deepEqual(calls,[]);
 async function start(body:object){
  const res=await post('/osmu',body);
  assert.equal(res.statusCode,202,res.body);
  const id:string=res.json().job.id;
  for(let i=0;i<200&&osmu.read(id).status!=='finished';i++)await delay(10);
  assert.equal(osmu.read(id).status,'finished');
  return id;
 }
 const jobId=await start(request);
 assert.deepEqual(calls,[{services,unattended:true}]);
 const summary={...item,jobId};
 for(const change of [{id:'DTS99999'},{branch:'other'},{materials:{services:['service-js']}}]){
  assert.equal((await post('/osmu/summary',{...summary,...change})).statusCode,404);
 }
 assert.equal((await post('/osmu/summary',{...summary,summary:'tampered'})).statusCode,400);
 const result=await post('/osmu/summary',summary);
 assert.equal(result.statusCode,200,result.body);
 assert.doesNotMatch(result.body,/portal-js|missing|PRIVATE_LOG_LINE|local-user|local-pwd/);
 const {logId,log}=result.json();
 assert.equal(log.source,'osmu');
 assert.equal(log.service,'service-js');
 assert.match(log.summary,/ERROR/);
 const choice={...item,materials:{services,logId}};
 assert.deepEqual((await collect(prepare(ticket,choice))).log,log);
 const items=[
  {service:'portal-js',state:'skipped',included:false},
  {service:'service-js',state:'downloaded',included:true},
  {service:'missing',state:'failed',included:false}
 ];
 assert.deepEqual(collection(prepare(ticket,choice),choice.materials),{source:'osmu',included:true,items});
 const outcome={services,osmuJobId:jobId};
 const noReceipt=prepare(ticket,{...item,materials:outcome});
 assert.equal(noReceipt.log,undefined);
 assert.deepEqual(collection(noReceipt,outcome),{source:'osmu',included:false,items:items.map(i=>({...i,included:false}))});
 const unknown={source:'osmu',included:false,reason:'unknown'};
 for(const change of [{id:'DTS99999'},{branch:'other'},{repositories:['Probe','Portal','Extra']}]){
  const other=prepare(ticket,{...item,...change,materials:outcome});
  assert.deepEqual(collection(other,outcome),unknown);
 }
 assert.throws(()=>prepare(ticket,{...choice,branch:'other'}),/分析范围/);
 ticket.environmentLink=link(2);
 assert.deepEqual(collection(prepare(ticket,{...item,materials:outcome}),outcome),unknown);
 assert.equal((await post('/osmu/summary',summary)).statusCode,404);
 assert.throws(()=>prepare(ticket,choice),/分析范围/);
 assert.throws(()=>prepare({...ticket,environmentLink:{state:'missing'}},choice),/分析范围/);
 ticket.environmentLink=link(1);
 assert.throws(()=>prepare({...ticket,occurredAt:'2026-01-02 14:10:00'},choice),/分析范围/);
 const none={...item,materials:{services:['portal-js']}};
 const empty=await start({...none,selection});
 assert.equal((await post('/osmu/summary',{...none,jobId:empty})).statusCode,409);
 assert.equal((await collect(prepare(ticket,none))).log,undefined);
 const skipped={...none.materials,osmuJobId:empty};
 assert.deepEqual(collection(prepare(ticket,{...none,materials:skipped}),skipped),{source:'osmu',included:false,items:[items[0]]});
 const removed=await start(request);
 const receipt=await post('/osmu/summary',{...item,jobId:removed});
 assert.equal(receipt.statusCode,200);
 const expired={...item,materials:{services,logId:receipt.json().logId}};
 assert.ok(prepare(ticket,expired).log);
 assert.equal((await app.inject({method:'DELETE',url:'/api/osmu/jobs/'+removed})).statusCode,204);
 const lost={services,osmuJobId:removed};
 assert.deepEqual(collection(prepare(ticket,{...item,materials:lost}),lost),unknown);
 assert.equal((await post('/osmu/summary',{...item,jobId:removed})).statusCode,404);
 assert.throws(()=>prepare(ticket,expired),/日志摘要已过期/);
 assert.deepEqual(prepare(ticket,choice).log,log);
 const automatic={...request,autoCollect:true};
 await t.test('自动采集启动前重查已关联容器与全部服务，手选仍允许指定其他环境和服务子集',async()=>{
  const before=calls.length;
  ticket.environmentLink=link(env.id);
  const preview=(await post('/preview',item)).json();
  assert.equal(preview.environmentLink.id,selection.environmentId);
  assert.deepEqual(preview.available,services);
  for(const autoCollect of [false,'true',1,null])
   assert.equal((await post('/osmu',{...request,autoCollect})).statusCode,400);
  const changed:EnvironmentLink[]=[{state:'unknown'},{state:'missing'},{state:'ambiguous'},
   {state:'matched',match:'名称',name:'示例',type:'VM',id:env.id},link(env.id+1)];
  for(const current of changed){
   ticket.environmentLink=current;
   assert.equal((await post('/osmu',automatic)).statusCode,409);
  }
  ticket.environmentLink=link(env.id);
  assert.equal((await post('/osmu',{...automatic,materials:none.materials})).statusCode,409);
  assert.equal((await post('/osmu',{...automatic,materials:{services:[...services].reverse()}})).statusCode,409);
  const added={service:'new-service',repositories:['Probe'],documents:[],folders:[]};
  assert.equal((await put('/bindings',{moduleName,scopes:[...scopes,added]})).statusCode,200);
  assert.equal((await post('/osmu',automatic)).statusCode,409);
  assert.equal(calls.length,before);
  ticket.environmentLink=link(env.id+1);
  await start({...none,selection});
  assert.equal((await put('/bindings',{moduleName,scopes})).statusCode,200);
  ticket.environmentLink=link(env.id);
  const jobId=await start(automatic);
  assert.deepEqual(calls.slice(before),[{services:none.materials.services,unattended:true},{services,unattended:true}]);
  assert.equal((await post('/osmu/summary',{...item,jobId,autoCollect:true})).statusCode,400);
  const receipt=await post('/osmu/summary',{...item,jobId});
  assert.equal(receipt.statusCode,200,receipt.body);
  assert.equal(receipt.json().logId,jobId);
  assert.deepEqual(prepare(ticket,{...item,materials:{services,logId:jobId}}).log,log);
 });
 await put('',{repository:true,knowledge:true,logs:false});
 assert.equal((await post('/osmu',request)).statusCode,409);
 assert.equal((await post('/osmu',automatic)).statusCode,409);
 assert.equal((await post('/osmu/summary',summary)).statusCode,409);
 assert.throws(()=>prepare(ticket,choice),/分析范围/);
});
