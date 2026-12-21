import {strict as assert} from 'node:assert';
import test from 'node:test';
import Fastify from 'fastify';
import {z,ZodError} from 'zod';
import {issueCategories} from '../../shared/issue-categories.js';
import type {LogSink} from '../src/infrastructure/file-logs.js';
import {TaskStore} from '../src/platform/store.js';
import {Models} from '../src/modules/models/models.js';
import {issueRoutes} from '../src/modules/issues/issues.js';

const id='DTS12345',doc=crypto.randomUUID();
const sample=`### 1. 故障助手
- **别名**：故障小助手、FM Helper
- **典型关键词**：智能诊断、告警
- **责任人**：现网问题 李四 10000001
- [服务](ssh://example.org/private/FaultService.git)
- **依赖仓库**：[公共](ssh://example.org/private/Common.git)
- **易混淆业务及区分点**：
  - vs 传统告警：按网元诊断场景区分，见 https://example.org/private/doc?token=xxx
- **排障说明**：具体排障步骤及服务配置
### 3.1 关键词优先级
| P1 | - | - | 智能诊断 |
| P3 | - | - | 告警 |
内部文档全文`;
const ticket={id,title:'设备告警',detail:'无法展示',severity:'',status:'处理中',feature:'',solution:'',comments:'智能诊断',projects:['FaultService'],
 b:'MAE-MIE V100R027C10B041',c:'',manual:{raw:'MAE-NEM V100R027C00SPC100',module:'手工业务',category:'规格单'},targetBranch:'custom',
 ai:{images:{model:'vision',notes:['缓存的截图摘要内容'],status:'已识别 1 张'}}};
const settings={enabled:true,text:true,category:true,vision:true,documents:[doc],comments:false,mrs:false};
function setup(logs?:LogSink){
 const app=Fastify(),store=new TaskStore(':memory:');
 app.setErrorHandler((error,_req,reply)=>error instanceof ZodError?reply.code(400).send({message:'参数错误'}):reply.send(error));
 store.db.exec('CREATE TABLE knowledge_files(id TEXT PRIMARY KEY, content BLOB NOT NULL)');
 store.db.prepare('INSERT INTO knowledge_files VALUES (?,?)').run(doc,Buffer.from(sample));
 store.putRecord('kc-document',doc,{name:'业务.md',status:'ready'});
 store.putRecord('issue-settings','main',{active:'27A',enabled:false});
 store.putRecord('issue-data',id,ticket);
 issueRoutes(app,store,async()=>{throw Error('不得重抓 DTS');},logs);
 const post=(payload:object)=>app.inject({url:'/api/issues/preview',method:'POST',payload});
 return {app,store,post,close:async()=>{await app.close();store.close();}};
}

test('预览草稿映射与试识别只读，按草稿使用已有评论、关联 MR 和公共版本',async t=>{
 const {app,store,post,close}=setup();t.after(close);
 const before=(await app.inject('/api/issues')).json();
 const mapping=await post({settings});
 assert.equal(mapping.statusCode,200);
 assert.doesNotMatch(mapping.body,/private|全文|ssh:|截图摘要|具体排障步骤|李四/);
 assert.deepEqual(mapping.json().categories,issueCategories);
 const card=mapping.json().cards[0];
 assert.equal(card.document,doc);
 assert.deepEqual(card.aliases,['故障小助手','FM Helper']);
 assert.deepEqual(card.contrasts,['vs 传统告警：按网元诊断场景区分，见']);
 assert.deepEqual(card.repositories,[{name:'FaultService',role:'后端',shared:false},{name:'Common',role:'',shared:true}]);
 assert.deepEqual(card.keywords.map((k:{level:string})=>k.level),['P1','P3','P0']);
 const plain=(await post({settings,id})).json();
 assert.equal(plain.module,'');
 assert.equal(plain.branch,'master');
 assert.match(plain.hints.join(' '),/告警/);
 const comment=(await post({settings:{...settings,comments:true},id})).json();
 assert.equal(comment.module,'故障助手');
 assert.match(comment.candidates[0].evidence[0],/评论/);
 const mr=(await post({settings:{...settings,mrs:true},id})).json();
 assert.match(mr.candidates[0].evidence[0],/MR 仓库/);
 assert.deepEqual(store.getRecord('issue-settings','main'),{active:'27A',enabled:false});
 assert.deepEqual(store.getRecord('issue-data',id),ticket);
 assert.deepEqual((await app.inject('/api/issues')).json(),before);
});

