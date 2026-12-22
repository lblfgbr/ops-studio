import test from 'node:test';
import assert from 'node:assert/strict';
import type {Execute} from '../src/modules/issues/fix-code.js';
import {FixError} from '../src/modules/issues/fix-log.js';
import {lookupPublish,publishProject} from '../src/modules/issues/fix-publish-lookup.js';

const task={repo:'Demo',source:'release/27A_w00000001_DTS10001',branch:'release/27A',sha:'a'.repeat(40)};
const origin='ssh://git@szv-y.codehub.huawei.com:2222/team/product/Demo.git';
const url='https://codehub-y.huawei.com/team/product/Demo/merge_requests/9';
const mr={iid:9,state:'opened',source_branch:task.source,target_branch:task.branch,web_url:url,sha:task.sha};
const ref='refs/heads/'+task.source;
const head=task.sha+'\t'+ref;
const opened={kind:'opened',url,iid:'9'};
function lookup({git='',list=JSON.stringify([mr]),merged='[]',closed='[]',detail=JSON.stringify(mr),fail=0,remote=origin,r=task}={}){
 const calls:string[][]=[];
 const run:Execute=async args=>{
  calls.push(args);
  if(calls.length===fail)throw new Error('private-output');
  if(args[0]==='git')return git;
  if(args[2]==='view')return detail;
  return args[4]==='opened'?list:args[4]==='merged'?merged:args[4]==='closed'?closed:'unknown state';
 };
 return {calls,result:lookupPublish(r,remote,run)};
}
const blocked=(error:unknown)=>error instanceof FixError&&!error.message.includes('private-output');

test('仅明确查无修复分支和任何同源 MR 才允许上传，查询不写远端且不依赖默认项目与缓存',async()=>{
 for(const list of ['[]','{"data":[]}','{"items":[]}','{"merge_requests":[]}']){
  const {calls,result}=lookup({list});
  assert.deepEqual(await result,{kind:'upload'});
  assert.equal(calls.length,4);
  assert.deepEqual(calls[0],['git','ls-remote','--heads','origin',ref]);
  assert.deepEqual(calls.slice(1).map(args=>args[4]),['opened','merged','closed']);
  for(const args of calls.slice(1)){
   assert.deepEqual(args.slice(0,12),['codehub-cli','mr','list','--state',args[4],'--source-branch',task.source,
    '--limit','100','-p','team/product/Demo','--no-cache']);
   assert.ok(!args.includes('--target-branch'));
  }
 }
 assert.deepEqual(await lookup({r:{...task,sha:''},list:'[]'}).result,{kind:'upload'});
});

test('已有 MR 需交叉核对列表和详情，兼容无普通分支的上传、非默认项目及已合入记录',async()=>{
 for(const git of ['',head+'\n']){
  const {calls,result}=lookup({git});
  assert.deepEqual(await result,opened);
  assert.equal(calls.length,5);
  assert.deepEqual(calls[4]!.slice(0,7),['codehub-cli','mr','view','9','-p','team/product/Demo','--no-cache']);
 }
 const region=origin.replace('szv-y.codehub','codehub-szv-y');
 assert.deepEqual(await lookup({remote:region}).result,opened);
 assert.equal(publishProject('Demo',region),'team/product/Demo');
 const custom='https://szv.codehub.huawei.com/o/Demo/merge_requests/9';
 const view={...mr,sha:undefined,diff_refs:{head_sha:task.sha},state:'merged',web_url:undefined,mr_url:custom};
 const list=JSON.stringify([{...view,mr_url:undefined,diff_refs:undefined}]);
 const {calls,result}=lookup({remote:'https://szv.codehub.huawei.com/o/Demo.git',list:'[]',merged:list,detail:JSON.stringify(view)});
 assert.deepEqual(await result,{...opened,kind:'merged',url:custom});
 assert.ok(calls[1]!.includes('o/Demo'));
});

