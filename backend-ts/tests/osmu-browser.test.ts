import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import timers from 'node:timers/promises';
import {zipSync} from 'fflate';
import {chromium,type BrowserContextOptions,type LaunchOptions} from 'playwright-core';
import {collect,history,matchTask,type Collector,type SelectionCounts} from '../src/modules/osmu/browser.js';
import {creationWindow,wallStamp} from '../src/modules/osmu/time.js';

const start='2026-04-26 07:08:09',end='2026-04-26 07:18:09';
const service='演示查询',pod='app-'+service+'-blue-01';
const headers=['Task ID','Created By','Object','Time Range','Created','File Name','Status'];
const current=['task1','test-user',pod,start+' - '+end,'2026-04-26 07:20:00','fixture.zip','Success'];
const recent=['task2','someone-else',pod,start+' - '+end,'2026-04-26 07:21:00','later.zip','Success'];
const old=['task0','test-user',pod,start+' - '+end,'2026-04-26 07:19:00','old.zip','Success'];
const created={from:Date.parse('2026-04-26T07:19:39'),to:Date.parse('2026-04-26T07:20:00')};
const target={start,end,username:'test-user',taskId:'',keyword:service,created,prior:new Set(history([[headers,old]])!.map(r=>r.key))};
test('无任务编号时相似服务按管理面和时间隔离，其他服务并行，前项失败后释放等待',async t=>{
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 let entered=false;
 const failed:string[]=[],waiting:string[]=[];
 t.mock.method(chromium,'launch',async()=>({
  newContext:async()=>({
   route:async()=>{},routeWebSocket:async()=>{},
   newPage:async()=>({close:async()=>{},context:()=>({newCDPSession:async()=>{
    if(!entered){entered=true;await gate;}
    throw Error('模拟采集失败');
   }})})
  }),close:async()=>{}
 }));
 function run(name:string,keyword:string,from=start,url='https://osmu.test'){
  return collect({url,start:from,end,services:[keyword],username:'fixture',password:'test',
   path:()=>'',unattended:true,signal:new AbortController().signal,
   update(_index,state,message){
    if(message.includes('相似服务'))waiting.push(name);
    if(state==='failed')failed.push(name);
   }
  });
 }
 const first=run('first','api-gateway');
 try{
  await t.waitFor(()=>assert.ok(entered));
  const same=run('same','API'),exact=run('exact','api-gateway');
  await t.waitFor(()=>assert.deepEqual([...waiting].sort(),['exact','same']));
  await Promise.all([run('other','app'),run('clock','api','2026-04-26 07:08:19'),run('env','api',start,'https://other.test')]);
  assert.deepEqual([...failed].sort(),['clock','env','other']);
  release();
  await Promise.all([first,same,exact]);
  assert.equal(failed.at(-3),'first');
  assert.deepEqual(failed.slice(-2).sort(),['exact','same']);
 }finally{release();await first;}
});

