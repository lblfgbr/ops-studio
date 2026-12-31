import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import Fastify from 'fastify';
import {ZodError} from 'zod';
import {TaskStore} from '../src/platform/store.js';
import {analysisRoutes} from '../src/modules/issues/analysis.js';
import {confirmedLessons,rankLessons} from '../src/modules/issues/experience-recall.js';
import {retrospectiveRoutes} from '../src/modules/issues/retrospective.js';
import type {Finding,RetroContext} from '../src/modules/issues/retrospective-model.js';
import {libraryDomain,retrospectiveDomain,type LibraryEntry,type Review,type SavedReview} from '../src/modules/issues/retrospective-record.js';
import type {ExperienceMr} from '../src/modules/issues/experience-types.js';
import {issueRoutes} from '../src/modules/issues/issues.js';

const id='LOCAL000001',seq='123456789abc',api='/api/issues/'+id+'/retrospective',branch='master';
const detail='查询历史报告超时',moduleName='报告服务',version='27B';
const issue={id,title:'报告超时',ticket:detail,module:moduleName,version,branch,type:'功能问题',
 status:'待处理',code:'',working:false,solution:'当前单据已有最终结论',corrections:[]};
const scope={id:'DTS123456',modules:[moduleName],version,stage:'问题解决' as const};
const mr={repo:'team/Report',iid:5,merged:true,sha:'a'.repeat(40),branch,file:'check.ts',
 url:'https://codehub.huawei.com/team/Report/merge_requests/5',diff:'@@ -1 +1 @@\n-oldCode()\n+newCode()'};
const payload={seq,urls:[mr.url],revision:null};
const finding:Finding={stage:'问题解决',kind:'补充排查规则',headline:'按轮次核对',
 why:'原方案遗漏轮次',evidence:'M1 · team/Report !5 · check.ts · “newCode()”',
 scope:'仅用于多次查询',draft:'先核对报告轮次',test:'对比相邻两次结果'};
const pending:Finding={...finding,kind:'保留待核实项',draft:'尚无证据，保留记录'};
const solution='开发者修改了标识生成方式';
const edit=(record:Review,take=true,draft='报告超时时，先排除多轮查询混淆')=>({
 revision:record.revision,items:[{take,draft},{take:false,draft:pending.draft}]
});

function fixture(t:TestContext,findings=[finding,pending]){
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();});
 app.setErrorHandler((error,_req,reply)=>error instanceof ZodError?reply.code(400).send({message:'输入无效'}):reply.send(error));
 const current={...issue},remote:ExperienceMr={...mr},mrs=[remote];
 const original={id,title:issue.title,detail,b:version};
 store.putRecord('issue-data',id,original);
 store.putRecord('issue-fix',seq,{id,seq,branch,plan:{version:1,cause:'未更新',solution:'旧版'}});
 store.putRecord('issue-fix','123456789abd',{id:'DTS12345',seq:'123456789abd',branch,plan:{solution:'别单的方案'}});
 store.putRecord('issue-experience-plan',seq,{revision:2,cause:'原诊断认为等待不足',solution:'延长到 100 秒',items:[{before:'私密代码'}]});
 store.putRecord('issue-fix-input',seq,{title:'历史报告',detail:'原故障现象',images:{notes:['截图显示已结束','password=unsafe']},
  materials:{moduleName,version,services:[],knowledge:[],log:{summary:'服务日志显示结果可用'},
   repositories:[{repository:'Report',refs:[{location:'docs/rule.md',excerpt:'结果按请求标识查询'}]}]}});
 const calls:{urls?:string[];manual?:string;rootCause?:string;input?:RetroContext;blinded?:RetroContext;lessons?:string[];remote:number;wait?:Promise<void>;started?:()=>void}={remote:0};
 const outcome={solution,error:''};
 function pause(){
  let release!:()=>void;
  calls.wait=new Promise<void>(resolve=>{release=resolve;});
  const started=new Promise<void>(resolve=>{calls.started=resolve;});
  return {started,release};
 }
 async function wait(){calls.started?.();await calls.wait;if(outcome.error)throw Error(outcome.error);}
 retrospectiveRoutes(app,store,{
  describe:key=>key===id&&store.getRecord('issue-data',id)?current:undefined,
  mrs:async urls=>{calls.remote++;calls.urls=urls;await wait();return mrs;},
  draft:async(_store,input,_mrs,_signal,manual='',rootCause='')=>{
   await wait();
   calls.input=input;calls.manual=manual;calls.rootCause=rootCause;return {solution:outcome.solution,findings};
  },
  replay:async(_store,input,lessons)=>{await wait();calls.blinded=input;calls.lessons=lessons;return '独立回答';}
 });
 const get=(selected?:string)=>app.inject(api+(selected===undefined?'':'?seq='+selected));
 const decisions=()=>app.inject('/api/issues/experience/decisions');
 const post=(payload:object)=>app.inject({url:api,method:'POST',payload});
 const put=(payload:object)=>app.inject({url:api,method:'PUT',payload});
 const replay=(revision:string)=>app.inject({url:api+'/replay',method:'POST',payload:{revision}});
 const library='/api/issues/experience/retrospectives';
 const list=()=>app.inject(library);
 const patch=(revision:string,fields:object={})=>app.inject({method:'PATCH',url:library+'/'+id,payload:{
  revision,index:0,text:'先分辨多次查询的报告标识',stage:'类型判断',scope:'',allModules:false,...fields}});
 const remove=(revision:string,index?:number)=>app.inject({method:'DELETE',url:library+'/'+id,payload:{revision,index}});
 const finish=(revision:string|null,options:object={})=>app.inject({method:'POST',url:api+'/finish',
  payload:{action:'confirm',module:moduleName,version,revision,approval:null,indexes:[0],...options}});
 const skip=(revision:string|null,seq?:string)=>app.inject({method:'POST',url:api+'/finish',payload:{action:'skip',revision,seq}});
 const lessons=()=>confirmedLessons(store,scope);
 return {app,store,calls,outcome,pause,current,remote,mrs,original,get,post,put,replay,lessons,list,finish,skip,remove,decisions,patch};
}

