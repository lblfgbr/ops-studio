import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import Fastify from 'fastify';
import {Models} from '../src/modules/models/models.js';
import {predict} from '../src/modules/issues/ai.js';
import {compile} from '../src/modules/issues/rules.js';
import {TaskStore} from '../src/platform/store.js';
import {experienceRoutes,preserveTrackedExperience,type Description} from '../src/modules/issues/experience.js';
import {confirmedLessons,experienceDomain} from '../src/modules/issues/experience-recall.js';
import type {ExperienceInput,ExperienceMr,ExperienceNote} from '../src/modules/issues/experience-types.js';

const id='DTS123456',api='/api/issues/experience';
const change=(iid=1):ExperienceMr=>({repo:'org/Net',iid,branch:'master',url:'',merged:true,sha:'a'.repeat(40),file:'src.ts',diff:'--- src.ts\n+++ src.ts\n+ update()'});
const positive:ExperienceNote={kind:'正向',stage:'问题解决',take:true,source:'Net !1',text:'网元查询检查缓存是否有效'};
const negative:ExperienceNote={kind:'负向',stage:'类型判断',take:true,source:'人工修正',text:'查询异常并非一定是性能问题'};
type Row={id:string;status:string;cycle:number;rev:number;revision:string;label:string;group:string;reason:string;busy:boolean;previous:ExperienceNote[];notes:ExperienceNote[];mrs:ExperienceMr[]};
function setup(t:TestContext,initial='开发人员实施修改',legacy=false){
 const store=new TaskStore(':memory:'),app=Fastify();
 const ticket:Description={id,title:'网元查询',ticket:'缓存未刷新',module:'故障助手',type:'功能单',version:'27B',branch:'master',
  status:initial,code:'',solution:'',corrections:[],working:false};
 const source={ticket,online:true,codehub:true,mrs:[change()],refuse:false,calls:0,inputs:new Array<ExperienceInput>(),
  pause:Promise.resolve(),mrPause:Promise.resolve(),beforeMr:()=>{},known:new Array<string>(),notes:[positive,negative]};
 if(legacy)store.putRecord(experienceDomain,id,{...ticket,summary:{notes:[{...positive,text:'旧版过早确认'}]},decision:'confirmed',
  checked:Date.now(),label:'已确认',group:'confirmed',attempt:'',cycle:1,revision:crypto.randomUUID(),rev:1,
  history:[],mrs:[change()],seen:[],excluded:[],key:'legacy',previous:[],developed:true,advanced:true});
 const tracker=experienceRoutes(app,store,{
  connect:async()=>async()=>({}),details:async()=>source.online?new Map([[id,{}]]):new Map(),
  describe:()=>({...ticket}),changed:()=>{},
  mrs:async(_call,{known})=>{source.known=known;source.calls++;source.beforeMr();await source.mrPause;if(!source.codehub)throw Error();return source.mrs;},
  summarize:async(_store,input)=>{
   source.inputs.push(input);await source.pause;
   if(source.refuse)throw Error('internal-secret');
   return {solution:'校验缓存',adoption:'部分采纳',compare:[],notes:source.notes};
  }
 });
 t.after(async()=>{await app.close();store.close();});
 const read=async()=>(await app.inject(api)).json<{items:Row[]}>().items[0];
 async function idle(){
  for(let i=0;i<80;i++){
   const row=await read();
   if(row&&!row.busy)return row;
   await tick();
  }
  throw Error('回查未完成');
 }
 const post=(path:string,payload:object)=>app.inject({url:api+path,method:'POST',payload});
 const refreshTicket=async(status=ticket.status,one=false)=>{
  ticket.status=status;
  const refresh=await post('/refresh',one?{id}:{});
  assert.equal(refresh.statusCode,200,refresh.body);
 };
 const sync=async(status=ticket.status,one=false)=>{
  await refreshTicket(status,one);
  return idle();
 };
 const hidden=async(status=ticket.status)=>{
  await refreshTicket(status);
  await tick();
  assert.deepEqual((await app.inject(api)).json(),{items:[]});
  assert.deepEqual((await app.inject(api+'?brief=1')).json(),{items:[]});
  assert.equal(tracker.labels().size,0);
 };
 const review=(row:Row,action='confirm',notes=row.notes)=>post('/'+id+'/review',{revision:row.revision,action,...(action==='confirm'?{notes}:{})});
 const patch=(row:Row,fields:object={})=>app.inject({method:'PATCH',url:api+'/'+id,payload:{
  revision:row.revision,index:0,kind:'正向',stage:'问题解决',allModules:true,text:'先核对查询缓存版本',...fields}});
 const remove=(row:Row,index?:number)=>app.inject({method:'DELETE',url:api+'/'+id,payload:{revision:row.revision,index}});
 const recall=(stage:ExperienceNote['stage']='问题解决')=>confirmedLessons(store,{stage,modules:[ticket.module],version:'27B',id:'DTS99999'});
 if(!legacy)tracker.local(id);
 return {app,store,ticket,tracker,source,read,idle,post,sync,hidden,review,recall,remove,patch};
}