const group='swmfrontendservice';
const categories=['others','app','access','error'].map(kind=>group+'('+group+'-'+kind+'-log)');
const euiHead=['采集对象','命名空间','时间范围','采集状态','进度','创建时间','耗时','文件名称','大小','备注','操作'];
const euiRow=[categories[0]!,'mae',start+' 至 '+end,'采集成功','100%','2026-04-26 07:19:39','1s','fixture.zip','110 KB','--','下载删除'];
const scopeHead=['采集范围','命名空间','采集时间范围','创建时间','文件名','包大小','异常原因','操作'];
const scopeTarget={...target,keyword:group};
const compact=euiRow.filter((_,index)=>![3,4,6].includes(index));
test('中英文历史的产品列参与身份锁定，同服务同时段也不可跨产品或忽略大小写',()=>{
 for(const label of ['产品','产品名称','Product','Product Name']){
  const head=[label,...scopeHead];
  for(const cells of [compact,euiRow]){
   const rows=history([[head],[['MAE-1',...cells],['MAE-2',...cells]]])!;
   assert.notEqual(rows[0]!.key,rows[1]!.key);
   assert.equal(matchTask(rows,{...scopeTarget,product:'MAE-2'})?.product,'MAE-2');
   assert.equal(matchTask(rows,{...scopeTarget,product:'mae-1'}),undefined);
   assert.equal(matchTask(rows,scopeTarget),undefined);
  }
  const tasks=history([[[...headers,label],[...current,'MAE-1']]])!;
  assert.equal(matchTask(tasks,{...target,taskId:'task1',product:'MAE-1'})?.id,'task1');
  assert.equal(matchTask(tasks,{...target,taskId:'task1',product:'MAE-2'}),undefined);
  assert.equal(history([[[label,...headers,label],['MAE-2',...current,'MAE-1']]]),undefined);
 }
});
test('容器任务按初始两小时日历与写响应校时，冻结创建时间窗，不平移采集范围',()=>{
 const before=Date.parse('2026-12-24T07:54:25.420Z'),after=before+1000;
 const observed=before-18000,first=observed-12000;
 const sample=(end:number)=>({first,observed,start:end-7200000,end});
 const local=sample(observed+28800000-5850);
 const calibrated=creationWindow(local,before,after,[-2420]);
 assert.deepEqual(calibrated,{from:wallStamp('2026-12-24 15:54:23'),to:wallStamp('2026-12-24 15:54:29'),source:'history_clock_calendar'});
 // Conflicting write dates cannot let the last background request move the window.
 const utc=sample(observed);
 for(const offsets of [[],[-420],[-420,81000],[81000,-420]]){
  const result=creationWindow(utc,before,after,offsets);
  assert.equal(result.from,wallStamp('2026-12-24 07:54:25'));
 }
 const fast=sample(observed+82000);
 for(const initial of [fast,{...fast,start:fast.end}]){
  const window=creationWindow(initial,before,after,[]);
  assert.equal(window.source,'history_clock_drift');
  assert.equal(window.from,wallStamp('2026-12-24 07:55:47'));
  assert.equal(window.to-window.from,19000);
 }
 assert.equal(creationWindow(utc,before,after,[81580]).from,wallStamp('2026-12-24 07:55:47'));
 for(const sample of [{...utc,start:utc.end-60000},{...utc,first:observed-31000},{...utc,end:NaN}]){
  assert.equal(creationWindow(sample,before,after,[]).source,'history_clock_local');
 }
 assert.ok(Number.isNaN(wallStamp('2026-02-30 01:02:03')));
});
test('容器仅在成功回执和稳定完整旧列表同时存在时识别偏快的唯一新增行，下载前再次核对',()=>{
 const when=wallStamp('2026-04-26 07:20:00');
 const job={...target,unattended:true,confirmed:true,latest:when-60000,created:{from:when,to:when+5000}};
 const fast=[...current];fast[4]='2026-04-26 07:21:22';
 const rows=history([[headers,old,fast]])!;
 assert.equal(matchTask(rows,job)?.id,'task1');
 assert.equal(matchTask(rows,{...job,confirmed:false}),undefined);
 assert.equal(matchTask(rows,{...job,latest:when+82000}),undefined);
 assert.equal(matchTask(rows,{...job,prior:new Set(['missing'])}),undefined);
 assert.equal(matchTask(rows.slice(1),job),undefined);
 assert.equal(matchTask([...rows,rows[1]!],job),undefined);
 assert.equal(matchTask(history([[headers,old,fast,recent]])!,job),undefined);
 for(const changed of [{user:'other'},{range:start+' 至 '+start},{objects:'different'},
  {created:'2026-04-26 07:19:59'},{created:'2026-04-26 07:23:06'}]){
  assert.equal(matchTask([rows[0]!,{...rows[1]!,...changed}],job),undefined);
 }
 const fresh=history([[headers,current]])![0]!;
 assert.equal(matchTask([fresh,{...fresh,key:'other',objects:'other'}],job)?.id,fresh.id);
 assert.equal(matchTask([fresh],{...job,taskId:fresh.id,keyword:'other'}),undefined);
 const second=[...euiRow];second[1]='other';
 assert.notEqual(history([[scopeHead,euiRow]])![0]!.key,history([[scopeHead,second]])![0]!.key);
});
test('英文历史分表兼容缺少列名的表头，核对实际时段、创建时间、状态及文件',()=>{
 const head=['Collection Scope','Namespace','Collection Time Range','Status','Progress','Creation Time','Duration','File Name','Package Size','Exception Reason','Operation'];
 const cells=['fmemateservice(fmemateservice-log,fmemateservice-tomcat-log)','mae','2026-12-24 08:00:00 to 2026-12-24 09:00:00',
  'Successful','100%','2026-12-24 11:16:40','1s','log_20261224111640.080.zip','242 KB','--','DownloadDelete'];
 const when=Date.parse('2026-12-24T11:16:40');
 const job={...target,keyword:'fmemateservice',start:'2026-12-24 08:00:00',end:'2026-12-24 09:00:00',created:{from:when,to:when+5000}};
 for(const omitted of [[],[3,4,6],[4],[6]]){
  const labels=head.filter((_,i)=>!omitted.includes(i));
  const rows=history([[['Historical Tasks'],labels],[cells]])!;
  const row=matchTask(rows,job)!;
  assert.equal(row.status,'Successful');
  assert.equal(row.file,cells[7]);
  assert.equal(row.progress,100);
  assert.equal(matchTask(rows,{...job,end:'2026-12-24 09:00:01'}),undefined);
  assert.equal(matchTask(rows,{...job,prior:new Set([row.key])}),undefined);
  const short=cells.filter((_,i)=>![3,4,6].includes(i));
  assert.equal(matchTask(history([[labels],[short]])!,job)?.downloadable,true);
 }
 assert.equal(history([[cells]]),undefined);
});
test('仅历史表加载时暂缓核对，采集进度只接受合法百分数',()=>{
 const tables=[[['搜索结果']],[scopeHead],[euiRow]];
 assert.equal(history(tables,[false,true,false]),null);
 assert.equal(history(tables,[false,false,true]),null);
 assert.equal(matchTask(history(tables,[true,false,false])!,scopeTarget)?.file,'fixture.zip');
 for(const progress of ['100.1%','-1%','private-100%','100','5% 10%']){
  const cells=[...euiRow];cells[4]=progress;
  assert.equal(history([[scopeHead,cells]])![0]!.progress,undefined);
 }
 assert.equal(history([[[...headers,'Progress'],[...current,'30.5 %']]])![0]!.progress,30.5);
});
test('采集范围表头可含八个标签、三个无名表头或全部十一列，行按实际表格核对',()=>{
 for(const head of [scopeHead,
  ['采集范围','命名空间','采集时间范围','','','创建时间','','文件名','包大小','异常原因','操作'],
  ['采集范围','命名空间','采集时间范围','状态','进度','创建时间','采集耗时','文件名','包大小','异常原因','操作']]){
  for(const tables of [[[head,euiRow]],[[head],[euiRow]]]){
   const row=matchTask(history(tables)!,scopeTarget)!;
   assert.equal(row.status,'采集成功');assert.equal(row.file,'fixture.zip');
   assert.equal(row.created,euiRow[5]);assert.equal(row.range,euiRow[2]);
   const oldView=[...compact];
   oldView[2]=(start+' ~ '+end).replaceAll('-','/');
   const prior=new Set(history([[scopeHead,oldView]])!.map(r=>r.key));
   assert.equal(matchTask([row],{...scopeTarget,prior}),undefined);
  }
 }
 assert.deepEqual(history([[scopeHead],[['暂无数据']]]),[]);
 assert.equal(history([[scopeHead],[euiRow.slice(0,-1)]]),undefined);
 assert.equal(history([[scopeHead],[euiRow,euiRow.slice(0,-1)]]),undefined);
 assert.equal(history([[scopeHead.map(v=>v==='文件名'?'未知':v)],[euiRow]]),undefined);
 assert.equal(history([[euiRow]]),undefined);
});
test('八列历史仅允许无异常且提供下载操作的日志包，仍须核对唯一记录和指定时段',()=>{
 const rows=history([[scopeHead,compact]])!;
 assert.equal(matchTask(rows,scopeTarget)?.downloadable,true);
 assert.equal(matchTask(rows,{...scopeTarget,end:start}),undefined);
 assert.throws(()=>matchTask([...rows,...rows],scopeTarget),/无法核对/);
 for(const tail of [['失败','下载删除'],['--','删除']]){
  assert.equal(matchTask(history([[scopeHead,[...compact.slice(0,6),...tail]]])!,scopeTarget)?.downloadable,false);
 }
});
test('新历史任务按指定时段和任务身份定位，不依赖采集对象的显示格式',()=>{
 const rows=history([[euiHead],[euiRow]])!;
 for(const objects of [group,categories[0]!,categories.join('，'),group+'（其他日志）','【'+group+'】 运行日志']){
  assert.equal(matchTask([{...rows[0]!,objects}],scopeTarget)?.file,'fixture.zip');
 }
 assert.equal(matchTask(rows,target),undefined);
 assert.equal(matchTask(rows,{...scopeTarget,start:end}),undefined);
 for(const range of [start+' PM 至 '+end+' PM',start+' 至 '+end+' UTC',start+' 至 '+end.slice(0,-1)+'8']){
  assert.equal(matchTask([{...rows[0]!,range}],scopeTarget),undefined);
 }
 const english=(start+' to '+end).replaceAll('-','/');
 assert.equal(matchTask([{...rows[0]!,range:english}],scopeTarget)?.file,'fixture.zip');
 assert.equal(matchTask(rows,{...scopeTarget,prior:new Set([rows[0]!.key])}),undefined);
 assert.equal(matchTask([{...rows[0]!,objects:group+'2'}],scopeTarget),undefined);
 assert.throws(()=>matchTask([...rows,{...rows[0]!,key:'other',objects:'other'}],scopeTarget),/无法核对/);
});
test('历史表头和数据分表、同服务并发与相同时间的旧记录不能误匹配',()=>{
 const rows=history([[headers],[recent,old,current]])!;
 assert.equal(matchTask(rows,target)?.id,'task1');
 assert.equal(matchTask(rows,{...target,keyword:'other'}),undefined);
 assert.equal(matchTask(rows,{...target,start:end}),undefined);
 assert.equal(matchTask(rows,{...target,taskId:'task2'}),undefined);
 const another=['task3',...current.slice(1)];
 const ambiguous=history([[headers,current,another]])!;
 assert.throws(()=>matchTask(ambiguous,target),/无法核对/);
 assert.equal(matchTask(ambiguous,{...target,taskId:'task3'})?.id,'task3');
});
test('没有预先展示的历史时，只按回执编号或本次提交的创建时间判断新旧，采集时段仍精确匹配',()=>{
 const when=Date.parse('2026-04-26T07:20:00');
 const fresh={...target,prior:new Set<string>(),created:{from:when,to:when+5000}};
 const rows=history([[headers,old,current]])!;
 assert.equal(matchTask(rows,fresh)?.id,'task1');
 assert.equal(matchTask(rows,{...fresh,taskId:'task0'})?.id,'task0');
 assert.equal(matchTask(rows,{...fresh,taskId:'task0',end:start}),undefined);
 assert.equal(matchTask(rows,{...fresh,taskId:'missing'}),undefined);
 for(const created of ['2026-04-26 07:19:59','2026-04-26 07:20:06','--','2026-04-26 07:20:00 PM']){
  assert.equal(matchTask([{...rows[1]!,created}],fresh),undefined);
 }
 // The inline table may have loaded another row before submission and
 // reveal this old task only afterwards.
 assert.equal(matchTask([rows[0]!],{...fresh,prior:new Set(['unrelated'])}),undefined);
 assert.throws(()=>matchTask([rows[1]!,rows[1]!],fresh),/无法核对/);
});
test('多行标题、分离表头与旧版表格不混入相邻表和无身份的历史行',()=>{
 const head=['Task ID','Created By','Collection Objects','Collection Time Range','Created At','Log File Name','Collection Status'];
 assert.equal(matchTask(history([[['Historical Tasks'],head],[old,current]])!,target)?.id,'task1');
 assert.deepEqual(history([[headers],[['different','table'],current]]),[]);
 assert.equal(history([[['1','ns',pod,start+' - '+end,'2026-04-26 07:10:00','100%','archive.zip','1 KB','成功','下载','']]]),undefined);
 assert.equal(matchTask(history([[headers,['task1','',...current.slice(2)]]])!,target),undefined);
});
test('成功、失败和无日志按已绑定的行判断，不采用全表最新一行',()=>{
 const head=['任务编号','创建人','采集对象','时间范围','创建时间','文件名','状态'];
 const row=(status:string)=>history([[head,recent,[...current.slice(0,-1),status]]])!;
 assert.equal(matchTask(row('已完成'),target)?.file,'fixture.zip');
 for(const status of ['无日志','No matching logs'])assert.throws(()=>matchTask(row(status),target),{skip:true});
 for(const status of ['失败','Failed','Unsuccessful','Exception'])assert.throws(()=>matchTask(row(status),target),{skip:false});
 assert.equal(history([[['状态','文件名'],['成功','wrong.zip']]]),undefined);
});