test('查询失败、空白、解析错误、部分列表和重复候选均不能视为无 MR',async()=>{
 for(const fail of [1,2,3,4,5]){
  const {result,calls}=lookup({fail});
  await assert.rejects(result,blocked);
  assert.equal(calls.length,fail);
 }
 for(const list of ['','null','private-output []','[] []','[{}]','{"items":[],"error":"private-output"}',
  '{"data":[],"total":1}','{"items":[],"merge_requests":[]}',JSON.stringify([mr,mr])]){
  const {result,calls}=lookup({list});
  await assert.rejects(result,blocked);
  assert.equal(calls.length,2);
 }
 await assert.rejects(lookup({detail:'null'}).result,blocked);
 await assert.rejects(lookup({detail:'[]'}).result,blocked);
});

test('打开、已合入和已关闭的查询都要成功，状态互斥且与查询条件一致',async()=>{
 const merged=JSON.stringify([{...mr,state:'merged'}]),closed=JSON.stringify([{...mr,state:'closed'}]);
 await assert.rejects(lookup({list:'[]',closed}).result,/已关闭/);
 for(const value of [{merged},{closed},{list:'[]',merged,closed},{list:'[]',merged:closed},
  {list:'[]',closed:merged},{merged:'null'},{closed:'private-output'},{list:'[]',closed:'{}'}]){
  const {calls,result}=lookup(value);
  await assert.rejects(result,blocked);
  assert.ok(!calls.some(args=>args[2]==='view'));
 }
 for(const fail of [2,3,4])await assert.rejects(lookup({fail,list:'[]'}).result,blocked);
});

test('同名孤立分支、提交不一致、多条引用和目标分支错误均禁止上传或接管',async()=>{
 await assert.rejects(lookup({git:head,list:'[]'}).result,/已有修复分支/);
 for(const git of [head+'\n'+head,head+'-extra',ref,head.replace(task.sha,'b'.repeat(40))]){
  const {calls,result}=lookup({git});
  await assert.rejects(result,blocked);
  assert.equal(calls.length,1);
 }
 await assert.rejects(lookup({r:{...task,sha:''}}).result,blocked);
 for(const override of [{state:'closed'},{state:'locked'},{state:undefined},{source_branch:undefined},{iid:undefined},
  {source_branch:'other'},{target_branch:'main'},{iid:8},{sha:'b'.repeat(40)},{diff_refs:{head_sha:'b'.repeat(40)}},
  {source_project_id:1,target_project_id:2},{web_url:url.replace('https://','http://')},
  {web_url:url+'/other'},{mr_url:url.replace('/team/','/other/')},{web_url:url.replace('codehub-y','codehub-g')},
  {web_url:url.replace('https://','https://private-output@')},{web_url:url+'?secret=private-output'}]){
  const value={...mr,...override};
  await assert.rejects(lookup({list:JSON.stringify([value])}).result,blocked);
  await assert.rejects(lookup({detail:JSON.stringify(value)}).result,blocked);
 }
 for(const override of [{sha:undefined},{web_url:undefined},{state:'merged'}])
  await assert.rejects(lookup({detail:JSON.stringify({...mr,...override})}).result,blocked);
});

test('不把非受信仓库、带凭据的地址或非法来源分支交给外部命令',async()=>{
 for(const remote of [origin.replace('git@','private-output@'),origin.replace('git@','git:private-output@'),
  origin.replace('Demo.git','Other.git'),origin.replace('/team/','/../team/'),origin.replace('huawei.com','example.org'),
  origin.replace('/team/','/--option/')]){
  const {result,calls}=lookup({remote});
  assert.throws(()=>publishProject('Demo',remote),blocked);
  await assert.rejects(result,blocked);
  assert.equal(calls.length,0);
 }
 for(const source of ['--option',task.branch,task.source+'\nprivate-output',task.source+'*']){
  const {result,calls}=lookup({r:{...task,source}});
  await assert.rejects(result,blocked);
  assert.equal(calls.length,0);
 }
});
