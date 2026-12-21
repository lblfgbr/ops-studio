import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
const config={versions:[{version:'R27C10',baseBranch:'release/27',ticket:'DTS1'},{version:'R27C00',baseBranch:'release/26',ticket:'DTS2'}],dateMode:'yesterday',username:'tester',ticket:'DTS1',workspaceRoot:'/tmp',schedule:{enabled:false,frequency:'weekdays',weekday:1,time:'09:00',timezone:'Asia/Shanghai',action:'FETCH'}};
const settings={url:'http://grafana.example.invalid/api/tsdb/query',datasourceId:4,timeoutSeconds:60,parallel:2,auth:'none'};
const pause=()=>new Promise(r=>setTimeout(r,10));
function page(extra,url='http://localhost/#/automation'){return new JSDOM(html,{runScripts:'dangerously',url,beforeParse(w){w.scrollTo=()=>{};w.fetch=async(path,options)=>({ok:true,status:200,json:async()=>{const result=extra?.(path,options);if(result!==undefined)return result;if(path==='/api/auto-ut/report-settings')return{config:options?.method==='PUT'?JSON.parse(options.body):structuredClone(config),nextRunAt:null};if(path==='/api/quality/settings')return settings;if(path==='/api/auto-ut/schedule')return null;return[];}});}});}
function open(dom,name){const d=dom.window.document;d.querySelector('[data-platform-domain="automation"]').click();d.querySelector('[data-automation-nav="tools"]').click();d.querySelector(`[data-automation-capability="${name}"]`).click();return d;}
test('Auto-UT 获取按钮保存多版本分支并按版本选择修复，无转入按钮',async()=>{
 const calls=[];let captured;const run={id:'r1',jobId:'q1',status:'READY',createdAt:'2026-09-20',config,trigger:'MANUAL',messages:[],claimed:[],taskIds:[],plan:config.versions.map(v=>({version:v.version,repository:'Demo',baseBranch:v.baseBranch,repairBranch:v.baseBranch+'_tester_DTS1_'+v.version,failedTests:1,lineCoverage:.5,lineGoal:.8,configured:true,repositoryUrl:'ssh://git@example/Demo.git'}))};
 const dom=page((path,o)=>{calls.push(path);if(path==='/api/auto-ut/report-settings'&&o?.method==='PUT'){captured=JSON.parse(o.body);return{config:captured,nextRunAt:null};}if(path==='/api/auto-ut/reports'&&o?.method==='POST')return run;if(path==='/api/auto-ut/reports/r1/tasks'){const body=JSON.parse(o.body);assert.deepEqual(body.selected,['R27C00/Demo']);assert.equal(body.mode,'AUTOMATIC');return run;}});
 try{const d=open(dom,'auto-ut');await pause();assert.equal(d.querySelector('[data-auto-ut-mode-switch]'),null);assert.equal(d.querySelector('.governance-stats'),null);assert.equal(d.querySelector('#qw-report-date'),null);assert.match(d.body.textContent,/自动获取最新数据/);d.querySelector('[data-qw-drawer="versions"]').click();assert.equal(d.querySelectorAll('[data-report-version]').length,2);d.querySelector('[data-qw-close]').click();assert.ok(d.querySelector('[data-report-fetch]'));assert.ok(!d.body.textContent.includes('转入 Auto-UT'));d.querySelector('[data-report-fetch]').click();await pause();assert.deepEqual(captured.versions,config.versions);assert.equal(d.querySelectorAll('[data-report-select]').length,2);const first=d.querySelector('[data-report-select]');first.checked=false;first.dispatchEvent(new dom.window.Event('change'));d.querySelector('[data-auto-ut-start]').click();await pause();assert.ok(calls.includes('/api/auto-ut/reports/r1/tasks'));assert.equal(dom.window.location.hash,'#/automation/auto-ut');}finally{await pause();dom.window.close();}
});
test('同仓库不同版本的任务进度都显示且不提供 CSV 导入',async()=>{
 const dom=page(path=>path==='/api/auto-ut/tasks'?['R27C10','R27C00'].map((reportVersion,i)=>({id:String(i),repository:'Demo',reportVersion,status:'RESOLVED',nextStage:'DONE',progress:100,workspaceRoot:'/tmp',repairBranch:'repair',message:'完成'})):undefined);
 try{const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="tasks"]').click();assert.equal(d.querySelectorAll('[data-auto-ut-task]').length,2);assert.equal(d.querySelector('[data-report-source="csv"]'),null);assert.equal(d.querySelector('#auto-ut-report'),null);}finally{await pause();dom.window.close();}
});
test('任务进度使用列表与详情布局并展示按版本隔离的实际目录',async()=>{
 const tasks=[{id:'running',repository:'RunRepo',reportVersion:'R27C10',status:'REPAIRING',nextStage:'REPAIR',progress:45,workspaceRoot:'/tmp',workspacePath:'/tmp/R27C10/runrepo',repairBranch:'repair-run',message:'正在执行 Pi 修复。'},{id:'waiting',repository:'WaitRepo',reportVersion:'R27C00',status:'WAITING_EXTERNAL',nextStage:'VERIFY',progress:70,workspaceRoot:'/tmp',workspacePath:'/tmp/R27C00/waitrepo',repairBranch:'repair-wait',message:'验证失败，请处理。'}];
 const dom=page(path=>path==='/api/auto-ut/tasks'?tasks:undefined);try{const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="tasks"]').click();assert.equal(d.querySelectorAll('[data-auto-ut-task]').length,2);assert.equal(d.querySelector('.ut-task-detail'),null);d.querySelector('[data-governance-detail="running"]').click();assert.equal(d.querySelectorAll('.ut-task-timeline>div').length,6);assert.equal(d.querySelector('[data-auto-ut-delete]').disabled,false);assert.equal(d.querySelector('[data-auto-ut-delete]').textContent,'停止并删除');assert.match(d.querySelector('.ut-task-meta').textContent,/实际工作目录.*R27C10\/runrepo/);assert.deepEqual([...d.querySelectorAll('[data-auto-ut-detail-tab]')].map(x=>x.textContent),['执行概览','执行记录','原始日志']);d.querySelector('[data-studio-back-tasks]').click();d.querySelector('[data-governance-detail="waiting"]').click();assert.match(d.querySelector('.ut-task-detail').textContent,/重试当前步骤/);assert.match(d.querySelector('.ut-task-meta').textContent,/R27C00\/waitrepo/);d.querySelector('[data-studio-back-tasks]').click();const status=d.querySelector('#qw-task-status');status.value='waiting';status.dispatchEvent(new dom.window.Event('change'));assert.equal(d.querySelectorAll('[data-auto-ut-task]').length,1);assert.match(d.querySelector('[data-auto-ut-task]').textContent,/WaitRepo/);assert.doesNotMatch(d.body.textContent,/删除任务和代码|打开 CodeHub MR/);}finally{await pause();dom.window.close();}
});
test('UT 任务可手动删除记录与 clone 代码目录',async()=>{
 const task={id:'11111111-1111-4111-8111-111111111111',repository:'Demo',reportVersion:'R27C10',status:'RESOLVED',nextStage:'DONE',progress:100,workspaceRoot:'/tmp',repairBranch:'repair',message:'完成'};let tasks=[task],deleted='';const dom=page((path,o)=>{if(path==='/api/auto-ut/tasks')return tasks;if(path===`/api/auto-ut/tasks/${task.id}`&&o?.method==='DELETE'){deleted=path;tasks=[];return{id:task.id,workspace:'/tmp/R27C10/demo',workspaceDeleted:true};}});
 try{dom.window.studioConfirm=()=>true;const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="tasks"]').click();d.querySelector(`[data-governance-detail="${task.id}"]`).click();d.querySelector('[data-auto-ut-delete]').click();await pause();assert.equal(deleted,`/api/auto-ut/tasks/${task.id}`);assert.equal(d.querySelectorAll('[data-auto-ut-task]').length,0);assert.match(d.body.textContent,/暂无执行记录/);}finally{await pause();dom.window.close();}
});
test('定时任务只提供现有工具，执行记录不再提供旧定时清理入口',async()=>{
 const dom=page();try{const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="tasks"]').click();assert.equal(d.querySelector('[data-schedule-new="auto-ut-cleanup"]'),null);
 d.querySelector('[data-automation-nav="schedules"]').click();assert.deepEqual([...d.querySelector('#schedule-kind').options].map(o=>o.value),['','quality','auto-ut']);
 dom.window.newSchedule('csv');assert.equal(d.querySelector('.qw-drawer'),null);dom.window.newSchedule('auto-ut-cleanup');assert.equal(d.querySelector('.qw-drawer'),null);
 }finally{await pause();dom.window.close();}
});
test('质量检查独立查询多版本三种类型，结果区区分空数据',async()=>{
 let body;const dom=page((path,o)=>{if(path==='/api/quality/jobs'&&o?.method==='POST'){body=JSON.parse(o.body);return{id:'q1',status:'SUCCEEDED',createdAt:'now',input:body,parts:body.versions.map(version=>({version,kind:'ut',status:'EMPTY',message:'没有有效报告数据，不执行修复',columns:[],rows:[]}))};}});
 try{const d=open(dom,'quality');await pause();d.querySelector('[data-q-fetch]').click();await pause();assert.deepEqual(body.versions,['R27C10','R27C00']);assert.deepEqual(body.kinds,['ut','api','static']);assert.match(d.body.textContent,/没有有效报告数据/);d.querySelector('[data-qw-drawer="export"]').click();assert.equal(d.querySelectorAll('a[href*="/csv?"]').length,2);}finally{await pause();dom.window.close();}
});

