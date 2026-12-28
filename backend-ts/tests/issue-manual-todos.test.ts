import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import Fastify from 'fastify';
import {z} from 'zod';
import {TaskStore} from '../src/platform/store.js';
import {issueRoutes} from '../src/modules/issues/issues.js';

const manual='DTS10001',assigned='DTS10002',missing='DTS10003',api='/api/issues';
const response=(result:unknown)=>({content:[{text:JSON.stringify({status:'success',result})}]});
const ticket=(id:string,status='开发人员实施修改',code='')=>({dtsBizNo:id,...status?{dtsStatusName:status}:{},...code?{dtsStatus:code}:{},briefDesc:'故障诊断',updateAt:'same'});
const todo=z.object({ids:z.array(z.string()),at:z.string(),account:z.string(),synced:z.boolean().optional()});
const items=z.array(z.object({id:z.string(),status:z.string(),closed:z.boolean(),cancelled:z.boolean(),developerFix:z.boolean(),handled:z.boolean().optional(),ignored:z.boolean(),restoreScope:z.enum(['mine','closed','none']).optional(),manualTodoAt:z.string().optional()}));
const list=z.object({todos:todo.nullable(),items});
const fetched=z.object({items,errors:z.array(z.object({id:z.string()}))});

function markArchived(store:TaskStore,...ids:string[]){
 for(const id of ids){
  const ticket=store.getRecord<object>('issue-data',id);
  assert.ok(ticket);
  store.putRecord('issue-data',id,{...ticket,handled:true});
 }
}

async function fixture(t:TestContext,inMemory=false){
 const directory=inMemory?undefined:await mkdtemp(join(tmpdir(),'ops-issue-todos-'));
 const source={mine:new Set<string>(),listed:new Map<string,ReturnType<typeof ticket>>(),
  tickets:new Map([manual,assigned].map(id=>[id,ticket(id)])),offline:false,connections:0};
 const start=async()=>{
  const store=new TaskStore(directory?join(directory,'state.sqlite'):':memory:'),app=Fastify();
  issueRoutes(app,store,async()=>async(method,params)=>{
   if(method==='initialize'){source.connections++;return {};}
   if(source.offline)throw Error();
   if(params.name==='getUserInfo')return response({displayName:'测试账号'});
   if(params.name==='listByVersionAndHead'){
    const datas=[...source.mine].map(id=>source.listed.get(id)??source.tickets.get(id));
    return response({total:datas.length,datas});
   }
   assert.equal(params.name,'batchQueryTicket');
   const {arg0}=z.object({arg0:z.array(z.string())}).parse(params.arguments);
   return response({datas:arg0.flatMap(id=>source.tickets.get(id)??[])});
  });
  const settings=await app.inject({url:api+'/settings',method:'PUT',payload:{mrs:false}});
  assert.equal(settings.statusCode,200);
  const post=(path:string,payload:object={})=>app.inject({url:api+path,method:'POST',payload});
  return {store,app,post,fetch:async(ids:string[],selectedOnly=false)=>fetched.parse((await post('/fetch',{ids,selectedOnly})).json()),
   sync:async()=>todo.parse((await post('/sync')).json()),
   read:async()=>list.parse((await app.inject(api)).json()),
   stop:async()=>{await app.close();store.close();}};
 };
 let current=await start();
 t.after(async()=>{await current.stop();if(directory)await rm(directory,{recursive:true,force:true});});
 async function ignore(ids:string[],ignored:boolean){
  const before=source.connections;
  const result=await current.post('/ignore',{ids,ignored});
  assert.equal(result.statusCode,200,result.body);
  assert.deepEqual(result.json(),{ids,ignored});
  assert.equal(source.connections,before);
 }
 return {source,ignore,get service(){return current;},restart:async()=>{await current.stop();current=await start();}};
}