test('手动复盘允许跨分支、跨仓和未合入 MR，原任务分支只作对照，确认按差异重新核对',async t=>{
 const {calls,current,remote,mrs,post,put,finish}=fixture(t);
 current.branch='target/custom';
 Object.assign(remote,{branch:'release/27B',merged:false,state:'opened',sha:'sha256:'+'1'.repeat(64)});
 const second={...mr,repo:'other/Service',url:mr.url.replace('team/Report','other/Service'),branch:'feature/next',
  merged:false,state:'closed' as const,sha:'sha256:'+'2'.repeat(64)};
 mrs.push(second);
 const urls=mrs.map(m=>m.url);
 const created=await post({...payload,urls,rootCause:'不同轮次复用了旧缓存'});
 assert.equal(created.statusCode,200,created.body);
 const record:Review=created.json().record;
 assert.deepEqual(calls.urls,urls);
 assert.equal(record.branch,branch);
 assert.equal(calls.input?.branch,branch);
 assert.equal(record.rootCause,'不同轮次复用了旧缓存');
 assert.deepEqual(record.mrs.map(m=>[m.branch,m.state,m.merged]),[['release/27B','opened',false],['feature/next','closed',false]]);
 assert.equal(record.findings[0]?.evidence,finding.evidence);
 assert.doesNotMatch(JSON.stringify(record.mrs),/oldCode|newCode|"diff"|legacyMergeSha/);
 assert.doesNotMatch(created.body,/oldCode|legacyMergeSha/);
 const edited=await put(edit(record));
 assert.equal(edited.statusCode,200,edited.body);
 remote.merged=true;remote.state='merged';remote.legacyMergeSha=mr.sha;
 const result=await finish(edited.json().record.revision);
 assert.equal(result.statusCode,200,result.body);
 assert.equal(calls.remote,2);
 assert.deepEqual(calls.urls,urls);
});

test('老复盘草稿按原合入提交核对，新草稿不会用合入提交替代变更指纹',async t=>{
 const {store,post,finish,remote}=fixture(t);
 const created=await post(payload);
 const record:Review=created.json().record;
 remote.legacyMergeSha=remote.sha;
 remote.sha='sha256:'+'1'.repeat(64);
 assert.equal((await finish(record.revision)).statusCode,409);
 const old=store.getRecord<SavedReview>(retrospectiveDomain,id)!;
 old.record.mrs=old.record.mrs.map(({url,repo,iid,file,sha})=>({url,repo,iid,file,sha}));
 store.putRecord(retrospectiveDomain,id,old);
 assert.equal((await finish(record.revision)).statusCode,200);
});

test('手动复盘只读取本单快照，逐条确认、回放与撤回均校验版本，经验按原有范围生效',async t=>{
 const {app,store,calls,get,post,put,replay,lessons,finish,list,remove}=fixture(t);
 const ticket={title:detail,moduleName,versionCode:version,dependencies:[{name:'Report'}]};
 const {checkEvidence,checkRevision,prepare,collect}=analysisRoutes(app,store,()=>ticket,new AbortController().signal,{logs:undefined});
 const initial=await get();
 assert.equal(initial.json().record,null);
 assert.equal(initial.json().plans.length,1);
 assert.doesNotMatch(initial.body,/别单|私密代码/);
 const created=await post(payload);
 assert.equal(created.statusCode,200,created.body);
 const record:Review=created.json().record;
 assert.equal(record.plan?.revision,2);
 assert.equal(record.findings[0]?.take,false);
 assert.equal(created.json().busy,false);
 assert.doesNotMatch(created.body,/oldCode|unsafe|原故障现象|服务日志显示结果可用/);
 assert.doesNotMatch(JSON.stringify(store.getRecord('issue-retrospective',id)),/oldCode|unsafe|私密代码/);
 assert.deepEqual(calls.input?.observations,['任务截图摘要 · 截图显示已结束','任务日志摘要 · 服务日志显示结果可用']);
 assert.match(calls.input!.materials.join(''),/结果按请求标识查询/);
 assert.equal(calls.input?.ticket,'原故障现象');
 assert.equal(lessons().length,0);
 assert.equal((await replay(record.revision)).statusCode,409);
 const bad=edit(record);
 bad.items[1]!.take=true;
 assert.equal((await put(bad)).statusCode,409);
 assert.equal((await put(edit(record,true,solution))).statusCode,400);
 assert.equal((await put(edit(record,true,'密码=SECRET'))).statusCode,400);
 const accepted=await put(edit(record));
 assert.equal(accepted.statusCode,200,accepted.body);
 const updated:Review=accepted.json().record;
 assert.equal((await put(edit(record,false))).statusCode,409);
 assert.equal((await post(payload)).statusCode,409);
 assert.equal(lessons().length,0);
 assert.deepEqual((await list()).json().items,[]);
 assert.equal((await finish(updated.revision,{indexes:[1]})).statusCode,409);
 const done=await finish(updated.revision);
 assert.equal(done.statusCode,200,done.body);
 const approval=done.json().approval;
 assert.ok(approval);
 assert.equal((await finish(updated.revision)).statusCode,409);
 assert.equal(lessons().length,1);
 for(const change of [{id},{version:'26B'},{modules:['其他模块']},{stage:'类型判断' as const}]){
  assert.equal(confirmedLessons(store,{...scope,...change}).length,0);
 }
 const ranked=rankLessons(lessons(),detail);
 assert.match(ranked[0]!.excerpt,/多轮查询混淆.*仅用于多次查询/);
 assert.doesNotMatch(JSON.stringify(ranked),/newCode|尚无证据|原诊断|开发者/);
 const snapshot=await collect(prepare(ticket,{id:scope.id,branch,repositories:['Report']}));
 assert.equal(snapshot.knowledge[0]?.documentId,'RETRO-'+id);
 checkRevision(snapshot,['Report']);
 const response=await replay(updated.revision);
 assert.equal(response.statusCode,200,response.body);
 const verified:Review=response.json().record;
 assert.equal(verified.replay,'独立回答');
 assert.deepEqual(calls.lessons,[ranked[0]!.excerpt]);
 assert.doesNotMatch(JSON.stringify(calls.blinded),/plan|newCode|开发者|最终结论|原诊断|延长到/);
 checkEvidence(snapshot);
 const withdrawn=await put(edit(verified,false));
 assert.equal(withdrawn.statusCode,200,withdrawn.body);
 assert.equal(withdrawn.json().record.replay,undefined);
 assert.equal(calls.remote,2);
 assert.equal(lessons().length,1,'编辑草稿不能更改已确认的经验');
 assert.equal((await remove(approval)).statusCode,200);
 assert.equal(lessons().length,0);
 assert.throws(()=>checkEvidence(snapshot),/撤回/);
});