test('设置以抽屉呈现；取消恢复配置，保存持久化多版本映射',async()=>{
 let saved;const dom=page((path,o)=>{if(path==='/api/auto-ut/report-settings'&&o?.method==='PUT'){saved=JSON.parse(o.body);return{config:saved,nextRunAt:null};}});
 try{const d=open(dom,'auto-ut');await pause();assert.equal(d.querySelector('[data-q-connection]'),null);assert.equal(d.querySelector('[data-qw-open="ut-config"]'),null);assert.equal(d.querySelector('[data-report-version]'),null);
 d.querySelector('[data-qw-drawer="versions"]').click();let input=d.querySelector('[data-report-branch]');input.value='changed';input.dispatchEvent(new dom.window.Event('input'));d.querySelector('[data-qw-close]').click();assert.match(d.querySelector('.qw-version-chip').textContent,/release\/27/);
 d.querySelector('[data-qw-drawer="versions"]').click();input=d.querySelector('[data-report-branch]');input.value='release/new';input.dispatchEvent(new dom.window.Event('input'));d.querySelector('[data-qw-save]').click();await pause();assert.equal(saved.versions[0].baseBranch,'release/new');assert.equal(d.querySelector('[role=dialog]'),null);assert.match(d.querySelector('.qw-version-chip').textContent,/release\/new/);
 }finally{await pause();dom.window.close();}
});
test('轮询刷新保持输入焦点、光标和抽屉滚动；Escape 取消编辑',async()=>{
 const dom=page();try{const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="settings"]').click();d.querySelector('[data-open-shared="shared-execution"]').click();await pause();let input=d.querySelector('#sc-employee');input.focus();input.value='tester-edit';input.dispatchEvent(new dom.window.Event('input'));input.setSelectionRange(3,3);d.querySelector('.qw-drawer-body').scrollTop=77;dom.window.render(false);input=d.querySelector('#sc-employee');assert.equal(d.activeElement,input);assert.equal(input.value,'tester-edit');assert.equal(input.selectionStart,3);assert.equal(d.querySelector('.qw-drawer-body').scrollTop,77);d.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape'}));assert.equal(d.querySelector('[role=dialog]'),null);d.querySelector('[data-qw-drawer="shared-execution"]').click();assert.equal(d.querySelector('#sc-employee').value,'tester');}finally{await pause();dom.window.close();}
});
test('多选版本控件保持展开；检查类型可直接选择',async()=>{
 const dom=page();try{const d=open(dom,'quality');await pause();const picker=d.querySelector('[data-qw-open="picker-versions"]');picker.open=true;const selected=d.querySelector('[data-qw-pick="versions"][value="R26C10"]');selected.checked=true;selected.dispatchEvent(new dom.window.Event('change'));assert.equal(d.querySelector('[data-qw-open="picker-versions"]').open,true);assert.match(d.querySelector('[data-qw-open="picker-versions"] summary').textContent,/3/);d.querySelector('[data-q-kind="api"]').click();assert.equal(d.querySelector('[data-q-kind="api"]').checked,false);}finally{await pause();dom.window.close();}
});

test('定时规则通过统一 API 保存，不改写手动报告配置',async()=>{
 let saved;const dom=page((path,o)=>{if(path==='/api/automation/schedules'&&o?.method==='POST'){saved=JSON.parse(o.body);return{...saved,id:'s1'};}});
 try{const d=open(dom,'auto-ut');await pause();d.querySelector('[data-schedule-new="auto-ut"]').click();assert.equal(d.querySelector('#sched-weekday').hidden,true);assert.equal(d.querySelector('#sched-date'),null);assert.match(d.querySelector('.qw-drawer-body').textContent,/自动获取每个版本的最新 UT 报告/);const freq=d.querySelector('[data-sched-time="frequency"]');freq.value='weekly';freq.dispatchEvent(new dom.window.Event('change'));assert.equal(d.querySelector('#sched-weekday').hidden,false);d.querySelector('[data-qw-save]').click();await pause();assert.equal(saved.timing.frequency,'weekly');assert.equal(saved.enabled,true);assert.deepEqual(saved.task.config.versions,config.versions);}finally{await pause();dom.window.close();}
});
test('质量表分页、筛选与行详情使用同一份结果',async()=>{
 const rows=Array.from({length:25},(_,i)=>({'代码仓':'Repo'+i,'PL组':'Access_智能驾舱组','语言':'Java','失败用例':1,'行覆盖率':.5,'行覆盖率目标':.8,'分支覆盖率':.4,'分支覆盖率目标':.7}));const dom=page((path,o)=>path==='/api/quality/jobs'&&o?.method==='POST'?{id:'q1',status:'SUCCEEDED',createdAt:'now',input:JSON.parse(o.body),parts:[{version:'R27C10',kind:'ut',status:'SUCCEEDED',message:'查询完成',rows,columns:Object.keys(rows[0])}]}:undefined);
 try{const d=open(dom,'quality');await pause();d.querySelector('[data-q-fetch]').click();await pause();assert.equal(d.querySelectorAll('.qw-table tbody tr').length,20);d.querySelector('[data-qw-pager="quality"][data-step="1"]').click();assert.equal(d.querySelectorAll('.qw-table tbody tr').length,5);d.querySelector('[data-qw-detail]').click();assert.match(d.querySelector('#qw-drawer-title').textContent,/Repo20/);d.querySelector('[data-qw-close]').click();const search=d.querySelector('#q-search');search.value='Repo24';search.dispatchEvent(new dom.window.Event('input'));assert.equal(d.querySelectorAll('.qw-table tbody tr').length,1);assert.match(d.querySelector('.qw-table tbody').textContent,/Repo24/);}finally{await pause();dom.window.close();}
});

test('UT 覆盖率百分数字符串显示当前值和达标线',async()=>{
 const row={'代码仓':'PercentRepo','PL组':'Access_智能驾舱组','语言':'Java','失败用例':1,'行覆盖率':'75.5%','行覆盖率目标':'85%','分支覆盖率':'60%','分支覆盖率目标':'75%'};
 const dom=page((path,o)=>path==='/api/quality/jobs'&&o?.method==='POST'?{id:'percent',status:'SUCCEEDED',createdAt:'now',input:JSON.parse(o.body),parts:[{version:'R27C10',kind:'ut',status:'SUCCEEDED',message:'查询完成',rows:[row],columns:Object.keys(row)}]}:undefined);
 try{const d=open(dom,'quality');await pause();d.querySelector('[data-q-fetch]').click();await pause();const cells=d.querySelector('.qw-table tbody tr').cells;assert.match(cells[4].textContent,/75\.5%\s*\/\s*80%/);assert.match(cells[5].textContent,/60\.0%\s*\/\s*70%/);}finally{await pause();dom.window.close();}
});

test('固定导航、浏览器前进后退保留查询条件与滚动位置',async()=>{
 const dom=page();try{const w=dom.window,d=open(dom,'quality');await pause();let scroll=0;Object.defineProperty(w,'scrollY',{get:()=>scroll});w.scrollTo=(_x,y)=>{scroll=y;};const input=d.querySelector('[data-q-field="domain"]');input.value='Access_Custom';input.dispatchEvent(new w.Event('input'));w.scrollTo(0,320);d.querySelector('[data-automation-nav="tasks"]').click();await pause();assert.equal(w.location.hash,'#/automation/tasks');assert.equal(d.querySelector('.qw-topnav'),null);assert.equal(d.querySelector('.page-head h1').textContent,'执行记录');w.history.back();await new Promise(r=>setTimeout(r,30));assert.equal(w.location.hash,'#/automation/quality');assert.equal(d.querySelector('[data-q-field="domain"]').value,'Access_Custom');assert.equal(w.scrollY,320);w.history.forward();await new Promise(r=>setTimeout(r,30));assert.equal(d.querySelector('.page-head h1').textContent,'执行记录');}finally{await pause();dom.window.close();}
});
test('独立地址直接打开定时管理页，面包屑返回工具',async()=>{
 const dom=page(undefined,'http://localhost/#/automation/schedules');try{await pause();const d=dom.window.document;assert.equal(d.querySelector('.page-head h1').textContent,'定时任务');assert.equal(d.querySelector('[data-automation-nav="schedules"]').getAttribute('aria-current'),'page');d.querySelector('[data-automation-back]').click();assert.equal(dom.window.location.hash,'#/automation/tools');assert.equal(d.querySelector('.page-head h1').textContent,'自动化工具');await pause();}finally{await pause();dom.window.close();}
});
test('质量检查创建计划自动带入范围，并可在统一页暂停与立即执行',async()=>{
 let records=[],created,patched,executed=false;const dom=page((path,o)=>{if(path==='/api/automation/schedules'&&o?.method==='POST'){created=JSON.parse(o.body);const s={...created,id:'s1',revision:1,nextRunAt:'2026-09-22T01:00:00Z',running:false,lastRun:null};records=[s];return s;}if(path==='/api/automation/schedules')return records;if(path==='/api/automation/schedules/s1'&&o?.method==='PATCH'){patched=JSON.parse(o.body);records[0]={...records[0],...patched,revision:2,nextRunAt:null};return records[0];}if(path==='/api/automation/schedules/s1/runs'&&o?.method==='POST'){executed=true;return{id:'r1'};}});
 try{const d=open(dom,'quality');await pause();d.querySelector('[data-schedule-new="quality"]').click();assert.equal(d.querySelector('[data-sched-quality="versions"]').value,'R27C10, R27C00');d.querySelector('[data-qw-save]').click();await pause();assert.equal(created.task.kind,'quality');assert.deepEqual(created.task.query.kinds,['ut','api','static']);d.querySelector('[data-automation-nav="schedules"]').click();await pause();assert.match(d.querySelector('.qw-table tbody').textContent,/每日质量检查/);d.querySelector('[data-schedule-toggle]').click();await pause();assert.equal(patched.enabled,false);assert.equal(patched.revision,1);d.querySelector('[data-schedule-run]').click();await pause();assert.equal(executed,true);}finally{await pause();dom.window.close();}
});