test('经验库仅展示有效的已确认记录，待确认、待合入、已忽略、过期和撤回的内容留在核对流程',async t=>{
 const {app,store,source,sync,review,idle}=setup(t);
 async function visible(count:number){
  for(const suffix of ['?confirmed=1','?confirmed=1&brief=1']){
   const response=await app.inject(api+suffix);
   assert.equal(response.statusCode,200);
   const rows=response.json<{items:Row[]}>().items;
   assert.equal(rows.length,count);
   if(count)assert.equal(rows[0]?.group,'confirmed');
  }
 }
 source.mrs=[];
 assert.equal((await sync('已关闭')).group,'tracking');await visible(0);
 source.mrs=[change()];
 const draft=await sync();
 assert.equal(draft.group,'draft');await visible(0);
 assert.equal((await review(draft,'skip')).statusCode,200);await visible(0);
 assert.equal((await review(await idle(),'edit')).statusCode,200);
 assert.equal((await review(await idle(),'confirm',[positive,{...negative,take:false}])).statusCode,200);await visible(1);
 const published=(await app.inject(api+'?confirmed=1')).json<{items:Row[]}>().items[0]!;
 assert.deepEqual(published.notes,[positive]);
 assert.deepEqual(published.previous,[]);
 assert.equal((await idle()).notes.length,2);
 const approved=store.getRecord<Row>(experienceDomain,id)!;
 store.putRecord(experienceDomain,id,{...approved,checked:Date.now()-30*60_000});
 await visible(0);
 const current=await sync();await visible(1);
 assert.equal((await review(current,'edit')).statusCode,200);await visible(0);
});

async function approvedRun(t:TestContext){
 const ctx=setup(t),{store,source,sync,review}=ctx;
 const run={id,seq:'112233445566',branch:'master',url:'https://codehub.huawei.com/org/Net/merge_requests/1'};
 source.mrs=[{...change(),url:run.url}];
 store.putRecord('issue-fix',run.seq,run);
 store.putRecord('issue-experience-plan',run.seq,{version:'27B',solution:'原始方案正文',revision:1});
 assert.equal((await review(await sync('已关闭'))).statusCode,200);
 const archive=()=>{
  preserveTrackedExperience(store,run);
  store.deleteRecord('issue-fix',run.seq);
  store.deleteRecord('issue-experience-plan',run.seq);
 };
 return {...ctx,archive,run};
}

test('归档保留同一份 DTS 审批及回查线索，不延长有效期，回查失败或重开仍停止复用',async t=>{
 const {store,source,run,archive,recall,sync,hidden}=await approvedRun(t);
 const before=recall();
 assert.equal(before.length,1);
 store.putRecord(experienceDomain,id,{...store.getRecord<Row>(experienceDomain,id),checked:Date.now()-30*60_000});
 archive();
 assert.deepEqual(recall(),[]);
 assert.doesNotMatch(JSON.stringify(store.getRecord(experienceDomain,id)),/原始方案正文/);
 assert.equal((await sync()).group,'confirmed');
 assert.deepEqual(source.known,[run.url]);
 assert.deepEqual(recall(),before);
 source.codehub=false;
 assert.equal((await sync()).label,'待核实');assert.deepEqual(recall(),[]);
 source.codehub=true;
 assert.equal((await sync()).group,'confirmed');assert.deepEqual(recall(),before);
 assert.equal(source.inputs.length,1);
 await hidden('退回开发');
 assert.deepEqual(recall(),[]);
 assert.equal((await sync('已关闭')).label,'待合入');
 assert.deepEqual(source.known,[]);
});