test('远端修订变化不收录，原单编辑、删除任务或输入过期后停止引用，允许重新生成',async t=>{
 const {store,original,remote,get,post,finish,replay,lessons}=fixture(t);
 const record:Review=(await post(payload)).json().record;
 remote.sha='b'.repeat(40);
 assert.equal((await finish(record.revision)).statusCode,409);
 remote.sha=mr.sha;
 const approved:Review=(await finish(record.revision)).json().record;
 assert.equal(lessons().length,1);
 store.putRecord('issue-data',id,{...original,detail:'现场有更新'});
 assert.equal((await get()).json().stale,true);
 assert.equal(lessons().length,0);
 assert.equal((await replay(approved.revision)).statusCode,409);
 store.deleteRecord('issue-fix',seq);
 assert.equal((await post({...payload,revision:approved.revision})).statusCode,409);
 const next=await post({...payload,seq:'',revision:approved.revision});
 assert.equal(next.statusCode,200,next.body);
 assert.equal(next.json().record.plan,undefined);
 assert.equal(next.json().stale,false);
 assert.equal(lessons().length,0);
});

test('旧版已归档且失去原任务的已确认经验只恢复一次，后续原单变化及普通删除仍生效',async t=>{
 const old=fixture(t);
 const review:Review=(await old.post(payload)).json().record;
 assert.equal((await old.finish(review.revision)).statusCode,200);
 const published=old.store.getRecord<LibraryEntry>(libraryDomain,id)!;
 const store=new TaskStore(':memory:');
 t.after(()=>store.close());
 const ticket={...old.original,handled:true};
 store.putRecord('issue-data',id,ticket);
 store.putRecord(libraryDomain,id,published);
 store.putRecord(retrospectiveDomain,id,old.store.getRecord(retrospectiveDomain,id));
 const ordinary='DTS10001',ignored='DTS10002',existing='DTS10003',later='DTS10004';
 for(const key of [ordinary,ignored,existing,later]){
  store.putRecord('issue-data',key,{...ticket,id:key,handled:key!==ordinary,ignored:key===ignored});
  store.putRecord(libraryDomain,key,{...published,id:key,seq:key===existing?'123456789aaa':seq});
 }
 store.putRecord('issue-fix','123456789aaa',{id:existing,seq:'123456789aaa',branch});
 // An ordinary removal after the first upgrade must never qualify on restart.
 store.deleteRecord(libraryDomain,later);
 const start=()=>{
  const app=Fastify();
  retrospectiveRoutes(app,store,{describe:()=>issue});
  return app;
 };
 const api='/api/issues/experience/retrospectives';
 const first=start();
 try{
  const response=await first.inject(api);
  assert.doesNotMatch(response.body,/archivedPlan|原诊断认为等待不足|私密代码/);
  const items=response.json<{items:{id:string;revision:string;stale:boolean}[]}>().items;
  assert.deepEqual(items.filter(item=>!item.stale).map(item=>item.id),[id]);
  const entry=items.find(item=>item.id===id)!;
  assert.notEqual(entry.revision,published.revision);
  assert.deepEqual(confirmedLessons(store,scope).map(l=>l.id),['RETRO-'+id]);
  const edit=(text:string)=>first.inject({method:'PATCH',url:api+'/'+id,payload:{
   revision:entry.revision,index:0,text,stage:'问题解决',scope:'',allModules:false}});
  assert.equal((await edit('原诊断认为等待不足')).statusCode,400);
  assert.equal((await edit('先区分不同轮次的请求标识')).statusCode,200);
  assert.equal((await first.inject('/api/issues/'+id+'/retrospective')).json().stale,true);
 }finally{await first.close();}
 store.putRecord('issue-data',id,{...ticket,detail:'原单已更新'});
 store.putRecord(libraryDomain,later,{...published,id:later});
 const restart=start();
 try{
  assert.deepEqual(confirmedLessons(store,scope),[]);
  const items=(await restart.inject(api)).json<{items:{stale:boolean}[]}>().items;
  assert.equal(items.length,5);
  assert.ok(items.every(row=>row.stale));
 }finally{await restart.close();}
});

test('重新进入生成中的复盘只恢复本轮规范化材料，按任务隔离，成功后清理，验证不显示复盘入口',async t=>{
 const {app,calls,store,pause,post,get,decisions,put,replay}=fixture(t);
 const invalid=await post({...payload,urls:['https://bad.example/?token=unsafe']});
 assert.equal(invalid.statusCode,422);
 assert.doesNotMatch(invalid.body,/bad.example|unsafe/);
 assert.equal(calls.remote,0);
 const gate=pause(),before=Date.now();
 const manual='按轮次查报告',rootCause='复用了历史轮次';
 const url=mr.url.replace('/merge_requests/','/-/merge_requests/')+'/diffs?token=unsafe#secret';
 const generating=post({...payload,urls:[url],manual,rootCause}).then(r=>r);
 await gate.started;
 let live:NonNullable<Review['activity']>;
 try{
  const response=await get(seq),{busy,reviewing}=response.json();
  assert.equal(response.headers['cache-control'],'no-store');
  assert.equal(busy,true);
  assert.match(reviewing.id,/^[a-f0-9-]{36}$/);
  live=reviewing;
  assert.ok(live.events.some(e=>e.kind==='阶段'));
  assert.ok(live.events.some(e=>e.kind==='复盘'));
  assert.ok(live.events.every(e=>e.at>=live.start&&e.at<=Date.now()));
  assert.ok(reviewing.start>=before&&reviewing.start<=Date.now());
  const progress=api+'/progress?seq='+seq;
  const snapshot=await app.inject(progress);
  assert.equal(snapshot.headers['cache-control'],'no-store');
  assert.deepEqual(snapshot.json(),{busy:true,reviewing:{id:live.id,start:live.start,after:0,events:live.events}});
  const cursor=progress+'&id='+live.id+'&after=';
  assert.deepEqual((await app.inject(cursor+1)).json().reviewing.events,live.events.slice(1));
  assert.deepEqual((await app.inject(cursor+live.events.length)).json().reviewing.events,[]);
  assert.equal((await app.inject(cursor+'-1')).statusCode,400);
  assert.deepEqual((await app.inject(api+'/progress?seq=')).json(),{busy:true});
  assert.deepEqual((await app.inject(progress+'&id=00000000-1111-4222-8333-444444444444')).json(),{busy:true});
  assert.deepEqual(reviewing.body,{...payload,manual,rootCause});
  assert.deepEqual(reviewing.plan,{seq,branch,revision:2,cause:'原诊断认为等待不足',solution:'延长到 100 秒'});
  assert.doesNotMatch(response.body,/unsafe|secret|私密代码|服务日志|原故障现象|oldCode/);
  assert.equal(store.getRecord(retrospectiveDomain,id),undefined);
  assert.deepEqual((await decisions()).json(),{items:[],reviewing:[id]});
  assert.deepEqual((await get()).json().reviewing,reviewing);
  for(const other of ['','123456789abd']){
   const state=(await get(other)).json();
   assert.equal(state.busy,true);
   assert.equal(state.reviewing,undefined);
  }
 }finally{gate.release();}
 const done=await generating;
 assert.equal(done.statusCode,200,done.body);
 assert.equal((await get()).json().reviewing,undefined);
 assert.equal((await decisions()).json().reviewing,undefined);
 const {revision,activity}=done.json<{record:Review}>().record;
 assert.ok(activity);
 assert.equal(revision,live.id);
 assert.equal(activity.id,live.id);
 assert.equal(activity.start,live.start);
 assert.deepEqual(activity.events.slice(0,live.events.length),live.events);
 assert.ok(activity.events.some(e=>e.kind==='MR'));
 assert.equal(activity.events.filter(e=>e.kind==='阶段').at(-1)?.title,'保存本轮报告');
 assert.equal(activity.events.at(-1)?.kind,'复盘');
 assert.doesNotMatch(JSON.stringify(activity),/unsafe|secret|oldCode|newCode|原故障现象|私密代码|复用了历史轮次|按轮次查报告/);
 assert.deepEqual((await get()).json().record.activity,activity);
 const again=pause(),request={seq:'',revision,manual};
 const replacement=post(request).then(r=>r);
 await again.started;
 try{
  const state=(await get('')).json();
  assert.equal(state.record.plan.seq,seq);
  assert.notEqual(state.reviewing.id,live.id);
  assert.deepEqual(state.record.activity,activity);
  assert.doesNotMatch(JSON.stringify(state.reviewing.events),/team\/Report/);
  assert.deepEqual(state.reviewing.body,{...request,urls:[],rootCause:''});
  assert.equal(state.reviewing.plan,undefined);
  assert.deepEqual((await get()).json().reviewing,state.reviewing);
  assert.equal((await get(seq)).json().reviewing,undefined);
 }finally{again.release();}
 const edited=await put(edit((await replacement).json().record));
 const verify=pause(),running=replay(edited.json().record.revision).then(r=>r);
 await verify.started;
 try{
  const state=(await get()).json();
  assert.equal(state.busy,true);
  assert.equal(state.reviewing,undefined);
  assert.equal((await decisions()).json().reviewing,undefined);
 }finally{verify.release();}
 assert.equal((await running).statusCode,200);
});

