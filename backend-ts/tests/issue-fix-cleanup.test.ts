import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,unlink,writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import type {runProcess} from '../src/infrastructure/process.js';
import {confirmedLessons,rankLessons} from '../src/modules/issues/experience-recall.js';
import {fixRoutes,type Run} from '../src/modules/issues/fixes.js';
import {createRunDirectory} from '../src/modules/issues/fix-workspace.js';
import {issueRoutes} from '../src/modules/issues/issues.js';
import {osmuRoutes} from '../src/modules/osmu/jobs.js';
import {TaskStore} from '../src/platform/store.js';

const base='/api/issues/runs',id='DTS10001';
const records=['issue-fix-input','issue-fix-draft','issue-fix-discussion','issue-experience-plan'];
const response=(result:unknown)=>({content:[{text:JSON.stringify({status:'success',result})}]});
async function until(predicate:()=>boolean){
 for(let i=0;i<500;i++){
  if(predicate())return;
  await delay(10);
 }
 assert.fail('等待合入核对超时');
}

async function fixture(t:TestContext,execute?:typeof runProcess){
 const root=await realpath(await mkdtemp(join(tmpdir(),'issue-cleanup-')));
 const env=process.env.OPS_ISSUE_WORKSPACE;
 process.env.OPS_ISSUE_WORKSPACE=root;
 const app=Fastify(),store=new TaskStore(':memory:');
 const spawn=t.mock.method(childProcess,'spawn',()=>{throw Error('不得启动外部程序');});
 syncBuiltinESMExports();
 t.after(async()=>{
  try{await app.close();store.close();assert.equal(spawn.mock.callCount(),0);}
  finally{
   spawn.mock.restore();syncBuiltinESMExports();
   if(env===undefined)delete process.env.OPS_ISSUE_WORKSPACE;
   else process.env.OPS_ISSUE_WORKSPACE=env;
   await rm(root,{recursive:true,force:true});
  }
 });
 const osmu=osmuRoutes(app,store,{list:()=>[],get:()=>assert.fail()},root,async()=>assert.fail());
 app.decorate('osmu',osmu);
 const ticket={dtsBizNo:id,briefDesc:'故障诊断',dtsStatusName:'开发人员实施修改',dtsStatus:'DTS009'};
 const post=(url:string,payload:object={})=>app.inject({url,method:'POST',payload});
 async function sync(){
  const result=await post('/api/issues/sync');
  assert.equal(result.statusCode,200,result.body);
 }
 if(execute)fixRoutes(app,store,()=>assert.fail(),execute);
 else{
  issueRoutes(app,store,async()=>async(method,params)=>{
   if(method==='initialize')return {};
   if(params.name==='getUserInfo')return response({displayName:'测试账号'});
   if(params.name==='listByVersionAndHead')return response({total:1,datas:[ticket]});
   assert.equal(params.name,'batchQueryTicket');
   return response({datas:[ticket]});
  });
  const settings=await app.inject({url:'/api/issues/settings',method:'PUT',payload:{mrs:false}});
  assert.equal(settings.statusCode,200);
  await sync();
 }
 await app.ready();
 let next=0;
 async function seed(state='待确认',ticketId=id){
  const seq=String(++next).padStart(12,'0'),owner={id:ticketId,seq,workspaceVersion:2 as const};
  const folder=createRunDirectory(store,owner),dir=join(folder,'code','Demo');
  const mr=state==='已创建 MR'||state==='已合入',iid=mr?String(next):'';
  const run:Run={...owner,repo:'Demo',branch:'main',title:'测试',source:'main_w0001_'+ticketId,dir,iid,
   url:mr?'https://szv.codehub.huawei.com/o/Demo/merge_requests/'+iid:'',sha:mr?'a'.repeat(40):'',
   step:mr?5:1,state,note:'',files:[],summary:'',message:'',tests:'',attempt:1,created:new Date(Date.UTC(2025,0,1)+next).toISOString()};
  store.putRecord('issue-fix',seq,run,run.created);
  const related=mr?[...records,'issue-fix-mr','issue-fix-publication']:records;
  for(const name of related)store.putRecord(name,seq,{});
  store.db.prepare("INSERT INTO issue_fix_events(run,sequence,payload) VALUES(?,1,'{}')").run(seq);
  store.db.prepare("INSERT INTO issue_fix_designs(run,version,payload) VALUES(?,1,'{}')").run(seq);
  const jobId=randomUUID(),logs=join(folder,'logs',jobId),job={id:jobId,status:'finished',items:[{state:'downloaded',size:7}]};
  store.putRecord('osmu-job',jobId,{owner,job,scope:'scope'});
  store.putRecord('issue-analysis-log',jobId,{log:{source:'osmu'}});
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'source'),'code');
  await mkdir(logs,{recursive:true});
  await writeFile(join(logs,'0.zip'),'archive');
  const stored=()=>store.getRecord<Run>('issue-fix',seq);
  async function check(removed:boolean){
   for(const domain of [...related,'issue-fix','issue-fix-workspace'])assert.equal(store.getRecord(domain,seq)===undefined,removed,domain);
   for(const domain of ['osmu-job','issue-analysis-log'])assert.equal(store.getRecord(domain,jobId)===undefined,removed,domain);
   for(const table of ['issue_fix_events','issue_fix_designs']){
    assert.equal(!store.db.prepare('SELECT 1 FROM '+table+' WHERE run=?').get(seq),removed,table);
   }
   if(removed)await assert.rejects(readdir(folder),{code:'ENOENT'});
   else{
    assert.equal(await readFile(join(dir,'source'),'utf8'),'code');
    assert.equal(await readFile(join(logs,'0.zip'),'utf8'),'archive');
   }
  }
  return {run,seq,folder,jobId,stored,check,finish:()=>post(base+'/'+seq+'/finish')};
 }
 return {app,store,seed,ticket,sync,post,remove:(...seqs:string[])=>post(base+'/remove',{seqs})};
}

