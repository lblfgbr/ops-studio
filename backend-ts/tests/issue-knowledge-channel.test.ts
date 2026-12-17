import test from 'node:test';
import assert from 'node:assert/strict';
import issueKnowledge from '../src/infrastructure/pi-issue-knowledge.js';
import type {PiKnowledgeEnv} from '../src/infrastructure/process.js';
import {withKnowledgeChannel,type KnowledgeSearch} from '../src/modules/issues/knowledge-channel.js';

type Tool=Parameters<Parameters<typeof issueKnowledge>[0]['registerTool']>[0];
function loadTool(env:PiKnowledgeEnv){
 const saved=process.env;
 try{
  process.env={...saved,...env};
  const tools:Tool[]=[];
  issueKnowledge({registerTool:tool=>tools.push(tool)});
  assert.equal(process.env.OPS_ISSUE_KNOWLEDGE_TOKEN,undefined);
  assert.deepEqual(tools.map(t=>t.name),['experience_search']);
  return tools[0]!;
 }finally{process.env=saved;}
}
const request=(env:PiKnowledgeEnv,body:unknown,token=env.OPS_ISSUE_KNOWLEDGE_TOKEN)=>fetch(
 'http://127.0.0.1:'+env.OPS_ISSUE_KNOWLEDGE_PORT+'/search',{
  method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Connection:'close'},
  body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(3000)
 });

test('Pi 检索只接收本单短线索，并发任务不能交换令牌或指定任意资料',async()=>{
 const calls:string[]=[],signal=new AbortController().signal;
 const search:KnowledgeSearch=async query=>{
  calls.push(query);
  return {message:'核对代码',refs:[{name:'资料',service:'模块通用',location:'第二节',excerpt:'来自手册'}]};
 };
 await withKnowledgeChannel(search,signal,async a=>withKnowledgeChannel(search,signal,async b=>{
  assert.ok(a&&b);
  assert.notEqual(a.OPS_ISSUE_KNOWLEDGE_PORT,b.OPS_ISSUE_KNOWLEDGE_PORT);
  const tool=loadTool(a);
  const result=await tool.execute('a',{query:'  INIT_508  '});
  assert.match(result.content[0]!.text,/来自手册/);
  assert.doesNotMatch(result.content[0]!.text,/OPS_ISSUE/);
  assert.equal((await request(b,{query:'second'},a.OPS_ISSUE_KNOWLEDGE_TOKEN)).status,403);
  for(const body of [{query:'text',documents:['other']},{query:'   '},{query:'a\nb'},{query:'X'.repeat(161)},{service:'其他'}]){
   assert.equal((await request(a,body)).status,400);
   await tool.execute('b',body);
  }
  assert.equal((await request(a,{query:'X'.repeat(2100)})).status,413);
  assert.deepEqual(calls,['INIT_508']);
 }));
});

test('Pi 退出或任务取消会关闭检索，工具失败不泄露错误原文',async()=>{
 const controller=new AbortController();
 let tool:Tool|undefined;
 const search:KnowledgeSearch=async()=>{throw Error('secret');};
 await withKnowledgeChannel(search,controller.signal,async env=>{
  assert.ok(env);
  tool=loadTool(env);
  const result=await tool.execute('t',{query:'lookup'});
  assert.match(result.content[0]!.text,/不可用/);
  assert.doesNotMatch(JSON.stringify(result),/secret/);
  controller.abort();
  await assert.rejects(request(env,{query:'retry'}));
 });
 assert.ok(tool);
 assert.match((await tool.execute('late',{query:'late'})).content[0]!.text,/不可用/);
 await assert.rejects(withKnowledgeChannel(search,controller.signal,async()=>assert.fail()),{name:'AbortError'});
 await withKnowledgeChannel(undefined,new AbortController().signal,async env=>assert.equal(env,undefined));
});