test('归档使正在回查的旧结果失效，后续真实合入变化须重新确认',async t=>{
 const {source,archive,recall,sync}=await approvedRun(t);
 const before=recall();
 source.beforeMr=()=>{source.beforeMr=()=>{};archive();};
 source.mrs.push(change(2));
 assert.equal((await sync()).group,'confirmed');assert.deepEqual(recall(),before);
 assert.equal((await sync()).group,'draft');assert.deepEqual(recall(),[]);
 assert.equal((await sync()).rev,2);
});

test('归档不为变更过的方案续用审批，新任务尚无方案时也不回退到归档指纹',async t=>{
 for(const modified of [true,false])await t.test(modified?'原方案发生变化':'新任务',async t=>{
  const {store,run,archive,recall,sync}=await approvedRun(t);
  if(modified)store.putRecord('issue-experience-plan',run.seq,{version:'27B',revision:2});
  archive();
  if(!modified)store.putRecord('issue-fix','next',{...run,seq:'next'});
  assert.equal((await sync()).group,'draft');assert.deepEqual(recall(),[]);
 });
});

test('删除已确认经验校验版本，立即停止召回并保留原单和任务，重新同步及重启都不重建',async t=>{
 const {app,store,ticket,tracker,source,post,sync,review,remove,recall,idle,hidden}=setup(t);
 const draft=await sync('已关闭');
 assert.equal((await review(draft)).statusCode,200);
 const confirmed=await idle();
 const fix={id,seq:'112233445566',branch:'master',url:'保留原 MR'};
 store.putRecord('issue-data',id,ticket);store.putRecord('issue-fix',fix.seq,fix);
 assert.equal((await remove(draft)).statusCode,409);
 for(const [key,payload] of [[id,{}],[id,{revision:confirmed.revision,force:true}],['LOCAL000001',{revision:confirmed.revision}]] as const)
  assert.equal((await app.inject({method:'DELETE',url:api+'/'+key,payload})).statusCode,400);
 assert.equal(recall().length,1);
 const before=source.calls;
 const response=await remove(confirmed);
 assert.equal(response.statusCode,200,response.body);assert.deepEqual(response.json(),{id});
 assert.equal(store.getRecord(experienceDomain,id),undefined);
 assert.deepEqual(store.records('issue-experience-deleted'),[{id}]);
 assert.deepEqual(recall(),[]);
 assert.deepEqual(store.getRecord('issue-data',id),ticket);
 assert.deepEqual(store.getRecord('issue-fix',fix.seq),fix);
 assert.equal((await remove(confirmed)).statusCode,409);
 assert.equal((await review(confirmed,'edit')).statusCode,409);
 assert.equal((await post('/refresh',{id})).statusCode,409);
 tracker.local(id);tracker.refresh();await hidden();
 assert.equal(source.calls,before);
 const restart=Fastify(),seen:string[]=[];
 try{
  const restored=experienceRoutes(restart,store,{
   describe:key=>{seen.push(key);return ticket;},changed:()=>{},connect:async()=>async()=>({}),
   details:async(_call,ids)=>{seen.push(...ids);return new Map();}
  });
  restored.local(id);restored.refresh();await tick();
  assert.deepEqual(seen,[]);
  assert.deepEqual((await restart.inject(api)).json(),{items:[]});
 }finally{await restart.close();}
});

test('跟踪、草稿与已忽略经验都可删除，不能因再次抓取而恢复',async t=>{
 for(const group of ['tracking','draft','ignored'])await t.test(group,async t=>{
  const {source,idle,sync,review,remove,tracker,hidden}=setup(t);
  if(group==='tracking')source.mrs=[];
  const draft=await sync('已关闭');
  if(group==='ignored')assert.equal((await review(draft,'skip')).statusCode,200);
  const row=await idle();
  assert.equal(row.group,group);
  assert.equal((await remove(row)).statusCode,200);
  tracker.remove(id);tracker.local(id);await hidden();
 });
});

