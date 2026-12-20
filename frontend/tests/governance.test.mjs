import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
const pause=()=>new Promise(r=>setTimeout(r,150));
test('默认成果看板展示真实指标与失败原因，执行详情按需打开，版本筛选刷新统计',async()=>{
 const requests=[];const now=new Date().toISOString();
 const tasks=[{id:'failed',repository:'FailService',reportVersion:'R27C10',status:'WAITING_EXTERNAL',nextStage:'BASELINE',message:'依赖下载失败',createdAt:now,updatedAt:now,progress:25},
 {id:'done',repository:'FixedService',reportVersion:'R27C00',status:'RESOLVED',nextStage:'DONE',message:'完成',createdAt:now,updatedAt:now,governance:{fixedIds:['X#test'],addedIds:['Y#test'],mrState:'PENDING'},pullRequestUrl:'https://example.com/mr/1'}];
 const dom=new JSDOM(html,{url:'http://localhost/#/automation',runScripts:'dangerously',beforeParse(w){w.scrollTo=()=>{};w.fetch=async url=>{requests.push(url);return{ok:true,status:200,json:async()=>url==='/api/auto-ut/tasks'?tasks:url.startsWith('/api/auto-ut/governance')?{metrics:{streak:7,fixedServices:1,fixedCases:1,supplementedServices:1,addedCases:1},records:tasks}:[]};};}});
 try{
  await pause();const d=dom.window.document;
  assert.equal(d.querySelector('.page-head h1').textContent,'自动化概览');
  assert.equal(d.querySelectorAll('.governance-stats .studio-stat').length,6);
  assert.match(d.querySelector('.governance-dashboard').textContent,/先看成果，再处理需要关注的任务。/);
  assert.match(d.querySelector('.governance-dashboard').textContent,/依赖下载失败/);
  assert.equal(d.querySelector('[data-auto-ut-live]'),null);
  const version=d.querySelector('#governance-version');version.value='R27C10';version.dispatchEvent(new dom.window.Event('change'));await pause();
  assert.ok(requests.includes('/api/auto-ut/governance?version=R27C10&days=0'));
  d.querySelector('[data-governance-detail="failed"]').click();
  assert.ok(d.querySelector('[data-auto-ut-live]'));
  assert.match(d.querySelector('.ut-task-detail').textContent,/依赖下载失败/);
 }finally{await pause();dom.window.close();}
});

test('概览聚合三类任务，成果下钻沿用版本与时间范围，记录可按工具筛选',async()=>{
 const now=new Date().toISOString(),old=new Date(Date.now()-40*86400000).toISOString();
 const tasks=[{id:'new',repository:'NewService',reportVersion:'R27C10',status:'RESOLVED',updatedAt:now,governance:{fixedIds:['A#test'],mrState:'MERGED'}},{id:'old',repository:'OldService',reportVersion:'R27C10',status:'RESOLVED',updatedAt:old,governance:{fixedIds:['B#test'],mrState:'MERGED'}},{id:'partial',repository:'PartialService',reportVersion:'R27C10',status:'RESOLVED',updatedAt:now,governance:{classResults:[{target:'DemoTest',status:'FAILED',message:'Pi 回归失败'}]}}];
 const config={versions:[{version:'R27C10',baseBranch:'master'}],username:'',ticket:'',workspaceRoot:''};
 const report={id:'report',status:'READY',createdAt:now,config,plan:[],claimed:[],messages:[]};
 const dom=new JSDOM(html,{url:'http://localhost/#/automation',runScripts:'dangerously',beforeParse(w){w.scrollTo=()=>{};w.fetch=async url=>({ok:true,status:200,json:async()=>url==='/api/auto-ut/tasks'?tasks:url.startsWith('/api/auto-ut/governance')?{metrics:{fixedCases:2},records:tasks}:url==='/api/auto-ut/report-settings'?{config}:url==='/api/auto-ut/reports'?[report]:url==='/api/quality/settings'?{url:'http://grafana/api/query'}:url==='/api/quality/jobs'?[{id:'quality',status:'FAILED',createdAt:now,input:{versions:['R27C10']}}]:[]});}});
 try{
  await pause();const d=dom.window.document;
  assert.ok(d.querySelector('[data-studio-record="quality"]'));
  assert.ok(d.querySelector('[data-studio-record="report"]'));
  assert.match(d.querySelector('.governance-dashboard').textContent,/DemoTest：Agent 回归失败/);
  const days=d.querySelector('#governance-days');days.value='7';days.dispatchEvent(new dom.window.Event('change'));await pause();
  d.querySelector('[data-overview-outcome="fixed"]').click();await pause();
  assert.equal(dom.window.location.hash,'#/automation');
  assert.deepEqual([...d.querySelectorAll('.overview-detail [data-auto-ut-task]')].map(el=>el.dataset.autoUtTask),['new']);
  d.querySelector('[data-automation-nav="tasks"]').click();await pause();
  assert.equal(d.querySelectorAll('[data-auto-ut-task]').length,3);
  d.querySelector('[data-studio-record-kind="quality"]').click();
  assert.equal(d.querySelector('[data-studio-record-kind="quality"]').getAttribute('aria-pressed'),'true');
  assert.equal(d.querySelectorAll('.studio-record-tools button').length,4);
  assert.equal(d.querySelectorAll('.studio-record-filters select').length,2);
  assert.ok(d.querySelector('.studio-record-filters #qw-task-search'));
  assert.ok(d.querySelector('.record-selection-bar [data-cleanup-records]'));
  assert.equal(d.querySelectorAll('.studio-record-table tbody tr').length,1);
  assert.ok(d.querySelector('[data-studio-record="quality"]'));
  const switcher=d.querySelector('.pr-switch-menu');assert.ok(switcher);assert.equal(switcher.querySelectorAll('[data-platform-domain]').length,5);
  assert.equal(switcher.querySelector('[data-platform-domain="automation"]').getAttribute('aria-current'),'page');
 }finally{await pause();dom.window.close();}
});