test('完成仅限当前任务，保留同单历史并把单据从已忽略移到已处理',async t=>{
 const {store,seed,post,ticket,sync}=await fixture(t);
 const old=await seed('失败'),current=await seed();
 const ignored=await post('/api/issues/ignore',{ids:[id],ignored:true});
 assert.equal(ignored.statusCode,200);
 assert.equal((await old.finish()).statusCode,409);
 await old.check(false);
 const result=await current.finish();
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json(),{removed:[current.seq],id});
 await current.check(true);
 await old.check(false);
 assert.partialDeepStrictEqual(store.getRecord('issue-data',id),{id,handled:true,ignored:false});
 assert.equal((await old.finish()).statusCode,409);
 Object.assign(ticket,{dtsStatusName:'待验证',dtsStatus:'DTS011',briefDesc:'更新诊断'});
 await sync();
 await old.check(false);
 assert.partialDeepStrictEqual(store.getRecord('issue-data',id),{id,handled:true,ignored:false});
});

test('归档后原单进入已处理，DTS 节点未关闭也能单删，历史任务和日志保留',async t=>{
 const {app,store,seed}=await fixture(t);
 const old=await seed('失败'),current=await seed();
 assert.equal((await current.finish()).statusCode,200);
 const list=await app.inject('/api/issues');
 assert.equal(list.statusCode,200,list.body);
 const {todos,items}=list.json();
 assert.deepEqual(todos.ids,[]);
 assert.partialDeepStrictEqual(items[0],{id,closed:true,ignored:false,handled:true,status:'开发人员实施修改'});
 const result=await app.inject({method:'DELETE',url:'/api/issues/'+id+'?scope=closed'});
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json(),{id});
 assert.equal(store.getRecord('issue-data',id),undefined);
 await old.check(false);
});