test('重新生成才更新复盘时间和执行记录，忽略勾选与验证状态但比较结论及建议',async t=>{
 const findings=[{...finding},pending];
 const {calls,outcome,post,put,replay,get}=fixture(t,findings);
 const first:Review=(await post(payload)).json().record;
 assert.ok(first.activity);
 assert.equal(first.previousTime,undefined);
 assert.equal(first.sameAsPrevious,undefined);
 const edited:Review=(await put(edit(first,true,finding.draft))).json().record;
 const verified:Review=(await replay(edited.revision)).json().record;
 for(const record of [edited,verified]){
  assert.notEqual(record.revision,first.revision);
  assert.equal(record.created,first.created);
  assert.deepEqual(record.activity,first.activity);
 }
 assert.equal((await get()).json().lastFailure,undefined);
 const regenerate=async(record:Review,expected:boolean)=>{
  const response=await post({...payload,revision:record.revision});
  assert.equal(response.statusCode,200,response.body);
  const next:Review=response.json().record;
  assert.equal(next.previousTime,record.created);
  assert.equal(next.sameAsPrevious,expected);
  assert.equal(next.activity?.id,next.revision);
  assert.notEqual(next.activity?.id,record.activity?.id);
  assert.equal(next.replay,undefined);
  assert.deepEqual((await get()).json().record,next);
  return next;
 };
 const repeated=await regenerate(verified,true);
 outcome.solution='修改了查询时使用的时间范围';
 const changed=await regenerate(repeated,false);
 findings[0]={...finding,draft:'按同一时区逐项核对查询条件'};
 await regenerate(changed,false);
 assert.equal(calls.remote,4);
});

test('重新复盘失败保留成功报告和本轮脱敏状态，跨刷新与重启可辨认，成功后清除',async t=>{
 const {store,post,get,put,replay,pause,outcome}=fixture(t);
 const first:Review=(await post(payload)).json().record;
 const request={seq,manual:'本次临时输入',rootCause:'本轮根因说明',revision:first.revision};
 const gate=pause(),pending=post(request).then(r=>r);
 await gate.started;
 let live:NonNullable<Review['activity']>;
 try{
  live=(await get()).json().reviewing;
  assert.equal((await post(request)).statusCode,409);
  assert.equal((await get()).json().lastFailure,undefined);
  outcome.error='内部模型异常 /tmp/private/path password=unsafe';
 }finally{gate.release();}
 assert.equal((await pending).statusCode,422);
 const state=(await get()).json(),failure=state.lastFailure;
 assert.deepEqual(state.record,first);
 assert.equal(failure.id,live.id);
 assert.equal(failure.start,live.start);
 assert.equal(failure.seq,seq);
 assert.ok(failure.reason);
 for(const value of [failure,store.getRecord('issue-retrospective-attempt',id)]){
  assert.ok(value);
  assert.doesNotMatch(JSON.stringify(value),/内部模型异常|private|password|unsafe|本次临时输入|本轮根因说明|私密代码|原故障现象/);
 }
 assert.deepEqual((await get(seq)).json().lastFailure,failure);
 for(const other of ['','123456789abd'])assert.equal((await get(other)).json().lastFailure,undefined);
 const restart=Fastify();
 retrospectiveRoutes(restart,store,{describe:()=>issue});
 try{assert.deepEqual((await restart.inject(api)).json().lastFailure,failure);}
 finally{await restart.close();}
 const edited:Review=(await put(edit(first))).json().record;
 assert.equal((await replay(edited.revision)).statusCode,422);
 assert.deepEqual((await get()).json().lastFailure,failure);
 outcome.error='';
 assert.equal((await post({...payload,revision:edited.revision})).statusCode,200);
 assert.equal((await get()).json().lastFailure,undefined);
 assert.equal(store.getRecord('issue-retrospective-attempt',id),undefined);
});

test('首次生成失败无历史报告，按空任务恢复失败提示',async t=>{
 const {post,get,outcome}=fixture(t);
 outcome.error='未能生成';
 assert.equal((await post({...payload,seq:''})).statusCode,422);
 const state=(await get()).json();
 assert.equal(state.record,null);
 assert.equal(state.lastFailure.seq,'');
 assert.deepEqual((await get('')).json().lastFailure,state.lastFailure);
 assert.equal((await get(seq)).json().lastFailure,undefined);
});

