import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {applyReview,reviewCode,reviewRepositories} from '../src/modules/issues/fix-code.js';
import {CorrectionBlocked} from '../src/modules/issues/fix-correction.js';
import {FixError} from '../src/modules/issues/fix-log.js';

async function setup(t:TestContext){
 const parent=await mkdtemp(join(tmpdir(),'issue-correction-'));
 t.after(()=>rm(parent,{recursive:true,force:true}));
 const root=join(parent,'Service');
 await mkdir(root);
 const path='source.txt',text='a=old\r\nb=old\r\nc=old\r\n';
 await writeFile(join(root,path),text);
 const plan={cause:'默认值错误',solution:'修正默认值',edits:[{path,before:'old',after:'new'}]};
 return {parent,root,path,text,plan};
}
test('多仓命中多处时仅在目标仓纠正，含换行的唯一上下文与实际落盘一致',async t=>{
 const {parent,root,path,plan,text}=await setup(t);
 let calls=0;
 const result=await reviewRepositories(parent,async(args,_,cwd,input,env)=>{
  if(++calls===1)return JSON.stringify({...plan,repository:'Service'});
  assert.equal(cwd,root);
  assert.equal(env,undefined);
  assert.deepEqual(args.slice(-2),['--tools','read,grep,find,ls']);
  assert.match(input??'',/"匹配次数":3/);
  assert.doesNotMatch(input??'',/完整单据/);
  return JSON.stringify({index:1,before:'b=old\nc=old',after:'b=new\nc=old'});
 },'完整单据',['Web','Service']);
 assert.deepEqual([result.repo,result.automatic,result.attempts,calls],['Service',false,1,2]);
 assert.equal(await readFile(join(root,path),'utf8'),text);
 await applyReview(root,result.draft);
 assert.equal(await readFile(join(root,path),'utf8'),text.replace('b=old','b=new'));
});
test('拒绝纠正中的换仓、换路径、修改其他项、重复键和混合输出，保留原失败原因',async t=>{
 const {root,plan,path,text}=await setup(t);
 const valid={index:1,before:'a=old',after:'a=new'};
 for(const reply of [{...valid,path:'other.txt'},{...valid,repository:'Web'},{...valid,index:2},[valid],{edits:[valid]},
  '{"index":2,"index":1,"before":"a=old","after":"a=new"}',JSON.stringify(valid)+'\n{}','invalid-private']){
  let calls=0;
  await assert.rejects(reviewCode(root,async()=>{
   if(++calls===1)return JSON.stringify(plan);
   return typeof reply==='string'?reply:JSON.stringify(reply);
  },''),(err:unknown)=>{
   assert.ok(err instanceof CorrectionBlocked);
   assert.equal(err.correction.attempts,2);
   assert.equal(err.correction.matches,3);
   assert.match(err.message,/出现多次.*单个修改片段/);
   assert.doesNotMatch(JSON.stringify(err),/invalid-private|a=new|other\.txt|"after"/);
   return true;
  });
  assert.equal(calls,3);
  assert.equal(await readFile(join(root,path),'utf8'),text);
 }
});
test('多个错误共用两次预算，保留其他项并给出最后一个失败序号',async t=>{
 const {root,plan,path}=await setup(t);
 plan.edits=['a','b','c'].map(name=>({path,before:'',after:name+'=new'}));
 let calls=0;
 await assert.rejects(reviewCode(root,async()=>{
  if(!calls++)return JSON.stringify(plan);
  const index=calls-1;
  return JSON.stringify({index,before:['a=old','b=old'][index-1],after:plan.edits[index-1]!.after});
 },''),(e:unknown)=>{
  assert.ok(e instanceof CorrectionBlocked);
  assert.deepEqual([e.correction.attempts,e.correction.index,e.correction.matches],[2,3,0]);
  assert.match(e.message,/为空/);
  assert.equal(e.candidate.proposal.edits[0]?.before,'a=old');
  return true;
 });
 assert.equal(calls,3);
});
test('纠正命令失败立即停止，保留安全诊断，敏感路径和资源键不进入公开数据',async t=>{
 const {root,plan}=await setup(t);
 const path='credentials_zh_CN.properties';
 await mkdir(join(root,'i18n'));
 await writeFile(join(root,'i18n',path),'token.value={0}');
 plan.edits=[{path:'i18n/'+path,before:'{0}',after:'private-proposal'}];
 let calls=0;
 await assert.rejects(reviewCode(root,async()=>{
  if(++calls===1)return JSON.stringify(plan);
  throw new FixError('Agent 分析超过 30 分钟，请缩小修复范围');
 },''),(e:unknown)=>{
  assert.ok(e instanceof CorrectionBlocked);
  assert.equal(e.correction.attempts,1);
  assert.equal(e.correction.line,1);
  assert.doesNotMatch(JSON.stringify(e),/credentials|token\.value|private-proposal/);
  assert.match(e.message,/占位符.*30 分钟/);
  return true;
 });
 assert.equal(calls,2);
});

test('失败草案仅展示经讨论边界过滤的说明，隐藏会话信息、推理和内嵌补丁',async t=>{
 const {root,plan}=await setup(t);
 for(const solution of ['SessionKey:never-share','<think>never-share</think>','{\\"before\\":\\"never-share\\"}']){
  await assert.rejects(reviewCode(root,async()=>JSON.stringify({...plan,solution}),''),
   (e:unknown)=>{
    assert.ok(e instanceof CorrectionBlocked);
    assert.match(e.reply,/默认值错误/);
    assert.doesNotMatch(e.reply,/never-share/);
    return true;
   });
 }
});

test('换行结束的前序修改未触及下一行，删除原键后仅纠正真正删除的项',async t=>{
 const {root,plan}=await setup(t);
 const path='messages.properties';
 await writeFile(join(root,path),'a=x\nb={0}\n');
 plan.edits=[{path,before:'a=x\n',after:'a=y\nc=z\n'},{path,before:'b={0}\n',after:''}];
 let calls=0;
 const result=await reviewCode(root,async(_args,_label,_cwd,input)=>{
  if(!calls++)return JSON.stringify(plan);
  assert.match(input??'',/"修改序号":2/);
  return JSON.stringify({index:2,before:'b={0}\n',after:'b=keep {0}\n'});
 },'');
 assert.equal(calls,2);
 assert.deepEqual(result.draft.proposal.edits[0],plan.edits[0]);
});