test('超长失败原因默认显示摘要，展开保留完整转义内容',async()=>{
 const reason='失败 <script>unsafe()</script> '+('very-long-path/'.repeat(160))+' 最终错误';
 const dom=new JSDOM(html,{url:'http://localhost/#/automation',runScripts:'dangerously',beforeParse(w){w.scrollTo=()=>{};}});
 try{
  const markup=dom.window.automationRecordTable([{id:'archived',kind:'ut',name:'Demo',version:'R27C10',state:'waiting',result:reason,time:'',task:{}}]);
  const holder=dom.window.document.createElement('div');holder.innerHTML=markup;
  const detail=holder.querySelector('.studio-result');assert.equal(detail.open,false);
  assert.ok(detail.querySelector('summary').textContent.length<=181);
  assert.equal(detail.querySelector('pre').textContent,reason);assert.equal(holder.querySelector('script'),null);
  detail.querySelector('summary').click();assert.equal(detail.open,true);
 }finally{dom.window.close();}
});

test('概览指标采用网格卡片，长错误限制在待处理表格内',async()=>{
 const css=await readFile(new URL('../src/studio-workspace.css',import.meta.url),'utf8');
 const metrics={total:2,merged:1,pending:1,anomalies:0,reviews:0,rejected:0,stages:{}};
 const task={id:'long',repository:'Demo',reportVersion:'R27C10',status:'WAITING_EXTERNAL',message:'诊断'.repeat(3000),updatedAt:new Date().toISOString()};
 const dom=new JSDOM(html,{url:'http://localhost/#/automation',runScripts:'dangerously',beforeParse(w){w.scrollTo=()=>{};w.fetch=async url=>({ok:true,status:200,json:async()=>url==='/api/auto-ut/tasks'?[task]:url.startsWith('/api/automation/effectiveness')?metrics:url==='/api/automation/knowledge'?{items:[],reviews:[]}:url.startsWith('/api/auto-ut/governance')?{metrics:{},records:[task]}:[]});}});
 try{const style=dom.window.document.createElement('style');style.textContent=css;dom.window.document.head.append(style);await pause();const d=dom.window.document;
  assert.equal(d.querySelectorAll('.ov-secondary .review-metric').length,4);
  assert.equal(dom.window.getComputedStyle(d.querySelector('.overview-outcomes')).display,'grid');
  assert.equal(dom.window.getComputedStyle(d.querySelector('.review-todos')).tableLayout,'fixed');
  const reason=d.querySelector('.review-todo-reason');assert.equal(reason.textContent,task.message);assert.equal(dom.window.getComputedStyle(reason).overflow,'hidden');
  assert.equal(dom.window.getComputedStyle(d.querySelector('.review-todos-wrap')).overflow,'auto');
 }finally{await pause();dom.window.close();}
});