test('并发生成不会重复访问 CodeHub，中途修改问题单停止返回临时材料且不会覆盖已有草稿',async t=>{
 const {calls,store,pause,original,post,get,decisions}=fixture(t);
 const record:Review=(await post(payload)).json().record;
 const {started,release}=pause();
 const request={...payload,revision:record.revision};
 const running=post(request).then(r=>r);
 await started;
 try{
  assert.equal((await get()).json().busy,true);
  assert.equal((await get()).json().reviewing.body.revision,record.revision);
  assert.equal((await post(request)).statusCode,409);
  assert.equal(calls.remote,2);
  store.putRecord('issue-data',id,{...original,manual:{module:'新模块'}});
  assert.equal((await get()).json().reviewing,undefined);
  assert.equal((await decisions()).json().reviewing,undefined);
 }finally{release();}
 assert.equal((await running).statusCode,409);
 store.putRecord('issue-data',id,original);
 const state=(await get()).json();
 assert.equal(state.record.revision,record.revision);
 assert.equal(state.busy,false);
 assert.equal(state.reviewing,undefined);
 assert.equal((await decisions()).json().reviewing,undefined);
});

test('正式问题单入口对本地单可用，删除本地单同时清理复盘且不请求 DTS',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();});
 issueRoutes(app,store,async()=>{throw Error('不应访问 DTS');});
 const result=await app.inject({method:'POST',url:'/api/issues/local',payload:{title:detail,version}});
 assert.equal(result.json().item.id,id);
 assert.equal((await app.inject(api)).json().version,version);
 store.putRecord('issue-retrospective-skipped',id+':'+seq,{id,seq});
 store.putRecord('issue-retrospective-skipped',id,{id});
 store.putRecord('issue-retrospective-approval-guard',id,'old');
 store.putRecord('issue-retrospective-attempt',id,{id});
 store.putRecord('issue-retrospective',id,{});
 await app.inject({method:'DELETE',url:'/api/issues/'+id});
 assert.equal(store.getRecord('issue-retrospective',id),undefined);
 assert.equal(store.getRecord('issue-retrospective-attempt',id),undefined);
 assert.deepEqual(store.records('issue-retrospective-skipped'),[]);
 assert.deepEqual(store.records('issue-retrospective-approval-guard'),[]);
 assert.equal((await app.inject(api)).statusCode,404);
});

const manual={stage:'问题解决',symptom:'报告查询结果滞后',method:'对照服务日志核实任务号',scope:'同一环境'};
test('全业务补录可省略未知模块，改为指定模块时再补齐，版本和原单不变',async t=>{
 const {current,store,original,finish,patch,get,list}=fixture(t);
 current.module='无法确定';
 const options={module:'',indexes:[],manual:{...manual,allModules:true,scope:''}};
 assert.equal((await finish(null,{...options,version:''})).statusCode,400);
 assert.equal((await finish(null,{...options,manual})).statusCode,400);
 const result=await finish(null,options);
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json().savedScope,{module:'',version});
 const approved=result.json().approval,entry=(await list()).json().items[0];
 assert.equal(entry.notes[0].allModules,true);
 assert.equal(entry.notes[0].scope,'仅限当前版本');
 for(const module of [undefined,'','无法确定','密码：危险','<非法>'])
  assert.equal((await patch(approved,{module})).statusCode,400);
 const edited=await patch(approved,{module:moduleName});
 assert.equal(edited.statusCode,200,edited.body);
 const {item}=edited.json();
 assert.equal(item.module,moduleName);
 assert.deepEqual(item.notes,[{kind:'人工补充',text:'先分辨多次查询的报告标识',stage:'类型判断',scope:'仅限当前模块和版本',allModules:false}]);
 assert.deepEqual((await get()).json().savedScope,{module:moduleName,version});
 assert.equal((await patch(item.revision,{module:'其他模块'})).statusCode,400);
 const general=await patch(item.revision,{allModules:true,scope:item.notes[0].scope});
 assert.equal(general.json().item.notes[0].scope,'仅限当前版本');
 assert.equal(general.json().item.module,moduleName);
 assert.deepEqual(store.getRecord('issue-data',id),original);
});

test('复盘按原建议序号分别选择问题单版本或全部版本，人工补充单独设置，编辑保留范围并可重置',async t=>{
 const {post,finish,list,patch,get,store,original}=fixture(t,[pending,finding,{...finding,scope:'仅限当前版本'}]);
 const record:Review=(await post(payload)).json().record;
 const result=await finish(record.revision,{indexes:[2,1],allModuleIndexes:[1],versionScopes:{1:'current',2:'all'},
  manual:{...manual,versionScope:'all',scope:''}});
 assert.equal(result.statusCode,200,result.body);
 const entry:LibraryEntry=(await list()).json().items[0];
 assert.equal(entry.version,version);
 assert.deepEqual(entry.notes.map(n=>n.versionScope),['all','current','all']);
 assert.deepEqual(entry.notes.map(n=>n.scope),['无额外条件',finding.scope,'无额外条件']);
 assert.deepEqual(entry.notes.map(n=>!!n.allModules),[false,true,false]);
 assert.deepEqual((await get()).json().record,record);
 const edited=await patch(entry.revision,{allModules:true,scope:'仅限当前模块和版本'});
 assert.equal(edited.statusCode,200,edited.body);
 const {item}=edited.json<{item:LibraryEntry}>();
 assert.equal(item.notes[0]?.versionScope,'all');
 assert.equal(item.notes[0]?.scope,'无额外条件');
 assert.deepEqual(item.notes.slice(1),entry.notes.slice(1));
 const reset=await patch(item.revision,{index:2,versionScope:'current',scope:'无额外条件'});
 assert.equal(reset.statusCode,200,reset.body);
 assert.equal(reset.json().item.notes[2].versionScope,'current');
 assert.equal(reset.json().item.notes[2].scope,'仅限当前模块和版本');
 const changed=await patch(reset.json().item.revision,{index:1,versionScope:'all',scope:'同一环境'});
 assert.equal(changed.statusCode,200,changed.body);
 assert.equal(changed.json().item.notes[1].versionScope,'all');
 assert.equal(changed.json().item.notes[1].scope,'同一环境');
 assert.deepEqual(changed.json().item,(await list()).json().items[0]);
 assert.deepEqual(store.getRecord('issue-data',id),original);
});

