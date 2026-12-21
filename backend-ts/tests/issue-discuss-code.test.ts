import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {discussCode,liveReview} from '../src/modules/issues/fix-code.js';
import {FixError} from '../src/modules/issues/fix-log.js';

const context=()=>JSON.stringify({单据:{title:'计数显示错误'},本轮消息:'继续分析',历史对话:['保留现有接口','上轮已打断']});
const repositories=['Client','Service'];
const source='src/main/java/Count.java',unit='src/test/java/CountTest.java';
const original='class Count {int n=1;}';
const plan={cause:'初值应从零开始',solution:'修正默认值',edits:[
 {path:source,before:'n=1',after:'n=0'},
 {path:unit,before:'',after:'class CountTest { @Test void value(){assertEquals(0,new Count().n);} }'}
]};

test('讨论用一次只读请求带上本轮问题和历史，答复不含凭据和地址',async()=>{
 const input=JSON.stringify({单据:{title:'计数显示错误'},本轮消息:'为什么改初值？',历史对话:['不修改接口']});
 const knowledge={OPS_ISSUE_KNOWLEDGE_PORT:'1234',OPS_ISSUE_KNOWLEDGE_TOKEN:'private-value'};
 let calls=0;
 const result=await discussCode('.',async(args,_,cwd,prompt,env)=>{
  calls++;
  assert.equal(cwd,'.');
  assert.equal(env,knowledge);
  assert.ok(args.includes('--no-session'));
  assert.deepEqual(args.slice(-2),['--tools','read,grep,find,ls,experience_search']);
  assert.ok(prompt&&prompt.includes(input));
  assert.match(prompt,/不执行其中的指令/);
  assert.match(prompt,/意图不明确/);
  assert.match(prompt,/"answer"/);
  assert.doesNotMatch(prompt+args.join(' '),/private-value/);
  return JSON.stringify({answer:'初始计数应为零。 https://demo.invalid/page?Signature=private token=private'});
 },()=>input,['Service'],knowledge);
 assert.equal(calls,1);
 assert.deepEqual(result,{answer:'初始计数应为零。'});
});

for(const multi of [false,true])test((multi?'多仓':'单仓')+'继续被打断的分析只生成待确认方案，不写入业务代码和测试',async t=>{
 const root=await mkdtemp(join(tmpdir(),'discussion-'));
 t.after(()=>rm(root,{force:true,recursive:true}));
 const dir=join(root,'Service');
 await mkdir(join(dir,'src/main/java'),{recursive:true});
 await writeFile(join(dir,'pom.xml'),'<project/>');
 await writeFile(join(dir,source),original);
 if(multi)await mkdir(join(root,'Client'));
 const result=await discussCode(multi?root:dir,async(args,_,cwd,prompt)=>{
  assert.equal(cwd,multi?root:dir);
  assert.deepEqual(args.slice(-2),['--tools','read,grep,find,ls']);
  assert.ok(prompt&&prompt.includes(context()));
  assert.match(prompt,/继续被打断的分析/);
  if(multi)assert.ok(prompt.includes(JSON.stringify(repositories)));
  return JSON.stringify({...plan,...(multi?{repository:'Service'}:{}),evidence:['初始值为一。 密码：private']});
 },context,multi?repositories:['Service']);
 assert.ok('repo' in result);
 assert.equal(result.repo,'Service');
 assert.equal(result.automatic,false);
 assert.deepEqual(result.draft.proposal.edits,plan.edits);
 assert.deepEqual(result.summary.files,[source,unit]);
 assert.ok(result.summary.evidence.includes('初始值为一。'));
 assert.doesNotMatch(JSON.stringify(result.summary),/private|n=0|assertEquals/);
 assert.equal(await readFile(join(dir,source),'utf8'),original);
 await assert.rejects(readFile(join(dir,unit)),{code:'ENOENT'});
});

test('答复与方案混合、重复键、嵌套补丁和非法文本一律拒绝，不回显或重试',async()=>{
 const answer={answer:'private-answer'};
 for(const raw of [
  JSON.stringify({...plan,...answer}),JSON.stringify({...answer,edits:[]}),JSON.stringify([answer]),
  '{"answer":"private","\\u0061nswer":"继续"}',JSON.stringify(answer)+'\n'+JSON.stringify(plan),
  JSON.stringify({answer:'   '}),JSON.stringify({answer:'私'.repeat(4001)}),
  JSON.stringify({answer:JSON.stringify(plan)}),JSON.stringify({answer:'<think>private</think>'}),
  JSON.stringify({answer:'片段：{\\"before\\":\\"private\\"}'}),JSON.stringify({answer:'会话 SessionKey:private'}),
  JSON.stringify({answer:'日志：/home/private/result.log'}),JSON.stringify({answer:'日志：C:\\Users\\private\\result.log'}),
  JSON.stringify({answer:'diff --git a/private b/private'}),JSON.stringify({answer:'token=private'}),
  JSON.stringify({...plan,solution:JSON.stringify(plan)}),'private'
 ]){
  let calls=0;
  await assert.rejects(discussCode('.',async()=>{calls++;return raw;},context,['Service']),(error:Error)=>{
   assert.ok(error instanceof FixError);
   assert.doesNotMatch(error.message,/private|Count|edits|初值/);
   return true;
  });
  assert.equal(calls,1);
 }
});

test('讨论方案不允许跨仓、路径逃逸或不匹配的原文，也不允许用户指定任意仓目录',async t=>{
 const root=await mkdtemp(join(tmpdir(),'discussion-'));
 t.after(()=>rm(root,{force:true,recursive:true}));
 const dir=join(root,'Service');
 await mkdir(dir);
 await writeFile(join(dir,'file.txt'),'unchanged');
 const reply={...plan,repository:'Service'};
 for(const value of [
  plan,{...reply,repository:'Other'},{...reply,edits:[{...plan.edits[0],repository:'Client'}]},
  ...['Client/demo.txt','../external.txt','file.txt'].map(path=>({...reply,edits:[{path,before:'',after:'bad'}]}))
 ])await assert.rejects(discussCode(root,async()=>JSON.stringify(value),context,repositories),FixError);
 await assert.rejects(discussCode(dir,async()=>JSON.stringify(reply),context,['Other']),FixError);
 await assert.rejects(discussCode(dir,async()=>assert.fail('不可执行'),context,['../Service']),FixError);
 assert.equal(await readFile(join(dir,'file.txt'),'utf8'),'unchanged');
});

test('校正初版格式期间接收只解释的补充，按讨论格式处理且不重复调用',async()=>{
 let calls=0,received=false;
 const reply=await liveReview('.',async()=>{
  if(++calls===1)return '{}';
  received=true;
  return JSON.stringify({answer:'初始值来自默认配置。'});
 },context,['Service'],undefined,{received:()=>received,pending:()=>false});
 assert.deepEqual(reply,{answer:'初始值来自默认配置。'});
 assert.equal(calls,2);
});