const confirmButton='#testid-create-task-2nd-confirm-dialog-ok-btn:visible';
const prompts={
 'time-prompt':'部分日志可能不在采集时间范围内，是否继续？',
 'changed-time':'Some logs are outside this time range.',
 'change-window':'部分日志不在采集时间范围内，是否调整时间范围？',
 'authorization':'部分日志不在时间范围内，请确认已获取客户书面授权。',
 'interactive':'Some logs are outside this time range.',
 'empty-prompt':'该时间范围内没有日志'
};
type Mode=keyof typeof prompts|'ok'|'concurrent'|'cancelled'|'no-logs'|'empty'|'time'|'selection'|'failure'|'login'|'certificate'|'foreign'|'authorization-timeout'|'wrong-file'|'portal'|'expired'|'limited'|'ambiguous'|'service-mode'|'readonly'|'default-range'|'picker-error'|
 'two-services'|'session-expired'|'removed-transfer'|'two-radios'|'blocked'|'search-timeout'|'history-changed'|'window-closed'|'disk-full'|'download-error'|'unknown'|
 'history-page'|'history-partial'|'history-auto'|'history-late'|'history-empty'|'history-future'|'history-unknown'|'history-unstable'|'history-inline'|'history-compact'|'history-old'|'history-busy'|
 'history-refresh'|'history-stale'|'history-slow'|'history-progress'|'history-loading'|
 'download-refresh'|'download-replaced'|'download-busy'|
 'list-increase'|'list-zero-start'|'list-delayed'|'list-retry'|'list-stale'|'list-counter'|'list-no-initial'|'list-empty-retry'|
 'list-partial'|'list-extra'|'list-changed'|'list-missing-picked'|'list-busy'|'list-loading'|'list-zero'|'list-hidden'|'other-task';
