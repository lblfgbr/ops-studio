import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import Fastify from 'fastify';
import {TaskStore} from '../src/platform/store.js';
import {Models} from '../src/modules/models/models.js';
import {retrospectiveRoutes} from '../src/modules/issues/retrospective.js';
import {retrospectiveDomain,type SavedReview} from '../src/modules/issues/retrospective-record.js';
import {inspection} from '../src/modules/issues/retrospective-research.js';

const id='DTS1234567',seq='123456789abc',branch='master',url='/api/issues/'+id+'/retrospective';
const sourceDir='maint-common-tool/src/main/java/com/huawei/oss/maint/common/rest/';
const requester=sourceDir+'IRRequester.java',handler=sourceDir+'StreamLeakFixErrorHandler.java';
const mr={repo:'team/Report',iid:5,merged:true,sha:'a'.repeat(40),headSha:'b'.repeat(40),baseSha:'c'.repeat(40),
 branch,title:'按轮次查询',description:'调整结果查询的入口',url:'https://codehub.huawei.com/team/Report/merge_requests/5',
 file:requester,diff:'--- README.md\n+++ README.md\n@@ -1 +1 @@\n-old\n+new\n'+
  '--- '+requester+'\n+++ '+requester+'\n@@ -22 +24 @@\n- return latest();\n+ return current(id);'};
const finding={kind:'补充排查规则',stage:'问题解决',headline:'核对结果归属',why:'查询轮次比对可以排除读到旧任务。',
 draft:'重复生成后若报告一直等待，先比较请求与响应的任务标识。若一致，再检查处理时长。',
 scope:'按任务编号查询报告的场景。',test:'并行发起两次请求并核对归属。',source:'M1',quote:'current(id)'};
const result={solution:'查询前传入本轮任务编号。',findings:[finding]};
const post={seq,urls:[mr.url],revision:null};
function setup(t:TestContext){
 const app=Fastify(),store=new TaskStore(':memory:'),prompts:string[]=[],reads:string[]=[];
 const answers:unknown[]=[];
 const provider={active:true,url:'https://model.example/v1/chat/completions',model:'text'};
 new Models(store).save({text:provider,vision:{...provider,active:false,docs:false,images:false}});
 store.putRecord('issue-data',id,{id,title:'报告超时'});
 const run={id,seq,branch,plan:{version:2,cause:'等待时间太短',solution:'延时处理',
  evidence:['原任务检查过查询超时'],files:[sourceDir+'Report.java']}};
 store.putRecord('issue-fix',seq,run);
 let closed=0,invalid=false;
 const mock:typeof fetch=async(u,opts)=>{
  assert.equal(u,provider.url);
  prompts.push(String(opts?.body));
  const value=answers.shift();
  if(value==='invalidate')invalid=true;
  return Response.json({choices:[{message:{content:JSON.stringify(value==='invalidate'?result:value)}}]});
 };
 t.mock.method(globalThis,'fetch',mock);
 retrospectiveRoutes(app,store,{
  describe:()=>({id,title:'报告超时',ticket:'重复请求后一直等待',module:'任务处理',type:'功能问题',version:'27B',branch,
   status:'待处理',code:'',working:false,solution:'',corrections:[]}),
  mrs:async()=>[mr],
  openCode:async(_s,issue,selected,items)=>{
   assert.equal(issue,id);assert.equal(selected,seq);assert.deepEqual(items,[mr]);
   return {notes:[],views:(['before','after'] as const).map((side,i)=>({
    id:'R'+(i+1),label:'M1 '+side,mr:'M1',side,
    async search(key){reads.push('search '+key);return handler+':32: delegateCall();\n'+handler+':33: password=unsafe-value';},
    async read(path,line){reads.push(side+' '+path+' '+line);return path===handler?'invokeReportQuery()':side+' queryContext';}
   })),close:async()=>{closed++;}};
  },
  materials:async()=>({
   notes:['仅有部分日志可用'],check:()=>{if(invalid)throw Error('任务资料已变更');},
   skills:[{title:'查询排查',id:'issue',version:'1.1',origin:'本单指定',body:'先区分轮次再看延时',references:[]}],
   logs:[{service:'report',file:'check.log',line:21,text:'2026-12-30 TRACE worker-7 resultTimeout'}],
   search:key=>{reads.push('log '+key);return '[{"text":"mismatchedJob"}]';}
  })
 });
 t.after(async()=>{await app.close();store.close();});
 return {app,store,answers,prompts,reads,closed:()=>closed,
  generate:()=>app.inject({method:'POST',url,payload:post})};
}

