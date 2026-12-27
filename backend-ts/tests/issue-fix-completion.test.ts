import assert from 'node:assert/strict';
import {test} from 'node:test';
import {confirmedMerge,leftDevelopment} from '../src/modules/issues/fix-completion.js';
import type {Run} from '../src/modules/issues/fixes.js';

const run:Run={
 id:'DTS12345',seq:'123456abcdef',repo:'Demo',branch:'main',source:'main_w0001_DTS12345',sha:'a'.repeat(40),iid:'7',
 url:'https://szv.codehub.huawei.com/project/Demo/merge_requests/7',state:'已创建 MR',step:5,
 dir:'',created:'',title:'测试',files:[],summary:'',tests:'',message:'',attempt:1,note:''
};
const remote={state:'merged',iid:7,source_branch:run.source,target_branch:run.branch,web_url:run.url,sha:run.sha};

test('只在开发人员修改节点明确流转到后续验证、解决或关闭节点时确认',()=>{
 for(const before of [{status:'开发人员实施修改',statusCode:'DTS009'},{status:'开发人员修改'},{status:'DTS009'},{statusCode:'DTS009'}]){
  for(const status of ['待验证','等待验证','验证中','测试人员验证','测试人员回归测试','回归测试','回归验证',
   '提交人验证','解决方案验证','验收中','验证通过','已解决','已验证','待关闭','确认关闭','关闭','已关闭']){
   assert.equal(leftDevelopment(before,{status}),true,status);
  }
  for(const status of ['','待受理','草稿','确认中','退回开发','挂起','转派','已取消','已撤销','作废','验证失败','DTS011','未知','开发人员实施修改']){
   assert.equal(leftDevelopment(before,{status}),false,status);
  }
  for(const after of [{},{statusCode:'DTS011'},{status:'待验证',statusCode:'DTS009'},{status:'已关闭',statusCode:'DTS001'}]){
   assert.equal(leftDevelopment(before,after),false);
  }
  assert.equal(leftDevelopment(before,{status:' 待验证 ',statusCode:'DTS011'}),true);
 }
 for(const before of [{},{status:'等待验证'},{status:'开发人员修改',statusCode:'DTS001'},{status:'挂起',statusCode:'DTS009'}]){
  assert.equal(leftDevelopment(before,{status:'已关闭'}),false);
 }
});

test('合入检查只读一次，仓库、完整 MR 地址、IID、分支和提交全部匹配才确认',async()=>{
 const signal=new AbortController().signal;
 for(const view of [remote,{...remote,web_url:undefined,mr_url:run.url+'/',sha:undefined,diff_refs:{head_sha:run.sha}}]){
  const calls:(readonly string[])[]=[];
  const ok=await confirmedMerge(run,async(argv,cwd,timeout,log,_line,input,stop)=>{
   calls.push(argv);
   assert.equal(cwd,process.cwd());
   assert.ok(timeout>0);
   assert.equal(log,undefined);
   assert.equal(input,undefined);
   assert.equal(stop,signal);
   return {exitCode:0,output:JSON.stringify(view)};
  },signal);
  assert.ok(ok);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0]?.slice(0,7),['codehub-cli','mr','view',run.url,'--format','json','--columns']);
  assert.ok(calls[0]?.includes('--no-cache'));
 }
});

test('MR 记录不合法不启动外部进程，读取失败、中断或信息缺失和冲突均保留目录',async()=>{
 const signal=new AbortController().signal;
 let calls=0;
 const success=async()=>{
  calls++;
  return {exitCode:0,output:JSON.stringify(remote)};
 };
 for(const override of [{url:'https://example.test/project/Demo/merge_requests/7'},{url:run.url+'?secret=x'},
  {url:run.url.replace('https://','https://user:pass@')},{url:run.url+'/diffs'},{iid:'12'},{repo:'Other'},
  {sha:'short'},{source:''},{branch:''}]){
  assert.equal(await confirmedMerge({...run,...override},success,signal),false);
 }
 assert.equal(await confirmedMerge(run,success,AbortSignal.abort()),false);
 assert.equal(calls,0);
 for(const override of [{state:'opened'},{state:'closed'},{state:'locked'},{iid:8},{iid:undefined},{sha:undefined},
  {web_url:undefined},{web_url:run.url.replace('/project/','/other/')},{mr_url:run.url.replace('Demo','Old')},
  {source_branch:undefined},{source_branch:'main_other'},{target_branch:'release'},{sha:'b'.repeat(40)},
  {diff_refs:{head_sha:'b'.repeat(40)}},{source_project_id:1,target_project_id:2},{error:'denied'}]){
  const output=JSON.stringify({...remote,...override});
  assert.equal(await confirmedMerge(run,async()=>({exitCode:0,output}),signal),false,output);
 }
 const output=JSON.stringify(remote);
 for(const result of [{exitCode:1,output},{exitCode:0,output,outputTruncated:true},{exitCode:0,output:'broken'},
  {exitCode:0,output:output+'\n'+output},{exitCode:0,output,terminationReason:'timeout' as const}]){
  assert.equal(await confirmedMerge(run,async()=>result,signal),false);
 }
 const stop=new AbortController();
 assert.equal(await confirmedMerge(run,async()=>{stop.abort();return success();},stop.signal),false);
 assert.equal(await confirmedMerge(run,async()=>{calls++;throw Error('unavailable');},signal),false);
 assert.equal(calls,2);
});