test('概览只统计已合入 UT，MR 去重且排除外部合入，待处理不受成果周期影响',async()=>{
 const now=new Date().toISOString(),old=new Date(Date.now()-60*86400000).toISOString();
 const task=(id,mrState,version='R27C10')=>({id,repository:'Demo',reportVersion:version,status:'RESOLVED',createdAt:now,updatedAt:now,pullRequestUrl:'https://codehub-y.huawei.com/MAE-M/Access/Demo/merge_requests/'+id,governance:{mrState,fixedIds:['testA'],addedIds:['testB']}});
 const tasks=[task('1','MERGED'),task('2','MERGED'),task('3','PENDING'),{id:'failed',repository:'OldFailure',reportVersion:'R27C10',status:'WAITING_EXTERNAL',message:'旧任务仍待处理',createdAt:old,updatedAt:old}];
 const mr=(id,iid,extra={})=>({id,iid,repo:'MAE-M/Access/Demo',url:'https://codehub-y.huawei.com/MAE-M/Access/Demo/merge_requests/'+iid,createdAt:now,updatedAt:now,phase:'DONE',status:'已完成',events:[{phase:'DONE',message:'检视、审核与合并已完成'}],...extra});
 const history=[mr('first','1',{piReview:{source:'codehub'}}),mr('retry','1',{piReview:{source:'codehub'},reviewComments:[{id:'others-comment',body:'其他人的意见'}]}),mr('shortcut','99',{shortcut:true}),mr('external','100',{events:[{phase:'DONE',message:'MR 已合并'}]})];
 const pending=[mr('human','3',{phase:'HUMAN',createdAt:old,events:[],status:'等待人工审核'}),mr('superseded','3',{phase:'FAILED',supersededBy:'human',events:[]})];
 const dom=new JSDOM(html,{url:'http://localhost/#/automation',runScripts:'dangerously',beforeParse(w){w.scrollTo=()=>{};w.fetch=async url=>({ok:true,status:200,json:async()=>url==='/api/auto-ut/tasks'?tasks:url.startsWith('/api/auto-ut/governance')?{metrics:{},records:tasks}:['/api/automation/group-mr','/api/automation/group-mr/status'].includes(url)?{pending,history,config:{},monitor:{},metrics:{}}:[]});}});
 try{await pause();const d=dom.window.document,metric=key=>d.querySelector('[data-overview-outcome="'+key+'"] strong').textContent;
  assert.equal(metric('fixed'),'1');assert.equal(metric('added'),'1');assert.equal(metric('processed'),'2');assert.equal(metric('merged'),'2');assert.equal(metric('waiting'),'2');assert.equal(metric('comments'),'暂无数据');
  assert.match(d.querySelector('.overview-pending').textContent,/1 个 UT 任务/);
  d.querySelector('[data-overview-outcome="comments"]').click();assert.match(d.querySelector('.overview-detail').textContent,/未区分平台提交意见/);
  d.querySelector('[data-overview-filter="mr"]').click();assert.equal(d.querySelectorAll('.review-todos tbody tr').length,1);
  d.querySelector('[data-overview-outcome="waiting"]').click();assert.equal(d.activeElement.id,'overview-pending-heading');assert.equal(d.querySelector('[data-overview-filter="all"]').getAttribute('aria-pressed'),'true');
  const days=d.querySelector('#governance-days');days.value='7';days.dispatchEvent(new dom.window.Event('change'));await pause();assert.equal(metric('waiting'),'2');
  const version=d.querySelector('#governance-version');version.value='R27C10';version.dispatchEvent(new dom.window.Event('change'));await pause();assert.equal(metric('processed'),'1');assert.equal(metric('merged'),'1');
  d.querySelector('[data-overview-outcome="merged"]').click();assert.equal(d.querySelectorAll('.overview-mr-detail').length,1);
  d.querySelector('.overview-mr-detail [data-review-open]').click();await pause();assert.equal(dom.window.location.hash,'#/automation/group-mr');
 }finally{dom.window.close();}
});

test('远端已合并或已关闭的 MR 即使残留待核对操作也不进入概览待办，刷新后同步移除',async()=>{
 const now=new Date().toISOString();
 const mr=(id,phase,writePending='')=>({id,iid:id,repo:'MAE-M/FMEMate/FMEMateService',url:'https://codehub-y.huawei.com/MAE-M/FMEMate/FMEMateService/merge_requests/'+id,phase,writePending,status:phase==='DONE'?'已确认远端 MR 已合入':phase==='CLOSED'?'已确认远端 MR 已关闭':'需要处理',createdAt:now,updatedAt:now,events:[]});
 const history=[mr('1706','DONE','Pi 提交检视意见'),mr('1717','CLOSED','群消息回复')];
 const pending=[mr('1718','INTERRUPTED','Pi 提交检视意见'),mr('1719','HUMAN')];
 const dom=new JSDOM(html,{url:'http://localhost/#/automation',runScripts:'dangerously',beforeParse(w){w.scrollTo=()=>{};w.fetch=async url=>({ok:true,status:200,json:async()=>['/api/automation/group-mr','/api/automation/group-mr/status'].includes(url)?{pending,history,config:{},monitor:{},metrics:{}}:url.startsWith('/api/auto-ut/governance')?{metrics:{},records:[]}:[]});}});
 try{
  await pause();const d=dom.window.document;
  const ids=()=>[...d.querySelectorAll('.review-todos [data-review-open]')].map(el=>el.dataset.reviewOpen);
  const count=()=>d.querySelector('[data-overview-outcome="waiting"] strong').textContent;
  assert.deepEqual(ids(),['1718','1719']);assert.equal(count(),'2');
  d.querySelector('[data-overview-filter="mr"]').click();assert.deepEqual(ids(),['1718','1719']);
  const finished=pending.shift();finished.phase='DONE';finished.status='已确认远端 MR 已合入';history.push(finished);
  await dom.window.loadGroupMr();
  assert.deepEqual(ids(),['1719']);assert.equal(count(),'1');
  assert.equal(d.querySelector('#overview-pending-heading .qw-count').textContent,'1');
  assert.equal(dom.window.eval('groupMrUi.history.length'),3);
  assert.equal(dom.window.eval('groupMrUi.history.find(r=>r.id==="1718").writePending'),'Pi 提交检视意见');
 }finally{dom.window.close();}
});