test('手动抓取先于待办同步，只有成功单按号去重入库；重启、同步覆盖和失败都不丢',async t=>{
 const f=await fixture(t);
 assert.equal((await f.service.read()).todos,null);
 const result=await f.service.fetch([manual,manual.toLowerCase(),missing]);
 assert.equal(result.items.length,1);
 assert.equal(result.errors[0]?.id,missing);
 const first=await f.service.read();
 assert.deepEqual(first.todos?.ids,[manual]);
 assert.equal(first.todos?.synced,false);
 assert.ok(first.items[0]?.manualTodoAt);
 assert.equal(f.service.store.getRecord('issue-todos','current'),undefined);
 await f.restart();
 assert.deepEqual(await f.service.read(),first);
 f.source.mine.add(manual);f.source.mine.add(assigned);
 assert.deepEqual((await f.service.sync()).ids,[manual,assigned]);
 f.source.mine.delete(manual);
 const remote=await f.service.sync();
 assert.deepEqual(remote.ids,[assigned,manual]);
 assert.equal(remote.account,'测试账号');
 assert.deepEqual(todo.parse(f.service.store.getRecord('issue-todos','current')).ids,[assigned]);
 assert.deepEqual((await f.service.read()).todos,remote);
 f.source.offline=true;
 assert.equal((await f.service.post('/sync')).statusCode,424);
 assert.deepEqual((await f.service.read()).todos,remote);
});

test('重新抓取既不误加历史单，也不清除已手动加入的单；单删、批删均移除手动标记',async t=>{
 const f=await fixture(t),{source,service}=f;
 source.mine.add(assigned);
 await service.sync();
 const fetched=await service.fetch([manual]);
 const added=fetched.items[0]?.manualTodoAt;
 source.mine.clear();await service.sync();
 await service.fetch([manual,assigned],true);
 const state=await service.read();
 assert.deepEqual(state.todos?.ids,[manual]);
 assert.equal(state.items.find(item=>item.id===manual)?.manualTodoAt,added);
 assert.equal(state.items.find(item=>item.id===assigned)?.manualTodoAt,undefined);
 assert.equal((await service.app.inject({url:api+'/'+manual,method:'DELETE'})).statusCode,200);
 assert.deepEqual((await service.read()).todos?.ids,[]);
 await service.fetch([manual,assigned]);
 assert.equal((await service.post('/remove',{ids:[manual,assigned]})).statusCode,200);
 assert.deepEqual((await service.read()).todos?.ids,[]);
 source.mine.add(assigned);await service.sync();source.mine.clear();
 assert.deepEqual((await service.sync()).ids,[]);
});

test('已处理单删仅清除本地单据、校正和手动复盘经验，保留历史解决任务与知识中心自动草稿',async t=>{
 const {service,source}=await fixture(t,true),{app,store}=service;
 source.tickets.set(manual,ticket(manual,'已关闭'));
 await service.fetch([manual,assigned]);
 assert.ok((await service.read()).items.find(item=>item.id===manual)?.closed);
 const connections=source.connections;
 const tracking=store.getRecord<Record<string,unknown>>('issue-experience',manual);
 assert.ok(tracking);
 const draft={...tracking,rev:1,group:'draft',label:'待确认',checked:Date.now()};
 const run={seq:'aaaaaaaaaaaa',id:manual,state:'已合入',repo:'Demo',branch:'main',created:new Date().toISOString()};
 store.putRecord('issue-experience',manual,draft);
 store.putRecord('issue-fix',run.seq,run);
 store.putRecord('issue-corrections',manual,['已校正']);
 store.putRecord('issue-retrospective',manual,{id:manual});
 store.putRecord('issue-retrospective-experience',manual,{id:manual});
 const remove=()=>app.inject({method:'DELETE',url:api+'/'+manual+'?scope=closed'});
 assert.equal((await remove()).statusCode,409,'仅 DTS 关闭不属于已处理');
 markArchived(store,manual);
 const result=await remove();
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json(),{id:manual});
 assert.equal((await remove()).statusCode,404);
 for(const domain of ['issue-data','issue-corrections','issue-retrospective','issue-retrospective-experience']){
  assert.equal(store.getRecord(domain,manual),undefined,domain);
 }
 assert.deepEqual(store.getRecord('issue-experience',manual),draft);
 assert.deepEqual(store.getRecord('issue-fix',run.seq),run);
 const after=await service.read();
 assert.deepEqual(after.items.map(item=>item.id),[assigned]);
 assert.deepEqual(after.todos?.ids,[assigned]);
 assert.equal(source.connections,connections);
});

