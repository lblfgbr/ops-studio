import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import Fastify from 'fastify';
import {z,ZodError} from 'zod';
import {SshOperations} from '../src/infrastructure/ssh.js';
import {environmentInput,EnvironmentService} from '../src/modules/environment/environment.js';
import {issueRoutes} from '../src/modules/issues/issues.js';
import {Models} from '../src/modules/models/models.js';
import {TaskStore} from '../src/platform/store.js';

const api='/api/issues',id='LOCAL000001',remote='DTS12345';
const response=(result:unknown)=>({content:[{text:JSON.stringify({status:'success',result})}]});
const row=(dtsBizNo:string)=>({dtsBizNo,briefDesc:'来自 DTS',dtsStatus:'DTS009'});

function fixture(t:TestContext,dir?:string){
 const path=dir?join(dir,'state.sqlite'):':memory:';
 const source={rows:[row(remote)],connections:0,details:new Array<string[]>()};
 function open(){
  const store=new TaskStore(path),app=Fastify();
  app.setErrorHandler((error,_req,reply)=>error instanceof ZodError?reply.code(400).send({message:'输入无效'}):reply.send(error));
  issueRoutes(app,store,async()=>{
   source.connections++;
   return async(method,params)=>{
    if(method==='initialize')return {};
    if(params.name==='getUserInfo')return response({displayName:'测试账号'});
    if(params.name==='listByVersionAndHead')return response({total:source.rows.length,datas:source.rows});
    assert.equal(params.name,'batchQueryTicket');
    source.details.push(z.object({arg0:z.array(z.string())}).parse(params.arguments).arg0);
    return response({datas:source.rows});
   };
  });
  const post=(url:string,payload:object={})=>app.inject({method:'POST',url:api+url,payload});
  const put=(url:string,payload:object)=>app.inject({method:'PUT',url:api+url,payload});
  const create=async(payload:object={title:'本地告警'})=>{
   const result=await post('/local',payload);
   assert.equal(result.statusCode,201,result.body);
   return z.object({id:z.string(),title:z.string(),localRevision:z.number(),source:z.literal('local')}).parse(result.json().item);
  };
  return {app,store,post,put,create,read:async()=>(await app.inject(api)).json(),close:async()=>{await app.close();store.close();}};
 }
 let service=open();
 t.after(async()=>{await service.close();if(dir)await rm(dir,{recursive:true,force:true});});
 return {source,get service(){return service;},restart:async()=>{await service.close();service=open();}};
}

test('无需连接 DTS 即可加入待处理，重启保留；单删和批删后不复用历史编号',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ops-issue-local-'));
 const f=fixture(t,dir);
 assert.deepEqual(await f.service.create({title:'  本地告警  '}),{id,title:'本地告警',localRevision:1,source:'local'});
 const before=await f.service.read();
 assert.deepEqual(before.todos.ids,[id]);
 assert.equal(before.todos.synced,false);
 assert.ok(before.items[0].developerFix&&before.items[0].manualTodoAt);
 assert.equal(f.service.store.getRecord('issue-todos','current'),undefined);
 await f.restart();
 assert.deepEqual((await f.service.read()).items,before.items);
 assert.equal((await f.service.app.inject({method:'DELETE',url:api+'/'+id})).statusCode,200);
 const second=await f.service.create();
 assert.equal(second.id,'LOCAL000002');
 assert.equal((await f.service.post('/remove',{ids:[second.id]})).statusCode,200);
 assert.deepEqual((await f.service.read()).items,[]);
 await f.restart();
 assert.equal((await f.service.create()).id,'LOCAL000003');
 assert.equal(f.source.connections,0);
});