function fixture(t:TestContext,mode:Mode,expectedArgs:string[]=[]){
 const root=mkdtempSync(join(tmpdir(),'osmu-browser-')),temp=join(root,'download.tmp'),file=join(root,'0.zip');
 writeFileSync(temp,'synthetic-data');
 const pin=process.env.OPS_OSMU_TLS_SPKI_SHA256;
 delete process.env.OPS_OSMU_TLS_SPKI_SHA256;
 t.after(()=>{
  if(pin===undefined)delete process.env.OPS_OSMU_TLS_SPKI_SHA256;else process.env.OPS_OSMU_TLS_SPKI_SHA256=pin;
  rmSync(root,{recursive:true,force:true});
 });
 const updates:{index:number;state:string;message:string}[]=[],clicks:string[]=[],loginSteps:string[]=[];
 const visits:string[]=[];
 const diagnostics:{index:number;stage:string;code:string;counts?:SelectionCounts}[]=[];
 const edits:string[]=[];
 const scope=mode.startsWith('history-')&&mode!=='history-changed';
 const grouped=mode==='service-mode'||mode==='default-range'||scope||mode.startsWith('list-');
 let samples=0,searches=0,downloadReads=0;
 const portal=mode==='portal'||mode==='expired';
 const batch=mode==='two-services'||mode==='session-expired';
 const controller=new AbortController();
 let pages=0,contexts=0,selected=false,started=false,filled=0,closed=false,checks=0,confirmed=false,inHistory=false;
 const lostSession=()=>mode==='session-expired'&&pages>1;
 const message=Object.entries(prompts).find(([key])=>key===mode)?.[1];
 const input:Parameters<Collector>[0]={
  url:'https://management.invalid',username:target.username,password:'private-password',
  services:batch||['login','certificate','foreign','expired','limited'].includes(mode)?[service,'another']:[grouped?group:service],
  start,end,path:index=>join(root,index+'.zip'),signal:controller.signal,
  diagnose:(index,stage,code,counts)=>diagnostics.push({index,stage,code,...(counts?{counts}:{})}),
  update:(index,state,message)=>updates.push({index,state,message})
 };
 const api=(selector:string)=>{
  const control={
   nth:()=>({waitFor:async()=>{},isEditable:async()=>mode!=='readonly',isEnabled:async()=>true,evaluate:async()=>false,
    click:async()=>{if(mode==='picker-error')throw Error('private-picker-click');},
    selectText:async()=>{},pressSequentially:async(value:string)=>edits.push(value),fill:async(value:string)=>{
    if(mode==='picker-error')throw Error('private-picker');
    edits.push(value);
   },press:async(key:string)=>edits.push(key)}),
   first:()=>control,or:()=>selector==='#run-log-tab:visible'?api('login-marker'):control,
   isEnabled:async()=>mode!=='empty',filter:()=>control,locator:api,
   getByRole:()=>api(started&&input.unattended&&!selector.includes('drawer')?'receipt-ok':'modal'),
   count:async()=>selector.startsWith('.eui_selectCom:')||selector==='.eui-datepicker-icon-calendar:visible'||selector==='.eui-date-picker-panel:visible'||selector.includes('exception-notice')?0:
    selector==='history'&&mode==='history-refresh'||selector==='refresh'&&mode==='history-stale'?0:
    mode==='removed-transfer'&&selected&&selector.includes('all2R')?0:
    selector==='input.eui-datepicker-input:visible'?inHistory?0:2:selector==='modal'||selector.includes('role=checkbox')&&mode!=='interactive'?0:1,
   innerText:async()=>'',isVisible:async()=>{
    if(selector==='#show-type_radio_1:visible')return !grouped;
    if(selector===confirmButton)return !!message&&started&&!confirmed;
    if(selector==='#run-log-tab:visible'&&lostSession())return false;
    if(selector==='#run-log-tab:visible')return portal?mode==='portal'&&visits.length===3:mode!=='login'&&clicks.includes('div.loginformbutton:visible');
    if(selector.startsWith('#username:visible'))return mode==='login';
    return true;
   },
   waitFor:async()=>{
    if((mode==='login'||mode==='expired'||lostSession())&&selector==='#run-log-tab:visible')throw Error('private-login-diagnostic');
    if(selector===confirmButton&&!confirmed)throw Error('unanswered');
   },
   fill:async()=>{
    if(mode==='search-timeout'&&selector.startsWith('input.eui_searchInput'))
     throw Object.assign(Error('private-form '+input.password),{name:'TimeoutError'});
    filled++;if(selector==='#username:visible'||selector==='#value:visible')loginSteps.push(selector);
   },press:async(key:string)=>{assert.equal(key,'Enter');searches++;},
   click:async()=>{
    if(selector==='history'){
     if(!started||inHistory)throw Error('unexpected history navigation');
     inHistory=true;
    }
    if(inHistory&&selector==='#run-log-tab:visible')throw Object.assign(Error('stale tab'),{name:'TimeoutError'});
    if(selector==='#log-type_radio_1:visible'&&mode==='two-radios')throw Error('strict mode violation: private-dom '+input.url);
    if(selector==='start'&&mode==='blocked')throw Object.assign(Error('private-dialog intercepts pointer events'),{name:'TimeoutError'});
    if(selector==='start'&&mode==='unknown')throw Error('private-error '+input.password);
    if(selector==='div.loginformbutton'||selector==='div.loginformbutton:visible'&&mode==='ambiguous')
     throw Error('strict mode violation');
    if(selector==='div.loginformbutton:visible')loginSteps.push(selector);
    clicks.push(selector);
    if(selector===confirmButton)confirmed=true;
    if(selector.includes('all2R'))selected=true;
    if(selector==='start'){
     started=true;
     if(mode==='cancelled')controller.abort();
     const date=new Date(grouped?'2026-04-26T07:19:39':'2026-04-26T07:20:00').toUTCString();
     events.emit('response',{url:()=>input.url,ok:()=>true,request:()=>({method:()=>'POST'}),headers:()=>({date})});
     // A cached GET must not replace the time of the submission.
     events.emit('response',{url:()=>input.url,ok:()=>true,request:()=>({method:()=>'GET'}),
      headers:()=>({date:new Date('2026-04-26T07:19:00').toUTCString()})});
    }
   },
   allTextContents:async()=>message&&started&&!confirmed?[message]:[],
   evaluate:async()=>{
    if(mode==='removed-transfer'&&selected&&selector.includes('all2R'))throw Error('private-removed');
    samples++;
    const before=mode==='list-increase'?2:mode==='list-zero-start'?0:377;
    if(!searches){
     if(mode==='list-no-initial')return {total:NaN,picked:0};
     if(mode==='list-loading'&&samples<4)return {total:0,picked:0,busy:true};
     return {total:before,picked:0};
    }
    if(mode==='list-counter')return {total:4,picked:NaN};
    if(mode==='list-busy'||mode==='list-delayed'&&samples<7)return {total:before,picked:0,busy:true};
    if(mode==='list-stale'||(mode==='list-retry'||mode==='list-empty-retry')&&searches===1)return {total:before,picked:0};
    if(mode==='empty'||mode==='list-zero'||mode==='list-empty-retry')return {total:0,picked:0};
    const n=grouped?4:1;
    const picked=!selected||mode==='selection'?0:mode==='list-partial'||mode==='list-changed'&&edits.length?3:
     mode==='list-extra'?5:mode==='list-missing-picked'?NaN:n;
    // OSMU can report counts without rendering any object rows.
    return {total:selected&&mode==='list-hidden'?0:n,picked};
   },
   evaluateAll:async()=>{
    if(selector==='table:visible'){
     if(mode==='history-changed'&&started)throw Error('Execution context was destroyed, private-url');
     if(scope){
      if(mode==='history-empty'&&!started)return {rows:[[scopeHead]]};
      if(mode==='history-partial'&&!started)return {rows:[[scopeHead],[['unrelated',...euiRow.slice(1)]]]};
      if(mode==='history-refresh'&&clicks.includes('refresh'))inHistory=true;
      if(!inHistory&&mode!=='history-inline'&&mode!=='history-stale'&&!(started&&mode==='history-auto'&&++checks>2))return {rows:[]};
      if(mode==='history-unknown')return {rows:[[['未知列'],euiRow]]};
      if(mode==='history-busy'||mode==='history-loading'&&++checks<5)return {rows:[[scopeHead],[euiRow]],busy:[false,true]};
      const previous=[...euiRow];
      previous[5]=mode==='history-unstable'?String(++checks):mode==='history-future'?'2026-04-26 07:20:39':'2026-04-26 07:19:00';
      previous[7]='old.zip';
      if(mode==='history-stale'&&!inHistory)return {rows:[[scopeHead],[previous]]};
      if(mode==='history-slow'&&++checks<15||mode==='history-progress'){
       const running=[...euiRow];
       running[3]='采集中';running[4]='50%';running[7]='--';
       return {rows:[[scopeHead],[previous,running]]};
      }
      const ready=started&&!['history-old','history-unstable','history-empty','history-future','history-partial'].includes(mode)&&
       (mode!=='history-late'||++checks>3);
      return {rows:[[scopeHead],ready?[previous,mode==='history-compact'?compact:euiRow]:[previous]]};
     }
     if(grouped){
      const task=[...euiRow];
      if(mode==='default-range')task[2]='2026-12-23 05:19:28 至 2026-12-23 07:19:28';
      return {rows:[[euiHead],started?[task]:[]]};
     }
     const status=mode==='failure'?'Failed':mode==='no-logs'?'No logs':'Success';
     const rows=[headers,old,recent];
     if(started){
      const task=[...current.slice(0,-1),status];
      if(batch)task[2]='app-'+input.services[pages-1]+'-blue-01';
      if(['download-refresh','download-replaced','download-busy'].includes(mode)&&diagnostics.at(-1)?.stage==='定位下载链接'){
       if(++downloadReads<=2||mode==='download-busy')return {rows:[rows],busy:[true]};
       if(mode==='download-replaced')task[5]='other.zip';
      }
      if(mode==='other-task')task[2]='unrelated';
      rows.push(task);checks++;
      if(mode==='concurrent'&&checks>1)rows.push(['task3',...current.slice(1)]);
     }
     return {rows:[rows]};
    }
    if(!edits.length&&!updates.some(item=>item.state==='authorization'))return ['2026-04-26 06:00:00','2026-04-26 08:00:00'];
    const manual=(mode==='readonly'||mode==='picker-error')&&!updates.some(item=>item.state==='authorization');
    return [manual||mode==='time'||mode==='changed-time'&&started?end:start,end];
   }
  };
  return control;
 };
 const cdp={on:()=>{},send:async()=>{}},events=new EventEmitter(),frame={};
 const page={
  context:()=>context,locator:api,getByRole:(_role:string,{name}:{name:RegExp})=>api(name instanceof RegExp&&name.test('Start Collection')?'start':
   name instanceof RegExp&&name.test('历史任务列表')?'history':name instanceof RegExp&&name.test('Refresh')?'refresh':'other'),
  goto:async(url:string)=>{
   visits.push(url);
   inHistory=false;
   if(mode==='certificate')throw Error('net::ERR_CERT_AUTHORITY_INVALID: private-info');
   if(mode==='portal'&&visits.length===1){
    events.emit('response',{request:()=>({isNavigationRequest:()=>true}),frame:()=>frame,url:()=>url,status:()=>404});
    throw Error('page.goto: net::ERR_HTTP_RESPONSE_CODE_FAILURE at private-url');
   }
   return {status:()=>mode==='limited'?429:portal&&visits.length===1?404:200};
  },
  waitForTimeout:async(ms:number)=>{loginSteps.push('wait:'+ms);},
  waitForURL:async(matches:(url:URL)=>boolean)=>{
   assert.equal(matches(new URL('chrome-error://chromewebdata/')),true);
   assert.equal(matches(new URL(input.url)),false);
  },
  url:()=>mode==='foreign'?'https://foreign.invalid':input.url,
  setDefaultTimeout:()=>{},on:events.on.bind(events),off:events.off.bind(events),mainFrame:()=>frame,
  bringToFront:async()=>{},close:async()=>{},isClosed:()=>false,
  waitForEvent:async()=>{
   if(mode==='window-closed')throw Error('Target page, context or browser has been closed private-info');
   if(mode==='authorization-timeout')throw Object.assign(Error('private-timeout'),{name:'TimeoutError'});
   return {page:()=>page,suggestedFilename:()=>mode==='wrong-file'?'unrelated.zip':'fixture.zip',url:()=>input.url+'/files',
    cancel:async()=>{},path:async()=>{
     if(mode==='disk-full')throw Object.assign(Error('private-local-path'),{code:'ENOSPC'});
     if(mode==='download-error')throw Error('download.path: private-diagnostic');
     return temp;
    },delete:async()=>{}};
  }
 };
 const context={newPage:async()=>{
  pages++;
  if(batch){searches=0;edits.length=0;selected=started=confirmed=inHistory=false;}
  return page;
 },newCDPSession:async()=>cdp,route:async()=>{},routeWebSocket:async()=>{}};
 const launch=t.mock.method(chromium,'launch',async(options:LaunchOptions)=>{
  assert.equal(options.chromiumSandbox,true);assert.equal(options.headless,!!input.unattended);assert.equal(options.channel,input.unattended?'chrome':'msedge');
  assert.deepEqual(options.args,expectedArgs);
  return {newContext:async(options:BrowserContextOptions)=>{
   contexts++;
   assert.equal(options.acceptDownloads,true);
   assert.deepEqual(options.viewport,input.unattended?{width:1280,height:720}:null);
   assert.equal(options.ignoreHTTPSErrors,expectedArgs.length===0);
   assert.equal(options.serviceWorkers,'block');
   return context;
  },close:async()=>{closed=true;}};
 });
 t.mock.method(timers,'setTimeout',async()=>{});
 async function run(){
  if(input.unattended)writeFileSync(temp,zipSync({'synthetic.log':Buffer.from('synthetic-data')}));
  await collect(input);
  assert.equal(launch.mock.callCount(),1);assert.equal(contexts,1);assert.ok(closed);
  assert.doesNotMatch(JSON.stringify({updates,diagnostics}),/test-user|private-|management\.invalid|fixture\.zip/);
  return {pages,filled,started,searches,clicks,updates,file,loginSteps,visits,edits,diagnostics,states:updates.map(u=>u.state)};
 }
 return {run,input,launch,controller};
}
for(const [mode,stage,code] of [
 ['two-radios','选择服务日志','multiple_matches'],['blocked','提交采集任务','blocked'],
 ['search-timeout','搜索采集对象','timeout'],['history-changed','等待采集完成','navigating'],
 ['window-closed','等待下载授权','closed'],['disk-full','保存日志包','disk_full'],
 ['download-error','保存日志包','download_failed'],['unknown','提交采集任务','unexpected']
] as const)test('采集异常只保留出错阶段和固定原因，不透出原始页面或路径 · '+mode,async t=>{
 const result=await fixture(t,mode).run();
 assert.equal(result.states.at(-1),'failed');
 assert.ok(result.updates.at(-1)?.message.includes(stage));
 assert.deepEqual(result.diagnostics.at(-1),{index:0,stage,code});
 assert.ok(!existsSync(result.file));
 assert.ok(result.clicks.filter(s=>s==='start').length<=1);
});
for(const mode of ['list-increase','list-zero-start','list-delayed','list-retry','list-loading','list-hidden','ok'] as const)
test('仅按搜索前后总数判断，服务和 Pod 都只全选、提交一次 · '+mode,async t=>{
 const result=await fixture(t,mode).run();
 assert.equal(result.states.at(-1),'downloaded');
 assert.equal(result.searches,mode==='list-retry'?2:1);
 assert.equal(result.clicks.filter(s=>s.includes('all2R')).length,1);
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
 const before=mode==='list-increase'?2:mode==='list-zero-start'?0:377;
 const total=mode==='ok'?1:4;
 const chosen={before,total:mode==='list-hidden'?0:total,picked:total};
 assert.deepEqual(result.diagnostics.filter(d=>d.counts&&d.code==='success').map(d=>d.counts),[
  {before,total,picked:0},chosen,chosen
 ]);
});
for(const [mode,stage,code,attempts] of [
 ['list-stale','搜索采集对象','search_unfiltered',2],['list-no-initial','搜索采集对象','counts_missing',0],
 ['list-zero','搜索采集对象','skipped',1],['list-empty-retry','搜索采集对象','skipped',2],
 ['list-busy','搜索采集对象','list_loading',1],['list-counter','搜索采集对象','counts_missing',1],
 ['list-partial','选择采集对象','count_mismatch',1],['list-extra','选择采集对象','count_mismatch',1],
 ['list-missing-picked','选择采集对象','counts_missing',1],['list-changed','核对采集参数','count_mismatch',1]
] as const)test('总数未变、空结果或统计不符时不提交，不重放全选 · '+mode,async t=>{
 const result=await fixture(t,mode).run();
 assert.equal(result.diagnostics.at(-1)?.stage,stage);
 assert.equal(result.diagnostics.at(-1)?.code,code);
 assert.equal(result.searches,attempts);
 assert.equal(result.diagnostics.filter(d=>d.code==='search_retry').length,attempts===2?1:0);
 assert.equal(result.clicks.filter(s=>s.includes('all2R')).length,stage==='搜索采集对象'?0:1);
 assert.ok(!result.started&&!existsSync(result.file));
});
test('全选后穿梭按钮被移除，仍从搜索框所在列表核实已选数量',async t=>{
 const result=await fixture(t,'removed-transfer').run();
 assert.equal(result.states.at(-1),'downloaded');
 assert.equal(result.clicks.filter(s=>s.includes('all2R')).length,1);
 assert.ok(result.diagnostics.some(event=>event.code==='pod_mode'));
 assert.deepEqual(result.diagnostics.at(-1),{index:0,stage:'保存日志包',code:'success'});
});
for(const mode of ['history-page','history-compact','history-inline','history-auto','history-late','history-stale','history-loading','history-refresh'] as const)
test('不预先打开历史，只在提交后按需打开一次，忽略先出现的旧包 · '+mode,async t=>{
 const {input,run}=fixture(t,mode);
 const result=await run();
 assert.deepEqual(result.visits,[input.url+'/adminhomeui/index.html#/data-collection']);
 const opened=mode!=='history-inline'&&mode!=='history-auto'&&mode!=='history-refresh';
 assert.equal(result.clicks.filter(s=>s==='history').length,opened?1:0);
 if(opened)assert.ok(result.clicks.indexOf('history')>result.clicks.indexOf('start'));
 if(mode==='history-refresh'){
  assert.ok(result.clicks.indexOf('refresh')>result.clicks.indexOf('start'));
  assert.ok(result.diagnostics.some(e=>e.code==='history_refresh'));
 }
 assert.equal(result.clicks.filter(s=>s==='div.loginformbutton:visible').length,1);
 assert.equal(result.clicks.filter(s=>s==='#run-log-tab:visible').length,1);
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
 assert.equal(result.clicks.filter(s=>s==='a:visible,button:visible').length,1);
 assert.equal(result.diagnostics.filter(e=>e.code==='history_opened').length,opened?1:0);
 assert.equal(result.states.at(-1),'downloaded');
});
for(const mode of ['history-slow','history-progress'] as const)test('已匹配的任务报告进度和等待时长，仍可采集五分钟 · '+mode,async t=>{
 const result=await fixture(t,mode).run();
 assert.ok(result.updates.some(u=>/采集进度 50%，已等待 \d+ 秒/.test(u.message)));
 const progress=result.diagnostics.filter(e=>e.code==='history_progress');
 assert.ok(progress.length>12);
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
 if(mode==='history-slow'){
  assert.equal(result.states.at(-1),'downloaded');
  assert.ok(result.updates.some(u=>u.message.includes('采集进度 100%')));
 }else{
  assert.equal(progress.length,60);
  assert.equal(result.diagnostics.at(-1)?.code,'timeout');
  assert.ok(!result.clicks.includes('a:visible,button:visible')&&!existsSync(result.file));
 }
});
for(const mode of ['history-unknown','history-unstable','history-old','history-empty','history-busy','history-future','history-partial'] as const)
test('独立历史缺失、数据不明或仅有旧包时，不重复打开历史、提交或下载 · '+mode,async t=>{
 const result=await fixture(t,mode).run();
 assert.equal(result.states.at(-1),'failed');
 assert.equal(result.diagnostics.at(-1)?.code,mode==='history-unknown'?'history_missing':'timeout');
 assert.ok(result.diagnostics.filter(e=>e.code==='history_unmatched'||e.code==='history_poll').length<=12);
 if(mode==='history-old')assert.match(result.updates.at(-1)!.message,/创建时间.*时区/);
 if(mode==='history-busy')assert.match(result.updates.at(-1)!.message,/仍在加载/);
 for(const selector of ['div.loginformbutton:visible','#run-log-tab:visible','start','history']){
  assert.equal(result.clicks.filter(s=>s===selector).length,1);
 }
 assert.ok(result.clicks.indexOf('history')>result.clicks.indexOf('start'));
 assert.ok(!result.clicks.includes('a:visible,button:visible')&&!existsSync(result.file));
});
test('无 Pod 切换时从四项服务日志找到本次汇总任务，并使用焦点切换提交两个时间',async t=>{
 const result=await fixture(t,'service-mode').run();
 assert.equal(result.states.at(-1),'downloaded');
 assert.deepEqual(result.edits,[start,'Tab',end,'Tab']);
 assert.ok(!result.clicks.includes('#show-type_radio_1:visible'));
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
});
for(const mode of ['readonly','picker-error'] as const)test('时间控件等待人工校准，核验通过后只提交一次 · '+mode,async t=>{
 const result=await fixture(t,mode).run();
 assert.deepEqual(result.edits,[]);
 assert.match(result.updates.find(item=>item.state==='authorization')!.message,/校准/);
 assert.ok(result.diagnostics.some(e=>e.code===(mode==='readonly'?'not_editable':'time_keyboard')));
 assert.ok(result.diagnostics.some(e=>e.stage==='设置采集时间'&&e.code==='success'));
 assert.equal(result.states.at(-1),'downloaded');
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
});
test('同一时段只有其他任务时不下载，不误报为时间校验失败',async t=>{
 const result=await fixture(t,'other-task').run();
 assert.equal(result.diagnostics.at(-1)?.code,'task_mismatch');
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
 assert.ok(!result.states.includes('authorization')&&!existsSync(result.file));
});
test('输入框回读正确但管理面任务使用默认时段时，拒绝下载或重复创建',async t=>{
 const result=await fixture(t,'default-range').run();
 assert.equal(result.states.at(-1),'failed');
 assert.match(result.updates.at(-1)!.message,/时间与指定范围不一致/);
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
 assert.ok(!result.states.includes('authorization')&&!existsSync(result.file));
});
test('自签名管理面有隐藏的同名登录按钮时，只点击一次可见按钮，仍由用户授权下载',async t=>{
 const {run}=fixture(t,'ok');
 const result=await run();
 assert.equal(result.states.at(-1),'downloaded');
 assert.equal(result.visits.length,1);
 assert.deepEqual(result.loginSteps,['#username:visible','#value:visible','wait:500','div.loginformbutton:visible']);
 assert.ok(result.states.includes('authorization'));
 assert.equal(readFileSync(result.file,'utf8'),'synthetic-data');
 assert.deepEqual(result.clicks,['div.loginformbutton:visible','#run-log-tab:visible','#log-type_radio_1:visible','#show-type_radio_1:visible','.eui_doubleSelect_button_all2R:visible','start','a:visible,button:visible']);
});
test('两个登录按钮同时可见时停止采集，不盲选或重试',async t=>{
 const result=await fixture(t,'ambiguous').run();
 assert.equal(result.states.at(-1),'failed');
 assert.deepEqual(result.clicks,[]);
 assert.equal(result.visits.length,1);
 assert.ok(!result.started);
});
test('服务端停止时不保存后续结果',async t=>{
 const {run}=fixture(t,'cancelled');
 await assert.rejects(run(),{name:'AbortError'});
});
test('日志入口登录前不可用时从同源入口登录一次，再核实运行日志页',async t=>{
 const {input,run}=fixture(t,'portal');
 const entry=input.url+'/adminhomeui/index.html#/data-collection';
 input.url+='/portal?token=private-token#/login';
 const result=await run();
 assert.deepEqual(result.visits,[entry,'https://management.invalid/portal#/login',entry]);
 assert.deepEqual(result.loginSteps,['#username:visible','#value:visible','wait:500','div.loginformbutton:visible']);
 assert.equal(result.states.at(-1),'downloaded');
});
test('回到日志入口仍未登录时整批停止，不把登录首页当作可采集的依据',async t=>{
 const result=await fixture(t,'expired').run();
 assert.equal(result.pages,1);assert.equal(result.visits.length,3);
 assert.deepEqual(result.clicks,['div.loginformbutton:visible']);
 assert.equal(result.states.filter(s=>s==='failed').length,2);
 assert.ok(!result.started&&!existsSync(result.file));
});
test('采集入口被限流时不切换入口或尝试登录',async t=>{
 const result=await fixture(t,'limited').run();
 assert.equal(result.visits.length,1);
 assert.deepEqual(result.loginSteps,[]);
 assert.equal(result.states.filter(s=>s==='failed').length,2);
});
test('明确的采集时间提示在回读一致时才确认一次',async t=>{
 const result=await fixture(t,'time-prompt').run();
 assert.equal(result.states.at(-1),'downloaded');
 assert.equal(result.clicks.filter(s=>s===confirmButton).length,1);
});
for(const mode of ['changed-time','change-window','authorization','interactive','empty-prompt'] as const){
 test('禁止代替用户确认授权、改动时间或空日志提示 · '+mode,async t=>{
  const result=await fixture(t,mode).run();
  assert.equal(result.states.at(-1),mode==='empty-prompt'?'skipped':'failed');
  assert.ok(!result.clicks.includes(confirmButton)&&!existsSync(result.file));
  if(mode==='change-window'||mode==='authorization'||mode==='interactive')assert.ok(result.states.includes('authorization'));
 });
}
for(const mode of ['empty','selection','time','failure','concurrent','no-logs','authorization-timeout','wrong-file'] as const){
 test('异常情况不保存日志包 · '+mode,async t=>{
  const {run}=fixture(t,mode);
  const result=await run();
  assert.equal(result.states.at(-1),mode==='empty'||mode==='no-logs'?'skipped':'failed');assert.ok(!existsSync(result.file));
  if(['empty','selection','time'].includes(mode))assert.ok(!result.started);
  if(['empty','selection','failure','concurrent','no-logs'].includes(mode))assert.ok(!result.states.includes('authorization'));
  if(mode==='time'){
   assert.match(result.updates.at(-1)!.message,/未开始采集/);
   assert.deepEqual(result.diagnostics.filter(d=>d.stage==='设置采集时间').map(d=>d.code),['start','time_keyboard','time_rejected','manual','timeout']);
   assert.ok(!result.clicks.includes('history'));
   assert.ok(!result.clicks.includes('a:visible,button:visible'));
  }
  if(mode==='authorization-timeout')assert.match(result.updates.at(-1)!.message,/超时/);
 });
}
for(const mode of ['two-services','session-expired'] as const){
 test('同批两个服务只提交一次登录，按实际会话状态记录诊断 · '+mode,async t=>{
  const {run,input}=fixture(t,mode);
  input.unattended=true;
  const result=await run(),reused=mode==='two-services';
  assert.equal(result.pages,2);
  assert.deepEqual(result.loginSteps,['#username:visible','#value:visible','wait:500','div.loginformbutton:visible']);
  assert.deepEqual(result.diagnostics.filter(d=>d.stage==='登录管理面').map(d=>d.index),[0]);
  assert.deepEqual(result.diagnostics.filter(d=>d.stage==='检查管理面会话'&&d.code==='start').map(d=>d.index),[0,1]);
  assert.deepEqual(result.diagnostics.filter(d=>d.code==='session_reused').map(d=>d.index),reused?[1]:[]);
  assert.equal(result.clicks.filter(s=>s==='start').length,reused?2:1);
  assert.deepEqual(result.updates.filter(u=>u.state==='downloaded').map(u=>u.index),reused?[0,1]:[0]);
  assert.ok(existsSync(input.path(0)));
  assert.equal(existsSync(input.path(1)),reused);
  if(reused)assert.ok(result.updates.some(u=>u.index===1&&u.message.includes('已复用')));
  else assert.match(result.updates.at(-1)!.message,/会话已失效.*未重复登录/);
 });
}
for(const mode of ['login','certificate','foreign'] as const){
 test('访问失败停止整批，不重复使用登录凭据 · '+mode,async t=>{
  const {run}=fixture(t,mode);
  const result=await run();
  assert.equal(result.pages,1);assert.equal(result.filled,mode==='login'?2:0);
  assert.equal(result.states.filter(s=>s==='failed').length,2);
  assert.ok(!result.started&&!existsSync(result.file));
 });
}
test('指定公钥指纹时日志采集保留正常证书校验和显式指纹例外',async t=>{
 const pins=[Buffer.alloc(32,1).toString('base64'),Buffer.alloc(32,2).toString('base64')];
 const {run}=fixture(t,'ok',['--ignore-certificate-errors-spki-list='+pins.join(',')]);
 process.env.OPS_OSMU_TLS_SPKI_SHA256=' '+pins.join(', ')+' ';
 assert.equal((await run()).states.at(-1),'downloaded');
});
test('显式指纹未能通过证书校验时停止整批，不改用忽略校验的会话',async t=>{
 const pin=Buffer.alloc(32,3).toString('base64');
 const {run}=fixture(t,'certificate',['--ignore-certificate-errors-spki-list='+pin]);
 process.env.OPS_OSMU_TLS_SPKI_SHA256=pin;
 const result=await run();
 assert.equal(result.pages,1);
 assert.deepEqual(result.loginSteps,[]);
 assert.equal(result.states.filter(s=>s==='failed').length,2);
 assert.match(result.updates.at(-1)!.message,/证书验证失败/);
});
test('拒绝 HTTP 与非法公钥指纹，不启动浏览器',async t=>{
 const {input,launch}=fixture(t,'ok');
 await assert.rejects(collect({...input,url:'http://management.invalid'}),/HTTPS/);
 process.env.OPS_OSMU_TLS_SPKI_SHA256='not-a-pin';
 await collect(input);
 assert.equal(launch.mock.callCount(),0);
});
test('无头采集只在浏览器启动失败时尝试 Chromium，所有候选保留沙箱和证书指纹',async t=>{
 const {input,launch}=fixture(t,'ok');
 const pin=Buffer.alloc(32,9).toString('base64');
 process.env.OPS_OSMU_TLS_SPKI_SHA256=pin;
 launch.mock.mockImplementation(async()=>{throw Error('browser unavailable');});
 await collect({...input,unattended:true});
 const attempts=launch.mock.calls.map(call=>call.arguments[0]!);
 const system=process.platform==='linux'&&existsSync('/usr/bin/chromium');
 assert.deepEqual(attempts.map(options=>options.channel??options.executablePath??'bundled'),
  ['chrome','msedge','bundled',...(system?['/usr/bin/chromium']:[])]);
 for(const options of attempts){
  assert.equal(options.headless,true);
  assert.equal(options.chromiumSandbox,true);
  assert.deepEqual(options.args,['--ignore-certificate-errors-spki-list='+pin]);
 }
});