test('已处理批删仅移除勾选单及其跟踪记录，重复单号去重，缺号时整批保留',async t=>{
 const {service,source}=await fixture(t,true),other='DTS10004';
 source.tickets.set(manual,ticket(manual,'关闭'));
 source.tickets.set(assigned,ticket(assigned,'已关闭'));
 source.tickets.set(other,ticket(other,'已关闭'));
 await service.fetch([manual,assigned,other]);
 markArchived(service.store,manual,assigned);
 const before=await service.read(),connections=source.connections;
 assert.equal(before.items.length,3);
 assert.ok(before.items.every(item=>item.closed));
 const remove=(ids:string[])=>service.post('/remove?scope=closed',{ids});
 assert.equal((await remove([manual,other,assigned])).statusCode,409);
 assert.equal((await remove([manual,missing,assigned])).statusCode,404);
 assert.deepEqual(await service.read(),before);
 const result=await remove([assigned,manual,assigned]);
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json(),{ids:[assigned,manual]});
 assert.deepEqual((await service.read()).items,before.items.filter(item=>item.id===other));
 for(const id of [assigned,manual])assert.equal(service.store.getRecord('issue-experience',id),undefined);
 assert.ok(service.store.getRecord('issue-experience',other));
 assert.equal(source.connections,connections);
});

test('单据未归档、被忽略或有未结束的解决任务时，单删和批删均返回 409，整批不变',async t=>{
 const {service,source,ignore}=await fixture(t,true);
 for(const id of [manual,assigned])source.tickets.set(id,ticket(id,'已关闭'));
 await service.fetch([manual,assigned]);
 const protect=async(reason:string)=>{
  const before=await service.read(),connections=source.connections;
  const single=await service.app.inject({method:'DELETE',url:api+'/'+assigned+'?scope=closed'});
  assert.equal(single.statusCode,409,reason);
  const batch=await service.post('/remove?scope=closed',{ids:[manual,assigned]});
  assert.equal(batch.statusCode,409,reason);
  assert.deepEqual(await service.read(),before,reason);
  assert.equal(source.connections,connections);
 };
 markArchived(service.store,manual);
 await protect('DTS 已关闭但未归档');
 markArchived(service.store,assigned);
 await ignore([assigned],true);
 assert.equal((await service.read()).items.find(t=>t.id===assigned)?.restoreScope,'closed');
 await protect('已忽略');
 await ignore([assigned],false);
 const run={seq:'aaaaaaaaaaaa',id:assigned,repo:'Demo',branch:'main',created:new Date().toISOString()};
 for(const state of ['排队中','分析中','执行中','待确认','已暂缓','等待补充','待核对']){
  service.store.putRecord('issue-fix',run.seq,{...run,state});
  await protect(state);
 }
 const failed={...run,state:'失败',diagnostic:{code:'MR_SETUP_FAILED'},step:4,iid:'1',url:'https://git.example/demo/-/merge_requests/1'};
 service.store.putRecord('issue-fix',run.seq,failed);
 await protect('MR 配置仍待恢复');
 service.store.putRecord('issue-fix',run.seq,{...failed,superseded:true});
 assert.equal((await service.post('/remove?scope=closed',{ids:[manual,assigned]})).statusCode,200);
 assert.deepEqual((await service.read()).items,[]);
});