test('三类质量报告独立展示组名，过滤与全量排序保留正确详情',async()=>{
 const parts=['ut','api','static'].map(kind=>({kind,version:'R27C10',status:'SUCCEEDED',message:'完成',columns:[],rows:Array.from({length:25},(_,i)=>kind==='static'?{'组名':i===24?'A组':'Z组','问题数':i+1}:{'代码仓':'Repo'+i,'语言':'Java','PL组':i===24?'A组':'Z组','失败用例':i+1,'失败用例数':i+1})}));
 const dom=page((path,o)=>path==='/api/quality/jobs'&&o?.method==='POST'?{id:'groups',status:'SUCCEEDED',createdAt:'now',input:JSON.parse(o.body),parts}:undefined);
 try{const d=open(dom,'quality');await pause();d.querySelector('[data-q-fetch]').click();await pause();
 for(const kind of ['ut','api','static']){d.querySelector(`[data-qw-tab="${kind}"]`).click();const groupIndex=kind==='static'?0:1;const cells=()=>[...d.querySelectorAll('.qw-table tbody tr')].map(r=>r.cells[groupIndex].textContent);
 assert.equal(d.querySelectorAll('.qw-table th')[groupIndex].textContent.trim(),'组名 ↕');assert.equal(cells()[0],'Z组');d.querySelector('[data-qw-group-sort]').click();assert.equal(cells()[0],'A组');assert.equal(d.querySelector('th[aria-sort]').getAttribute('aria-sort'),'ascending');d.querySelector('[data-qw-detail]').click();assert.match(d.querySelector('.qw-drawer-body').textContent,/A组/);d.querySelector('[data-qw-close]').click();d.querySelector('[data-qw-group-sort]').click();assert.equal(cells()[0],'Z组');d.querySelector('[data-qw-group-sort]').click();
 d.querySelector('[data-qw-pager="quality"][data-step="1"]').click();const select=d.querySelector('#q-group');select.value='A组';select.dispatchEvent(new dom.window.Event('change'));assert.deepEqual(cells(),['A组']);assert.match(d.querySelector('.qw-table-foot').textContent,/共 1 条/);assert.match(d.querySelector('.qw-page-controls').textContent,/1 \/ 1/);
 }
 }finally{await pause();dom.window.close();}
});

test('选择框点击外部收起，内部多选保留展开，切换选择框与 Escape 正常',async()=>{
 const dom=page();try{const d=open(dom,'quality');await pause();const picker=key=>d.querySelector(`[data-qw-open="picker-${key}"]`);
 picker('versions').querySelector('summary').click();assert.equal(picker('versions').open,true);
 d.querySelector('[data-qw-pick="versions"][value="R26C10"]').click();assert.equal(picker('versions').open,true);assert.equal(d.querySelector('[data-qw-pick="versions"][value="R26C10"]').checked,true);
 picker('teams').querySelector('summary').click();assert.equal(picker('versions').open,false);assert.equal(picker('teams').open,true);
 d.querySelector('.page-head h1').click();assert.equal(picker('teams').open,false);dom.window.render(false);assert.equal(picker('teams').open,false);
 picker('versions').querySelector('summary').click();d.querySelector('[data-q-kind="api"]').click();assert.equal(picker('versions').open,false);assert.equal(d.querySelector('[data-q-kind="api"]').checked,false);
 picker('versions').querySelector('summary').click();d.querySelector('#qw-add-versions').focus();d.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape'}));assert.equal(picker('versions').open,false);assert.equal(d.activeElement,picker('versions').querySelector('summary'));
 assert.equal(d.querySelector('.pr-switch-menu').tagName,'NAV');assert.equal(d.querySelector('[data-platform-domain="automation"]').getAttribute('aria-current'),'page');d.querySelector('[data-platform-domain="container"]').click();assert.equal(d.querySelector('[data-platform-domain="container"]').getAttribute('aria-current'),'page');
 }finally{await pause();dom.window.close();}
});

test('DTS Token 仅在密码框输入，保存后不回显并支持清除',async()=>{
 let configured=false,received='';
 const dom=page((path,options)=>{if(path!=='/api/auto-ut/dts-settings')return;if(options?.method==='PUT'){received=JSON.parse(options.body).token;configured=true;}if(options?.method==='DELETE')configured=false;return{configured};});
 try{const d=open(dom,'auto-ut');await pause();d.querySelector('[data-portal-page="settings"]').click();d.querySelector('[data-qw-drawer="dts"]').click();await pause();
 assert.equal(d.querySelector('#dts-token').type,'password');assert.match(d.querySelector('#dts-status').textContent,/未配置/);
 d.querySelector('#dts-token').value='test-secret-token';d.querySelector('#dts-save').click();await pause();assert.equal(received,'test-secret-token');assert.equal(d.querySelector('#dts-token').value,'');assert.match(d.querySelector('#dts-status').textContent,/已配置/);assert.ok(!d.documentElement.outerHTML.includes('test-secret-token'));assert.ok(!JSON.stringify(dom.window.sessionStorage).includes('test-secret-token'));
 d.querySelector('#dts-clear').click();await pause();assert.match(d.querySelector('#dts-status').textContent,/未配置/);
 }finally{await pause();dom.window.close();}
});

test('DTS 深链打开设置，未配置后台授权时只读检查且可关闭已暂停的刷新',async()=>{
 const methods=[];let enabled=true;
 const dom=page((path,o)=>{
  if(path==='/api/auto-ut/dts-settings')return{configured:true};
  if(path!=='/api/auto-ut/dts-settings/refresh')return;
  methods.push(o?.method??'GET');
  if(o?.method==='PUT')enabled=JSON.parse(o.body).enabled;
  return{enabled,configured:true,problem:enabled?'authorization':'',authorizationIssue:'unconfigured',next:0};
 },'http://localhost/#/home/settings?dts');
 try{
  await pause();const d=dom.window.document,link=d.querySelector('a[data-dts-sso]');
  // 与后端登录地址逐字核对，测试里不再维护另一份服务地址。
  const sso=await readFile(new URL('../../backend-ts/src/modules/autout/dts-sso.ts',import.meta.url),'utf8');
  const endpoint=/export const endpoint\s*=\s*['"](https:\/\/[^'"]+)['"]/.exec(sso)?.[1];
  assert.ok(endpoint);
  assert.equal(link.href,endpoint);
  assert.equal(link.target,'_blank');assert.ok(link.relList.contains('noopener')&&link.relList.contains('noreferrer'));
  assert.match(d.querySelector('#ixrenew [role=status]').textContent,/未配置.*暂停.*保留原 Token/);
  assert.equal(d.querySelector('#ixhour').checked,true);assert.equal(d.querySelector('#ixhour').disabled,false);
  assert.equal(d.querySelector('#dts-now').textContent,'重新检查配置');
  d.querySelector('#dts-now').click();await pause();assert.deepEqual(methods,['GET','GET']);
  d.querySelector('#ixhour').click();await pause();
  assert.equal(enabled,false);assert.equal(d.querySelector('#ixhour').disabled,true);
  assert.equal(d.querySelector('#ixhour').checked,false);assert.doesNotMatch(d.querySelector('#ixrenew').textContent,/暂停/);
  assert.deepEqual(methods,['GET','GET','PUT']);assert.match(d.querySelector('#dts-status').textContent,/已配置/);
 }finally{await pause();dom.window.close();}
});

test('DTS 抽屉在后台刷新期间打开时会自动恢复按钮，不重复请求刷新',async()=>{
 const methods=[];let busy=true;
 const dom=page((path,o)=>{
  if(path==='/api/auto-ut/dts-settings')return{configured:!busy};
  if(path!=='/api/auto-ut/dts-settings/refresh')return;
  methods.push(o?.method??'GET');
  return{enabled:true,configured:!busy,problem:'',busy};
 },'http://localhost/#/home/settings?dts');
 try{
  await pause();const d=dom.window.document;
  assert.equal(d.querySelector('#dts-now').disabled,true);
  busy=false;
  await new Promise(resolve=>setTimeout(resolve,1100));
  assert.equal(d.querySelector('#dts-now').disabled,false);
  assert.match(d.querySelector('#dts-status').textContent,/已配置/);
  assert.deepEqual(methods,['GET','GET']);
 }finally{dom.window.close();}
});

test('DTS 手动刷新区分文件缺失与 SSO 拒绝，恢复后手动保存 Token 可关闭自动刷新',async()=>{
 const methods=[],issues=['file-missing','rejected',''];let saved;
 const dom=page((path,o)=>{
  if(path==='/api/auto-ut/dts-settings'){
   if(o?.method==='PUT')saved=JSON.parse(o.body).token;
   return{configured:true};
  }
  if(path!=='/api/auto-ut/dts-settings/refresh')return;
  methods.push(o?.method??'GET');
  const issue=o?.method==='POST'?issues.shift():'';
  return{mode:'file',configured:true,enabled:true,authorizationIssue:issue,problem:issue?'authorization':'',next:issue?0:Date.now()+3600000};
 },'http://localhost/#/home/settings?dts');
 try{
  await pause();const d=dom.window.document,status=()=>d.querySelector('#ixrenew [role=status]').textContent;
  assert.equal(d.querySelector('#dts-now').textContent,'读取授权文件并刷新');
  d.querySelector('#dts-now').click();await pause();assert.match(status(),/找不到|不存在/);
  d.querySelector('#dts-now').click();await pause();assert.match(status(),/SSO.*拒绝.*暂停/);
  d.querySelector('#dts-now').click();await pause();assert.match(status(),/已启用/);
  assert.equal(d.querySelector('#ixhour').checked,true);
  d.querySelector('#dts-token').value='manual-test';d.querySelector('#dts-save').click();await pause();
  assert.equal(saved,'manual-test');assert.equal(d.querySelector('#ixhour').checked,false);
  assert.deepEqual(methods,['GET','POST','POST','POST']);
 }finally{await pause();dom.window.close();}
});