test('归档仅保存当前任务的识别摘要，重新同步仍保留，人工修正逐项优先',async t=>{
 const {app,store,seed,ticket,sync}=await fixture(t);
 const old=await seed('失败'),current=await seed();
 const labels={module:'故障助手',category:'功能单'};
 store.putRecord('issue-fix',old.seq,{...old.run,recognition:{module:'其他模块',category:'同步单'}});
 store.putRecord('issue-fix',current.seq,{...current.run,recognition:labels});
 const list=async()=>(await app.inject('/api/issues')).json().items[0];
 assert.equal((await list()).archivedRecognition,undefined);
 assert.equal((await app.inject(base)).json().runs[0].recognition,undefined);
 assert.equal((await current.finish()).statusCode,200);
 await current.check(true);
 assert.deepEqual((await list()).archivedRecognition,labels);
 ticket.briefDesc='同步后标题';
 await sync();
 const refreshed=await list();
 assert.equal(refreshed.title,'同步后标题');
 assert.deepEqual(refreshed.archivedRecognition,labels);
 assert.equal(refreshed.recognition,undefined);
 assert.equal(refreshed.module.name,'');
 assert.equal(refreshed.ai.category,undefined);
 assert.ok(refreshed.fixBlocked);
 const correction=(module:string,category:string)=>app.inject({method:'PUT',url:'/api/issues/'+id+'/correction',payload:{raw:'',module,category}});
 assert.equal((await correction('告警模块','')).statusCode,200);
 assert.deepEqual((await list()).archivedRecognition,{...labels,module:'告警模块'});
 assert.equal((await correction('告警模块','性能单')).statusCode,200);
 assert.deepEqual((await list()).archivedRecognition,{module:'告警模块',category:'性能单'});
});

test('旧任务归档从资料快照补全模块，保留已有问题类型，不将分析资料带回问题单',async t=>{
 const {app,store,seed}=await fixture(t);
 const {seq,finish}=await seed();
 store.putRecord('issue-data',id,{...store.getRecord<object>('issue-data',id),recognition:{category:'易用性'}});
 store.putRecord('issue-fix-input',seq,{materials:{moduleName:'光路检测',knowledge:[{excerpt:'未公开资料'}]}});
 assert.equal((await finish()).statusCode,200);
 const response=await app.inject('/api/issues');
 assert.deepEqual(response.json().items[0].archivedRecognition,{module:'光路检测',category:'易用性'});
 assert.doesNotMatch(response.body,/未公开资料/);
});

async function confirmLesson({app,store,post}:Awaited<ReturnType<typeof fixture>>,seq:string){
 const library='/api/issues/experience/retrospectives',module='故障诊断',version='27B',stage='问题解决';
 const manual={stage,symptom:'诊断查询超时',method:'对照服务日志核实请求标识',scope:'多次查询时'};
 store.putRecord('issue-fix-input',seq,{title:'故障诊断',detail:'诊断查询超时'});
 store.putRecord('issue-experience-plan',seq,{revision:1,cause:'等待超时',solution:'调整超时设置'});
 const result=await post('/api/issues/'+id+'/retrospective/finish',{
  action:'confirm',seq,revision:null,approval:null,module,version,indexes:[],manual
 });
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json().decision,{id,seq,decision:'confirmed'});
 const read=async()=>{
  const response=await app.inject(library);
  assert.equal(response.statusCode,200,response.body);
  return response.json().items[0];
 };
 const recall=()=>rankLessons(confirmedLessons(store,{id:'DTS10002',modules:[module],version,stage}),manual.symptom);
 const text='诊断查询超时时先区分不同轮次的请求标识';
 const edit=(revision:string,value=text)=>app.inject({method:'PATCH',url:library+'/'+id,payload:{
  revision,index:0,text:value,stage,scope:manual.scope,allModules:false
 }});
 assert.equal((await read()).stale,false);
 assert.equal(recall()[0]?.documentId,'RETRO-'+id);
 return {read,recall,edit,text};
}