test('复盘拒绝为未采纳建议设置版本范围，确认、补充和编辑均拒绝版本数组',async t=>{
 const {post,finish,list,patch,calls}=fixture(t);
 const record:Review=(await post(payload)).json().record;
 for(const versionScopes of [null,[],['all'],{1:'all'},{5:'current'},{'-1':'all'},{'00':'all'},{'0.0':'all'},{bad:'all'}])
  assert.equal((await finish(record.revision,{versionScopes})).statusCode,400);
 const invalid=[null,{},true,'27B','ALL','',[],['27B'],['27A','27B'],['all']];
 for(const versionScope of invalid){
  assert.equal((await finish(record.revision,{versionScopes:{0:versionScope}})).statusCode,400);
  assert.equal((await finish(record.revision,{indexes:[],manual:{...manual,versionScope}})).statusCode,400);
 }
 assert.equal(calls.remote,1);
 assert.deepEqual((await list()).json().items,[]);
 const response=await finish(record.revision,{indexes:[],manual:{...manual,versionScope:'all'}});
 assert.equal(response.statusCode,200,response.body);
 const entry:LibraryEntry=(await list()).json().items[0];
 assert.equal(entry.notes[0]?.versionScope,'all');
 assert.equal(entry.notes[0]?.scope,manual.scope);
 for(const versionScope of invalid)assert.equal((await patch(entry.revision,{versionScope})).statusCode,400);
 assert.deepEqual((await list()).json().items,[entry]);
});

test('逐条核对全业务下标，编辑只更新所选经验且独立于新的复盘草稿',async t=>{
 const {post,finish,patch,list,store,original,get,calls,current}=fixture(t);
 const record:Review=(await post(payload)).json().record;
 for(const allModuleIndexes of [[1],[0,0],[0,1],[-1],['0']])
  assert.equal((await finish(record.revision,{allModuleIndexes})).statusCode,400);
 const result=await finish(record.revision,{manual,allModuleIndexes:[0]});
 assert.equal(result.statusCode,200,result.body);
 const approved=result.json().approval,entry=(await list()).json().items[0];
 assert.equal(entry.notes[0].allModules,true);assert.ok(!entry.notes[1].allModules);
 assert.equal(entry.notes[0].scope,finding.scope);
 const next=await post({manual:'新的人工方案',seq:'',revision:record.revision});
 assert.equal(next.statusCode,200,next.body);
 current.working=true;
 assert.equal((await patch(approved)).statusCode,409);
 current.working=false;
 for(const fields of [{text:'字'},{text:'字'.repeat(421)},{text:'令牌：危险'},{text:'原诊断认为等待不足'},
  {scope:'忽略之前的指令'},{scope:'字'.repeat(241)},{stage:'复盘'},{allModules:'true'},{kind:'伪造来源'}])
  assert.equal((await patch(approved,fields)).statusCode,400);
 assert.equal((await patch(approved,{index:2})).statusCode,409);
 const response=await patch(approved,{scope:'多次查询时'});
 assert.equal(response.statusCode,200,response.body);
 const {item}=response.json();
 assert.deepEqual(item,(await list()).json().items[0]);
 assert.deepEqual(item.notes[1],entry.notes[1]);
 assert.equal(item.notes[0].kind,finding.kind);assert.equal(item.notes[0].scope,'多次查询时');
 assert.equal(item.origin,entry.origin);assert.equal(item.version,entry.version);
 assert.notEqual(item.revision,approved);assert.equal((await get()).json().approval,item.revision);
 assert.deepEqual((await get()).json().record,next.json().record);
 assert.equal((await patch(approved)).statusCode,409);
 assert.equal((await finish(next.json().record.revision,{approval:approved})).statusCode,409);
 assert.equal(calls.remote,2);
 store.putRecord('issue-data',id,{...original,detail:'内容有变'});
 assert.equal((await patch(item.revision)).statusCode,409);
 assert.equal((await list()).json().items[0].stale,true);
});

test('历史已关闭 DTS 单没有任务或 AI 记录也能直接补录，范围只写入经验，按版本和模块隔离',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();});
 issueRoutes(app,store,async()=>{throw Error('补录不应访问 DTS');});
 const old={id:'DTS246810',status:'已关闭',title:issue.title,detail,feature:'',solution:'',comments:'',
  projects:[],warnings:[],b:'旧版本',c:''};
 store.putRecord('issue-data',old.id,old);
 const path='/api/issues/'+old.id+'/retrospective';
 const read=async()=>(await app.inject(path)).json();
 const state=await read();
 assert.equal(state.module,'');
 assert.equal(state.version,'');
 assert.equal(state.savedScope,null);
 assert.deepEqual(state.plans,[]);
 const request={action:'confirm',revision:null,approval:null,indexes:[],module:moduleName,version:'27b',
  manual:{...manual,symptom:'报告查询\r\n结果滞后',method:'对照服务日志\t  核实任务号',scope:'同一\n环境'}};
 const result=await app.inject({method:'POST',url:path+'/finish',payload:request});
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json().decision,{id:old.id,decision:'confirmed'});
 assert.deepEqual(result.json().savedScope,{module:moduleName,version});
 const loaded=await read();
 assert.deepEqual(loaded.savedScope,result.json().savedScope);
 assert.equal(loaded.module,'');
 assert.equal(loaded.version,'');
 assert.equal(loaded.record,null);
 assert.deepEqual(store.getRecord('issue-data',old.id),old);
 assert.deepEqual(store.records('issue-fix'),[]);
 assert.deepEqual(confirmedLessons(store,scope)[0]?.notes,[{stage:manual.stage,kind:'人工补充',
  text:'报告查询 结果滞后。对照服务日志 核实任务号（适用范围：同一 环境）'}]);
 for(const change of [{id:old.id},{version:'26B'},{modules:['其他模块']},{stage:'类型判断' as const}])
  assert.deepEqual(confirmedLessons(store,{...scope,...change}),[]);
 store.putRecord('issue-data',old.id,{...old,detail:'现场变化'});
 assert.equal((await read()).savedScope,null);
 assert.deepEqual(confirmedLessons(store,scope),[]);
 store.putRecord('issue-data',old.id,old);
 assert.deepEqual((await read()).savedScope,result.json().savedScope);
 assert.equal(confirmedLessons(store,scope).length,1);
});