const dtsOff={mode:'browser',configured:false,busy:false,loginPending:false,enabled:false,last:0,next:0,problem:'',authorizationIssue:'unconfigured'};
const dtsLogin={...dtsOff,busy:true,loginPending:true};
const dtsReady={...dtsOff,configured:true,enabled:true,last:Date.now(),next:Date.now()+3600000,authorizationIssue:''};
async function browserDts(t){
 const dom=page(undefined,'http://localhost/#/home/settings');
 t.after(()=>dom.window.close());
 const w=dom.window,d=w.document,fetch=w.fetch,timers=new Map(),writes=[];
 const timeout=w.setTimeout.bind(w),clear=w.clearTimeout.bind(w);
 const api={status:dtsOff};
 let sequence=10000;
 w.setTimeout=(fn,ms,...args)=>{
  if(!(ms>=1000&&ms<=2000))return timeout(fn,ms,...args);
  const id=++sequence;timers.set(id,()=>fn(...args));return id;
 };
 w.clearTimeout=id=>{if(!timers.delete(id))clear(id);};
 w.fetch=async(path,o)=>{
  const prefix='/api/auto-ut/dts-settings';
  if(!path.startsWith(prefix))return fetch(path,o);
  const suffix=path.slice(prefix.length);
  if(o?.method)writes.push([o.method,suffix,o.body&&JSON.parse(o.body)]);
  if(suffix==='/refresh/login')api.status=dtsLogin;
  if(suffix==='/refresh'&&o?.method==='PUT')api.status={...dtsOff,configured:api.status.configured};
  if(!suffix&&o?.method)api.status={...dtsOff,configured:o.method==='PUT'};
  const result=suffix?api.status:{configured:api.status.configured};
  return {ok:true,status:suffix==='/refresh/login'?202:200,json:async()=>result};
 };
 const tick=async()=>{
  assert.equal(timers.size,1);
  const [[id,run]]=timers;timers.delete(id);run();await pause();
 };
 const open=async()=>{d.querySelector('[data-qw-drawer="dts"]').click();await pause();};
 await pause();await open();
 return {d,api,writes,timers,tick,open,status:()=>d.querySelector('#ixrenew [role=status]').textContent,
  action:key=>d.querySelector(`#ixrenew [data-renew="${key}"]`)};
}

test('DTS 浏览器模式在手动配置上方登录，轮询成功后可立即刷新、重新登录和关闭',async t=>{
 const {d,api,writes,timers,tick,status,action}=await browserDts(t);
 assert.deepEqual([...d.querySelectorAll('#qw-drawer-form h3')].map(el=>el.textContent),['SSO 自动刷新','手动配置 Token']);
 assert.doesNotMatch(d.querySelector('#qw-drawer-form').textContent,/授权文件|OPS_DTS|模拟|离线演示/);
 assert.equal(status(),'未开启自动刷新。');
 assert.equal(action('login').textContent,'登录 SSO 并开启自动刷新');
 const input=d.querySelector('#dts-token');input.value='draft-token';
 action('login').click();action('login').click();await pause();
 assert.deepEqual(writes,[['POST','/refresh/login',{}]]);
 assert.match(status(),/独立窗口.*5 分钟/);
 assert.equal(action('cancel').disabled,false);
 assert.equal(action('off'),null);
 action('cancel').focus();
 api.status=Promise.reject(Error('offline'));await tick();
 assert.match(status(),/正在重试/);
 api.status=dtsLogin;
 await tick();
 assert.equal(d.activeElement,action('cancel'));
 assert.match(status(),/独立窗口.*5 分钟/);
 api.status=dtsReady;await tick();
 assert.equal(timers.size,0);
 assert.match(status(),/已登录，每小时自动刷新一次/);
 assert.match(d.querySelector('#ixrenew').textContent,/最近成功.*下次刷新/);
 assert.equal(d.querySelector('#dts-status').textContent,'Token 已配置');
 assert.equal(d.querySelector('#dts-clear').disabled,false);
 assert.equal(d.querySelector('#dts-token').value,'draft-token');
 assert.doesNotMatch(d.documentElement.outerHTML,/draft-token/);
 api.status={...dtsReady,problem:'authorization',authorizationIssue:'rejected',next:0};
 action('now').click();await pause();
 assert.match(status(),/会话已结束，自动刷新已暂停。已保留原 Token。/);
 assert.equal(action('login').textContent,'重新登录 SSO');
 action('login').click();await pause();api.status=dtsReady;await tick();
 action('off').click();await pause();
 assert.equal(status(),'未开启自动刷新。');
 assert.equal(d.querySelector('#dts-status').textContent,'Token 已配置');
 assert.deepEqual(writes.slice(1),[['POST','/refresh',{}],['POST','/refresh/login',{}],['PUT','/refresh',{enabled:false}]]);
});

test('DTS 重启后显示已恢复的排期，打开设置不重新认证，关闭自动刷新保留 Token',async t=>{
 const {d,api,writes,open,status,action}=await browserDts(t);
 d.querySelector('[data-qw-close]').click();await pause();
 api.status={...dtsReady,restored:true};
 await open();
 assert.equal(status(),'已恢复本机登录状态，将按原计划每小时刷新。');
 assert.match(d.querySelector('#ixrenew').textContent,/本机加密保存.*关闭自动刷新会清除本机登录状态/);
 assert.equal(action('login'),null);assert.ok(action('now'));assert.deepEqual(writes,[]);
 api.status=dtsReady;action('now').click();await pause();
 assert.equal(status(),'已登录，每小时自动刷新一次。');
 action('off').click();await pause();
 assert.equal(status(),'未开启自动刷新。');assert.equal(d.querySelector('#dts-status').textContent,'Token 已配置');
 assert.deepEqual(writes,[['POST','/refresh',{}],['PUT','/refresh',{enabled:false}]]);
});

test('DTS 关闭抽屉停止轮询，取消登录和手动保存均丢弃迟到的登录结果',async t=>{
 const {d,api,writes,timers,tick,open,status,action}=await browserDts(t);
 action('login').click();await pause();
 d.querySelector('[data-qw-close]').click();await pause();
 assert.equal(timers.size,0);assert.equal(writes.length,1);
 await open();
 for(const cancel of [true,false]){
  const delayed=Promise.withResolvers();api.status=delayed.promise;await tick();
  api.status=dtsLogin;
  if(cancel)action('cancel').click();
  else{d.querySelector('#dts-token').value='manual-token';d.querySelector('#dts-save').click();}
  await pause();delayed.resolve(dtsReady);await pause();
  assert.equal(timers.size,0);assert.ok(action('login'));
  assert.equal(d.querySelector('#dts-token').value,'');
  if(cancel){
   assert.match(status(),/已取消登录，未更改当前 Token/);
   assert.equal(d.querySelector('#dts-status').textContent,'Token 未配置');
   action('login').click();await pause();
  }else{
   assert.equal(status(),'未开启自动刷新。');
   assert.equal(d.querySelector('#dts-status').textContent,'Token 已配置');
   assert.equal(d.querySelector('#dts-token').placeholder,'输入新 Token 以替换');
   d.querySelector('#dts-clear').click();await pause();
   assert.equal(d.querySelector('#dts-status').textContent,'Token 未配置');
   assert.equal(d.querySelector('#dts-token').placeholder,'粘贴 DTS Token');
  }
 }
 assert.deepEqual(writes,[['POST','/refresh/login',{}],['PUT','/refresh',{enabled:false}],['POST','/refresh/login',{}],['PUT','',{token:'manual-token'}],['DELETE','',undefined]]);
});

test('DTS 首次登录失败提示原因，保留已有 Token 并允许再次登录',async t=>{
 const {api,tick,status,action,timers}=await browserDts(t);
 for(const [issue,expected] of [
  ['browser-unavailable',/Edge 或 Chrome.*本机桌面/],['login-timeout',/登录超时/],
  ['login-cancelled',/取消登录/],['invalid-response',/未返回有效/],['rejected',/拒绝/],
  ['network',/内网/],['storage',/密钥目录权限/]
 ]){
  action('login').click();await pause();
  const problem=['network','storage'].includes(issue)?issue:'authorization';
  api.status={...dtsOff,configured:true,problem,authorizationIssue:problem==='authorization'?issue:''};
  await tick();
  assert.match(status(),expected);assert.match(status(),/保留原 Token|未更改当前 Token/);
  assert.equal(action('login').disabled,false);assert.equal(action('off'),null);assert.equal(timers.size,0);
 }
});