test('读取已保存的模块规则和问题类型与草稿预览一致',async t=>{
 const {app,post,close}=setup();t.after(close);
 const read=()=>app.inject('/api/issues/preview');
 assert.deepEqual((await read()).json(),{categories:issueCategories,terms:0,cards:[]});
 assert.equal((await app.inject({url:'/api/issues/settings',method:'PUT',payload:settings})).statusCode,200);
 assert.deepEqual((await read()).json(),(await post({settings})).json());
});

test('试识别必须显式请求模型，复用图片摘要，不覆盖人工修正，不返回凭据或文档全文',async t=>{
 const {store,post,close}=setup();t.after(close);
 const text={active:true,url:'https://text.example/v1/chat/completions',model:'example',key:'api-secret'};
 new Models(store).save({text,vision:{...text,model:'vision',images:true,docs:true}});
 const original=globalThis.fetch,requests:string[]=[];
 t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async(_url,options)=>{
  const payload=String(options?.body);
  requests.push(payload);
  const content=JSON.stringify(payload.includes('模块规则')?
   {业务:'故障助手',置信度:'中',判断依据:['截图']}:{分类:'功能单',置信度:'高',理由:'异常',分析依据:['截图'],方案:'定位'});
  return Response.json({choices:[{message:{content}}]});
 };
 await post({settings,id});
 assert.equal(requests.length,0);
 const result=await post({settings,id,runModels:true});
 assert.equal(result.statusCode,200);
 assert.equal(requests.length,2);
 assert.match(requests[0]!,/故障小助手/);
 assert.match(requests[0]!,/按网元诊断场景区分/);
 assert.match(requests[0]!,/FaultService/);
 assert.doesNotMatch(requests[1]!,/故障助手|按网元诊断场景区分|FaultService|模块规则/);
 for(const request of requests)assert.doesNotMatch(request,/内部文档全文|具体排障步骤|private|ssh:|10000001|李四|Common/);
 assert.ok(requests.every(request=>request.includes('缓存的截图摘要内容')));
 assert.doesNotMatch(result.body,/api-secret|内部文档全文|缓存的截图摘要内容|ssh:/);
 assert.equal(result.json().module,'故障助手');
 assert.ok(result.json().business.sources.includes('模块识别规则'));
 assert.equal(result.json().business.result.建议路由责任人,'李四 10000001');
 assert.ok(!result.json().category.sources.includes('模块识别规则'));
 assert.equal(result.json().category.result.分类,'功能单');
 assert.deepEqual(store.getRecord('issue-data',id),ticket);
 assert.deepEqual(store.records('issue-fix'),[]);
});

test('试识别分类失败按独立批次写脱敏日志，不污染单据和预览响应',async t=>{
 const entries:unknown[]=[];
 const {store,post,close}=setup({task:(_area,_file,event)=>entries.push(event)});
 t.after(close);
 const text={active:true,url:'https://text.example/v1/chat/completions',model:'example'};
 new Models(store).save({text,vision:{...text,active:false,images:false,docs:false}});
 t.mock.method(globalThis,'fetch',async()=>Response.json({model:'trial',choices:[{message:{content:'{"分类":"private-trial"}'}}]}));
 for(let i=0;i<2;i++){
  const response=await post({settings:{...settings,enabled:false},id,runModels:true});
  assert.equal(response.statusCode,200);
  assert.ok(response.json().category.error);
  assert.doesNotMatch(response.body,/private-trial|trial|requestedModel/);
 }
 const batches=new Set<string>();
 for(const item of entries){
  assert.partialDeepStrictEqual(item,{id,source:'preview',model:'trial',failure:'fields'});
  batches.add(z.object({batch:z.uuid()}).parse(item).batch);
 }
 assert.equal(batches.size,2);
 assert.doesNotMatch(JSON.stringify(entries),/private-trial|设备告警|缓存的截图摘要/);
 assert.deepEqual(store.getRecord('issue-data',id),ticket);
});

test('试识别拒绝覆盖公共版本、伪造资料、重复或失效文件及缺失的本地单据',async t=>{
 const {store,post,close}=setup();t.after(close);
 for(const payload of [{settings:{...settings,active:'27B'}},{settings,id,detail:'test'},{settings,runModels:true},
  {settings:{...settings,documents:[doc,doc]}},{settings:{...settings,documents:[]}}]){
  assert.equal((await post(payload)).statusCode,400);
 }
 assert.equal((await post({settings,id:'DTS55555'})).statusCode,404);
 store.deleteRecord('kc-document',doc);
 assert.equal((await post({settings})).statusCode,400);
});