for(const state of ['待确认','已合入'])test(state+'任务在手动归档前保留现场和复盘关联，归档后经验仍可查看、编辑和召回',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 const ctx=await fixture(t),current=await ctx.seed(state);
 ctx.store.putRecord('issue-fix',current.seq,{...current.run,recognition:{module:'故障诊断',category:'性能单'}});
 const {read,recall,edit,text}=await confirmLesson(ctx,current.seq);
 const original=await read();
 t.mock.timers.tick(300_000);
 await delay(0);
 await current.check(false);
 assert.equal(current.stored()?.state,state);
 assert.deepEqual(await read(),original);
 assert.deepEqual((await ctx.app.inject('/api/issues/experience/decisions')).json().items,[{id,seq:current.seq,decision:'confirmed'}]);
 const before=(await ctx.app.inject('/api/issues')).json().items[0];
 assert.ok(!before.handled);
 assert.equal(before.archivedRecognition,undefined);
 assert.equal((await ctx.app.inject('/api/issues/'+id+'/retrospective')).json().plans[0].seq,current.seq);
 const result=await current.finish();
 assert.equal(result.statusCode,200,result.body);
 await current.check(true);
 const item=(await ctx.app.inject('/api/issues')).json().items[0];
 assert.equal(item.handled,true);
 assert.deepEqual(item.archivedRecognition,{module:'故障诊断',category:'性能单'});
 const entry=await read();
 assert.deepEqual(entry,original);
 assert.deepEqual((await ctx.app.inject('/api/issues/experience/decisions')).json().items,[{id,decision:'confirmed'}]);
 assert.match(recall()[0]!.excerpt,/对照服务日志核实请求标识/);
 assert.equal((await edit(entry.revision,'调整超时设置')).statusCode,400);
 const updated=await edit(entry.revision);
 assert.equal(updated.statusCode,200,updated.body);
 assert.equal((await read()).notes[0].text,text);
 assert.ok(recall()[0]?.excerpt.includes(text));
 const ticket=ctx.store.getRecord<object>('issue-data',id);
 ctx.store.putRecord('issue-data',id,{...ticket,detail:'现场有变化'});
 assert.equal((await read()).stale,true);
 assert.deepEqual(recall(),[]);
 const removed=await ctx.app.inject({method:'DELETE',url:'/api/issues/'+id+'?scope=closed'});
 assert.equal(removed.statusCode,200,removed.body);
 assert.equal(await read(),undefined);
 assert.deepEqual(recall(),[]);
});

test('归档失败回滚经验绑定，显式删除任务仍使原对照方案失效',async t=>{
 const ctx=await fixture(t),current=await ctx.seed();
 const {read,recall}=await confirmLesson(ctx,current.seq);
 const original=await read();
 ctx.store.db.exec(`CREATE TRIGGER reject_archive BEFORE DELETE ON domain_records
  WHEN OLD.domain='issue-fix' BEGIN SELECT RAISE(ABORT,'模拟归档失败'); END;`);
 assert.ok((await current.finish()).statusCode>=400);
 assert.deepEqual(await read(),original);
 assert.deepEqual((await ctx.app.inject('/api/issues/experience/decisions')).json().items,[{id,seq:current.seq,decision:'confirmed'}]);
 await current.check(false);
 ctx.store.db.exec('DROP TRIGGER reject_archive');
 assert.equal((await ctx.remove(current.seq)).statusCode,200);
 assert.equal((await read()).stale,true);
 assert.deepEqual(recall(),[]);
});

test('归档前任务输入已变化，清理任务不能重新启用失效的复盘经验',async t=>{
 const ctx=await fixture(t),current=await ctx.seed();
 const {read,recall,edit}=await confirmLesson(ctx,current.seq);
 ctx.store.putRecord('issue-fix-input',current.seq,{title:'故障诊断',detail:'原分析输入已变更'});
 assert.equal((await read()).stale,true);
 assert.deepEqual(recall(),[]);
 const result=await current.finish();
 assert.equal(result.statusCode,200,result.body);
 await current.check(true);
 const entry=await read();
 assert.equal(entry.stale,true);
 assert.deepEqual(recall(),[]);
 assert.equal((await edit(entry.revision)).statusCode,409);
});