test('UT 原仓库列表按版本分支匹配进度和详情，无任务不显示虚假进度',async()=>{
 const now=new Date().toISOString();
 const tasks=[{id:'old',repository:'Demo',reportVersion:'R27C10',baseBranch:'release/27',sourceReportId:'older',createdAt:'2026-01-01',status:'RESOLVED',nextStage:'DONE',progress:100},{id:'current',repository:'Demo',reportVersion:'R27C10',baseBranch:'release/27',sourceReportId:'r-progress',createdAt:now,status:'VERIFYING',nextStage:'VERIFY',progress:75,message:'完整回归中'},{id:'wrong',repository:'Demo',reportVersion:'R27C00',baseBranch:'other',createdAt:now,status:'RESOLVED',nextStage:'DONE',progress:100}];
 const run={id:'r-progress',status:'READY',config,trigger:'MANUAL',messages:[],claimed:['R27C10/Demo'],taskIds:['current'],plan:config.versions.map(v=>({version:v.version,repository:'Demo',baseBranch:v.baseBranch,configured:true,failedTests:1}))};
 const dom=page(path=>path==='/api/auto-ut/tasks'?tasks:path==='/api/auto-ut/reports'?[run]:undefined);
 try{const d=open(dom,'auto-ut');await pause();const rows=d.querySelectorAll('.studio-ut .qw-table tbody tr');assert.equal(rows.length,2);assert.match(rows[0].textContent,/完整验证 · 75%/);assert.equal(rows[0].querySelector('[role="progressbar"]').getAttribute('aria-valuenow'),'75');assert.equal(rows[0].querySelector('[data-governance-detail]').dataset.governanceDetail,'current');assert.match(rows[1].textContent,/未开始/);assert.equal(rows[1].querySelector('[data-governance-detail]'),null);rows[0].querySelector('[data-governance-detail]').click();await pause();assert.equal(dom.window.location.hash,'#/automation/tasks');assert.match(d.querySelector('.ut-task-detail').textContent,/完整回归中/);}finally{dom.window.close();}
});

test('执行记录单条停止删除与按当前筛选批量清理，确认取消不请求',async()=>{
 let tasks=[{id:'11111111-1111-4111-8111-111111111111',repository:'Demo',reportVersion:'R27C10',status:'MR_PENDING',nextStage:'TRACK',progress:92,governance:{mrState:'PENDING'}}];
 let quality=[{id:'22222222-2222-4222-8222-222222222222',status:'RUNNING',createdAt:new Date().toISOString(),input:{versions:['R27C10']}}];const requests=[];let confirmed=false,prompt='';
 const dom=page((path,o)=>{if(path==='/api/auto-ut/tasks')return tasks;if(path==='/api/quality/jobs')return quality;if(path==='/api/automation/records/cleanup'){const {entries}=JSON.parse(o.body);requests.push(entries);tasks=tasks.filter(t=>!entries.some(e=>e.kind==='ut'&&e.id===t.id));quality=quality.filter(t=>!entries.some(e=>e.kind==='quality'&&e.id===t.id));return{deleted:entries,failed:[]};}});
 try{dom.window.studioConfirm=text=>{prompt=text;return confirmed;};const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="tasks"]').click();await pause();assert.equal(d.querySelectorAll('[data-delete-record]').length,2);d.querySelector('[data-record-kind="ut"]').click();await pause();assert.equal(requests.length,0);confirmed=true;d.querySelector('[data-record-kind="ut"]').click();await pause();assert.match(prompt,/先停止/);assert.match(prompt,/clone 代码目录、任务明细日志和 Agent 会话将一起删除/);assert.equal(requests[0][0].kind,'ut');assert.equal(d.querySelectorAll('[data-record-kind="ut"]').length,0);
 d.querySelector('[data-studio-record-kind="quality"]').click();d.querySelector('[data-record-select-all]').click();d.querySelector('[data-cleanup-records]').click();await pause();assert.deepEqual(requests[1],[{kind:'quality',id:'22222222-2222-4222-8222-222222222222'}]);assert.match(d.body.textContent,/暂无执行记录/);
 }finally{dom.window.close();}
});
test('批量清理逐项失败显示原因，失败记录保留',async()=>{
 const task={id:'11111111-1111-4111-8111-111111111111',repository:'Demo',reportVersion:'R27C10',status:'WAITING_EXTERNAL',nextStage:'VERIFY',message:'待处理'};
 const dom=page(path=>path==='/api/auto-ut/tasks'?[task]:path==='/api/automation/records/cleanup'?{deleted:[],failed:[{kind:'ut',id:task.id,message:'进程停止失败'}]}:undefined);
 try{dom.window.studioConfirm=()=>true;const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="tasks"]').click();await pause();d.querySelector('[data-record-select-all]').click();d.querySelector('[data-cleanup-records]').click();await pause();assert.match(d.querySelector('[role="alert"]').textContent,/进程停止失败/);assert.equal(d.querySelectorAll('[data-delete-record]').length,1);assert.equal(d.querySelector('[data-cleanup-records]').disabled,false);}finally{dom.window.close();}
});

test('历史 MR 阻塞展示原因，取消不写入，确认后只解除指定记录',async()=>{
 const id='66666666-6666-4666-8666-666666666666';let released=false,writes=[];
 const dom=page((path,options)=>{
  if(path.startsWith('/api/auto-ut/governance?'))return {metrics:{},records:[],blockedRecords:released?[]:[{id,repository:'SWMFrontendService',reportVersion:'R27C10',pullRequestUrl:'https://example.com/merge_requests/1',mrCheck:{error:'CodeHub 返回缺少必要字段'}}]};
  if(path.endsWith('/release-block')){writes.push({path,body:JSON.parse(options.body)});released=true;return {};}
 });
 try{const d=open(dom,'auto-ut');await pause();assert.match(d.body.textContent,/历史 MR 阻塞/);assert.match(d.body.textContent,/CodeHub 返回缺少必要字段/);
 dom.window.studioPrompt=()=>null;d.querySelector('[data-release-mr-block]').click();await pause();assert.equal(writes.length,0);
 dom.window.studioPrompt=()=> '已核对旧 MR 失效';d.querySelector('[data-release-mr-block]').click();await pause();
 assert.deepEqual(writes,[{path:'/api/auto-ut/governance/'+id+'/release-block',body:{reason:'已核对旧 MR 失效'}}]);assert.equal(d.querySelector('[data-release-mr-block]'),null);
 }finally{await pause();dom.window.close();}
});

test('WeLink MCP token can be saved and cleared without returning it to the page',async()=>{
 let configured=false,token='';
 const dom=page((path,o)=>{if(path==='/api/auto-ut/welink-settings'){if(o?.method==='PUT'){token=JSON.parse(o.body).token;configured=true;}if(o?.method==='DELETE')configured=false;return{configured};}});
 try{const d=open(dom,'auto-ut');await pause();dom.window.qwOpen({type:'welink'});await pause();const input=d.querySelector('#welink-token');assert.equal(input.type,'password');input.value='test-token';d.querySelector('#welink-save').click();await pause();assert.equal(token,'test-token');assert.equal(d.querySelector('#welink-token').value,'');assert.match(d.querySelector('#welink-status').textContent,/已配置/);d.querySelector('#welink-clear').click();await pause();assert.equal(configured,false);}finally{await pause();dom.window.close();}
});


