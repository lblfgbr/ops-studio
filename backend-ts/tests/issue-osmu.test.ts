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
 let hold:Promise<void>|undefined;
 const osmu=osmuRoutes(app,store,environments,directory,async({services,update,path,unattended})=>{
  calls.push({services,unattended});
  if(hold)await hold;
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
 assert.equal(calls.length,0);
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
 const byRepo={...item,repositoryScope:'all' as const,materials:{services:[]}};
 await t.test('排队后再核对自动采集的关联环境、仓库、分析范围和开关，不向已失效的范围发起请求',async c=>{
  const original={...ticket},body={...byRepo,selection,autoCollect:true};
  const settings=(logs:boolean)=>put('',{repository:true,knowledge:true,logs});
  c.after(async()=>{Object.assign(ticket,original);await settings(true);});
  for(const change of [
   ()=>{ticket.environmentLink=link(env.id+1);},
   ()=>{ticket.dependencies=[{name:'Probe'}];},
   ()=>{ticket.occurredAt='2026-01-02 14:10:00';},
   ()=>settings(false)
  ]){
   const before:number=calls.length;
   let release!:()=>void;
   hold=new Promise<void>(resolve=>{release=resolve;});
   const slots=[1,2].map(()=>osmu.start({...selection,services:['portal-js']}));
   let id:string;
   try{
    const queued=await post('/osmu',body);
    assert.equal(queued.statusCode,202,queued.body);
    id=queued.json().job.id;
    assert.equal(osmu.read(id).status,'queued');
    await change();
   }finally{hold=undefined;release();}
   await c.waitFor(()=>assert.ok([...slots,{id}].every(job=>osmu.read(job.id).status==='finished')));
   assert.equal(calls.length,before+2);
   assert.ok(osmu.read(id).items.every(item=>item.state==='failed'&&item.message.includes('已变化')));
   Object.assign(ticket,original);
   await settings(true);
  }
 });
 await t.test('自动采集按模块仓库转小写，知识中心选项不控制采集或摘要，提交顺序变化不丢报告',async()=>{
  const repositories=['Portal','Probe'];
  const preview=(await post('/preview',{...item,repositories,materials:{services:[]}})).json();
  assert.deepEqual(preview.osmuServices,['portal','probe']);
  assert.deepEqual(preview.available,services);
  assert.deepEqual(preview.services,[]);
  const target={...byRepo,repositories};
  const jobId=await start({...target,materials:none.materials,selection,autoCollect:true});
  assert.deepEqual(calls.at(-1),{services:['portal','probe'],unattended:true});
  const summary=await post('/osmu/summary',{...target,jobId});
  assert.equal(summary.statusCode,200,summary.body);
  const {log,logId}=summary.json();
  assert.equal(log.service,'portal、probe');
  const materials={services:['service-js'],logId};
  const plan=prepare(ticket,{...byRepo,materials});
  const snapshot=await collect(plan);
  assert.deepEqual(snapshot.services,materials.services);
  assert.deepEqual(snapshot.log,log);
  const expected=['portal','probe'].map(service=>({service,state:'downloaded',included:true}));
  assert.deepEqual(collection(plan,materials),{source:'osmu',included:true,items:expected});
  const result={services:[],osmuJobId:jobId};
  assert.deepEqual(collection(prepare(ticket,byRepo),result),
   {source:'osmu',included:false,items:expected.map(i=>({...i,included:false}))});
  for(const change of [{id:'DTS00002'},{branch:'release'},{repositories:['Probe']}]){
   assert.throws(()=>prepare(ticket,{...byRepo,...change,materials}),/分析范围/);
   assert.deepEqual(collection(prepare(ticket,{...byRepo,...change}),result),unknown);
  }
  const changed={...ticket,dependencies:[...ticket.dependencies,{name:'NewService'}]};
  assert.throws(()=>prepare(changed,{...byRepo,materials}),/分析范围/);
  assert.deepEqual(collection(prepare(changed,byRepo),result),unknown);
  assert.throws(()=>prepare({...ticket,environmentLink:link(2)},{...byRepo,materials}),/分析范围/);
  assert.throws(()=>prepare({...ticket,occurredAt:'2026-01-02 14:10:00'},{...byRepo,materials}),/分析范围/);
  assert.equal((await post('/osmu/summary',{...item,jobId})).statusCode,404);
  assert.equal((await post('/osmu/summary',{...byRepo,materials:item.materials,jobId:choice.materials.logId})).statusCode,404);
 });
 await t.test('手选单仓仅接受当前模块的关联仓，仓库名不区分大小写，无需配置任何补充资料',async c=>{
  const original=ticket.dependencies;
  c.after(async()=>{ticket.dependencies=original;await put('/bindings',{moduleName,scopes});});
  await put('/bindings',{moduleName,scopes:[]});
  const long='API_'+('A'.repeat(116));
  ticket.dependencies=[{name:'FMEmateService'},{name:'Portal-JS'},{name:long}];
  const repositories=['Portal-js','portal-js','Unbound','FMEmateService',long];
  const preview=(await post('/preview',{...item,repositories,materials:{services:[]}})).json();
  assert.deepEqual(preview.osmuServices,['portal-js','fmemateservice',long.toLowerCase()]);
  assert.deepEqual(preview.available,[]);
  const all={...byRepo,repositories:repositories.filter(r=>r!=='Unbound')};
  const jobId=await start({...all,selection,autoCollect:true});
  assert.deepEqual(calls.at(-1)?.services,preview.osmuServices);
  assert.equal((await post('/osmu/summary',{...all,jobId})).json().log.service,'fmemateservice、'+long.toLowerCase());
  const single={...byRepo,repositoryScope:'single' as const,repositories:['fmEMateService']};
  const id=await start({...single,selection});
  assert.deepEqual(calls.at(-1)?.services,['fmemateservice']);
  const response=await post('/osmu/summary',{...single,jobId:id});
  assert.equal(response.statusCode,200,response.body);
  const materials={services:[],logId:id};
  assert.deepEqual(prepare(ticket,{...single,materials}).log,response.json().log);
  ticket.dependencies=[{name:'FMEmateService'}];
  assert.equal((await post('/osmu/summary',{...single,repositoryScope:'all',jobId:id})).statusCode,404);
  assert.throws(()=>prepare(ticket,{...single,repositoryScope:'all',materials}),/分析范围/);
  ticket.dependencies=[];
  assert.equal((await post('/osmu/summary',{...single,jobId:id})).statusCode,409);
  assert.throws(()=>prepare(ticket,{...single,materials}),/分析范围/);
 });
 await t.test('关联仓变更、手填未关联仓、篡改服务、范围或关联容器、超过 80 个服务均不提交',async c=>{
  const before=calls.length,original=ticket.dependencies;
  c.after(()=>{ticket.dependencies=original;ticket.environmentLink=link(env.id);});
  const body={...byRepo,selection};
  for(const input of [{repositories:[]},{repositories:['Portal']},{repositories:['Other'],repositoryScope:'single'},
   {repositories:['Probe','Portal','Extra']},{repositoryScope:'single'}]){
   assert.equal((await post('/osmu',{...body,...input})).statusCode,409);
  }
  for(const input of [{repositoryScope:'other'},{repositoryScope:null},{osmuServices:['tampered']},
   {materials:{services:[],repositoryScope:'single'}},{selection:{...selection,services:['extra']}}]){
   assert.equal((await post('/osmu',{...body,...input})).statusCode,400);
  }
  ticket.environmentLink=link(env.id+1);
  assert.equal((await post('/osmu',{...body,autoCollect:true})).statusCode,409);
  ticket.environmentLink=link(env.id);
  ticket.dependencies=[...original,{name:'New'}];
  assert.equal((await post('/osmu',{...body,autoCollect:true})).statusCode,409);
  const repositories=Array.from({length:81},(_,i)=>'Repo'+i);
  ticket.dependencies=repositories.map(name=>({name}));
  const over=await post('/osmu',{...body,repositories});
  assert.equal(over.statusCode,409);
  assert.match(over.body,/80/);
  assert.equal(calls.length,before);
 });
 await put('',{repository:true,knowledge:true,logs:false});
 assert.equal((await post('/osmu',{...byRepo,selection})).statusCode,409);
 assert.equal((await post('/osmu',request)).statusCode,409);
 assert.equal((await post('/osmu',automatic)).statusCode,409);
 assert.equal((await post('/osmu/summary',summary)).statusCode,409);
 assert.throws(()=>prepare(ticket,choice),/分析范围/);
});