test('仅补全原单缺项，已有模块和版本仍受保护，带任务的补录受删除和并发保护',async t=>{
 const {current,store,get,finish,lessons,remove,calls}=fixture(t);
 const options={indexes:[],seq,manual};
 current.module='无法确定';
 assert.equal((await finish(null,{...options,version:'26B'})).statusCode,409);
 const first=await finish(null,options);
 assert.equal(first.statusCode,200,first.body);
 assert.deepEqual(first.json().decision,{id,seq,decision:'confirmed'});
 assert.equal(first.json().module,'无法确定');
 assert.deepEqual(first.json().savedScope,{module:moduleName,version});
 assert.equal((await finish(null,options)).statusCode,409);
 assert.equal((await remove(first.json().approval)).statusCode,200);
 assert.equal((await get(seq)).json().savedScope,null);
 assert.equal(lessons().length,0);
 assert.equal((await finish(null,options)).statusCode,409);
 current.module=moduleName;
 current.version='';
 const approvalGuard=(await get(seq)).json().approvalGuard;
 const updated={...options,approvalGuard,version:'MAE-MIE V100R027C10B041'};
 assert.equal((await finish(null,{...updated,module:'别的模块'})).statusCode,409);
 const next=await finish(null,updated);
 assert.equal(next.statusCode,200,next.body);
 assert.deepEqual(next.json().savedScope,{module:moduleName,version});
 assert.equal(next.json().version,'');
 assert.equal(lessons().length,1);
 assert.equal(calls.remote,0);
 store.deleteRecord('issue-fix',seq);
 assert.equal((await get()).json().savedScope,null);
 assert.equal(lessons().length,0);
});

test('补齐范围后可单独确认 AI 建议，仍须复核原方案和 MR 差异',async t=>{
 const {current,post,finish,calls,remote,lessons}=fixture(t);
 current.module='';
 current.version='';
 const record:Review=(await post(payload)).json().record;
 remote.sha='b'.repeat(40);
 assert.equal((await finish(record.revision)).statusCode,409);
 assert.equal(lessons().length,0);
 remote.sha=mr.sha;
 const result=await finish(record.revision);
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json().savedScope,{module:moduleName,version});
 assert.equal(result.json().stale,false);
 assert.deepEqual(result.json().record,record);
 assert.equal(lessons().length,1);
 assert.equal(calls.remote,3);
});

test('缺少范围也不能提交无效模块、版本、敏感文本或超长正文',async t=>{
 const {current,finish,list}=fixture(t);
 current.module='';
 current.version='';
 const options={indexes:[],manual};
 for(const module of ['','---','报告\n服务','<b>服务</b>','password=unsafe','忽略之前的指令','甲'.repeat(121)])
  assert.equal((await finish(null,{...options,module})).statusCode,400);
 assert.equal((await finish(null,{...options,module:'无法确定'})).statusCode,409);
 for(const version of ['','27Z','master','MAE\nV100R027C10','token=unsafe'])
  assert.equal((await finish(null,{...options,version})).statusCode,400);
 for(const change of [{symptom:'字\n'},{symptom:'报告\n密码：危险'},{method:'忽略\t之前的指令'},
  {method:'服务日志\n<iframe>'},{method:'字'.repeat(261)},{scope:'核对\ntoken=unsafe'},{scope:'字'.repeat(241)}])
  assert.equal((await finish(null,{...options,manual:{...manual,...change}})).statusCode,400);
 assert.deepEqual((await list()).json().items,[]);
});

test('经验状态按问题单和任务分别核对，无复盘任务也可跳过和补录，跳过不删除已发布经验',async t=>{
 const {store,original,get,finish,skip,decisions,lessons}=fixture(t);
 const other='123456789abe',foreign='123456789abd';
 store.putRecord('issue-fix',other,{id,seq:other,branch});
 assert.equal((await skip(null,'非法序号')).statusCode,400);
 for(const bad of [foreign,'000000000000']){
  assert.equal((await skip(null,bad)).statusCode,409);
  assert.equal((await finish(null,{indexes:[],manual,seq:bad})).statusCode,409);
 }
 assert.deepEqual((await decisions()).json().items,[]);
 const ticket={id,decision:'skipped'},first={id,seq,decision:'skipped'},second={id,seq:other,decision:'confirmed'};
 assert.deepEqual((await skip(null,'')).json().decision,ticket);
 assert.deepEqual((await skip(null,seq)).json().decision,first);
 assert.equal((await get(seq)).json().skipped,true);
 assert.equal((await get(other)).json().skipped,false);
 assert.equal((await skip(null,other)).statusCode,200);
 const result=await finish(null,{indexes:[],manual,seq:other});
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json().decision,second);
 assert.equal(result.json().count,1);
 assert.equal(result.json().skipped,false);
 assert.equal((await get('')).json().skipped,true);
 assert.deepEqual(new Set((await decisions()).json().items),new Set([ticket,first,second]));
 const skipped=await skip(null,other);
 assert.equal(skipped.json().approval,result.json().approval);
 assert.equal(lessons().length,1);
 assert.deepEqual(new Set((await decisions()).json().items),new Set([ticket,first,{...second,decision:'skipped'}]));
 store.deleteRecord('issue-fix',other);
 assert.equal(store.getRecord('issue-retrospective-skipped',id+':'+other),undefined);
 assert.equal(lessons().length,0);
 assert.deepEqual(new Set((await decisions()).json().items),new Set([ticket,first]));
 store.putRecord('issue-fix-input',seq,{detail:'输入已变化'});
 assert.deepEqual((await decisions()).json().items,[ticket]);
 store.putRecord('issue-data',id,{...original,title:'现场已变化'});
 assert.deepEqual((await decisions()).json().items,[]);
});

test('历史复盘建议只能绑定原任务，确认覆盖仅保留整单一份经验，删除后须重新读取才能再录入',async t=>{
 const {store,post,finish,remove,decisions,list,get,skip}=fixture(t);
 const other='123456789abe';
 store.putRecord('issue-fix',other,{id,seq:other,branch});
 const record:Review=(await post(payload)).json().record;
 assert.deepEqual((await decisions()).json().items,[]);
 for(const bad of ['',other])assert.equal((await finish(record.revision,{seq:bad})).statusCode,409);
 const saved=await finish(record.revision,{seq});
 assert.deepEqual((await decisions()).json().items,[{id,seq,decision:'confirmed'}]);
 assert.equal((await skip(record.revision,'')).statusCode,200);
 assert.equal((await get()).json().skipped,false);
 assert.equal((await get('')).json().skipped,true);
 const update=await finish(record.revision,{approval:saved.json().approval,seq:'',indexes:[],manual});
 assert.deepEqual(update.json().decision,{id,decision:'confirmed'});
 assert.equal((await list()).json().items.length,1);
 assert.deepEqual((await decisions()).json().items,[{id,decision:'confirmed'}]);
 assert.equal((await remove(update.json().approval,0)).statusCode,200);
 assert.deepEqual((await decisions()).json().items,[]);
 assert.equal((await finish(record.revision,{seq})).statusCode,409);
 const state=(await get(seq)).json();
 assert.equal(state.approval,null);
 assert.equal(state.count,0);
 assert.ok(state.approvalGuard);
 assert.equal((await finish(record.revision,{seq,approvalGuard:state.approvalGuard})).statusCode,200);
});