test('复盘保留 MR 两版代码和调用方的长路径，支持模型搜索后按路径查阅；重新验证不携带修复材料',async t=>{
 const {app,store,answers,prompts,reads,closed,generate}=setup(t);
 answers.push({inspect:[{op:'search',view:'R1',term:'queryReport'},{op:'log',term:'jobId'}]},
  {inspect:[{op:'read',view:'R1',path:handler,line:30}]},
  {...result,findings:[{...finding,refs:['E1','E3','E6','E8']}]});
 const response=await generate();
 assert.equal(response.statusCode,200,response.body);
 assert.equal(prompts.length,3);
 for(const text of ['按轮次查询','调整结果查询的入口','原任务检查过查询超时','before queryContext','after queryContext',
  sourceDir+'Report.java',requester,'先区分轮次再看延时','resultTimeout','current(id)'])assert.ok(prompts[0]?.includes(text),text);
 assert.deepEqual(reads,['before '+requester+' 12','after '+requester+' 14','search queryReport','log jobId','before '+handler+' 30']);
 assert.ok(prompts[1]!.includes(handler+':32: delegateCall();'));assert.match(prompts[1]!,/mismatchedJob/);
 assert.doesNotMatch(prompts[1]!,/unsafe-value/);
 assert.match(prompts[2]!,/invokeReportQuery/);
 assert.equal(closed(),1);
 const {record}=store.getRecord<SavedReview>(retrospectiveDomain,id)!;
 assert.match(record.findings[0]!.contextNote!,/查询排查/);
 assert.ok(record.findings[0]!.evidence.includes(handler));
 assert.ok(record.activity);
 const events=record.activity.events;
 assert.deepEqual(events.filter(e=>e.kind==='阶段').map(e=>e.title),['核对修复材料','准备对照资料','补充查证','生成复盘结论','保存本轮报告']);
 assert.ok(events.some(e=>e.kind==='Skill'&&e.title.includes('查询排查')&&e.summary.includes('1.1')));
 assert.ok(events.some(e=>e.kind==='日志'&&e.detail?.includes('report / check.log')&&e.detail.includes('第 21 行')));
 assert.ok(events.some(e=>e.kind==='日志'&&e.title.includes('jobId')&&e.summary.includes('AI 补查')));
 for(const side of ['修复前','修复后'])assert.ok(events.some(e=>e.kind==='代码'&&e.summary.includes('系统预读')&&
  e.summary.includes('MR !5 '+side)&&e.detail?.includes(requester)));
 const search=events.find(e=>e.kind==='代码'&&e.title.includes('queryReport'));
 assert.ok(search?.detail?.includes(handler)&&search.detail.includes('第 32 行')&&!search.detail.includes('第 33 行'));
 assert.doesNotMatch(JSON.stringify(record),/resultTimeout|mismatchedJob|invokeReportQuery|先区分轮次再看延时|delegateCall|unsafe-value/);
 const update=await app.inject({method:'PUT',url,payload:{revision:record.revision,items:[{draft:finding.draft,take:true}]}});
 assert.equal(update.statusCode,200,update.body);
 answers.push({analysis:'核对两轮请求的返回编号。'});
 const replay=await app.inject({method:'POST',url:url+'/replay',payload:{revision:update.json().record.revision}});
 assert.equal(replay.statusCode,200,replay.body);
 assert.equal(prompts.length,4);
 assert.doesNotMatch(prompts[3]!,/current\(id\)|mismatchedJob|queryContext|invokeReportQuery|先区分轮次再看延时|原任务检查过/);
 assert.equal(closed(),1);
});