test('待处理仅保留开发人员修改节点，其他状态不改变原有关闭和撤销判断',async t=>{
 const {source,service}=await fixture(t);
 source.mine.add(manual);source.mine.add(assigned);
 await service.fetch([manual]);
 for(const status of ['待验证','验证通过','挂起','关闭','已关闭','已撤销','开发人员实施修改','开发人员修改']){
  source.tickets.set(manual,ticket(manual,status));
  const closed=status==='关闭'||status==='已关闭';
  const developerFix=status==='开发人员实施修改'||status==='开发人员修改';
  const expected=developerFix?[manual,assigned]:[assigned];
  assert.deepEqual((await service.sync()).ids,expected);
  const after=await service.read();
  assert.deepEqual(after.todos?.ids,expected);
  assert.deepEqual(todo.parse(service.store.getRecord('issue-todos','current')).ids,[manual,assigned]);
  assert.equal(after.items.find(item=>item.id===manual)?.developerFix,developerFix);
  assert.equal(after.items.find(item=>item.id===manual)?.closed,closed);
  assert.equal(after.items.find(item=>item.id===manual)?.cancelled,status==='已撤销');
 }
 source.mine.clear();await service.sync();
 for(const status of ['已关闭','退回开发','开发人员修改']){
  source.tickets.set(manual,ticket(manual,status));
  const refreshed=await service.fetch([manual],true);
  assert.equal(refreshed.items[0]?.closed,status==='已关闭');
  assert.deepEqual((await service.read()).todos?.ids,status==='开发人员修改'?[manual]:[]);
 }
});

test('按号抓取已关闭单保留只读状态但不归档，后台回查仍能更新待处理归属',async t=>{
 const {source,service}=await fixture(t);
 source.tickets.set(manual,ticket(manual,'已关闭'));
 assert.equal((await service.fetch([manual])).items[0]?.closed,true);
 assert.equal((await service.read()).todos,null);
 for(const status of ['开发人员实施修改','待验证','已关闭']){
  source.tickets.set(manual,ticket(manual,status));
  await service.sync();
  await tick();
  const view=await service.read();
  assert.equal(view.items[0]?.closed,status==='已关闭');
  assert.ok(!view.items[0]?.handled);
  assert.deepEqual(view.todos?.ids,status==='开发人员实施修改'?[manual]:[]);
 }
});

test('仅节点码 DTS009 可认定开发修改，明确的其他节点、相似名称和未知状态均不进入待处理',async t=>{
 const {source,service}=await fixture(t);
 source.mine.add(manual);
 for(const [name,code,developerFix] of [
  ['','DTS009',true],['待验证','DTS009',false],['已关闭','DTS009',false],
  ['开发人员修改完成','',false],['','DTS001',false],['','UNKNOWN',false],['','',false]
 ] as const){
  source.tickets.set(manual,ticket(manual,name,code));
  const item=(await service.fetch([manual])).items[0]!;
  assert.equal(item.developerFix,developerFix,name||code);
  if(developerFix)assert.equal(item.status,'开发人员实施修改');
  assert.equal(item.ignored,false);
  assert.equal(item.closed,false);
  assert.deepEqual((await service.sync()).ids,developerFix?[manual]:[]);
  assert.equal((await service.read()).items[0]?.developerFix,developerFix);
 }
});

test('同步时节点名称消失不能沿用旧判断，详情状态变更不拼接列表里的旧名称或旧编码',async t=>{
 const {source,service}=await fixture(t);
 source.mine.add(manual);
 assert.deepEqual((await service.sync()).ids,[manual]);
 source.tickets.set(manual,{...ticket(manual),dtsStatusName:''});
 assert.deepEqual((await service.sync()).ids,[]);
 assert.equal((await service.read()).items[0]?.developerFix,false);
 source.listed.set(manual,ticket(manual,'待验证','DTS010'));
 source.tickets.set(manual,ticket(manual,'','DTS009'));
 assert.deepEqual((await service.sync()).ids,[manual]);
 source.listed.set(manual,ticket(manual,'开发人员实施修改','DTS009'));
 source.tickets.set(manual,ticket(manual,'已关闭'));
 assert.deepEqual((await service.sync()).ids,[]);
 assert.equal((await service.read()).items[0]?.closed,true);
});