test('已处理批删兼容归档的本地单及 DTS 单，存在忽略或待核对任务时整批保留',async t=>{
 const {store,post,seed}=await fixture(t);
 const created=await post('/api/issues/local',{title:'本地告警'});
 assert.equal(created.statusCode,201,created.body);
 const local=created.json<{item:{id:string}}>().item.id;
 const old=await seed('已中断',local);
 for(const ticketId of [local,id]){
  const current=await seed('待确认',ticketId);
  assert.equal((await current.finish()).statusCode,200);
 }
 const ids=[id,local],remove=()=>post('/api/issues/remove?scope=closed',{ids});
 const protect=async()=>{
  assert.equal((await remove()).statusCode,409);
  for(const ticketId of ids)assert.ok(store.getRecord('issue-data',ticketId));
  await old.check(false);
 };
 assert.equal((await post('/api/issues/ignore',{ids:[local],ignored:true})).statusCode,200);
 await protect();
 assert.equal((await post('/api/issues/ignore',{ids:[local],ignored:false})).statusCode,200);
 store.putRecord('issue-fix',old.seq,{...old.run,state:'待核对'},old.run.created);
 await protect();
 store.putRecord('issue-fix',old.seq,old.run,old.run.created);
 const result=await remove();
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json(),{ids});
 for(const ticketId of ids)assert.equal(store.getRecord('issue-data',ticketId),undefined);
 await old.check(false);
});

test('待核对任务阻止手动完成和整批删除，未知内容不清理，合法批量按任务保留原单',async t=>{
 const {store,seed,remove}=await fixture(t);
 const blocked=await seed('待核对'),current=await seed();
 assert.equal((await current.finish()).statusCode,409);
 assert.equal((await remove(current.seq,blocked.seq)).statusCode,409);
 store.putRecord('issue-fix',blocked.seq,{...blocked.run,state:'已中断'},blocked.run.created);
 const unknown=join(blocked.folder,'other');
 await writeFile(unknown,'retain');
 assert.equal((await remove(current.seq,blocked.seq)).statusCode,409);
 await current.check(false);await blocked.check(false);
 await unlink(unknown);
 assert.equal((await remove(current.seq,blocked.seq)).statusCode,200);
 await current.check(true);await blocked.check(true);
 assert.ok(store.getRecord('issue-data',id));
});

test('归档时如发现属于其他任务的日志目录，保留原包并回滚归档和采集记录',async t=>{
 const {seed,store}=await fixture(t);
 const other=await seed('失败'),current=await seed();
 const original=join(other.folder,'logs',other.jobId),moved=join(current.folder,'logs',other.jobId);
 await rename(original,moved);
 assert.equal((await current.finish()).statusCode,409);
 assert.ok(!store.getRecord<{handled?:boolean}>('issue-data',id)?.handled);
 await rename(moved,original);
 await other.check(false);
 await current.check(false);
});

test('批量清理中途数据库写入失败，恢复已隔离的工作目录和全部记录',async t=>{
 const {store,seed,remove}=await fixture(t);
 const first=await seed('失败'),second=await seed('已中断');
 store.db.exec(`CREATE TRIGGER reject_cleanup BEFORE DELETE ON domain_records
  WHEN OLD.domain='issue-fix' AND OLD.id='000000000002'
  BEGIN SELECT RAISE(ABORT,'模拟存储异常'); END;`);
 const rejected=await remove(first.seq,second.seq);
 assert.ok(rejected.statusCode>=400);
 await first.check(false);await second.check(false);
 store.db.exec('DROP TRIGGER reject_cleanup');
 const retry=await remove(first.seq,second.seq);
 assert.equal(retry.statusCode,200,retry.body);
 await first.check(true);await second.check(true);
});