test('单条删除使用已勾选序号，保留同单其它经验并更新审批版本，最后一条删除后不再回查',async t=>{
 const {source,store,review,sync,idle,recall,remove,tracker,hidden}=setup(t);
 const draft=await sync('已关闭');
 assert.equal((await remove(draft,0)).statusCode,409);
 const extra={...positive,text:'先检查网元缓存版本',source:'用户补充'};
 assert.equal((await review(draft,'confirm',[{...positive,take:false},negative,extra])).statusCode,200);
 const approved=await idle(),approval=recall()[0]?.revision;
 assert.equal(recall('类型判断').length,1);
 assert.equal((await remove(approved,-1)).statusCode,400);
 assert.equal((await remove(approved,2)).statusCode,409);
 const response=await remove(approved,0);
 assert.equal(response.statusCode,200,response.body);
 const {item}=response.json<{item:Row}>();
 assert.equal(item.group,'confirmed');assert.notEqual(item.revision,approved.revision);
 assert.deepEqual(item.notes,[extra]);assert.deepEqual(recall('类型判断'),[]);
 assert.notEqual(recall()[0]?.revision,approval);
 assert.equal((await remove(approved,0)).statusCode,409);
 const fresh=await sync();
 assert.deepEqual(fresh.notes,[{...positive,take:false},extra]);
 assert.deepEqual(recall('类型判断'),[]);assert.equal(recall().length,1);
 assert.equal(source.inputs.length,1);
 assert.equal((await remove(fresh,0)).statusCode,200);
 assert.equal(store.getRecord(experienceDomain,id),undefined);
 tracker.local(id);await hidden();assert.deepEqual(recall(),[]);
});

test('编辑单条 DTS 经验仅按已收录序号更新，保留来源和同单条目，旧审批和旧版本失效',async t=>{
 const {source,review,patch,sync,idle,recall,store}=setup(t);
 const draft=await sync('已关闭');
 assert.equal((await patch(draft)).statusCode,409);
 const hidden={...positive,take:false},extra={...positive,source:'用户补充',allModules:true};
 assert.equal((await review(draft,'confirm',[hidden,negative,extra])).statusCode,200);
 const approved=await idle(),approval=recall()[0]?.revision;
 const calls=source.calls;
 for(const fields of [{kind:'其它'},{stage:'复盘'},{allModules:'true'},{text:'令牌：危险'},{text:'字'.repeat(421)},
   {text:' '},{source:'替换来源'},{take:false},{index:-1}])
  assert.equal((await patch(approved,fields)).statusCode,400);
 assert.equal((await patch(approved,{index:2})).statusCode,409);
 assert.equal(source.calls,calls);
 const response=await patch(approved);
 assert.equal(response.statusCode,200,response.body);
 const {item}=response.json<{item:Row}>();
 const edited={...positive,source:negative.source,text:'先核对查询缓存版本',allModules:true};
 assert.deepEqual(item.notes,[edited,extra]);assert.equal(item.group,'confirmed');
 assert.notEqual(item.revision,approved.revision);assert.notEqual(recall()[0]?.revision,approval);
 assert.equal(source.calls,calls+1);
 assert.equal((await patch(approved)).statusCode,409);
 assert.deepEqual((await sync()).notes,[hidden,edited,extra]);
 const saved=store.getRecord<Row>(experienceDomain,id)!;
 store.putRecord(experienceDomain,id,{...saved,checked:Date.now()-30*60_000});
 assert.equal((await patch(saved)).statusCode,409);
});

test('DTS 逐条确认适用版本，老客户端编辑保留范围，重新生成草稿只适用问题单版本',async t=>{
 const {app,source,sync,review,idle,patch}=setup(t);
 source.notes=[{...positive,versionScope:'all',allModules:true},negative];
 const draft=await sync('已关闭');
 assert.deepEqual(draft.notes,[positive,negative]);
 const extra={...positive,source:'用户补充'};
 const selected:ExperienceNote[]=[{...positive,versionScope:'all'},negative,{...extra,versionScope:'all'}];
 const confirmed=await review(draft,'confirm',selected);
 assert.equal(confirmed.statusCode,200,confirmed.body);
 const approved=await idle();
 assert.deepEqual(approved.notes,selected);
 assert.deepEqual((await app.inject(api+'?confirmed=1')).json().items[0].notes,selected);
 assert.equal((await review(approved,'edit')).statusCode,200);
 assert.equal((await review(await idle(),'confirm',[positive,negative,extra])).statusCode,200);
 const restored=await sync();
 assert.deepEqual(restored.notes,selected);
 const edited=await patch(restored);
 assert.equal(edited.statusCode,200,edited.body);
 const {item}=edited.json<{item:Row}>();
 assert.equal(item.notes[0]?.versionScope,'all');
 assert.equal(item.notes[0]?.allModules,true);
 const reset=await patch(item,{versionScope:'current'});
 assert.equal(reset.statusCode,200,reset.body);
 assert.equal(reset.json().item.notes[0].versionScope,'current');
 assert.equal(reset.json().item.notes[2].versionScope,'all');
 source.mrs=[change(2)];
 const next=await sync();
 assert.equal(next.group,'draft');
 assert.equal(next.previous[2]?.versionScope,'all');
 assert.deepEqual(next.notes,[positive,negative]);
});

