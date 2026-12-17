import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import {ZodError} from 'zod';
import {TaskStore} from '../src/platform/store.js';
import {analysisRoutes,type AnalysisProviders} from '../src/modules/issues/analysis.js';
import {configuredLogSource,fetchLogSummary} from '../src/modules/issues/analysis-logs.js';

const api='/api/issues/analysis',item={id:'DTS123456',branch:'master',repositories:['Query','Reports']};
const moduleName='故障助手',service='网元查询',selection={service,environment:'测试环境' as const,minutes:5 as const};
const ticket={moduleName,versionCode:'27B',title:'网元查询超时',detail:'批量请求',dependencies:[{name:'Query'},{name:'Reports'}]};
const scope={service,repositories:['Query'],documents:[],folders:[]};
const payload={...item,materials:{services:[service]}};
function fixture(t:TestContext,overrides:Partial<AnalysisProviders>={}){
 const app=Fastify(),store=new TaskStore(':memory:'),controller=new AbortController();
 t.after(async()=>{controller.abort();await app.close();store.close();});
 app.setErrorHandler((error,_req,reply)=>error instanceof ZodError?reply.code(400).send({message:'输入无效'}):reply.send(error));
 const {prepare,collect,checkRevision}=analysisRoutes(app,store,()=>ticket,controller.signal,{logs:undefined,...overrides});
 const post=(route:string,body:object)=>app.inject({url:api+route,method:'POST',payload:body});
 const put=(route:string,body:object)=>app.inject({url:api+route,method:'PUT',payload:body});
 return {app,store,prepare,collect,post,put,checkRevision};
}
test('知识中心按模块、关联仓库、服务、版本隔离，目录含子目录，去重且只取就绪文档',async t=>{
 const previous=process.env.OPS_RAG_KEYWORD_ONLY;
 process.env.OPS_RAG_KEYWORD_ONLY='1';
 t.after(()=>{if(previous===undefined)delete process.env.OPS_RAG_KEYWORD_ONLY;else process.env.OPS_RAG_KEYWORD_ONLY=previous;});
 const {post,put,store,app,checkRevision}=fixture(t);
 const root=randomUUID(),child=randomUUID();
 store.putRecord('kc-folder',root,{id:root,name:moduleName,parentId:null});
 store.putRecord('kc-folder',child,{id:child,name:'请求',parentId:root});
 function add(name:string,folderId:string|null=null,status='ready'){
  const id=randomUUID();
  store.putRecord('kc-document',id,{id,folderId,name,status,updatedAt:'now',sections:[{location:'第 2 段',text:'网元查询超时 '+name+' token=sensitive'}]});
  return id;
 }
 const shared=add('通用'),doc=add('27B.md',child),inactive=add('失效',child,'disabled');
 add('27A.md',child);add('未绑定');
 const scopes=[{service:'',repositories:[],documents:[shared],folders:[]},{...scope,documents:[doc],folders:[root]}];
 assert.equal((await put('/bindings',{moduleName,scopes})).statusCode,200);
 const preview=await post('/preview',item);
 assert.equal(preview.statusCode,200);
 assert.deepEqual(preview.json().services,[service]);
 assert.deepEqual(preview.json().knowledge.map((m:{name:string})=>m.name).sort(),['27B.md','通用']);
 assert.doesNotMatch(preview.body,/sensitive|失效|未绑定|27A/);
 for(const request of [{...item,repositories:['Reports']},{...item,materials:{services:[]}}]){
  const result=await post('/preview',request);
  assert.deepEqual(result.json().services,[]);
  assert.equal(result.json().knowledge.length,1);
  assert.equal(result.json().knowledge[0].name,'通用');
 }
 assert.equal((await post('/preview',{...payload,repositories:['Reports']})).statusCode,409);
 assert.equal((await put('/bindings',{moduleName,scopes:[{...scope,documents:[inactive]}]})).statusCode,409);
 assert.equal((await put('/bindings',{moduleName,scopes:[scope,scope]})).statusCode,400);
 assert.doesNotMatch((await app.inject(api)).body,/sensitive/);
 assert.equal(store.records('issue-fix').length,0);
 checkRevision(preview.json(),item.repositories);
 store.deleteRecord('kc-document',doc);
 assert.throws(()=>checkRevision(preview.json(),item.repositories),/已撤回/);
});
test('预览不会拉取仓库或自动请求日志，停用的能力不执行，检索异常允许降级',async t=>{
 let git=0,knowledge=0,logs=0;
 const {post,put,collect,prepare}=fixture(t,{
  repository:async()=>{git++;return [];},knowledge:async()=>{knowledge++;throw Error('internal details');},
  logs:async()=>{logs++;return {};}
 });
 const a=await post('/preview',item);
 assert.match(a.json().knowledgeStatus,/不可用/);
 assert.doesNotMatch(a.body,/internal/);
 assert.deepEqual([git,knowledge,logs],[0,1,0]);
 const checkout={parent:'/unused',bases:[]};
 await collect(prepare(ticket,item),checkout);
 assert.deepEqual([git,knowledge,logs],[1,2,0]);
 await put('',{repository:false,knowledge:false,logs:false});
 const disabled=await collect(prepare(ticket,item),checkout);
 assert.equal(disabled.logStatus,'已停用');
 assert.deepEqual([git,knowledge,logs],[1,2,0]);
 assert.equal((await post('/logs',{...payload,selection})).statusCode,409);
 assert.equal((await put('',{repository:true,knowledge:true,logs:false,url:'https://invalid'})).statusCode,400);
});
test('按单显式获取聚合日志，摘要引用校验服务、单号、分支、仓库和有效期，拒绝自带正文',async t=>{
 const {post,put,prepare,collect,store}=fixture(t,{logs:async query=>{
  assert.deepEqual(query,{...selection,id:item.id,branch:item.branch,moduleName});
  return {total:11,errors:3,timeouts:1,p95Ms:6600};
 }});
 await put('/bindings',{moduleName,scopes:[scope]});
 assert.equal((await post('/logs',{...payload,selection:{...selection,url:'https://invalid'}})).statusCode,400);
 assert.equal((await post('/logs',{...payload,selection:{...selection,service:'其他'}})).statusCode,409);
 assert.equal((await post('/logs',{...payload,selection,branch:'../other'})).statusCode,400);
 const result=await post('/logs',{...payload,selection});
 assert.equal(result.statusCode,200);
 const {logId,log}=result.json();
 assert.match(log.summary,/超时 1 次.*6600/);
 const choice={...item,materials:{services:[service],logId}};
 assert.deepEqual((await collect(prepare(ticket,choice))).log,log);
 for(const change of [{id:'DTS99999'},{branch:'other'},{repositories:['Query']},{materials:{services:[],logId}}]){
  assert.throws(()=>prepare(ticket,{...choice,...change}),/重新获取/);
 }
 assert.equal((await post('/preview',{...item,materials:{log}})).statusCode,400);
 store.putRecord('auto-ut-report-config','main',{config:{username:'w12345'}});
 assert.throws(()=>prepare(ticket,choice),/重新获取/);
 store.deleteRecord('auto-ut-report-config','main');
 store.putRecord('issue-analysis-log',logId,{...store.getRecord<object>('issue-analysis-log',logId),expires:0});
 assert.throws(()=>prepare(ticket,choice),/过期/);
});
test('日志网关只接受受控 HTTPS 地址与数字，不返回上游错误或原文',async t=>{
 const env={...process.env};
 t.after(()=>{process.env=env;});
 process.env.OPS_ISSUE_LOG_TOKEN='secret';
 for(const url of ['http://logs.test/','https://user@logs.test/','https://logs.test/?query=1']){
  process.env.OPS_ISSUE_LOG_URL=url;
  assert.equal(configuredLogSource(),undefined);
 }
 process.env.OPS_ISSUE_LOG_URL='https://logs.test/summary';
 assert.equal(typeof configuredLogSource(),'function');
 const query={...selection,moduleName,id:item.id,branch:item.branch};
 for(const source of [async()=>({total:1,errors:0,timeouts:0,raw:'private'}),async()=>{throw Error('private');}]){
  await assert.rejects(fetchLogSummary(source,query,new AbortController().signal),/摘要无效/);
 }
});

test('只读预览标明同一分支上次使用的提交，换仓或换分支不会带入，真实采集不复用旧引用',async t=>{
 const {store,post,prepare,collect}=fixture(t);
 const ref={repository:'Query',revision:'abc1234',summary:'已读入口',refs:[],status:'empty'};
 store.putRecord('issue-fix','first',item);
 store.putRecord('issue-fix-input','first',{title:ticket.title,detail:ticket.detail,
  materials:{moduleName,version:'27B',repositoryEnabled:true,repositories:[ref]}});
 assert.deepEqual((await post('/preview',item)).json().previous,[ref]);
 assert.deepEqual((await post('/preview',{...item,branch:'release'})).json().previous,[]);
 assert.deepEqual((await post('/preview',{...item,repositories:['Reports']})).json().previous,[]);
 assert.deepEqual((await collect(prepare(ticket,item))).repositories,[]);
});