test('重新复盘拒绝越界时保留旧结果，长路径批量读取成功后才替换旧版本',async t=>{
 const {app,store,answers,generate,reads}=setup(t);
 answers.push({...result,solution:'此前的修复记录'});
 const first=await generate();
 assert.equal(first.statusCode,200,first.body);
 const revision=first.json().record.revision;
 const retry=()=>app.inject({method:'POST',url,payload:{...post,revision}});
 const read=(path:string)=>({op:'read',view:'R2',path,line:1});
 answers.push({inspect:[read('../outside.java')]});
 assert.equal((await retry()).statusCode,422);
 assert.equal(store.getRecord<SavedReview>(retrospectiveDomain,id)!.record.revision,revision);
 answers.push({inspect:[read(handler),read(requester)]},result);
 const next=await retry();
 assert.equal(next.statusCode,200,next.body);
 assert.deepEqual(reads.slice(-2),['after '+handler+' 1','after '+requester+' 1']);
 const {record}=store.getRecord<SavedReview>(retrospectiveDomain,id)!;
 assert.notEqual(record.revision,revision);
 assert.equal(record.solution,result.solution);
});

test('模型不能请求其它代码仓、越界路径、命令或捏造补充证据，失败释放资料且不保存复盘',async t=>{
 const deep='application/'.repeat(28)+'IRRequester.java';
 assert.ok(inspection.safeParse({inspect:[{op:'read',view:'R1',path:deep,line:1}]}).success);
 for(const q of [{op:'read',view:'R1',path:'../.env',line:1},{op:'read',view:'R2',path:'/etc/passwd',line:1},
  {op:'read',view:'R1',path:sourceDir+deep,line:1},{op:'read',view:'R1',path:sourceDir+'Secret.java',line:1},
  {op:'read',view:'R1',path:sourceDir+'../Outside.java',line:1},{op:'read',view:'R1',path:sourceDir+'x'.repeat(64)+'.java',line:1},
  {op:'exec',cmd:'whoami'},{op:'search',view:'R1',term:'abc',branch:'latest'},{op:'log',term:'token=private'}])
  assert.equal(inspection.safeParse({inspect:[q]}).success,false);
 const {answers,closed,generate,store}=setup(t);
 answers.push({inspect:[{op:'read',view:'R9',path:'Call.java',line:23}]},
  {...result,findings:[{...finding,refs:['E77']}]},
  {...result,findings:[{...finding,why:'日志为 2026-12-30 TRACE worker-7 resultTimeout'}]},'invalidate');
 for(const error of [/可读范围/,/未读取/,/含日志/,/资料已变更/]){
  const response=await generate();
  assert.equal(response.statusCode,422);assert.match(response.body,error);
  assert.equal(store.getRecord(retrospectiveDomain,id),undefined);
 }
 assert.equal(closed(),4);
});

test('复盘限制查阅轮数，重复请求不会再次读取同一内容',async t=>{
 const {answers,prompts,reads,generate}=setup(t);
 const q={op:'search',view:'R2',term:'findReports'};
 answers.push({inspect:[q,q]},{inspect:[q]},result);
 const response=await generate();
 assert.equal(response.statusCode,200,response.body);
 assert.equal(reads.filter(row=>row.includes('findReports')).length,1);
 assert.equal(prompts.length,3);
 assert.match(prompts.at(-1)!,/直接输出最终答案/);
});

test('模型预算不足时给出明确提示，不把资料发给模型',async t=>{
 const {store,prompts,generate}=setup(t);
 const models=new Models(store),config=models.current();
 models.save({...config,text:{...config.text,contextWindow:512,maxOutputTokens:256}});
 const response=await generate();
 assert.equal(response.statusCode,422);
 assert.match(response.body,/模型上下文窗口/);
 assert.equal(prompts.length,0);
});