function utFixture({cancelFirst=false,closedFirst=false,closeOnCheck=false,locked=false,failFlow=false}={}){
 const c=structuredClone(config);c.versions.forEach(v=>v.ticket='');c.ticket='';let tickets=[],tasks=locked?[{id:'old',repository:'Demo',reportVersion:'R27C00',baseBranch:'release/26',status:'BASELINE_RUNNING',progress:20,nextStage:'BASELINE'}]:[];
 const run={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',jobId:'q1',status:'READY',createdAt:'2026-09-23',config:structuredClone(c),trigger:'MANUAL',messages:[],claimed:[],taskIds:[],versionResults:{R27C10:'SUCCEEDED',R27C00:'EMPTY'},plan:[{version:'R27C10',repository:'Demo',baseBranch:'release/27',configured:true,failedTests:1,lineCoverage:.4,lineGoal:.8,branchCoverage:.4,branchGoal:.7}]};
 const creates=[],starts=[],fetches=[];let count=0;
 const dom=page((path,o)=>{
  if(path==='/api/auto-ut/report-settings'){if(o?.method==='PUT')Object.assign(c,JSON.parse(o.body));return{config:structuredClone(c),nextRunAt:null};}
  if(path==='/api/auto-ut/reports'){if(o?.method==='POST'){fetches.push(JSON.parse(o.body));return run;}return[run];}
  if(path==='/api/auto-ut/tasks')return tasks;
  if(path==='/api/auto-ut/tickets'){if(o?.method!=='POST')return tickets;const body=JSON.parse(o.body);creates.push(body);count++;const result={...body,ticket:count===1&&(cancelFirst||closedFirst)?'DTS2609220015806':'DTS2609230012345',status:count===1&&(cancelFirst||closedFirst)?(closedFirst?'CLOSED':'CANCELLED'):failFlow?'REVIEW':'READY',nodeStatus:failFlow?'DTS001':'DTS009',message:count===1&&(cancelFirst||closedFirst)?(closedFirst?'旧单已关闭，请重新建单':'旧单已撤销，请重新建单'):failFlow?'单号已保留，流转待确认 '+('<long-error>'.repeat(1000)):'已到开发人员实施修改'};tickets=[result];return result;}
  if(path===`/api/auto-ut/reports/${run.id}/tasks`){const body=JSON.parse(o.body);starts.push(body);tasks.push({id:'new',repository:'Demo',reportVersion:'R27C10',baseBranch:'release/27',sourceReportId:run.id,status:'BASELINE_RUNNING',progress:25,nextStage:'BASELINE'});run.claimed.push('R27C10/Demo');run.taskIds.push('new');return run;}
  if(path==='/api/auto-ut/tickets/control'){tickets[0]={...tickets[0],status:closeOnCheck?'CLOSED':'READY',nodeStatus:closeOnCheck?'CLOSED_CODE':'DTS009',message:closeOnCheck?'问题单已关闭，请重新建单':'流转成功'};return tickets[0];}
 });
 return{dom,c,creates,starts,fetches,run};
}
test('版本卡片直接建单与跳转，空报告禁止建单，建单成功后从原报告自动启动',async()=>{
 const f=utFixture();try{const d=open(f.dom,'auto-ut');await pause();assert.equal(d.querySelector('#auto-ut-username'),null);assert.equal(d.querySelector('#dts-ticket-version'),null);assert.equal(d.querySelector('[data-ut-create="R27C00"]').disabled,true);assert.ok(d.body.textContent.includes('选择治理仓库'));
 d.querySelector('[data-ut-create="R27C10"]').click();await pause();await pause();assert.equal(f.creates.length,1);assert.equal(f.creates[0].version,'R27C10');assert.equal(f.creates[0].reportId,f.run.id);assert.deepEqual(f.starts[0].selected,['R27C10/Demo']);assert.equal(f.fetches.length,0);
 const link=d.querySelector('a[href*="DTSPortal/ticket/DTS2609230012345"]');assert.ok(link);assert.equal(link.target,'_blank');assert.equal(d.querySelector('[data-ut-fetch="R27C10"]').disabled,true);assert.equal(d.querySelector('[data-report-select]').disabled,true);
 }finally{await pause();f.dom.window.close();}
});
test('已有版本任务禁止刷新且批量获取只请求未锁定版本',async()=>{
 const f=utFixture({locked:true});try{const d=open(f.dom,'auto-ut');await pause();assert.equal(d.querySelector('[data-ut-fetch="R27C00"]').disabled,true);d.querySelector('[data-report-fetch]').click();await pause();assert.deepEqual(f.fetches[0].versions,['R27C10']);}finally{await pause();f.dom.window.close();}
});
test('撤销单退出当前版本，新请求重新建单且只展示当前单号',async()=>{
 const f=utFixture({cancelFirst:true});try{const d=open(f.dom,'auto-ut');await pause();d.querySelector('#ut-auto-start').click();d.querySelector('[data-ut-create="R27C10"]').click();await pause();assert.match(d.body.textContent,/已撤销/);assert.equal(d.querySelector('a[href$="DTS2609220015806"]'),null);d.querySelector('[data-ut-create="R27C10"]').click();await pause();assert.notEqual(f.creates[0].requestId,f.creates[1].requestId);assert.ok(d.querySelector('a[href$="DTS2609230012345"]'));assert.equal(d.querySelector('a[href$="DTS2609220015806"]'),null);assert.equal(f.starts.length,0);assert.equal(d.querySelector('[data-ut-start="R27C10"]').disabled,false);}finally{await pause();f.dom.window.close();}
});
test('关闭单退出当前版本，新请求重新建单且只展示当前单号',async()=>{
 const f=utFixture({closedFirst:true});try{const d=open(f.dom,'auto-ut');await pause();d.querySelector('#ut-auto-start').click();d.querySelector('[data-ut-create="R27C10"]').click();await pause();assert.match(d.body.textContent,/已关闭/);assert.equal(d.querySelector('a[href$="DTS2609220015806"]'),null);d.querySelector('[data-ut-create="R27C10"]').click();await pause();assert.notEqual(f.creates[0].requestId,f.creates[1].requestId);assert.ok(d.querySelector('a[href$="DTS2609230012345"]'));assert.equal(d.querySelector('a[href$="DTS2609220015806"]'),null);assert.equal(f.starts.length,0);assert.equal(d.querySelector('[data-ut-start="R27C10"]').disabled,false);}finally{await pause();f.dom.window.close();}
});
test('流转未确认保留单号且不启动，长错误折叠详情，确认后可自动启动',async()=>{
 const f=utFixture({failFlow:true});try{const d=open(f.dom,'auto-ut');await pause();d.querySelector('[data-ut-create="R27C10"]').click();await pause();assert.equal(f.starts.length,0);assert.equal(d.querySelector('[data-ut-start="R27C10"]').disabled,true);assert.ok(d.querySelector('.ut-error-summary'));assert.equal(d.querySelector('long-error'),null);
 d.querySelector('[data-qw-drawer="ut-errors"]').click();assert.match(d.querySelector('.ut-error-detail').textContent,/<long-error>/);d.querySelector('[data-qw-close]').click();d.querySelector('[data-ut-check="R27C10"]').click();await pause();await pause();assert.equal(f.starts.length,1);
 }finally{await pause();f.dom.window.close();}
});
for(const saveForService of [true,false])test('编译命令保存按服务可选，取消不提交：'+saveForService,async()=>{
 const command='mvn -B -ntp -U -s .ci/settings.xml test-compile -DskipTests -Djacoco.skip=true';
 const task={id:'compile-task',repository:'Demo',reportVersion:'R27C10',status:'WAITING_EXTERNAL',nextStage:'BASELINE',progress:25,workspaceRoot:'/tmp',message:'预编译失败',compileFailure:{command}};const calls=[];
 const dom=page((path,o)=>{if(path==='/api/auto-ut/tasks')return [task];if(path==='/api/auto-ut/tasks/compile-task/compile-retry'){calls.push(JSON.parse(o.body));return task;}});
 try{const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="tasks"]').click();d.querySelector('[data-governance-detail="compile-task"]').click();
 dom.window.prompt=()=>{throw Error('不能调用原生弹窗');};d.querySelector('[data-auto-ut-compile]').click();assert.equal(d.querySelector('#ut-compile-command').value,command);assert.equal(d.activeElement.id,'ut-compile-command');d.querySelector('[data-qw-close]').click();assert.equal(calls.length,0);
 d.querySelector('[data-auto-ut-compile]').click();const input=d.querySelector('#ut-compile-command');assert.equal(d.querySelector('#ut-compile-save-service').checked,true);d.querySelector('#ut-compile-save-service').checked=saveForService;input.value=command+' -pl model,website-service';input.dispatchEvent(new dom.window.Event('input'));assert.equal(d.querySelector('[data-qw-save]').textContent,'保存并重试');d.querySelector('[data-qw-save]').click();d.querySelector('[data-qw-save]').click();await pause();assert.deepEqual(calls,[{command:command+' -pl model,website-service',saveForService}]);assert.equal(d.querySelector('#ut-compile-command'),null);
 }finally{await pause();dom.window.close();}
});

test('Pi轮次仅附在进度文案后，并采用当前修复阶段的上限',async()=>{
 const dom=page();try{
  await dom.window.loadNavigationPage();
  const task={id:'round-ui',repository:'Demo',status:'REPAIRING',nextStage:'REPAIR',attempts:2,maxRepairAttempts:3,message:'正在修复。',history:[]};
  const render=t=>{dom.window.document.body.innerHTML=dom.window.autoUtTaskDetail(t);return dom.window.document};
  let d=render(task);assert.equal(d.querySelector('.ut-task-current strong .ut-pi-round').textContent,'第 2/3 轮');assert.equal(d.querySelectorAll('.ut-pi-round').length,1);
  d=render({...task,status:'RETRY_PENDING',attempts:3});assert.equal(d.querySelector('.ut-pi-round').textContent,'第 3/3 轮');
  d=render({...task,nextStage:'BASELINE',attempts:0});assert.equal(d.querySelector('.ut-pi-round'),null);
  d=render({...task,maxRepairAttempts:undefined});assert.equal(d.querySelector('.ut-pi-round'),null);
  d=render({...task,status:'MR_REPAIRING',mr:{iid:'1',rounds:1,config:{maxRepairRounds:5}}});assert.equal(d.querySelector('.ut-pi-round').textContent,'第 1/5 轮');
  d=render({...task,status:'MR_PENDING',nextStage:'TRACK',mr:{iid:'1',rounds:1,config:{maxRepairRounds:5}}});assert.equal(d.querySelector('.ut-pi-round'),null);
 }finally{await pause();dom.window.close()}
});

for(const status of ['RESOLVED','NO_CHANGE','MR_CLOSED','WAITING_EXTERNAL','MR_PENDING'])test(status+'旧任务在新报告中的关联和选择状态',async()=>{
 const completed=['RESOLVED','NO_CHANGE','MR_CLOSED'].includes(status);
 const old={id:'old-run-task',repository:'Demo',reportVersion:'R27C10',baseBranch:'release/27',sourceReportId:'old-report',status,nextStage:completed?'DONE':'TRACK',progress:completed?100:92};
 const run={id:'new-report',createdAt:new Date().toISOString(),status:'READY',config,trigger:'MANUAL',messages:[],claimed:[],taskIds:[],plan:[{version:'R27C10',repository:'Demo',baseBranch:'release/27',configured:true,failedTests:1}]};
 const dom=page(path=>path==='/api/auto-ut/tasks'?[old]:path==='/api/auto-ut/reports'?[run]:undefined);
 try{const d=open(dom,'auto-ut');await pause();const select=d.querySelector('[data-report-select="R27C10/Demo"]');
  assert.equal(select.disabled,!completed);assert.equal(d.querySelector('[data-ut-fetch="R27C10"]').disabled,!completed);
  assert.equal(!!d.querySelector('.studio-ut .qw-table [data-governance-detail="old-run-task"]'),!completed);
  if(completed)assert.match(select.closest('tr').textContent,/未开始/);
 }finally{await pause();dom.window.close();}
});

test('刷新已有单号确认关闭后解除绑定并允许新请求建单',async()=>{
 const f=utFixture({closeOnCheck:true});try{const d=open(f.dom,'auto-ut');await pause();d.querySelector('#ut-auto-start').click();
  d.querySelector('[data-ut-create="R27C10"]').click();await pause();
  d.querySelector('[data-ut-check="R27C10"]').click();await pause();
  assert.match(d.body.textContent,/已关闭/);assert.equal(f.c.versions.find(v=>v.version==='R27C10').ticket,'');
  assert.equal(d.querySelector('[data-ut-create="R27C10"]').disabled,false);
  d.querySelector('[data-ut-create="R27C10"]').click();await pause();
  assert.equal(f.creates.length,2);assert.notEqual(f.creates[0].requestId,f.creates[1].requestId);assert.equal(f.starts.length,0);
 }finally{await pause();f.dom.window.close();}
});