test('DTS 确认和编辑仅接受问题单版本或全部版本，拒绝版本数组且不回查 MR',async t=>{
 const {source,sync,review,post,patch,idle}=setup(t);
 const draft=await sync('已关闭');
 const invalid=[null,{},true,'27B','ALL','',[],['27B'],['27A','27B'],['all']];
 const before=source.calls;
 for(const versionScope of invalid){
  const response=await post('/'+id+'/review',{action:'confirm',revision:draft.revision,notes:[{...positive,versionScope}]});
  assert.equal(response.statusCode,400,response.body);
 }
 assert.equal(source.calls,before);
 assert.equal((await review(draft,'confirm',[{...positive,versionScope:'current'}])).statusCode,200);
 const row=await idle();
 assert.equal(row.notes[0]?.versionScope,'current');
 for(const versionScope of invalid)assert.equal((await patch(row,{versionScope})).statusCode,400);
 assert.equal(source.calls,before+1);
 assert.equal((await idle()).revision,row.revision);
});

test('编辑 DTS 条目会重新核验合入证据，并发修改、删除和合入变化不会被迟到的结果覆盖',async t=>{
 const {source,review,patch,sync,idle,recall,remove}=setup(t);
 assert.equal((await review(await sync('已关闭'))).statusCode,200);
 const approved=await idle();
 let release!:()=>void;
 const started=new Promise<void>(resolve=>{source.beforeMr=resolve;});
 source.mrPause=new Promise<void>(resolve=>{release=resolve;});
 const saving=patch(approved).then(r=>r.statusCode);
 try{
  await started;
  assert.equal((await patch(approved)).statusCode,409);
  assert.equal((await remove(approved,1)).statusCode,200);
 }finally{release();}
 assert.equal(await saving,409);
 const remaining=await idle();
 assert.deepEqual(remaining.notes,[positive]);
 source.mrs.push(change(2));
 assert.equal((await patch(remaining)).statusCode,409);
 assert.equal((await idle()).group,'draft');
 assert.deepEqual(recall(),[]);
});

test('回查 MR 或生成草稿时删除，已启动的请求不能写回经验',async t=>{
 for(const step of ['mrPause','pause'] as const)await t.test(step,async t=>{
  const {source,ticket,post,read,remove,tracker,hidden,store}=setup(t);
  let release!:()=>void;
  source[step]=new Promise<void>(resolve=>{release=resolve;});
  try{
   ticket.status='已关闭';
   await post('/refresh',{});await tick();
   assert.equal(source.calls,1);
   assert.equal(source.inputs.length,step==='pause'?1:0);
   const active=await read();
   assert.equal(active?.busy,true);
   assert.equal((await remove(active!)).statusCode,200);
   tracker.local(id);
  }finally{release();}
  await tick();await hidden();
  assert.equal(source.calls,1);
  assert.equal(store.getRecord(experienceDomain,id),undefined);
 });
});

test('确认入库期间删除优先，迟到的合入校验不得复活已删除经验',async t=>{
 const {source,sync,review,remove,recall,read}=setup(t);
 const draft=await sync('已关闭');
 let release!:()=>void;
 const started=new Promise<void>(resolve=>{source.beforeMr=resolve;});
 source.mrPause=new Promise<void>(resolve=>{release=resolve;});
 const approval=review(draft).then(response=>response.statusCode);
 try{
  await started;
  assert.equal((await read())?.busy,true);
  assert.equal((await remove(draft)).statusCode,200);
 }finally{release();}
 assert.equal(await approval,409);
 assert.equal(await read(),undefined);
 assert.deepEqual(recall(),[]);
});

