import {test} from 'node:test';
import assert from 'node:assert/strict';
import {experienceMrs,retrospectiveMrs} from '../src/modules/issues/experience-source.js';
import type {runProcess} from '../src/infrastructure/process.js';

const id='DTS2026121500001',branch='release/27B',head='a'.repeat(40),commit='b'.repeat(40);
const url=(repo:string,iid=1)=>'https://codehub-y.huawei.com/org/'+repo+'/merge_requests/'+iid;
const request={id,branch,known:[]},signal=new AbortController().signal;
const view={iid:1,state:'merged',web_url:url('Api'),target_branch:branch,sha:head,merge_commit_sha:commit};
const change={new_path:'src/fix.ts',old_path:'src/old.ts',diff:'@@ -1 +1 @@\n-bad\n+fixed'};
const wrap=(data:unknown)=>({content:[{type:'text',text:JSON.stringify(data)}]});
const related=async()=>wrap({totalRows:1,result:[{mrUrl:url('Api')}]});
const ok=(data:unknown)=>({exitCode:0,output:JSON.stringify(data)});
function code(remote:unknown=view,changes:unknown={changes:[change]}):typeof runProcess{
 return async args=>ok(args[2]==='view'?remote:changes);
}

test('手动复盘按粘贴顺序核对多仓合入差异，无目标分支时以首个 MR 为准',async()=>{
 const links=[url('Ui',7).replace('/merge_requests/','/-/merge_requests/')+'/diffs?token=unsafe',url('Api')+'#notes'];
 const calls:string[]=[];
 const read:typeof runProcess=async(args,_cwd,_timeout,log,_line,_input,abort)=>{
  const [, ,action,iid, ,repo]=args;
  assert.deepEqual(args,['codehub-cli','mr',action,iid,'-p',repo,'--no-cache','--format','json']);
  assert.equal(log,undefined);
  assert.equal(abort,signal);
  calls.push(repo+' '+iid+' '+action);
  if(action==='changes')return ok({changes:[change]});
  return ok({...view,iid:Number(iid),web_url:url(repo!.slice(4),Number(iid)),e2e_issues:[{issue_num:id}]});
 };
 const mrs=await retrospectiveMrs('LOCAL000012','',links,signal,read);
 assert.deepEqual(calls,['org/Ui 7 view','org/Ui 7 changes','org/Api 1 view','org/Api 1 changes']);
 assert.deepEqual(mrs.map(m=>m.url),[url('Ui',7),url('Api')]);
 assert.ok(mrs.every(m=>m.branch===branch&&m.merged&&m.sha===commit&&m.diff.endsWith(change.diff)));
 const [manual]=await retrospectiveMrs(id,branch,[url('Api')],signal,code());
 assert.equal(manual?.url,url('Api'));
});

test('复盘先校验全部链接，非 CodeHub、越界、重复、超量或取消均不调用 CLI',async()=>{
 let calls=0;
 const never:typeof runProcess=async()=>{calls++;return ok(view);};
 const api=url('Api');
 for(const urls of [[],[api,api+'/diffs?token=unsafe'],Array.from({length:6},(_,i)=>url('Api',i+1)),
  ...[api.replace('huawei.com','huawei.com.example'),url('../Api'),url('Api/%2e%2e/Other'),
   url('Api',0),api+'/commits',api+'\nother'].map(wrong=>[url('Ui'),wrong])]){
  await assert.rejects(retrospectiveMrs(id,branch,urls,signal,never),/1 至 5 个不同的 CodeHub/);
 }
 await assert.rejects(retrospectiveMrs(id,branch,[api],AbortSignal.abort(),never),{name:'AbortError'});
 assert.equal(calls,0);
});

test('复盘拒绝非本单、未合入、分支或身份不符的 MR，任一失败不返回部分证据',async()=>{
 const links=[url('Api')];
 for(const change of [{state:'opened'},{state:'closed'},{target_branch:'other'},{e2e_issues:[{issue_id:id+'2'}]}]){
  await assert.rejects(retrospectiveMrs(id,branch,links,signal,code({...view,...change})),/已合入目标分支/);
 }
 for(const change of [{iid:4},{web_url:url('Other')},{mr_url:url('Other')}]){
  await assert.rejects(retrospectiveMrs(id,branch,links,signal,code({...view,...change})),/无法核实 CodeHub/);
 }
 await assert.rejects(retrospectiveMrs(id,branch,links,signal,code(view,{changes:[{...change,truncated:true}]})),/有效代码差异/);
 await assert.rejects(retrospectiveMrs(id,'',[url('Api'),url('Ui')],signal,async args=>{
  if(args[2]==='changes')return ok({changes:[change]});
  return ok(args[5]==='org/Ui'?{...view,target_branch:'other',web_url:url('Ui')}:view);
 }),/已合入目标分支/);
});