test('批量忽略仅影响本地待处理，重启、同步及按号重抓保留标记，恢复时按最新状态筛选',async t=>{
 const f=await fixture(t),ids=[assigned,manual];
 f.source.mine.add(assigned);
 await f.service.sync();
 await f.service.fetch([manual]);
 assert.deepEqual((await f.service.read()).todos?.ids,ids);
 const snapshot=f.service.store.getRecord('issue-todos','current');
 const before=(await f.service.app.inject(api)).json<{revision:string}>();
 await f.ignore(ids,true);
 assert.equal((await f.service.app.inject(api+'?since='+before.revision)).json().unchanged,undefined);
 assert.deepEqual(f.service.store.getRecord('issue-todos','current'),snapshot);
 const hidden=await f.service.read();
 assert.deepEqual(hidden.todos?.ids,[]);
 assert.equal(hidden.items.length,2);
 assert.ok(hidden.items.every(item=>item.developerFix&&item.ignored&&item.restoreScope==='mine'));
 await f.restart();
 assert.deepEqual(await f.service.read(),hidden);
 f.source.tickets.set(assigned,{...ticket(assigned),updateAt:'new'});
 assert.deepEqual((await f.service.sync()).ids,[]);
 assert.ok((await f.service.read()).items.every(item=>item.ignored&&item.restoreScope==='mine'));
 for(const [id,selectedOnly] of [[manual,false],[assigned,true]] as const){
  const item=(await f.service.fetch([id],selectedOnly)).items[0];
  assert.ok(item?.ignored);
  assert.equal(item.restoreScope,'mine');
 }
 assert.deepEqual(todo.parse(f.service.store.getRecord('issue-todos','current')).ids,[assigned]);
 f.source.tickets.set(manual,ticket(manual,'已关闭'));
 const closed=(await f.service.fetch([manual],true)).items[0]!;
 assert.ok(closed.closed&&closed.ignored&&!closed.developerFix);
 assert.equal(closed.restoreScope,'none');
 await f.ignore(ids,false);
 const restored=await f.service.read();
 assert.deepEqual(restored.todos?.ids,[assigned]);
 assert.ok(restored.items.every(item=>!item.ignored&&item.restoreScope===undefined));
 assert.equal(restored.items.find(item=>item.id===assigned)?.manualTodoAt,undefined);
 f.source.tickets.set(manual,ticket(manual,'开发人员修改'));
 await f.service.fetch([manual],true);
 assert.deepEqual((await f.service.read()).todos?.ids,ids);
});

test('忽略后转出个人待办或离开开发节点，恢复去向随同步和重抓更新',async t=>{
 const {source,service,ignore}=await fixture(t);
 source.mine.add(assigned);
 await service.sync();
 await service.fetch([manual]);
 await ignore([assigned,manual],true);
 source.mine.clear();
 await service.sync();
 await tick();
 const {items}=await service.read();
 const transferred=items.find(item=>item.id===assigned);
 assert.ok(transferred?.developerFix&&transferred.ignored);
 assert.equal(transferred.restoreScope,'none');
 assert.equal(items.find(item=>item.id===manual)?.restoreScope,'mine');
 source.tickets.set(manual,ticket(manual,'待验证'));
 assert.equal((await service.fetch([manual],true)).items[0]?.restoreScope,'none');
 await ignore([assigned,manual],false);
 assert.deepEqual((await service.read()).todos?.ids,[]);
});

test('忽略和恢复均先校验整批单号，非法参数或不存在的单据不改变已有记录',async t=>{
 const {service,ignore}=await fixture(t);
 await service.fetch([manual]);
 for(const ignored of [true,false]){
  const before=await service.read();
  for(const [payload,code] of [
   [{ids:[manual,missing],ignored},404],[{ids:[manual,'bad'],ignored},400],
   [{ids:[],ignored},400],[{ids:[manual],ignored:String(ignored)},400]
  ] as const){
   const result=await service.post('/ignore',payload);
   assert.equal(result.statusCode,code,result.body);
   assert.deepEqual(await service.read(),before);
  }
  await ignore([manual],ignored);
  assert.equal((await service.read()).items[0]?.ignored,ignored);
 }
});