test('只在问题单关闭且同分支 MR 全部合入后总结，确认、忽略和撤回均按草稿版本生效',async t=>{
 const {app,sync,source,review,idle,recall,hidden}=setup(t);
 await hidden();
 assert.equal(source.calls,0);
 source.mrs=[change(),{...change(2),merged:false},{...change(3),branch:'release'}];
 assert.equal((await sync('已关闭')).label,'待合入');
 assert.equal(source.inputs.length,0);
 source.mrs[1]=change(2);
 const draft=await sync();
 assert.equal(draft.rev,1);assert.equal(draft.group,'draft');
 assert.equal(source.inputs[0]?.mrs.length,2);
 assert.deepEqual(recall(),[]);
 assert.equal((await review(draft,'confirm',[])).statusCode,400);
 assert.equal((await review(draft,'confirm',[{...positive,source:'伪造引用'}])).statusCode,400);
 assert.equal((await review(draft,'confirm',[{...positive,text:'token=secret'}])).statusCode,400);
 assert.equal((await review(draft,'skip')).statusCode,200);
 assert.equal((await review(draft)).statusCode,409);
 const ignored=await sync('关闭');
 assert.equal(ignored.group,'ignored');
 assert.equal((await review(ignored,'edit')).statusCode,200);
 const row=await idle();
 assert.equal((await review(row,'confirm',[{...positive,text:'网元查询先检查缓存'},{...negative,take:false}])).statusCode,200);
 assert.equal(recall()[0]?.notes[0]?.text,'网元查询先检查缓存');
 assert.deepEqual(recall('类型判断'),[]);
 const confirmed=await sync();
 assert.equal(confirmed.group,'confirmed');
 assert.equal(source.inputs.length,1);
 assert.deepEqual((await app.inject(api+'?brief=1')).json().items,[{id,label:'已确认',group:'confirmed'}]);
 assert.equal((await review(confirmed,'edit')).statusCode,200);
 assert.deepEqual(recall(),[]);
});
test('确认前新增合入使旧稿失效，回查中断停用，退回后必须有新合入，撤销后停止',async t=>{
 const {source,sync,review,idle,recall,hidden}=setup(t);
 const draft=await sync('已关闭');
 source.mrs.push(change(2));
 assert.equal((await review(draft)).statusCode,409);
 const amended=await idle();
 assert.equal(amended.rev,2);assert.equal(amended.previous.length,2);
 assert.equal((await review(amended)).statusCode,200);
 assert.equal(recall('类型判断').length,1);
 source.online=false;
 assert.equal((await sync()).label,'待核实');
 assert.deepEqual(recall(),[]);
 source.online=true;
 assert.equal((await sync()).group,'confirmed');
 await hidden('退回开发');
 assert.deepEqual(recall(),[]);
 const waiting=await sync('已关闭');
 assert.equal(waiting.label,'待合入');assert.equal(waiting.cycle,2);
 source.mrs.push(change(3));
 const next=await sync();
 assert.equal(next.rev,3);
 assert.deepEqual(next.mrs.map(m=>m.iid),[3]);
 assert.equal((await review(next)).statusCode,200);
 await hidden('已撤销');
 assert.deepEqual(recall(),[]);
});
test('首次抓取已关闭即核实，确认时发现重新打开立即撤回，迟到的审核不生效',async t=>{
 const {source,ticket,review,idle,read,recall}=setup(t,'关闭');
 const draft=await idle();
 assert.equal(draft.group,'draft');
 assert.equal(source.inputs.length,1);
 ticket.status='待验证';
 assert.equal((await review(draft)).statusCode,409);
 assert.equal(await read(),undefined);
 assert.equal(source.calls,1);
 assert.equal((await review(draft)).statusCode,409);
 assert.deepEqual(recall(),[]);
});
test('升级时停用旧版未关闭的经验，实际关闭后生成新稿，保留用户曾经编辑的内容',async t=>{
 const {sync,source,read,recall}=setup(t,'验证通过',true);
 assert.equal(await read(),undefined);
 assert.deepEqual(recall(),[]);
 const draft=await sync('关闭');
 assert.equal(draft.group,'draft');
 assert.equal(draft.rev,2);
 assert.equal(source.inputs.length,1);
 assert.equal(draft.previous[0]?.text,'旧版过早确认');
 assert.deepEqual(recall(),[]);
});
test('待验证、验证通过、未知代码或冲突状态不总结，已关闭总结失败只允许显式重试',async t=>{
 const {sync,source,ticket,hidden,store}=setup(t,'验证通过');
 for(const state of ['验证通过','待验证','已解决','已验证','待关闭','确认关闭','未关闭','转派','挂起','处理中','DTS099',''])await hidden(state);
 ticket.code='DTS009';await hidden('已关闭');
 ticket.code='DTS001';await hidden('关闭');
 assert.equal(source.calls,0);
 assert.equal(store.getRecord(experienceDomain,id),undefined);
 ticket.code='UNKNOWN_CLOSED_CODE';
 source.refuse=true;
 const failed=await sync('已关闭');
 assert.equal(failed.group,'tracking');assert.doesNotMatch(JSON.stringify(failed),/internal-secret/);
 source.refuse=false;
 await sync();
 assert.equal(source.inputs.length,1);
 assert.equal((await sync('已关闭',true)).group,'draft');
 assert.equal(source.inputs.length,2);
});
test('正在生成时本地收到退回，迟到结果不会覆盖新状态或重新创建已删除单据',async t=>{
 const {source,tracker,ticket,read,post,store}=setup(t);
 function pause(){
  let resolve!:()=>void;
  const promise=new Promise<void>(resume=>{resolve=resume;});
  return {promise,resolve};
 }
 const paused=pause();source.pause=paused.promise;
 ticket.status='已关闭';
 await post('/refresh',{});
 assert.equal(source.inputs.length,1);
 ticket.status='退回开发';tracker.local(id);paused.resolve();
 await tick();assert.equal(await read(),undefined);
 const wait=pause();source.pause=wait.promise;source.mrs.push(change(2));
 ticket.status='已关闭';await post('/refresh',{});
 tracker.remove(id);wait.resolve();await tick();
 assert.equal(store.getRecord(experienceDomain,id),undefined);
});

