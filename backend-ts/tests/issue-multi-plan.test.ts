import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {applyReview,reviewRepositories} from '../src/modules/issues/fix-code.js';

const repositories=['ExampleClient','ExampleService'];
const src='core/src/main/java/Count.java',ut='core/src/test/java/CountTest.java';
const plan={repository:'ExampleService',cause:'计数初始化错误',solution:'初始计数设为零',
 evidence:['ExampleClient 调用计数接口','ExampleService 返回初始计数'],
 edits:[{path:src,before:'n=1',after:'n=0'},{path:ut,before:'',after:'class CountTest { @Test void count(){assertEquals(0,new Count().n);} }'}]};

async function fixture(t:TestContext){
 const root=await mkdtemp(join(tmpdir(),'issue-multi-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 for(const name of repositories){
  await mkdir(join(root,name,'core/src/main/java'),{recursive:true});
  await writeFile(join(root,name,src),'class Count {int n=1;}');
 }
 return root;
}

test('多仓只读分析由模型从给定仓中定位单仓，审阅后仅选中仓应用草稿',async t=>{
 const root=await fixture(t);
 const {repo,summary,draft}=await reviewRepositories(root,async(args,_,cwd,input)=>{
  assert.equal(cwd,root);
  assert.deepEqual(args.slice(-2),['--tools','read,grep,find,ls']);
  assert.ok(input&&input.includes(JSON.stringify(repositories)));
  assert.match(input,/"repository"/);
  assert.match(input,/multiple_repositories/);
  return JSON.stringify({message:{role:'assistant',content:JSON.stringify(plan)}});
 },'查看默认计数',repositories);
 assert.equal(repo,'ExampleService');
 assert.deepEqual(summary.files,[src,ut]);
 assert.ok(summary.evidence.includes(plan.evidence[0]!));
 for(const name of repositories){
  assert.match(await readFile(join(root,name,src),'utf8'),/n=1/);
  await assert.rejects(readFile(join(root,name,ut)),{code:'ENOENT'});
 }
 await applyReview(join(root,repo),draft);
 assert.match(await readFile(join(root,repo,src),'utf8'),/n=0/);
 assert.match(await readFile(join(root,repo,ut),'utf8'),/assertEquals/);
 assert.match(await readFile(join(root,'ExampleClient',src),'utf8'),/n=1/);
 await assert.rejects(readFile(join(root,'ExampleClient',ut)),{code:'ENOENT'});
});

test('跨仓分析节选超长说明时保留完整字符和修改，仍校验仓库及路径',async t=>{
 const root=await fixture(t);
 for(const length of [4000,4001]){
  const reply={...plan,solution:'😀'.repeat(length)};
  let calls=0;
  const {repo,summary,draft,automatic}=await reviewRepositories(root,async()=>{
   calls++;
   return JSON.stringify({message:{role:'assistant',content:JSON.stringify(reply)}});
  },'',repositories);
  assert.equal(calls,length===4000?1:2);
  assert.equal(repo,plan.repository);
  if(length===4000)assert.equal(summary.solution,reply.solution);
  else{
   assert.equal(automatic,false);
   assert.ok(summary.solution.startsWith('😀'));
   assert.match(summary.solution,/方案说明过长，已节选/);
  }
  assert.equal(Array.from(summary.solution).length,4000);
  assert.doesNotMatch(summary.solution,/[\uD800-\uDFFF]/u);
  assert.equal(summary.solution,draft.proposal.solution);
  assert.deepEqual(draft.proposal.edits,plan.edits);
 }
 for(const [extra,reason] of [
  [{repository:'ExampleClient'},/不能单独指定仓库/],
  [{path:'../ExampleClient/'+src},/不安全/]
 ] as const){
  const reply={...plan,solution:'改'.repeat(4001),edits:[{...plan.edits[0],...extra},plan.edits[1]]};
  await assert.rejects(reviewRepositories(root,async()=>JSON.stringify(reply),'',repositories),reason);
 }
 for(const name of repositories){
  assert.match(await readFile(join(root,name,src),'utf8'),/n=1/);
  await assert.rejects(readFile(join(root,name,ut)),{code:'ENOENT'});
 }
});

test('多仓分析遇到无效仓、跨仓需求、证据不足或带仓名前缀时停止，不猜仓或改写路径',async t=>{
 const root=await fixture(t);
 const prefix=(name:string)=>({...plan,edits:[{...plan.edits[0],path:name+src},plan.edits[1]]});
 for(const [reply,reason] of [
  [{...plan,repository:'exampleservice'},/唯一有效/],
  [{...plan,repository:'private-repo'},/唯一有效/],
  [{...plan,repository:undefined},/唯一有效/],
  [{...plan,repository:repositories},/多个仓库/],
  [[plan,{...plan,repository:'ExampleClient'}],/多个方案/],
  [{...plan,edits:[{...plan.edits[0],repository:'ExampleClient'},plan.edits[1]]},/不能单独指定仓库/],
  [{edits:[],reason:'multiple_repositories'},/多个仓库/],
  [{edits:[],reason:'insufficient_evidence'},/证据不足/],
  [{edits:[],cause:'private-reason'},/未提供具体原因/],
  [prefix('./ExampleClient/'),/仓库名前缀/],
  [prefix('ExampleService\\'),/仓库名前缀/],
  [prefix('../ExampleClient/'),/不安全/]
 ] as const){
  let calls=0;
  await assert.rejects(reviewRepositories(root,async()=>{calls++;return JSON.stringify(reply);},'',repositories),(error:Error)=>{
   assert.match(error.message,reason);
   assert.doesNotMatch(error.message,/private-|Count\.java/);
   return true;
  });
  assert.equal(calls,1);
 }
 const duplicate=JSON.stringify(plan)+'\n'+JSON.stringify({...plan,repository:'ExampleClient'});
 await assert.rejects(reviewRepositories(root,async()=>duplicate,'',repositories),/多个方案/);
 for(const name of repositories){
  assert.match(await readFile(join(root,name,src),'utf8'),/n=1/);
  await assert.rejects(readFile(join(root,name,ut)),{code:'ENOENT'});
 }
});