test('本地问题单支持推断、人工修正、忽略和恢复；编辑保留已有选择，并拒绝过期提交',async t=>{
 const {service:{create,post,put,read},source}=fixture(t);
 await create({title:'告警',version:'27B',detail:'查询列表失败',occurredAt:'2026-12-24T08:00:00'});
 const first=(await read()).items[0];
 assert.equal(first.occurredAt,'2026-12-24 08:00:00');
 assert.deepEqual(first.information.发生时间,{状态:'已提供',说明:'本地填写 · 2026-12-24 08:00:00'});
 assert.equal(first.information.建议补充.some((line:string)=>line.includes('日期')),false);
 assert.equal(first.b,'27B');
 const infer=await post('/infer',{ids:[id],version:true,module:false});
 assert.equal(infer.statusCode,200,infer.body);
 assert.equal(infer.json().items[0].version.code,'27B');
 const manual={raw:'',module:'故障助手',category:'功能单'};
 assert.equal((await put('/'+id+'/correction',manual)).statusCode,200);
 assert.equal((await put('/'+id+'/target',{branch:'fix-preview'})).statusCode,200);
 assert.equal((await post('/ignore',{ids:[id],ignored:true})).statusCode,200);
 const edit={localRevision:2,title:'设备告警',detail:'导出失败',version:'MAE-MIE V100R027C00B041'};
 assert.equal((await put('/local/'+id,{...edit,localRevision:1})).statusCode,409);
 const result=await put('/local/'+id,edit);
 assert.equal(result.statusCode,200,result.body);
 const item=result.json().item;
 assert.equal(item.localRevision,3);
 assert.equal(item.title,edit.title);
 assert.equal(item.detail,edit.detail);
 assert.equal(item.b,edit.version);
 assert.equal(item.version.code,'27A');
 assert.equal(item.occurredAt,undefined);
 assert.equal(item.manualTodoAt,first.manualTodoAt);
 assert.deepEqual(item.manual,manual);
 assert.equal(item.targetBranch,'fix-preview');
 const after=await read();
 assert.ok(after.items[0].ignored&&after.items[0].restoreScope==='mine');
 assert.ok(!after.todos?.ids.includes(id));
 assert.equal((await put('/local/'+id,{...edit,title:'旧页面'})).statusCode,409);
 assert.deepEqual(await read(),after);
 assert.equal((await post('/ignore',{ids:[id],ignored:false})).statusCode,200);
 assert.deepEqual((await read()).todos.ids,[id]);
 assert.equal((await post('/experience/refresh')).statusCode,200);
 await tick();
 assert.equal(source.connections,0);
});

test('手动修正简写版本后编辑标题保留原始版本，修改版本后以新填写的值为准',async t=>{
 const {service:{create,post,put,read}}=fixture(t);
 await create({title:'超时',version:'27B'});
 const path='/'+id+'/correction';
 assert.equal((await put(path,{module:'网络',raw:'28a'})).statusCode,200);
 const edited=await put('/local/'+id,{title:'请求超时',version:'28a',localRevision:2});
 assert.equal(edited.statusCode,200,edited.body);
 assert.equal(edited.json().item.version.code,'28A');
 assert.equal(edited.json().item.automatic.version.code,'27B');
 assert.equal((await post('/infer',{ids:[id],version:true,module:false,overwrite:true})).statusCode,200);
 const original=(await read()).items[0];
 assert.equal(original.version.code,'27B');
 assert.equal(original.localRevision,4);
 assert.equal((await put(path,{module:'网络',raw:'28A'})).statusCode,200);
 const replaced=await put('/local/'+id,{title:'请求超时',version:'29B',localRevision:5});
 assert.equal(replaced.json().item.version.code,'29B');
 assert.deepEqual(replaced.json().item.manual,{module:'网络',raw:''});
});

test('DTS 抓取与本地编辑双向隔离；同步、经验回查和伪造的远端单号均不会覆盖本地记录',async t=>{
 const {service:{create,post,put,read,store},source}=fixture(t);
 await create();
 for(const selectedOnly of [true,false]){
  assert.equal((await post('/fetch',{ids:[remote,id],selectedOnly})).statusCode,400);
 }
 assert.equal((await post('/experience/refresh',{id})).statusCode,400);
 assert.equal(source.connections,0);
 assert.equal((await put('/settings',{mrs:false})).statusCode,200);
 assert.equal((await post('/sync')).statusCode,200);
 await tick();
 assert.deepEqual((await read()).todos.ids,[remote,id]);
 assert.deepEqual(store.getRecord<{ids:string[]}>('issue-todos','current')?.ids,[remote]);
 assert.deepEqual(source.details,[[remote]]);
 assert.equal((await put('/'+remote+'/correction',{raw:'27B',module:'网络'})).statusCode,400);
 assert.equal((await put('/local/'+remote,{title:'冒名修改',localRevision:1})).statusCode,400);
 const before=await read();
 source.rows.push(row(id));
 assert.equal((await post('/sync')).statusCode,424);
 assert.deepEqual(await read(),before);
 assert.deepEqual(source.details,[[remote]]);
});