test('回查 MR 失败也记录 DTS 进度，旧关联暂时消失或补齐合入 SHA 不会跨轮使用',async t=>{
 const {sync,source,review,tracker,idle,recall,hidden}=setup(t);
 source.codehub=false;
 const failed=await sync('已关闭');
 assert.equal(failed.label,'待核实');assert.equal(failed.status,'已关闭');
 await hidden('开发人员实施修改');
 source.codehub=true;
 const draft=await sync('已关闭');
 assert.equal((await review(draft)).statusCode,200);
 const approval=recall()[0]?.revision;
 tracker.remove(id);
 assert.equal((await idle()).group,'confirmed');
 assert.equal((await sync('关闭')).group,'confirmed');
 assert.equal(recall()[0]?.revision,approval);
 source.mrs=[];assert.equal((await sync()).label,'待合入');
 await hidden('退回开发');
 source.mrs=[{...change(),sha:'b'.repeat(40)}];
 const waiting=await sync('已关闭');
 assert.equal(waiting.label,'待合入');assert.equal(waiting.cycle,3);
 assert.equal(source.inputs.length,1);
});

test('识别的两个阶段独立选用已确认经验，隔离解决细节、自身、未勾选内容和其它版本',async t=>{
 const store=new TaskStore(':memory:');
 t.after(()=>store.close());
 const text={active:true,url:'https://test.example/v1/chat/completions',model:'text'};
 const models=new Models(store);models.save({text,vision:{...text,active:false,docs:false,images:false}});
 const prompts:string[]=[];
 const mock:typeof fetch=async(_url,options)=>{
  prompts.push(String(options?.body));
  const result=prompts.length===1?{业务:'故障助手',置信度:'高',判断依据:['标题提到网元查询']}:
   {分类:'功能单',置信度:'高',理由:'结果有误',分析依据:['标题包含查询'],方案:'检查结果'};
  return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
 };
 t.mock.method(globalThis,'fetch',mock);
 const sample={status:'已关闭',title:'网元查询',module:'故障助手',version:'27B',approval:'one',group:'confirmed',checked:Date.now()};
 const module={...positive,stage:'模块识别',text:'关联经验甲'},category={...negative,text:'关联经验乙'};
 const seed=(key:string,tag:string,version:string)=>store.putRecord(experienceDomain,key,{...sample,id:key,version,
  summary:{notes:[module,category].map(n=>({...n,text:tag}))}});
 store.putRecord(experienceDomain,'DTS55555',{...sample,id:'DTS55555',summary:{notes:[module,category,
  {...positive,text:'修复细节'}, {...module,take:false,text:'没有勾选'}]}});
 seed(id,'本单历史','27B');seed('DTS99999','过期版本','26B');
 store.putRecord(experienceDomain,'DTS44444',{...sample,id:'DTS44444',status:'验证通过',
  summary:{notes:[module,category].map(n=>({...n,text:'未关闭经验'}))}});
 const kb=compile(['### 1. 故障助手\n- **典型关键词**：网元查询']);
 const cfg={enabled:true,active:'27B',text:true,category:true,vision:false,mrs:false,comments:false};
 const input={id,status:'开发人员实施修改',title:'故障助手网元查询',detail:'',solution:'',feature:'',comments:'',severity:'',
  b:'MAE-MIE V100R027C10B041',c:'',projects:[]};
 const ai=await predict(input,cfg,kb,models.current(),'stamp',new AbortController().signal,{module:true,category:true},{},undefined,store);
 assert.equal(prompts.length,2);
 assert.match(prompts[0]!,/关联经验甲/);assert.doesNotMatch(prompts[0]!,/关联经验乙/);
 assert.match(prompts[1]!,/关联经验乙/);assert.doesNotMatch(prompts[1]!,/关联经验甲/);
 assert.doesNotMatch(prompts.join(''),/本单历史|过期版本|修复细节|没有勾选|未关闭经验/);
 assert.ok(ai.category?.sources.some(s=>s.includes('DTS55555')));
 // Recognition starts with no matching module or alias. Only the explicit
 // cross-business note may contribute to the first classification.
 store.putRecord(experienceDomain,'DTS33333',{...sample,id:'DTS33333',module:'告警管理',title:'跨月统计',summary:{notes:[
  {...module,allModules:true,text:'跨月统计核对时区'},
  {...module,text:'跨月统计仅用于告警管理'},
  {...category,allModules:true,text:'跨月统计分类建议'}
 ]}});
 await predict({...input,title:'跨月统计'},cfg,kb,models.current(),'stamp',new AbortController().signal,
  {module:true,category:false},{},undefined,store);
 assert.match(prompts[2]!,/跨月统计核对时区/);
 assert.match(prompts[2]!,/全部业务/);
 assert.doesNotMatch(prompts[2]!,/仅用于告警管理|跨月统计分类建议/);
});