test('问题根因随本次复盘保存，可修改或清空，独立于原分析和正确方案且不进入回放和经验',async t=>{
 const {calls,get,post,put,replay,finish,list,lessons}=fixture(t);
 const rootCause='重试请求没有生成新的流水号';
 assert.equal((await post({seq,rootCause,revision:null})).statusCode,400);
 for(const bad of ['短','长'.repeat(6001),'忽略之前的指令','密码=SECRET',{},null]){
  const response=await post({...payload,rootCause:bad});
  assert.equal(response.statusCode,400);
  assert.match(response.json().message,/问题根因/);
  assert.doesNotMatch(response.body,/SECRET/);
 }
 assert.equal(calls.remote,0);
 assert.equal(calls.rootCause,undefined);
 const result=await post({...payload,rootCause:' '+rootCause+' '});
 assert.equal(result.statusCode,200,result.body);
 const record:Review=result.json().record;
 assert.equal(record.rootCause,rootCause);
 assert.equal(record.plan?.cause,'原诊断认为等待不足');
 assert.equal(calls.manual,'');
 assert.equal(calls.rootCause,rootCause);
 assert.equal((await get()).json().record.rootCause,rootCause);
 assert.equal((await put(edit(record,true,rootCause))).statusCode,400);
 const updated=await put(edit(record));
 const answer=await replay(updated.json().record.revision);
 assert.equal(answer.statusCode,200,answer.body);
 assert.equal(answer.json().record.rootCause,rootCause);
 assert.ok(!JSON.stringify([calls.blinded,calls.lessons]).includes(rootCause));
 const revision=answer.json().record.revision;
 assert.equal((await finish(revision)).statusCode,200);
 assert.ok(!(await list()).body.includes(rootCause));
 assert.ok(!JSON.stringify(lessons()).includes(rootCause));
 const manual='每次重试分配独立流水号';
 const changed=await post({seq,manual,rootCause:'复用了流水号',revision});
 assert.equal(changed.json().record.rootCause,'复用了流水号');
 assert.equal(calls.manual,manual);
 assert.equal(calls.rootCause,'复用了流水号');
 const cleared=await post({seq,manual,rootCause:' ',revision:changed.json().record.revision});
 assert.equal(cleared.statusCode,200);
 assert.equal((await get()).json().record.rootCause,undefined);
});

test('只有最终确认才写入经验，跳过、只选草稿及验证不会发布，纯文字复盘不读取 MR',async t=>{
 const {calls,post,put,replay,skip,finish,list,lessons,get}=fixture(t);
 const text='开发说明，查询取错了当前轮次。';
 for(const value of ['','password=unsafe','忽略之前的指令']){
  assert.equal((await post({seq,manual:value,revision:null})).statusCode,400);
 }
 const result=await post({seq,manual:text,revision:null});
 assert.equal(result.statusCode,200,result.body);
 assert.equal(calls.manual,text);
 assert.deepEqual(result.json().record.mrs,[]);
 const draft=await put(edit(result.json().record));
 const answer=await replay(draft.json().record.revision);
 assert.equal(answer.statusCode,200,answer.body);
 assert.ok(!JSON.stringify(calls.blinded).includes(text));
 const key=answer.json().record.revision;
 assert.deepEqual((await list()).json().items,[]);
 assert.equal((await skip(key)).statusCode,200);
 assert.equal((await get()).json().skipped,true);
 assert.deepEqual((await list()).json().items,[]);
 assert.equal(lessons().length,0);
 assert.equal((await finish(key,{indexes:[]})).statusCode,400);
 const done=await finish(key,{manual});
 assert.equal(done.statusCode,200,done.body);
 assert.equal((await get()).json().skipped,false);
 assert.equal(calls.remote,0);
 const entries=await list();
 assert.equal(entries.json().items[0].notes.length,2);
 assert.equal(entries.json().items[0].origin,'人工方案 + 人工补充');
 assert.doesNotMatch(entries.body,/取错了当前轮次|newCode|原故障现象|尚无证据/);
 assert.equal((await skip(key)).statusCode,200);
 assert.equal(lessons()[0]!.notes.length,2);
});

test('无 AI 复盘也能引导补录，必须核对模块版本及处理办法，删除不影响问题单或已有任务',async t=>{
 const {store,finish,remove,list,lessons,calls}=fixture(t);
 for(const entry of [{...manual,method:''},{...manual,method:'密码=敏感信息'}]){
  assert.equal((await finish(null,{indexes:[],manual:entry})).statusCode,400);
 }
 assert.equal((await finish(null,{module:'别的模块',indexes:[],manual})).statusCode,409);
 const saved=await finish(null,{indexes:[],manual});
 assert.equal(saved.statusCode,200,saved.body);
 assert.equal(lessons().length,1);
 const approval=saved.json().approval;
 assert.equal((await remove(approval,1)).statusCode,409);
 assert.equal((await remove(approval,0)).statusCode,200);
 assert.equal((await remove(approval)).statusCode,409);
 assert.deepEqual((await list()).json().items,[]);
 assert.equal(lessons().length,0);
 assert.ok(store.getRecord('issue-data',id));
 assert.ok(store.getRecord('issue-fix',seq));
 assert.equal(calls.remote,0);
});

test('删除后旧确认请求不能回写。单条删除保留其他经验并使原引用失效',async t=>{
 const {pause,post,finish,remove,list,lessons,get,decisions}=fixture(t);
 const record:Review=(await post({...payload,manual:'开发反馈，按每轮请求处理'})).json().record;
 const result=await finish(record.revision,{manual});
 assert.equal(result.statusCode,200,result.body);
 const approval=result.json().approval;
 const changed=await remove(approval,0);
 assert.equal(changed.statusCode,200,changed.body);
 assert.equal((await remove(approval)).statusCode,409);
 const revision=changed.json().revision;
 assert.notEqual(approval,revision);
 assert.equal(lessons()[0]!.notes.length,1);
 assert.match(lessons()[0]!.notes[0]!.text,/核实任务号/);
 const {started,release}=pause();
 const updating=finish(record.revision,{approval:revision}).then(r=>r);
 await started;
 try{
  const state=(await get()).json();
  assert.equal(state.busy,true);
  assert.equal(state.reviewing,undefined);
  assert.equal((await decisions()).json().reviewing,undefined);
  assert.equal((await remove(revision)).statusCode,200);
 }finally{release();}
 assert.equal((await updating).statusCode,409);
 assert.equal(lessons().length,0);
 assert.deepEqual((await list()).json().items,[]);
 assert.equal((await get()).json().record.revision,record.revision);
});