test('批量删除只提交勾选记录，切换工具清空选择并隔离质量检查',async()=>{
 const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222'];let quality=ids.map(id=>({id,status:'SUCCEEDED',createdAt:new Date().toISOString(),input:{versions:['R27C10']}}));const calls=[];
 const task={id:'33333333-3333-4333-8333-333333333333',repository:'Demo',reportVersion:'R27C10',status:'RESOLVED',updatedAt:new Date().toISOString()};
 const dom=page((path,o)=>{if(path==='/api/auto-ut/tasks')return [task];if(path==='/api/quality/jobs')return quality;if(path==='/api/automation/records/cleanup'){const {entries}=JSON.parse(o.body);calls.push(entries);quality=quality.filter(q=>!entries.some(e=>e.kind==='quality'&&e.id===q.id));return{deleted:entries,failed:[]}}});
 try{dom.window.studioConfirm=()=>true;const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="tasks"]').click();
  assert.equal(d.querySelector('[data-cleanup-records]').disabled,true);
  d.querySelector('[data-record-select="ut:'+task.id+'"]').click();assert.match(d.querySelector('[data-cleanup-records]').textContent,/1/);
  d.querySelector('[data-studio-record-kind="quality"]').click();assert.equal(d.querySelector('[data-cleanup-records]').disabled,true);
  d.querySelector('[data-record-select="quality:'+ids[0]+'"]').click();assert.equal(d.querySelector('[data-record-select-all]').indeterminate,true);
  d.querySelector('[data-cleanup-records]').click();await pause();assert.deepEqual(calls,[[{kind:'quality',id:ids[0]}]]);assert.equal(quality.length,1);assert.equal(d.querySelector('[data-cleanup-records]').disabled,true);
  d.querySelector('[data-studio-record-kind="ut"]').click();assert.ok(d.querySelector('[data-auto-ut-task="'+task.id+'"]'));
 }finally{await pause();dom.window.close();}
});

test('已有旧定时计划仍可见且可以暂停删除，不再提供新建或立即执行',async()=>{
 const old={id:'legacy-clean',name:'原清理计划',enabled:true,task:{kind:'auto-ut-cleanup',retentionDays:30},timing:{frequency:'daily',time:'02:00',weekday:1,timezone:'Asia/Shanghai'},revision:1,running:false};
 const dom=page(path=>path==='/api/automation/schedules'?[old]:undefined);
 try{const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="schedules"]').click();
 assert.match(d.body.textContent,/历史计划 · 定期清理/);assert.equal(d.querySelector('[data-schedule-toggle="legacy-clean"]').textContent,'暂停');assert.equal(d.querySelector('[data-schedule-toggle="legacy-clean"]').disabled,false);assert.equal(d.querySelector('[data-schedule-run="legacy-clean"]').disabled,true);assert.equal(d.querySelector('[data-schedule-edit="legacy-clean"]'),null);assert.ok(d.querySelector('[data-schedule-delete="legacy-clean"]'));
 }finally{await pause();dom.window.close();}
});

test('UT 页面可多选自定义团队并保存查询范围，展示真实语言和团队',async()=>{
 let saved;const scope={...config,domain:'Access',teams:['Access_智能驾舱组','Access_智能监控组','Access_自定义组']};
 const run={id:'multi',status:'READY',createdAt:'2026-09-29',config:scope,claimed:[],taskIds:[],messages:[],plan:[{version:'R27C10',repository:'Native',language:'Cpp',team:'Access_智能监控组',repairSupported:false,configured:true,baseBranch:'release/27',failedTests:1,lineCoverage:.5,lineGoal:.8,branchCoverage:1,branchGoal:0}]};
 const dom=page((path,o)=>{if(path==='/api/auto-ut/report-settings'&&o?.method==='PUT'){saved=JSON.parse(o.body);return{config:saved};}if(path==='/api/auto-ut/reports'&&o?.method==='POST')return run;});
 try{const d=open(dom,'auto-ut');await pause();const checkbox=d.querySelector('[data-qw-pick="utTeams"][value="Access_智能监控组"]');checkbox.checked=true;checkbox.dispatchEvent(new dom.window.Event('change'));
  d.querySelector('#qw-add-utTeams').value='Access_自定义组';d.querySelector('[data-qw-add="utTeams"]').click();
  const domain=d.querySelector('[data-ut-domain]');domain.value='Access';domain.dispatchEvent(new dom.window.Event('input'));d.querySelector('[data-report-fetch]').click();await pause();assert.deepEqual(saved.teams,scope.teams);assert.equal(saved.domain,'Access');
  assert.match(d.body.textContent,/Cpp · Access_智能监控组/);assert.match(d.body.textContent,/不适用/);assert.match(d.body.textContent,/当前语言暂不支持自动修复/);assert.equal(d.querySelector('[data-report-select]').disabled,true);assert.deepEqual([...d.querySelector('#qw-plan-language').options].map(o=>o.value),['','Cpp']);assert.deepEqual([...d.querySelector('#qw-plan-team').options].map(o=>o.value),['','Access_智能监控组']);
 }finally{await pause();dom.window.close();}
});

test('质量检查支持添加 R27C11 并传入查询及定时计划',async()=>{
 let query,schedule;const dom=page((path,o)=>{
  if(path==='/api/quality/jobs'&&o?.method==='POST'){query=JSON.parse(o.body);return{id:'c11',input:query,status:'SUCCEEDED',createdAt:'now',parts:[]};}
  if(path==='/api/automation/schedules'&&o?.method==='POST'){schedule=JSON.parse(o.body);return{id:'c11-schedule',...schedule};}
 });
 try{const d=open(dom,'quality');await pause();d.querySelector('#qw-add-versions').value='r27c11';d.querySelector('[data-qw-add="versions"]').click();assert.equal(d.querySelector('[data-qw-pick="versions"][value="R27C11"]').checked,true);
  d.querySelector('[data-q-fetch]').click();await pause();assert.ok(query.versions.includes('R27C11'));
  d.querySelector('[data-schedule-new="quality"]').click();d.querySelector('[data-qw-save]').click();await pause();assert.ok(schedule.task.query.versions.includes('R27C11'));
 }finally{await pause();dom.window.close();}
});

test('局域网 HTTP 缺少 randomUUID 时仍可建单，网络失败重试复用请求 ID',async()=>{
 const f=utFixture();const w=f.dom.window;
 try{
  Object.defineProperty(w.crypto,'randomUUID',{value:undefined,configurable:true});
  const d=open(f.dom,'auto-ut');await pause();d.querySelector('#ut-auto-start').click();
  const fetch=w.fetch;const attempts=[];let fail=true;
  w.fetch=async(path,options)=>{if(path==='/api/auto-ut/tickets'&&options?.method==='POST'){attempts.push(JSON.parse(options.body).requestId);if(fail){fail=false;throw new Error('模拟网络中断');}}return fetch(path,options);};
  await w.createAutoUtTicket('R27C10');
  assert.match(d.body.textContent,/模拟网络中断/);
  assert.equal(d.querySelector('[data-ut-create="R27C10"]').disabled,false);
  await w.createAutoUtTicket('R27C10');
  assert.equal(attempts.length,2);assert.equal(attempts[0],attempts[1]);
  assert.match(attempts[0],/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(f.creates.length,1);
 }finally{w.close();}
});

test('建单本地存储异常显示错误并恢复按钮，不发送建单请求',async()=>{
 const f=utFixture();const w=f.dom.window;
 try{
  const d=open(f.dom,'auto-ut');await pause();
  w.Storage.prototype.setItem=()=>{throw new Error('浏览器存储不可用');};
  await w.createAutoUtTicket('R27C10');
  assert.match(d.body.textContent,/浏览器存储不可用/);
  assert.equal(d.querySelector('[data-ut-create="R27C10"]').disabled,false);
  assert.equal(f.creates.length,0);
 }finally{w.close();}
});

test('剪贴板 API 缺失或拒绝时回退复制，失败不误报成功并清理临时节点',async()=>{
 const dom=page();const w=dom.window,d=w.document;
 try{
  const count=d.querySelectorAll('textarea').length;
  Object.defineProperty(w.navigator,'clipboard',{value:undefined,configurable:true});
  let copied='';d.execCommand=()=>{copied=d.querySelector('textarea:last-of-type')?.value;return true;};
  await w.copyToClipboard('ssh test@host');assert.equal(copied,'ssh test@host');
  Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async()=>{throw new Error('denied');}},configurable:true});
  await w.copyToClipboard('fallback');assert.equal(copied,'fallback');
  d.execCommand=()=>false;
  await assert.rejects(w.copyToClipboard('failed'),/复制失败/);
  await w.copySshCommand({user:'test',ip:'host',port:22});
  assert.match(d.querySelector('.toast').textContent,/复制失败/);
  assert.equal(d.querySelectorAll('textarea').length,count);
 }finally{w.close();}
});