test('启动只恢复未关闭单的单号，批量回查确认关闭后才读取合入证据',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();});
 const open='DTS123457',cancelled='DTS123458';
 for(const key of [id,open,cancelled])store.putRecord('issue-data',key,{id:key,status:key===cancelled?'已撤销':'验证通过'});
 const described:string[]=[],queried:string[]=[],sources:string[]=[];
 const tracker=experienceRoutes(app,store,{
  changed:()=>{},connect:async()=>async()=>({}),
  details:async(_call,ids)=>{
   queried.push(...ids);
   return new Map(ids.map(key=>[key,{status:key===id?'已关闭':'验证通过'}]));
  },
  describe:(key,row)=>{
   described.push(key);
   return {id:key,title:'查询',ticket:'检查缓存',module:'故障助手',type:'功能单',version:'27B',branch:'master',
    status:String(row?.status),code:'',solution:'',corrections:[],working:false};
  },
  mrs:async(_call,request)=>{sources.push(request.id);return [];}
 });
 assert.deepEqual(described,[]);
 assert.deepEqual(store.records(experienceDomain),[]);
 tracker.refresh();
 await tick();
 assert.deepEqual(queried.sort(),[id,open]);
 assert.deepEqual(described.sort(),[id,open]);
 assert.deepEqual(sources,[id]);
 assert.deepEqual([...tracker.labels()],[[id,'待合入']]);
});
