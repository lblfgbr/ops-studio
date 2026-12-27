import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {applyReview,liveReview,reviewCode,reviewRepositories} from '../src/modules/issues/fix-code.js';
import {FixError,PlanLengthError} from '../src/modules/issues/fix-log.js';

const repository='ExampleService',repositories=['ExampleClient',repository];
const src='src/main/java/Count.java',ut='src/test/java/CountTest.java',original='class Count {int n=1;}';
const plan={cause:'初始计数错误',solution:'从零开始计数并补充测试',
 segments:[{path:src,goal:'修正初值'},{path:ut,goal:'验证初值'}]};
const first={index:1,path:src,edits:[{before:'n=1',after:'n=0'}]};
const second={index:2,path:ut,edits:[{before:'',after:'class CountTest { @Test void count(){assertEquals(0,new Count().n);} }'}]};

async function fixture(t:TestContext){
 const root=await mkdtemp(join(tmpdir(),'issue-segments-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const dir=join(root,repository);
 for(const name of repositories){
  await mkdir(join(root,name,'src/main/java'),{recursive:true});
  await writeFile(join(root,name,src),original);
 }
 await writeFile(join(dir,'pom.xml'),'<project/>');
 const unchanged=async(name=repository)=>{
  assert.equal(await readFile(join(root,name,src),'utf8'),original);
  await assert.rejects(readFile(join(root,name,ut)),{code:'ENOENT'});
 };
 return {root,dir,unchanged};
}

test('多仓分段仅在目标仓逐文件只读，合并后仍须核验完整草稿并审批',async t=>{
 const {root,dir,unchanged}=await fixture(t);
 const knowledge={OPS_ISSUE_KNOWLEDGE_PORT:'1234',OPS_ISSUE_KNOWLEDGE_TOKEN:'test-only'};
 let calls=0;
 const {repo,draft,summary,automatic}=await reviewRepositories(root,async(args,_,cwd,input,env)=>{
  if(++calls===1){
   assert.equal(cwd,root);
   return JSON.stringify({...plan,repository});
  }
  const part=calls===2?first:second;
  assert.equal(cwd,dir);
  assert.equal(env,undefined);
  assert.ok(!args.includes('--extension'));
  assert.deepEqual(args.slice(-2),['--tools','read']);
  assert.ok(input?.includes(part.path));
  return JSON.stringify(part);
 },'计数异常',repositories,knowledge);
 assert.equal(calls,3);
 assert.equal(repo,repository);
 assert.equal(automatic,false);
 assert.deepEqual(summary.files,[src,ut]);
 assert.deepEqual(draft.proposal.edits,[{path:src,...first.edits[0]},{path:ut,...second.edits[0]}]);
 await unchanged();
 const tampered=structuredClone(draft);
 tampered.proposal.edits[1]!.after='class EmptyTest {}';
 await assert.rejects(applyReview(dir,tampered),FixError);
 await unchanged();
 await applyReview(dir,draft);
 assert.equal(await readFile(join(dir,src),'utf8'),original.replace('n=1','n=0'));
 assert.equal(await readFile(join(dir,ut),'utf8'),second.edits[0]!.after);
 await unchanged('ExampleClient');
});

test('单仓首次超长可改用分段清单，生成清单或某一段再次超长时停止',async t=>{
 const {dir,unchanged}=await fixture(t);
 for(const stop of [0,2,3]){
  let calls=0;
  const review=reviewCode(dir,async()=>{
   if(++calls===1||calls===stop)throw new PlanLengthError();
   return JSON.stringify([plan,first,second][calls-2]);
  },'计数异常');
  if(stop)await assert.rejects(review,FixError);
  else assert.equal((await review).automatic,false);
  assert.equal(calls,stop||4);
  await unchanged();
 }
});

test('拒绝越界、跨仓、重复和超量清单，分段不得漏报、改路径、改仓或重复序号',async t=>{
 const {root,unchanged}=await fixture(t);
 const manifest={...plan,repository};
 for(const invalid of [
  {...manifest,repository:'Unknown'},{...manifest,segments:[...plan.segments,plan.segments[0]]},
  {...manifest,segments:[{path:'../ExampleClient/'+src,goal:'越界'}]},
  {...manifest,segments:Array.from({length:9},(_,i)=>({path:i+'.txt',goal:'补充说明'}))}
 ]){
  let calls=0;
  await assert.rejects(reviewRepositories(root,async()=>{calls++;return JSON.stringify(invalid);},'',repositories),FixError);
  assert.equal(calls,1);
 }
 for(const invalid of [
  {index:2,edits:second.edits},{...second,index:1},{...second,path:'other.txt'},{...second,repository:'ExampleClient'},
  {...second,edits:[]},{...second,edits:[{...second.edits[0],path:src}]}
 ]){
  let calls=0;
  await assert.rejects(reviewRepositories(root,async()=>JSON.stringify([manifest,first,invalid][calls++]),'',repositories),FixError);
  assert.equal(calls,3);
 }
 await unchanged();
 await unchanged('ExampleClient');
});

test('八个文件合计允许四十处修改，超出总数时整份方案失败',async t=>{
 const {dir}=await fixture(t);
 const segments=Array.from({length:8},(_,i)=>({path:i+'.txt',goal:'更新说明'}));
 for(const extra of [0,1]){
  const parts=segments.map(({path},i)=>({index:i+1,path,
   edits:Array.from({length:5+(i===7?extra:0)},(_,j)=>({before:j?String(j):'',after:String(j+1)}))}));
  const replies=[{...plan,segments},...parts];
  const review=reviewCode(dir,async()=>JSON.stringify(replies.shift()),'');
  if(extra)await assert.rejects(review,FixError);
  else assert.equal((await review).draft.proposal.edits.length,40);
  for(const {path} of segments)await assert.rejects(readFile(join(dir,path)),{code:'ENOENT'});
 }
});

test('第一段返回时出现待处理补充消息，不再生成后续段',async t=>{
 const {dir,unchanged}=await fixture(t);
 let calls=0;
 await assert.rejects(liveReview(dir,async()=>JSON.stringify([plan,first,second][calls++]),()=>'',[repository],undefined,
  {received:()=>false,pending:()=>calls>=2}),FixError);
 assert.equal(calls,2);
 await unchanged();
});