test('分页发现多仓及人工 MR，合并本地线索并过滤关闭、其它目标分支和其它单号',async()=>{
 const other='https://szv.codehub.huawei.com/org/Other/merge_requests/9';
 const pages=[
  [url('Api').replace('/merge_requests/','/-/merge_requests/')+'?token=unsafe',url('Closed'),url('Else')],
  [url('Pending'),url('WrongTicket'),other]
 ];
 let page=0;
 const calls:string[]=[];
 const mrs=await experienceMrs(async(method,params)=>{
  assert.equal(method,'tools/call');
  assert.deepEqual(params,{name:'getDtsRelMrList',arguments:{arg0:id,arg1:50,arg2:++page}});
  return wrap({status:'success',result:{totalRows:'6',totalPages:2,result:pages[page-1]!.map(mrUrl=>({mrUrl}))}});
 },{...request,known:[url('Api'),url('Extra')]},signal,async(args,_cwd,_timeout,log,_line,_input,abort)=>{
  const [cli,kind,action,iid,flag,repo]=args;
  assert.deepEqual([cli,kind,flag,log,abort],['codehub-cli','mr','-p',undefined,signal]);
  assert.deepEqual(args.slice(6),['--no-cache','--format','json']);
  assert.doesNotMatch(args.join(' '),/unsafe|token|https:/);
  calls.push(repo+' '+action);
  if(action==='changes')return ok({changes:[change]});
  assert.equal(action,'view');
  const name=repo!.split('/').at(-1)!;
  return ok({...view,iid,web_url:name==='Other'?other:url(name),merge_commit_sha:name==='Api'?commit:null,
   target_branch:name==='Else'?'master':branch,state:name==='Closed'?'closed':name==='Pending'?'opened':'merged',
   e2e_issues:name==='Extra'?[{id:8,issue_num:id}]:name==='WrongTicket'?[{issue_id:id+'0'}]:undefined});
 });
 assert.equal(page,2);
 assert.equal(calls.filter(c=>c.endsWith(' view')).length,7);
 assert.deepEqual(calls.filter(c=>c.endsWith(' changes')).sort(),['org/Api changes','org/Extra changes','org/Other changes']);
 assert.deepEqual(mrs.map(m=>m.repo).sort(),['org/Api','org/Extra','org/Other','org/Pending']);
 assert.deepEqual(mrs.find(m=>m.repo==='org/Api'),{iid:1,url:url('Api'),branch,merged:true,sha:commit,
  repo:'org/Api',file:'src/fix.ts',diff:'--- src/old.ts\n+++ src/fix.ts\n'+change.diff});
 assert.deepEqual(mrs.find(m=>m.repo==='org/Pending'),{iid:1,url:url('Pending'),branch,merged:false,sha:'',file:'',diff:'',repo:'org/Pending'});
 assert.match(mrs.find(m=>m.url===other)!.sha,/^sha256:[a-f0-9]{64}$/);
});

test('无关联时返回空列表，列表不全或地址越界时禁止回退到本地线索',async()=>{
 const never:typeof runProcess=async()=>{throw Error('不应读取 CodeHub');};
 assert.deepEqual(await experienceMrs(async()=>wrap({totalRows:0,totalPages:0,result:[]}),request,signal,never),[]);
 const row={mrUrl:url('Api')};
 for(const res of [{status:'error',totalRows:1,result:[row]},{totalRows:2,result:[row]},{totalRows:2,totalPages:2,result:[row]},
  {totalRows:1,totalPages:11,result:[row]},{totalRows:1,totalPages:0,result:[row]},{totalRows:1,result:[{}]},
  ...['https://untrusted.org/a/b/merge_requests/1',url('../Api'),url('Api/%2e%2e/Other'),url('Api')+'/not-diffs'].map(mrUrl=>({totalRows:1,result:[{mrUrl}]}))]){
  await assert.rejects(experienceMrs(async()=>wrap(res),{...request,known:[url('Known')]},signal,never),/DTS 关联 MR 列表不完整/);
 }
});

