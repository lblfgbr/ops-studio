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
const ticket=(id:string,status='待验证')=>({dtsBizNo:id,dtsStatusName:status,briefDesc:'故障诊断',updateAt:'same'});
const todo=z.object({ids:z.array(z.string()),at:z.string(),account:z.string(),synced:z.boolean().optional()});
const items=z.array(z.object({id:z.string(),closed:z.boolean(),cancelled:z.boolean(),manualTodoAt:z.string().optional()}));
const list=z.object({todos:todo.nullable(),items});
const fetched=z.object({items,errors:z.array(z.object({id:z.string()}))});

async function fixture(t:TestContext){
 const directory=await mkdtemp(join(tmpdir(),'ops-issue-todos-'));
 const source={mine:new Set<string>(),tickets:new Map([manual,assigned].map(id=>[id,ticket(id)])),offline:false};
 const start=async()=>{
  const store=new TaskStore(join(directory,'state.sqlite')),app=Fastify();
  issueRoutes(app,store,async()=>async(method,params)=>{
   if(method==='initialize')return {};
   if(source.offline)throw Error();
   if(params.name==='getUserInfo')return response({displayName:'测试账号'});
   if(params.name==='listByVersionAndHead'){
    const datas=[...source.mine].map(id=>source.tickets.get(id));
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
 t.after(async()=>{await current.stop();await rm(directory,{recursive:true,force:true});});
 return {source,get service(){return current;},restart:async()=>{await current.stop();current=await start();}};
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

test('待验证、验证通过和挂起均不算关闭，关闭与撤销自动退出待办，重新打开后恢复手动单',async t=>{
 const {source,service}=await fixture(t);
 source.mine.add(manual);source.mine.add(assigned);
 await service.fetch([manual]);
 for(const status of ['待验证','验证通过','挂起','关闭','已关闭','已撤销','开发人员实施修改']){
  source.tickets.set(manual,ticket(manual,status));
  const closed=status==='关闭'||status==='已关闭';
  const expected=closed||status==='已撤销'?[assigned]:[manual,assigned];
  assert.deepEqual((await service.sync()).ids,expected);
  const after=await service.read();
  assert.deepEqual(after.todos?.ids,expected);
  assert.equal(after.items.find(item=>item.id===manual)?.closed,closed);
  assert.equal(after.items.find(item=>item.id===manual)?.cancelled,status==='已撤销');
 }
 source.mine.clear();await service.sync();
 for(const status of ['已关闭','退回开发']){
  source.tickets.set(manual,ticket(manual,status));
  const refreshed=await service.fetch([manual],true);
  assert.equal(refreshed.items[0]?.closed,status==='已关闭');
  assert.deepEqual((await service.read()).todos?.ids,status==='已关闭'?[]:[manual]);
 }
});

test('按号抓取已关闭单直接归档；不在个人待办时，后台回查也能更新待处理归属',async t=>{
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
  assert.deepEqual(view.todos?.ids,status==='已关闭'?[]:[manual]);
 }
});
