import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {reviewCode,reviewRepositories} from '../src/modules/issues/fix-code.js';
import {piStream} from '../src/modules/issues/fix-pi.js';
import {inspectPlanOutput,planOutput} from '../src/modules/issues/fix-plan-output.js';
import {FixError} from '../src/modules/issues/fix-log.js';

const repositories=['Website','Service','SDK'];
const plan={repository:'Service',cause:'状态为空',solution:'提示用户',edits:[{path:'notice.txt',before:'',after:'[空] "提示" \n{例子}'}]};
const json=JSON.stringify(plan);

test('三仓分析忽略前置未闭合的说明，千万字符进度不会吞掉最终方案',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'plan-stream-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await mkdir(join(dir,'Service'));
 for(const size of [10801494,9449644]){
  const stream=piStream(()=>{});
  const content='[说明\n```json\n'+json+'\n```';
  const answer=JSON.stringify({type:'message_end',message:{role:'assistant',content,stopReason:'stop'}});
  const event=(n:number)=>JSON.stringify({type:'message_update',text:'x'.repeat(n)});
  const block=event(16000);
  let remaining=size-answer.length-1;
  while(remaining>32000){stream.line(block);remaining-=block.length+1;}
  stream.line(event(remaining-event(0).length-1));
  stream.line(answer);
  assert.deepEqual(stream.diagnostic(),{finishReason:'stop',finalAnswerChars:content.length});
  let calls=0;
  const result=await reviewRepositories(dir,async()=>{calls++;return stream.finish();},'',repositories);
  assert.equal(calls,1);
  assert.equal(result.repo,'Service');
  assert.deepEqual(result.draft.proposal.edits,plan.edits);
  await assert.rejects(readFile(join(dir,'Service','notice.txt')),{code:'ENOENT'});
 }
});

test('格式修正仅发送已有回复，禁用工具、知识和扩展，不重复扫描，不自动执行',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'plan-format-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const reply=JSON.stringify({...plan,repository:undefined});
 let calls=0;
 const result=await reviewCode(dir,async(args,label,_,input,env)=>{
  if(++calls===1)return reply.slice(0,-1);
  assert.match(label,/Agent 修正返回格式.*未返回完整的 JSON.*中断/);
  assert.ok(args.includes('--no-tools')&&!args.includes('--tools')&&!args.includes('--extension'));
  assert.equal(env,undefined);
  assert.ok(input?.includes('提示用户'));
  assert.doesNotMatch(input??'',/private-|experience_search/);
  return reply;
 },'private-ticket',{OPS_ISSUE_KNOWLEDGE_PORT:'12345',OPS_ISSUE_KNOWLEDGE_TOKEN:'private-channel'});
 assert.equal(calls,2);
 assert.equal(result.automatic,false);
 assert.deepEqual(result.draft.proposal.edits,plan.edits);
 await assert.rejects(readFile(join(dir,'notice.txt')),{code:'ENOENT'});
});

test('诊断只报告 JSON 类型与安全位置，区分普通文本、缺失结尾和非法转义',()=>{
 assert.deepEqual(inspectPlanOutput('private-text'),{jsonStatus:'text'});
 assert.deepEqual(inspectPlanOutput(json),{jsonStatus:'json'});
 const bad='{"cause":"private-text"';
 assert.deepEqual(inspectPlanOutput(bad),{jsonStatus:'incomplete',jsonErrorOffset:bad.length});
 const invalid=inspectPlanOutput('{"cause":"private-\\q"}');
 assert.equal(invalid.jsonStatus,'invalid');
 assert.equal(typeof invalid.jsonErrorOffset,'number');
 assert.doesNotMatch(JSON.stringify(invalid),/private|cause/);
});

test('拒绝不完整外层、重复键、思考与工具内容，不从中选取嵌套方案',async()=>{
 const wrapped=(role:string,stopReason:string)=>JSON.stringify({message:{role,stopReason,content:json}});
 for(const raw of [
  '{plan:'+json+'}', '{"broken":'+json, '<think>'+json+'</think> 无法修改',
  '{"edits":[],"\\u0065dits":[{}]}', wrapped('tool','stop'),wrapped('assistant','length'),
  json+'\n'+wrapped('assistant','stop'),JSON.stringify({aborted:true,message:{role:'assistant',content:json}})
 ]){
  assert.equal(planOutput(raw).values.length,0);
  await assert.rejects(reviewRepositories('.',async()=>raw,'',repositories),FixError);
 }
});

test('格式修正不得升级为分段读取，校正失败时不泄露回复',async()=>{
 for(const response of ['private-output',JSON.stringify({...plan,edits:undefined,segments:[{path:'notice.txt',goal:'提示'}]})]){
  let calls=0;
  await assert.rejects(reviewRepositories('.',async()=>++calls===1?'private-input':response,'',repositories),(e:Error)=>{
   assert.match(e.message,/完整的 JSON/);
   assert.doesNotMatch(e.message,/private|notice/);
   return true;
  });
  assert.equal(calls,2);
 }
});