test('拒绝非法内容、环境和伪造字段，完整更新可以清空时间与环境',async t=>{
 const {service:{create,read,post,put,store}}=fixture(t);
 for(const fields of [{title:'  '},{title:'长'.repeat(501)},{title:'多\n行'},{detail:'长'.repeat(8001)},
  {version:'27C'},{occurredAt:'2026-02-29 11:13:00'},{occurredAt:'2026-01-01 25:00:00'},
  {environmentId:0},{environmentId:'1'},{id:remote},{source:'local'},{localRevision:1},{ignored:true}]){
  const result=await post('/local',{title:'告警',...fields});
  assert.equal(result.statusCode,400,result.body);
 }
 assert.equal((await post('/local',{title:'告警',environmentId:999})).statusCode,409);
 assert.deepEqual((await read()).items,[]);
 const env=new EnvironmentService(store,new SshOperations()).create(environmentInput.parse({
  releaseVersionId:1,type:'CONTAINER',name:'测试环境',host:'192.0.2.1',sshPort:22,password:'fixture-only',rootPassword:'fixture-only'
 }));
 const {id:created}=await create({title:'告警',environmentId:env.id,occurredAt:'2026-12-24 08:00:00'});
 const before=await read();
 assert.equal(before.items[0].environmentLink.match,'手动关联');
 assert.equal(before.items[0].environmentLink.id,env.id);
 assert.deepEqual(before.items[0].information.发生环境,{状态:'已提供',说明:'手动关联 · 测试环境'});
 assert.doesNotMatch(JSON.stringify(before),/fixture-only|192\.0\.2\.1/);
 assert.equal((await put('/local/'+created,{title:'缺版本'})).statusCode,400);
 assert.equal((await put('/local/'+created,{title:'失效环境',localRevision:1,environmentId:999})).statusCode,409);
 assert.equal((await put('/local/LOCAL999999',{title:'未找到',localRevision:1})).statusCode,404);
 assert.deepEqual(await read(),before);
 const cleared=await put('/local/'+created,{title:'告警',localRevision:1,environmentId:null,occurredAt:''});
 assert.equal(cleared.statusCode,200,cleared.body);
 assert.equal(cleared.json().item.environmentLink.id,undefined);
 assert.equal(cleared.json().item.occurredAt,undefined);
 assert.equal(cleared.json().item.information.发生环境.状态,'未提供');
 assert.equal(cleared.json().item.information.发生时间.状态,'未提供');
});

test('解决任务排队、分析和执行期间阻止编辑、单删和整批删除',async t=>{
 const {service:{app,store,create,read,post,put}}=fixture(t);
 await create();
 const other=await create({title:'不应误删'});
 const before=await read(),seq='aaaaaaaaaaaa';
 for(const state of ['排队中','分析中','执行中']){
  store.putRecord('issue-fix',seq,{seq,id,state,repo:'Demo',branch:'main',created:new Date().toISOString()});
  assert.equal((await put('/local/'+id,{title:'修改',localRevision:1})).statusCode,409,state);
  assert.equal((await app.inject({method:'DELETE',url:api+'/'+id})).statusCode,409,state);
  assert.equal((await post('/remove',{ids:[other.id,id]})).statusCode,409,state);
  assert.deepEqual(await read(),before);
 }
});

test('启用分类时按最新本地内容重新识别，评论和关联 MR 设置不会触发 DTS 请求',async t=>{
 const {service:{create,put,store,read},source}=fixture(t);
 const text={active:true,url:'https://text.example/v1/chat/completions',model:'text'};
 new Models(store).save({text,vision:{...text,active:false,images:false,docs:false}});
 const prompts:string[]=[];
 const mock:typeof fetch=async(url,options)=>{
  assert.equal(String(url),text.url);
  const prompt=String(options?.body);
  prompts.push(prompt);
  const answer={分类:prompt.includes('查询超时')?'性能单':'功能单',置信度:'高',理由:'查询异常',分析依据:['问题标题'],方案:'定位查询失败原因'};
  return Response.json({choices:[{message:{content:JSON.stringify(answer)}}]});
 };
 t.mock.method(globalThis,'fetch',mock);
 async function classified(){
  for(let i=0;i<100;i++){
   await tick();
   const item=(await read()).items[0];
   if(item.job?.stage==='done')return item.ai.category.result.分类;
  }
  throw Error('本地问题单未完成分类');
 }
 assert.equal((await put('/settings',{text:true,category:true,comments:true,mrs:true})).statusCode,200);
 await create({title:'导出错误'});
 assert.equal(await classified(),'功能单');
 const edited=await put('/local/'+id,{title:'查询超时',localRevision:1});
 assert.equal(edited.statusCode,200,edited.body);
 assert.equal(await classified(),'性能单');
 assert.equal(prompts.length,2);
 assert.doesNotMatch(prompts[1]!,/导出错误/);
 assert.equal(source.connections,0);
});