test('同仓库多语言报告仅 Java 关联治理任务，Py 和 JS 不继承勾选或已提交状态',async()=>{
 const repository='OSSMaintainsToolWebsite',version='R27C10';
 const run={id:'mixed-language',status:'READY',createdAt:'2026-10-09',config,claimed:[],taskIds:[],messages:[],plan:['Py','Java','JS'].map(language=>({version,repository,language,team:'Access_智能驾舱组',repairSupported:language==='Java',configured:true,baseBranch:'release/27',failedTests:13,lineCoverage:.05,lineGoal:.14,branchCoverage:.03,branchGoal:.13}))};
 const task={id:'java-task',repository,reportVersion:version,sourceReportId:run.id,baseBranch:'release/27',status:'BASELINE_RUNNING',nextStage:'BASELINE',progress:25};
 let tasks=[];
 const dom=page(path=>path==='/api/auto-ut/reports'?[run]:path==='/api/auto-ut/tasks'?tasks:undefined);
 try{
  const d=open(dom,'auto-ut');await pause();
  const rows=()=>[...d.querySelectorAll('.qw-table tbody tr')];
  for(const row of rows().filter(r=>!/Java ·/.test(r.textContent))){assert.equal(row.querySelector('input').disabled,true);assert.equal(row.querySelector('input').checked,false);assert.match(row.textContent,/当前语言暂不支持自动修复/);}
  const java=rows().find(r=>/Java ·/.test(r.textContent));assert.equal(java.querySelector('input').disabled,false);
  java.querySelector('input').click();dom.window.render(false);
  for(const row of rows().filter(r=>!/Java ·/.test(r.textContent)))assert.equal(row.querySelector('input').checked,false);
  tasks=[task];run.claimed=[version+'/'+repository];run.taskIds=[task.id];
  await dom.window.loadAutoUtTasks();dom.window.applyReportRun(run);dom.window.render(false);
  for(const row of rows()){
   if(/Java ·/.test(row.textContent)){assert.match(row.textContent,/已提交治理，请查看进度/);assert.ok(row.querySelector('[data-governance-detail="java-task"]'));assert.ok(row.querySelector('[role="progressbar"]'));}
   else{assert.match(row.textContent,/当前语言暂不支持自动修复/);assert.doesNotMatch(row.textContent,/已提交治理|基线|25%/);assert.equal(row.querySelector('[data-governance-detail]'),null);assert.equal(row.querySelector('[role="progressbar"]'),null);assert.equal(row.querySelector('input').checked,false);}
  }
 }finally{dom.window.close();}
});

test('保留工具页，三个能力可直接切换且各自筛选与浏览器返回状态保留',async()=>{
 const dom=page();const w=dom.window,d=w.document;
 try{
  open(dom,'auto-ut');await pause();
  assert.deepEqual([...d.querySelectorAll('.capability-switch [data-automation-nav]')].map(n=>n.dataset.automationNav),['auto-ut','group-mr','quality','tools']);
  w.eval("workspaceUi.planSearch='FMEMate';workspaceUi.planLanguage='Java'");
  d.querySelector('.capability-switch [data-automation-nav="group-mr"]').click();await pause();
  assert.equal(w.location.hash,'#/automation/group-mr');
  assert.equal(d.querySelector('.capability-switch [aria-current="page"]').dataset.automationNav,'group-mr');
  w.eval("groupMrUi.query='1680';groupMrUi.phaseFilter='PI'");
  d.querySelector('.capability-switch [data-automation-nav="quality"]').click();await pause();
  w.eval("qualityUi.search='Service';qualityUi.kind='api'");
  d.querySelector('.capability-switch [data-automation-nav="auto-ut"]').click();await pause();
  assert.equal(w.eval('workspaceUi.planSearch'),'FMEMate');assert.equal(w.eval('workspaceUi.planLanguage'),'Java');
  w.history.back();await pause();await pause();
  assert.equal(w.location.hash,'#/automation/quality');assert.equal(w.eval('qualityUi.search'),'Service');assert.equal(w.eval('qualityUi.kind'),'api');
  d.querySelector('.capability-switch [data-automation-nav="group-mr"]').click();await pause();
  assert.equal(w.eval('groupMrUi.query'),'1680');assert.equal(w.eval('groupMrUi.phaseFilter'),'PI');
  d.querySelector('.capability-switch [data-automation-nav="tools"]').click();await pause();
  assert.equal(d.querySelector('.capability-switch'),null);assert.equal(d.querySelectorAll('[data-automation-capability]').length,3);
  d.querySelector('[data-automation-capability="quality"]').click();await pause();assert.equal(w.location.hash,'#/automation/quality');
  d.querySelector('aside [data-automation-nav="tasks"]').click();await pause();assert.equal(d.querySelector('.capability-switch'),null);
 }finally{w.close();}
});

test('同仓库 JS 独立勾选与显示进度，Java 旧任务不占用 JS，Py 仍不支持',async()=>{
 const repository='Mixed',version='R27C10',run={id:'mixed-js',status:'READY',createdAt:'2026-10-09',config,claimed:[],taskIds:[],messages:[],plan:['Java','JS','Py'].map(language=>({version,repository,language,team:'Access_智能驾舱组',repairSupported:language!=='Py',configured:true,baseBranch:'release/27',failedTests:13,lineCoverage:.05,lineGoal:.14,branchCoverage:.03,branchGoal:.13}))};
 let tasks=[];const dom=page(path=>path==='/api/auto-ut/reports'?[run]:path==='/api/auto-ut/tasks'?tasks:undefined);
 try{const d=open(dom,'auto-ut');await pause();const row=language=>[...d.querySelectorAll('.qw-table tbody tr')].find(r=>r.textContent.includes(language+' ·'));
  assert.equal(row('JS').querySelector('input').disabled,false);assert.equal(row('JS').querySelector('input').dataset.reportSelect,'R27C10/Mixed/JS');
  const javaChecked=row('Java').querySelector('input').checked;row('JS').querySelector('input').click();dom.window.render(false);assert.equal(row('Java').querySelector('input').checked,javaChecked);assert.equal(row('Py').querySelector('input').checked,false);
  tasks=[{id:'java-task',repository,reportVersion:version,sourceReportId:run.id,baseBranch:'release/27',status:'BASELINE_RUNNING',nextStage:'BASELINE',progress:25}];run.claimed=['R27C10/Mixed'];run.taskIds=['java-task'];await dom.window.loadAutoUtTasks();dom.window.applyReportRun(run);dom.window.render(false);
  assert.ok(row('Java').querySelector('[data-governance-detail="java-task"]'));assert.equal(row('JS').querySelector('[data-governance-detail]'),null);assert.equal(row('JS').querySelector('input').disabled,false);assert.doesNotMatch(row('JS').textContent,/已提交治理/);
  tasks.push({...tasks[0],id:'js-task',language:'JS',status:'REPAIRING',nextStage:'REPAIR',progress:45});run.claimed.push('R27C10/Mixed/JS');run.taskIds.push('js-task');await dom.window.loadAutoUtTasks();dom.window.applyReportRun(run);dom.window.render(false);
  assert.ok(row('JS').querySelector('[data-governance-detail="js-task"]'));assert.ok(row('Java').querySelector('[data-governance-detail="java-task"]'));assert.match(row('Py').textContent,/当前语言暂不支持/);assert.equal(row('Py').querySelector('[data-governance-detail]'),null);
 }finally{dom.window.close();}
});

test('删除未完成治理任务后刷新报告，同一页面立即解除已提交状态并可重新选择',async()=>{
 const id='deleted-ut',repository='SWMExtFrontendService',version='R27C10',task={id,repository,reportVersion:version,sourceReportId:'delete-report',baseBranch:'release/27',status:'WAITING_EXTERNAL',nextStage:'BASELINE',progress:25};
 const run={id:'delete-report',status:'READY',createdAt:'2026-10-09',config,claimed:[version+'/'+repository],taskIds:[id],messages:[],plan:[{version,repository,language:'Java',team:'Access_智能驾舱组',repairSupported:true,configured:true,baseBranch:'release/27',failedTests:13}]};
 let deleted=false,refreshed=false;const dom=page((path,o)=>{if(path==='/api/auto-ut/tasks')return deleted?[]:[task];if(path==='/api/auto-ut/reports'){if(deleted)refreshed=true;return[{...run,claimed:deleted?[]:run.claimed}];}if(path==='/api/auto-ut/tasks/'+id&&o?.method==='DELETE'){deleted=true;return{id};}});
 try{const d=open(dom,'auto-ut');await pause();assert.match(d.querySelector('.qw-table tbody tr').textContent,/已提交治理/);dom.window.studioConfirm=async()=>true;await dom.window.deleteAutoUtTask(id);
  const row=d.querySelector('.qw-table tbody tr');assert.equal(refreshed,true);assert.doesNotMatch(row.textContent,/已提交治理|暂无可用任务记录/);assert.match(row.textContent,/未开始/);assert.equal(row.querySelector('input').disabled,false);assert.equal(row.querySelector('[data-governance-detail]'),null);
 }finally{dom.window.close();}
});

test('克隆失败无报告时也能修改仓库地址，保存并重试只提交一次且使用填写地址',async()=>{
 const id='clone-failed',old='ssh://git@code.example.invalid:2222/demo/old/DemoWebsite.git',custom='ssh://git@code.example.invalid:2222/demo/new/DemoWebsite.git';let task={id,repository:'DemoWebsite',repositoryUrl:old,status:'WAITING_EXTERNAL',nextStage:'PREPARE',progress:10,message:'克隆仓库失败'};const writes=[];
 const dom=page((path,o)=>{if(path==='/api/auto-ut/tasks')return[task];if(o?.method){writes.push(path);if(path==='/api/auto-ut/repositories/DemoWebsite'){assert.equal(JSON.parse(o.body).url,custom);task={...task,repositoryUrl:custom,repositoryCustomized:true};return{url:custom};}if(path==='/api/auto-ut/tasks/'+id+'/continuation')return task;}});
 try{const d=open(dom,'auto-ut');await pause();d.querySelector('[data-automation-nav="tasks"]').click();d.querySelector('[data-governance-detail="'+id+'"]').click();d.querySelector('[data-repository-task]').click();const input=d.querySelector('[data-auto-ut-repository-url]');assert.equal(input.value,old);input.value=custom;input.dispatchEvent(new dom.window.Event('input',{bubbles:true}));d.querySelector('[data-repository-retry-id]').click();await pause();await pause();assert.deepEqual(writes,['/api/auto-ut/repositories/DemoWebsite','/api/auto-ut/tasks/'+id+'/continuation']);assert.equal(d.querySelector('[data-repository-retry-id]'),null);
 }finally{dom.window.close();}
});