test('DTS 转到验证、解决或关闭后保留任务、日志与复盘，只有手动归档才进入已处理',async t=>{
 const ctx=await fixture(t),{app,ticket,sync,seed,store}=ctx;
 const superseded=await seed('已中断'),old=await seed('失败'),current=await seed('已暂缓');
 store.putRecord('issue-fix',superseded.seq,{...superseded.run,superseded:true},superseded.run.created);
 const {read,recall}=await confirmLesson(ctx,current.seq);
 const original=await read();
 const item=async()=>(await app.inject('/api/issues')).json().items[0];
 for(const [name,code] of [['挂起','DTS010'],['待验证','DTS009'],['待验证','DTS011'],['已解决','DTS012'],['已关闭','DTS013']] as const){
  Object.assign(ticket,{dtsStatusName:name,dtsStatus:code});
  await sync();
  const row=await item();
  assert.equal(row.status,name);
  assert.ok(!row.handled);
  assert.equal(row.closed,name==='已关闭');
  assert.deepEqual(current.stored(),current.run);
  assert.equal((await app.inject(base)).json().runs[0].seq,current.seq);
  await current.check(false);
  assert.deepEqual(await read(),original);
  assert.equal(recall()[0]?.documentId,'RETRO-'+id);
  assert.deepEqual((await app.inject('/api/issues/experience/decisions')).json().items,[{id,seq:current.seq,decision:'confirmed'}]);
  if(row.closed)break;
  Object.assign(ticket,{dtsStatusName:'开发人员实施修改',dtsStatus:'DTS009'});
  await sync();
 }
 assert.equal((await app.inject({method:'DELETE',url:'/api/issues/'+id+'?scope=closed'})).statusCode,409);
 assert.equal((await current.finish()).statusCode,200);
 await current.check(true);
 await old.check(false);
 await superseded.check(false);
 assert.equal((await item()).handled,true);
 assert.deepEqual(await read(),original);
 assert.deepEqual((await app.inject('/api/issues/experience/decisions')).json().items,[{id,decision:'confirmed'}]);
});

for(const state of ['已创建 MR','待核对']){
 test('DTS 流转时当前任务为'+state+'，不得回退清理同单旧任务',async t=>{
  const {ticket,sync,seed}=await fixture(t);
  const old=await seed('已中断'),current=await seed(state);
  Object.assign(ticket,{dtsStatusName:'验证通过',dtsStatus:'DTS011'});
  await sync();
  await current.check(false);
  await old.check(false);
 });
}

test('删除当前 MR 任务后，DTS 再流转至验证时保留同单旧失败及已中断任务',async t=>{
 const {ticket,sync,seed,remove}=await fixture(t);
 const failed=await seed('失败'),interrupted=await seed('已中断'),published=await seed('已创建 MR');
 const result=await remove(published.seq);
 assert.equal(result.statusCode,200,result.body);
 await published.check(true);
 Object.assign(ticket,{dtsStatusName:'待验证',dtsStatus:'DTS011'});
 await sync();
 await failed.check(false);
 await interrupted.check(false);
});

test('每五分钟只读检查 MR，未合入或提交冲突时不改状态，确认合入后保留任务直至手动归档',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 const calls:(readonly string[])[]=[];
 const view={state:'opened',sha:'a'.repeat(40)};
 const {app,seed,store}=await fixture(t,async argv=>{
  calls.push(argv);
  return {exitCode:0,output:JSON.stringify({...view,iid:published.run.iid,web_url:published.run.url,
   source_branch:published.run.source,target_branch:published.run.branch})};
 });
 store.putRecord('issue-data',id,{id});
 const published=await seed('已创建 MR');
 t.mock.timers.tick(299_999);
 assert.equal(calls.length,0);
 t.mock.timers.tick(1);
 await until(()=>calls.length===1);
 await published.check(false);
 assert.deepEqual(published.stored(),published.run);
 Object.assign(view,{state:'merged',sha:'b'.repeat(40)});
 t.mock.timers.tick(300_000);
 await until(()=>calls.length===2);
 await published.check(false);
 assert.deepEqual(published.stored(),published.run);
 view.sha=published.run.sha;
 t.mock.timers.tick(300_000);
 await until(()=>published.stored()?.state==='已合入');
 const merged=published.stored();
 assert.deepEqual(merged,{...published.run,state:'已合入',message:'已核对同一提交的 MR 已合入。'});
 assert.equal((await app.inject(base)).json().runs[0].state,'已合入');
 await published.check(false);
 t.mock.timers.tick(300_000);
 await delay(0);
 assert.deepEqual(published.stored(),merged);
 assert.deepEqual(store.getRecord('issue-data',id),{id});
 assert.equal(store.getRecord('issue-fix-cleanup',published.seq),undefined);
 assert.equal(calls.length,3);
 for(const args of calls)assert.deepEqual(args.slice(0,4),['codehub-cli','mr','view',published.run.url]);
 assert.equal((await published.finish()).statusCode,200);
 await published.check(true);
 assert.partialDeepStrictEqual(store.getRecord('issue-data',id),{id,handled:true,ignored:false});
});