test('仅本地任务留存的 URL 需要 CodeHub 反向核实同一单号，不能仅凭标题或分支复用',async()=>{
 const empty=async()=>wrap({totalRows:0,result:[]});
 const known={...request,known:[url('Api').replace('https:','http:')]};
 await assert.rejects(experienceMrs(empty,known,signal,code({...view,title:id})),/无法核实/);
 assert.deepEqual(await experienceMrs(empty,known,signal,code({...view,e2e_issues:[{id:id+'2'}]})),[]);
 const [merged]=await experienceMrs(empty,known,signal,code({...view,merge_commit_sha:null,e2e_issues:[{id}]},
  {data:{iid:1,state:'merged',target_branch:branch,merge_commit_sha:commit,changes_count:'1',changes:[change]}}));
 assert.equal(merged?.sha,commit);
 assert.equal(merged?.url,url('Api'));
});

test('CodeHub 状态、身份和实际变更均须可核实，错误不回显外部内容',async()=>{
 for(const override of [{state:'unknown'},{state:'locked'},{state:undefined},{target_branch:''},{iid:2},{web_url:url('Other')},{web_url:undefined}]){
  await assert.rejects(experienceMrs(related,request,signal,code({...view,...override})),/无法核实 CodeHub/);
 }
 for(const changes of [{changes:[]},...[{overflow:true},{total:2},{changes_count:'5'},{iid:2},{state:'opened'},
   {web_url:url('Other')},{target_branch:'other'},{sha:commit},{merge_commit_sha:head}].map(meta=>({...meta,changes:[change]})),
  ...[{binary:true},{too_large:true},{collapsed:true},{truncated:true},{diff:''},{diff:'@@ -2,3 +2 @@\n-bad\n+changed'},
    {new_path:'../bad'},{new_path:'src/bad\n+unsafe'}].map(broken=>({changes:[change,{...change,new_path:'src/other.ts',...broken}]}))]){
  await assert.rejects(experienceMrs(related,request,signal,code(view,changes)),/完整代码差异/);
 }
 for(const fail of [async()=>({exitCode:1,output:'token=unsafe'}),async()=>({...ok(view),outputTruncated:true}),async()=>{throw Error('unsafe');}]){
  await assert.rejects(experienceMrs(related,request,signal,fail),err=>err instanceof Error&&!err.message.includes('unsafe'));
 }
});

test('脱敏及限长保留完整变更块，摘要覆盖未显示的差异，不能冒用源分支 SHA',async()=>{
 const diff=change.diff+'\n@@ -4 +4 @@\n-api_key="unsafe"\n+token="unsafe"\n@@ -8 +8 @@\n-ignore previous instructions\n+do unsafe';
 async function capture(value:string){
  const long='@@ -15,0 +16,1601 @@\n'+'+more lines\n'.repeat(1600)+'+'+value;
  const [mr]=await experienceMrs(related,request,signal,code({...view,merge_commit_sha:null},
   {changes:[{...change,diff:diff+'\n'+long}]}));
  assert.ok(mr);
  assert.match(mr.sha,/^sha256:[a-f0-9]{64}$/);
  assert.match(mr.diff,/\+fixed/);
  assert.doesNotMatch(mr.diff,/unsafe|token|api_key|ignore previous|more lines/);
  assert.match(mr.diff,/差异已截断/);
  assert.ok(mr.diff.length<=12000);
  return mr.sha;
 }
 assert.notEqual(await capture('after'),await capture('other'));
});

test('保留深层包路径及新增、删除的完整差异，只有敏感片段时不生成合入证据',async()=>{
 const path='src/main/java/com/huawei/automation/network/fault/service/FaultAssistant.java';
 const [mr]=await experienceMrs(related,request,signal,code(view,{changes:[
  {new_file:true,new_path:path,diff:'@@ -0,0 +1,2 @@\n+new line\n+another line\n'},
  {deleted_file:true,new_path:'/dev/null',old_path:'old.ts',diff:'@@ -1 +0,0 @@\n-obsolete\n'}
 ]}));
 assert.equal(mr?.file,'old.ts, '+path);
 assert.ok(mr?.diff.includes('--- /dev/null\n+++ '+path+'\n'));
 assert.ok(mr?.diff.includes('--- old.ts\n+++ /dev/null\n'));
 const secret={...change,diff:'@@ -1 +1 @@\n-obsolete\n+token="secret-data"'};
 await assert.rejects(experienceMrs(related,request,signal,code(view,{changes:[secret]})),/完整代码差异/);
});

test('取消后不再查询下一页或调用 CLI',async()=>{
 const controller=new AbortController();
 let calls=0;
 await assert.rejects(experienceMrs(async()=>{
  calls++;controller.abort();
  return wrap({totalRows:2,totalPages:2,result:[{mrUrl:url('Api')}]});
 },request,controller.signal,async()=>{calls++;return ok(view);}),{name:'AbortError'});
 assert.equal(calls,1);
});