for(const mode of ['readonly','time','picker-error','change-window','authorization','interactive'] as const)
test('无头采集不等待人工校准或处理未知二次确认 · '+mode,async t=>{
 const {input,run}=fixture(t,mode);
 input.unattended=true;
 const result=await run();
 const time=['readonly','time','picker-error'].includes(mode);
 assert.equal(result.states.at(-1),'failed');
 assert.ok(!result.states.includes('authorization'));
 assert.equal(result.diagnostics.at(-1)?.code,time?'time_rejected':'unknown_prompt');
 assert.ok(!result.diagnostics.some(d=>d.code==='manual'));
 assert.equal(result.clicks.filter(s=>s==='start').length,time?0:1);
 assert.ok(!result.clicks.includes(confirmButton)&&!existsSync(result.file));
});

for(const mode of ['download-refresh','download-replaced','download-busy'] as const)
test('无头采集在下载前等待历史表刷新，重新核对任务和包名且不重放操作 · '+mode,async t=>{
 const {input,run}=fixture(t,mode);
 input.unattended=true;
 const result=await run(),ready=mode==='download-refresh';
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
 assert.equal(result.clicks.filter(s=>s==='a:visible,button:visible').length,ready?1:0);
 assert.equal(result.states.at(-1),ready?'downloaded':'failed');
 assert.equal(existsSync(result.file),ready);
 if(!ready)assert.equal(result.diagnostics.at(-1)?.code,mode==='download-busy'?'list_loading':'task_mismatch');
});

test('容器无头浏览器保留 TLS 公钥校验与下载功能，无需人工操作',async t=>{
 const pin=Buffer.alloc(32,7).toString('base64');
 const {input,run}=fixture(t,'time-prompt',['--ignore-certificate-errors-spki-list='+pin]);
 input.unattended=true;
 process.env.OPS_OSMU_TLS_SPKI_SHA256=pin;
 const result=await run();
 assert.equal(result.states.at(-1),'downloaded');
 assert.ok(!result.states.includes('authorization'));
 assert.deepEqual(result.diagnostics.filter(d=>d.code==='headless').map(d=>d.stage),['启动浏览器']);
 assert.equal(result.clicks.filter(s=>s===confirmButton).length,1);
});