test('定时合入核对跳过旧工作区、失效任务和未完成 MR 创建的任务',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 let calls=0;
 const {store,seed}=await fixture(t,async()=>{calls++;return {exitCode:1,output:''};});
 const cases=[{workspaceVersion:undefined},{superseded:true},{step:4},{state:'待核对'},{state:'失败'}];
 for(const [i,fields] of cases.entries()){
  const {seq,run}=await seed('已创建 MR','DTS'+(10100+i));
  store.putRecord('issue-fix',seq,{...run,...fields},run.created);
 }
 const before=store.records('issue-fix');
 t.mock.timers.tick(300_000);
 await delay(0);
 assert.equal(calls,0);
 assert.deepEqual(store.records('issue-fix'),before);
});

test('合入核对期间任务被更新时，过期的成功结果不能修改状态或删除现场',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 let calls=0;
 const {seed,store}=await fixture(t,async()=>{
  calls++;
  const {run}=published;
  store.putRecord('issue-fix',run.seq,{...run,sha:'b'.repeat(40)},run.created);
  return {exitCode:0,output:JSON.stringify({state:'merged',iid:run.iid,web_url:run.url,
   source_branch:run.source,target_branch:run.branch,sha:run.sha})};
 });
 const published=await seed('已创建 MR');
 t.mock.timers.tick(300_000);
 await until(()=>calls===1);
 await delay(0);
 await published.check(false);
 assert.deepEqual(published.stored(),{...published.run,sha:'b'.repeat(40)});
});

test('合入核对期间手动归档，迟到的合入结果不能重新创建任务',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 let release!:()=>void,calls=0;
 const pending=new Promise<void>(resolve=>{release=resolve;});
 const {store,seed}=await fixture(t,async()=>{
  calls++;
  const {run}=published;
  await pending;
  return {exitCode:0,output:JSON.stringify({state:'merged',iid:run.iid,web_url:run.url,
   source_branch:run.source,target_branch:run.branch,sha:run.sha})};
 });
 store.putRecord('issue-data',id,{id});
 const published=await seed('已创建 MR');
 t.mock.timers.tick(300_000);
 try{
  await until(()=>calls===1);
  assert.equal((await published.finish()).statusCode,200);
 }finally{release();}
 await delay(0);
 await published.check(true);
 assert.partialDeepStrictEqual(store.getRecord('issue-data',id),{id,handled:true,ignored:false});
});

test('已合入任务不再自动核对或清理，手动删除仍保护未知文件并清除旧版失败标记',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 let calls=0;
 const {seed,store,remove}=await fixture(t,async()=>{calls++;return {exitCode:1,output:''};});
 const blocked=await seed('已合入');
 const unknown=join(blocked.folder,'other');
 await writeFile(unknown,'retain');
 t.mock.timers.tick(300_000);
 await delay(0);
 assert.equal(store.getRecord('issue-fix-cleanup',blocked.seq),undefined);
 assert.equal((await remove(blocked.seq)).statusCode,409);
 assert.equal(await readFile(unknown,'utf8'),'retain');
 await blocked.check(false);
 store.putRecord('issue-fix-cleanup',blocked.seq,{manual:true});
 await unlink(unknown);
 const other=await seed('已合入','DTS12345');
 t.mock.timers.tick(300_000);
 await delay(0);
 await other.check(false);
 await blocked.check(false);
 assert.equal(calls,0);
 const result=await remove(blocked.seq);
 assert.equal(result.statusCode,200,result.body);
 await blocked.check(true);
 assert.equal(store.getRecord('issue-fix-cleanup',blocked.seq),undefined);
 await other.check(false);
});
