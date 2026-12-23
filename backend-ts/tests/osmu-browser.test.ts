import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import timers from 'node:timers/promises';
import {chromium,type BrowserContextOptions,type LaunchOptions} from 'playwright-core';
import {collect,history,selection,matchTask,type Collector,type SelectionCounts} from '../src/modules/osmu/browser.js';

const start='2026-04-26 07:08:09',end='2026-04-26 07:18:09';
const service='演示查询',pod='app-'+service+'-blue-01';
const headers=['Task ID','Created By','Object','Time Range','Created','File Name','Status'];
const current=['task1','test-user',pod,start+' - '+end,'2026-04-26 07:20:00','fixture.zip','Success'];
const recent=['task2','someone-else',pod,start+' - '+end,'2026-04-26 07:21:00','later.zip','Success'];
const old=['task0','test-user',pod,start+' - '+end,'2026-04-26 07:19:00','old.zip','Success'];
const target={start,end,username:'test-user',taskId:'',names:new Set([pod]),prior:new Set(history([[headers,old]])!.map(r=>r.key))};
const group='swmfrontendservice';
const categories=['others','app','access','error'].map(kind=>group+'('+group+'-'+kind+'-log)');
const euiHead=['采集对象','命名空间','时间范围','采集状态','进度','创建时间','耗时','文件名称','大小','备注','操作'];
const euiRow=[categories[0]!,'mae',start+' 至 '+end,'采集成功','100%','2026-04-26 07:19:39','1s','fixture.zip','110 KB','--','下载删除'];
const scopeHead=['采集范围','命名空间','采集时间范围','创建时间','文件名','包大小','异常原因','操作'];
const scopeTarget={...target,service:group,names:new Set(categories)};
const compact=euiRow.filter((_,index)=>![3,4,6].includes(index));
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
test('服务列表上紧贴已选数量的页码不计入已选数，仍须逐项核对',()=>{
 const names=categories;
 for(const summary of ['总计: 4，已选: 01/1','Total records: 4 Selected: 01/4']){
  assert.deepEqual(selection({summary,names},group),new Set(categories));
 }
 assert.deepEqual(selection({summary:'总计: 4，已选: 41/1',names},group,4),new Set(categories));
 assert.throws(()=>selection({summary:'总计: 4，已选: 31/1',names},group,4),{skip:false});
 assert.throws(()=>selection({summary:'总计: 377，已选: 01/4',names},group),{skip:false});
 assert.throws(()=>selection({summary:'总计: 4，已选: 01/1',names:[...names.slice(1),'different']},group),{skip:false});
});
test('服务模式按列表行数核对同名服务，兼容分行、全角括号和左右栏独立统计',()=>{
 const summary='总计: 4，已选: 01/1';
 const names=categories.map(v=>v.replace('(',' \n（ ').replace(')',' ）'));
 const logs=categories.map(v=>v.slice(group.length+1,-1));
 assert.deepEqual(selection({summary,names},group,undefined,true),new Set(logs));
 assert.deepEqual(selection({summary,names:Array(4).fill(group)},group,undefined,true),new Set([group]));
 assert.deepEqual(selection({summary:'Total: 0 Selected: 01/1 Total records: 4 Selected records: 41/1',
  names:logs.map(v=>group+'\n'+v)},group,4,true),new Set(logs));
 assert.throws(()=>selection({summary,names:Array(4).fill(group)},group),{code:'labels_incomplete'});
 assert.throws(()=>selection({summary,names:names.slice(1)},group,undefined,true),{code:'labels_incomplete'});
 assert.throws(()=>selection({summary,names:[...names.slice(1),'other-'+categories[0]]},group,undefined,true),{code:'service_mismatch'});
 assert.throws(()=>selection({summary:'总计: 4，已选: 31/1',names},group,4,true),{code:'count_mismatch'});
});
test('同名服务的汇总行和完整分类都要核实服务边界，不能只匹配子串',()=>{
 const rows=history([[scopeHead,euiRow]])!;
 const grouped={...scopeTarget,names:new Set([group]),objectCount:4};
 assert.equal(matchTask(rows,grouped)?.file,'fixture.zip');
 assert.equal(matchTask([{...rows[0]!,objects:categories.join('')}],grouped)?.file,'fixture.zip');
 assert.equal(matchTask([{...rows[0]!,objects:categories.slice(0,2).join('')}],grouped),undefined);
 const unrelated='other-'+categories[0];
 assert.equal(matchTask([{...rows[0]!,objects:unrelated}],{...grouped,names:new Set([unrelated])}),undefined);
 assert.equal(matchTask([{...rows[0]!,objects:group+'('+group+'-audit)'}],grouped)?.file,'fixture.zip');
 for(const objects of [group+'(other-audit)',group+'2('+group+'-audit)',group+'-audit',group+'(other)'])
  assert.equal(matchTask([{...rows[0]!,objects}],grouped),undefined);
});
test('服务模式下核对分表汇总行，隔离不同服务、Pod、时段、旧任务及并发任务',()=>{
 const serviceTarget={...target,service:group,names:new Set(categories)};
 const rows=history([[euiHead],[euiRow]])!;
 assert.equal(matchTask(rows,serviceTarget)?.file,'fixture.zip');
 assert.equal(matchTask(rows,{...target,names:serviceTarget.names}),undefined);
 assert.equal(matchTask(rows,{...serviceTarget,start:end}),undefined);
 for(const range of [start+' PM 至 '+end+' PM',start+' 至 '+end+' UTC',start+' 至 '+end.slice(0,-1)+'8']){
  assert.equal(matchTask([{...rows[0]!,range}],serviceTarget),undefined);
 }
 const english=(start+' to '+end).replaceAll('-','/');
 assert.equal(matchTask([{...rows[0]!,range:english}],serviceTarget)?.file,'fixture.zip');
 assert.equal(matchTask(rows,{...serviceTarget,prior:new Set([rows[0]!.key])}),undefined);
 assert.equal(matchTask(rows,{...serviceTarget,names:new Set([...categories,'other-'+group])}),undefined);
 assert.equal(matchTask(rows,{...serviceTarget,names:new Set(categories.slice(1))}),undefined);
 assert.equal(matchTask([{...rows[0]!,objects:categories.join('')}],serviceTarget)?.file,'fixture.zip');
 for(const objects of [group+'-other('+group+'-others-log)',group+'(different-others-log)',group+'(pod1)',group+'(other) '+group]){
  assert.equal(matchTask([{...rows[0]!,objects}],serviceTarget),undefined);
 }
 assert.throws(()=>matchTask([...rows,{...rows[0]!,key:'another'}],serviceTarget),/无法核对/);
});
test('中英文统计须与实际对象逐一对应，空结果跳过，未核验时不全选',()=>{
 assert.deepEqual(selection({summary:'总计：1 已选：0',names:[pod]},service),target.names);
 assert.deepEqual(selection({summary:'Total records: 0 Selected: 1',names:[pod]},service,1),target.names);
 assert.throws(()=>selection({summary:'Total records: 0 Selected: 0',names:[]},service),{skip:true});
 for(const summary of ['暂无数据','没有对应服务','No matching services','No records found','Total: 0']){
  assert.throws(()=>selection({summary,names:[]},service),{skip:true});
  assert.throws(()=>selection({summary,names:[]},service,1),{skip:false});
 }
 assert.throws(()=>selection({summary:'总计: 1 已选: 0 暂无数据',names:[]},service),{skip:false});
 for(const summary of ['总计: 2 已选: 0','总计: 1 已选: 1','总计: 1','未知']){
  assert.throws(()=>selection({summary,names:[pod]},service),{skip:false});
 }
 assert.throws(()=>selection({summary:'总计: 1 已选: 0',names:['other-pod']},service),{skip:false});
 assert.throws(()=>selection({summary:'总计: 1 已选: 0',names:[pod]},service,1),{skip:false});
});
test('历史表头和数据分表、同服务并发与相同时间的旧记录不能误匹配',()=>{
 const rows=history([[headers],[recent,old,current]])!;
 assert.equal(matchTask(rows,target)?.id,'task1');
 assert.equal(matchTask(rows,{...target,names:new Set(['other'])}),undefined);
 assert.equal(matchTask(rows,{...target,start:end}),undefined);
 assert.equal(matchTask(rows,{...target,taskId:'task2'}),undefined);
 const another=['task3',...current.slice(1)];
 const ambiguous=history([[headers,current,another]])!;
 assert.throws(()=>matchTask(ambiguous,target),/无法核对/);
 assert.equal(matchTask(ambiguous,{...target,taskId:'task3'})?.id,'task3');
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
 'removed-transfer'|'two-radios'|'blocked'|'search-timeout'|'history-changed'|'window-closed'|'disk-full'|'download-error'|'unknown'|
 'history-page'|'history-expired'|'history-unknown'|'history-unstable'|'history-inline'|'history-compact'|'history-old'|'history-busy'|
 'list-repeated'|'list-delayed'|'list-condensed'|'list-expanded'|'list-mixed'|'list-changed'|'list-partial'|'list-stale'|'list-counter'|'list-query'|
 'list-five'|'list-five-loading'|'list-five-stats'|'list-five-echo'|'list-five-other'|'list-five-similar'|'list-five-prefix'|'list-five-stale'|'list-five-changed'|'list-five-partial'|'list-five-empty';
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
 let samples=0;
 const portal=mode==='portal'||mode==='expired';
 const controller=new AbortController();
 let pages=0,selected=false,started=false,filled=0,closed=false,checks=0,confirmed=false,inHistory=false;
 const message=Object.entries(prompts).find(([key])=>key===mode)?.[1];
 const input:Parameters<Collector>[0]={
  url:'https://management.invalid',username:target.username,password:'private-password',
  services:['login','certificate','foreign','expired','limited'].includes(mode)?[service,'another']:[grouped?group:service],
  start,end,path:()=>file,signal:controller.signal,
  diagnose:(index,stage,code,counts)=>diagnostics.push({index,stage,code,...(counts?{counts}:{})}),
  update:(index,state,message)=>updates.push({index,state,message})
 };
 const api=(selector:string)=>{
  const control={
   nth:()=>({isEditable:async()=>mode!=='readonly',fill:async(value:string)=>{
    if(mode==='picker-error')throw Error('private-picker');
    edits.push(value);
   },press:async(key:string)=>edits.push(key)}),
   first:()=>control,or:()=>selector==='#run-log-tab:visible'?api('login-marker'):control,
   isEnabled:async()=>mode!=='empty',filter:()=>control,locator:api,getByRole:()=>api('modal'),
   count:async()=>mode==='removed-transfer'&&selected&&selector.includes('all2R')?0:
    selector==='input.eui-datepicker-input:visible'?inHistory?0:2:selector==='modal'||selector.includes('role=checkbox')&&mode!=='interactive'?0:1,
   innerText:async()=>'',isVisible:async()=>{
    if(selector==='#show-type_radio_1:visible')return !grouped;
    if(selector===confirmButton)return !!message&&started&&!confirmed;
    if(selector==='#run-log-tab:visible')return portal?mode==='portal'&&visits.length===3:mode!=='login'&&clicks.includes('div.loginformbutton:visible');
    if(selector.startsWith('#username:visible'))return mode==='login';
    return true;
   },
   waitFor:async()=>{
    if((mode==='login'||mode==='expired'||mode==='history-expired'&&visits.length>1)&&selector==='#run-log-tab:visible')throw Error('private-login-diagnostic');
    if(selector===confirmButton&&!confirmed)throw Error('unanswered');
   },
   fill:async()=>{
    if(mode==='search-timeout'&&selector.startsWith('input.eui_searchInput'))
     throw Object.assign(Error('private-form '+input.password),{name:'TimeoutError'});
    filled++;if(selector==='#username:visible'||selector==='#value:visible')loginSteps.push(selector);
   },press:async()=>{},inputValue:async()=>mode==='list-query'?'private-search':grouped?group:service,
   click:async()=>{
    if(selector==='history')inHistory=true;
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
    if(selector==='start'){started=true;if(mode==='cancelled')controller.abort();}
   },
   allTextContents:async()=>message&&started&&!confirmed?[message]:[],
   evaluate:async()=>{
    if(mode==='removed-transfer'&&selected&&selector.includes('all2R'))throw Error('private-removed');
    if(mode.startsWith('list-')){
     samples++;
     if(mode.startsWith('list-five')){
      if(mode==='list-five-loading'&&samples===1)return {summary:'总计: 0，已选: 01/1',names:[],busy:true};
      if(samples===(mode==='list-five-loading'?2:1)&&mode!=='list-five-stale')return {summary:'总计: 377，已选: 01/4',names:['private-list']};
      const summary='总计: 4，已选: '+(selected?mode==='list-five-partial'?'31/1':'41/1':'01/1');
      if(mode==='list-five-empty'||mode==='list-five-stats'&&selected)return {summary,names:[]};
      const names=['全选',...['应用日志','访问日志','错误日志','其他日志'].map(v=>group+'（'+v+'）')];
      if(mode==='list-five-echo')names[0]='搜索词 '+group;
      if(mode==='list-five-echo'||mode==='list-five-other'||mode==='list-five-changed'&&edits.length)
       names[4]='private-other（其他日志）';
      if(mode==='list-five-similar')names[4]=group+'2（其他日志）';
      if(mode==='list-five-prefix')names[4]=group+'-admin | '+group+'-admin-access-log';
      return {summary,names};
     }
     if(samples===1||mode==='list-stale'||mode==='list-delayed'&&samples<6)
      return {summary:'总计: 377，已选: 01/4',names:['private-list'],busy:mode==='list-delayed'&&samples>1};
     const summary=mode==='list-counter'?'总计: 4':'总计: 4，已选: '+(selected?mode==='list-partial'?'31/1':'41/1':'01/1');
     const bare=mode==='list-repeated'||mode==='list-condensed'&&selected||mode==='list-expanded'&&!selected;
     const names=bare?Array.from({length:4},()=>group):categories.map(s=>s.replace('(',' \n('));
     if(mode==='list-mixed'||mode==='list-changed'&&edits.length)names[3]='private-foreign';
     return {summary,names};
    }
    return grouped?{summary:'总计: 4，已选: '+(selected?'41/1':'01/1'),names:categories}
     :{summary:'Total records: '+(mode==='empty'?0:1)+' Selected: '+(selected&&mode!=='selection'?1:0),names:[pod]};
   },
   evaluateAll:async()=>{
    if(selector==='table:visible'){
     if(mode==='history-changed'&&started)throw Error('Execution context was destroyed, private-url');
     if(scope){
      if(!inHistory&&!started&&mode!=='history-inline')return [];
      if(mode==='history-unknown')return [[['未知列'],euiRow]];
      if(mode==='history-busy'&&!started&&++checks<7)return null;
      const previous=[...euiRow];
      previous[5]=mode==='history-unstable'?String(++checks):'2026-04-26 07:19:00';
      previous[7]='old.zip';
      return [[scopeHead],started&&mode!=='history-old'&&mode!=='history-busy'?[previous,mode==='history-compact'?compact:euiRow]:[previous]];
     }
     if(grouped){
      const task=[...euiRow];
      if(mode==='default-range')task[2]='2026-12-23 05:19:28 至 2026-12-23 07:19:28';
      return [[euiHead],started?[task]:[]];
     }
     const status=mode==='failure'?'Failed':mode==='no-logs'?'No logs':'Success';
     const rows=[headers,old,recent];
     if(started){
      rows.push([...current.slice(0,-1),status]);checks++;
      if(mode==='concurrent'&&checks>1)rows.push(['task3',...current.slice(1)]);
     }
     return [rows];
    }
    const manual=(mode==='readonly'||mode==='picker-error')&&!updates.some(item=>item.state==='authorization');
    return [manual||mode==='time'||mode==='changed-time'&&started?end:start,end];
   }
  };
  return control;
 };
 const cdp={on:()=>{},send:async()=>{}},events=new EventEmitter(),frame={};
 const page={
  context:()=>context,locator:api,getByRole:(_role:string,{name}:{name:RegExp})=>api(name instanceof RegExp&&name.test('Start Collection')?'start':
   name instanceof RegExp&&name.test('历史任务列表')?'history':'other'),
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
   return {suggestedFilename:()=>mode==='wrong-file'?'unrelated.zip':'fixture.zip',url:()=>input.url+'/files',
    cancel:async()=>{},path:async()=>{
     if(mode==='disk-full')throw Object.assign(Error('private-local-path'),{code:'ENOSPC'});
     if(mode==='download-error')throw Error('download.path: private-diagnostic');
     return temp;
    },delete:async()=>{}};
  }
 };
 const context={newPage:async()=>{pages++;return page;},newCDPSession:async()=>cdp,route:async()=>{},routeWebSocket:async()=>{}};
 const launch=t.mock.method(chromium,'launch',async(options:LaunchOptions)=>{
  assert.equal(options.chromiumSandbox,true);assert.equal(options.headless,false);assert.equal(options.channel,'msedge');
  assert.deepEqual(options.args,expectedArgs);
  return {newContext:async(options:BrowserContextOptions)=>{
   assert.equal(options.acceptDownloads,true);
   assert.equal(options.ignoreHTTPSErrors,expectedArgs.length===0);
   assert.equal(options.serviceWorkers,'block');
   return context;
  },close:async()=>{closed=true;}};
 });
 t.mock.method(timers,'setTimeout',async()=>{});
 async function run(){
  await collect(input);
  assert.equal(launch.mock.callCount(),1);assert.ok(closed);
  assert.doesNotMatch(JSON.stringify({updates,diagnostics}),/test-user|private-|management\.invalid|fixture\.zip/);
  return {pages,filled,started,clicks,updates,file,loginSteps,visits,edits,diagnostics,states:updates.map(u=>u.state)};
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
for(const mode of ['list-repeated','list-delayed','list-condensed','list-expanded'] as const)test('搜索结果稳定后按四项核对，只移动和提交一次 · '+mode,async t=>{
 const result=await fixture(t,mode).run();
 assert.equal(result.states.at(-1),'downloaded');
 assert.equal(result.clicks.filter(s=>s.includes('all2R')).length,1);
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
 assert.deepEqual(result.diagnostics.filter(d=>d.counts).map(d=>d.counts),[
  {total:4,picked:0,matched:4},{total:4,picked:4,matched:4},{total:4,picked:4,matched:4}
 ]);
});
for(const mode of ['list-five','list-five-loading','list-five-stats'] as const)test('列表从 377 项缩小为 4 项，5 行含 4 个目标服务，允许分类格式不同 · '+mode,async t=>{
 const result=await fixture(t,mode).run();
 assert.equal(result.states.at(-1),'downloaded');
 assert.equal(result.clicks.filter(s=>s.includes('all2R')).length,1);
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
 const search={total:4,picked:0,matched:4,rows:5,withService:4};
 const chosen=mode==='list-five-stats'?{total:4,picked:4,matched:0,rows:0,withService:0}:{...search,picked:4};
 assert.deepEqual(result.diagnostics.filter(d=>d.code==='filtered_service').map(d=>d.counts),[search,chosen,chosen]);
});
for(const [mode,stage,code] of [
 ['list-five-echo','搜索采集对象','service_mismatch'],['list-five-other','搜索采集对象','service_mismatch'],
 ['list-five-prefix','搜索采集对象','service_mismatch'],
 ['list-five-similar','搜索采集对象','service_mismatch'],['list-five-stale','搜索采集对象','search_unfiltered'],
 ['list-five-changed','核对采集参数','service_mismatch'],['list-five-partial','选择采集对象','count_mismatch'],
 ['list-five-empty','搜索采集对象','labels_incomplete'],
 ['list-stale','搜索采集对象','search_unfiltered'],['list-mixed','搜索采集对象','service_mismatch'],
 ['list-counter','搜索采集对象','counts_missing'],['list-query','搜索采集对象','search_changed'],
 ['list-partial','选择采集对象','count_mismatch'],['list-changed','核对采集参数','service_mismatch']
] as const)test('采集列表未核实时准确报告阶段，不提交、不重放全选 · '+mode,async t=>{
 const result=await fixture(t,mode).run();
 assert.equal(result.diagnostics.at(-1)?.stage,stage);
 assert.equal(result.diagnostics.at(-1)?.code,code);
 assert.equal(result.clicks.filter(s=>s.includes('all2R')).length,stage==='搜索采集对象'?0:1);
 assert.ok(!result.started&&!existsSync(result.file));
});
test('全选后穿梭按钮被移除，仍从搜索框所在列表核实已选对象',async t=>{
 const result=await fixture(t,'removed-transfer').run();
 assert.equal(result.states.at(-1),'downloaded');
 assert.equal(result.clicks.filter(s=>s.includes('all2R')).length,1);
 assert.ok(result.diagnostics.some(event=>event.code==='pod_mode'));
 assert.deepEqual(result.diagnostics.at(-1),{index:0,stage:'保存日志包',code:'success'});
});
for(const mode of ['history-page','history-compact','history-inline'] as const)
test('服务模式兼容独立历史页面和内联采集范围表，不重复登录或提交 · '+mode,async t=>{
 const {input,run}=fixture(t,mode);
 const result=await run();
 const entry=input.url+'/adminhomeui/index.html#/data-collection';
 const inline=mode==='history-inline';
 assert.deepEqual(result.visits,inline?[entry]:[entry,'about:blank',entry]);
 assert.equal(result.clicks.filter(s=>s==='history').length,inline?0:1);
 assert.equal(result.clicks.filter(s=>s==='div.loginformbutton:visible').length,1);
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
 assert.equal(result.clicks.filter(s=>s==='a:visible,button:visible').length,1);
 assert.ok(result.diagnostics.some(e=>e.stage==='读取历史列表'&&e.code==='success'));
 assert.equal(result.diagnostics.some(e=>e.code==='reopen_entry'),!inline);
 assert.equal(result.states.at(-1),'downloaded');
});
for(const [mode,stage,code] of [
 ['history-unknown','读取历史列表','history_missing'],['history-unstable','读取历史列表','history_unstable'],
 ['history-expired','返回采集表单','web_unverified'],['history-old','等待采集完成','timeout'],['history-busy','等待采集完成','timeout']
] as const)test('未能确认历史或返回会话时不重登、不把旧任务作为结果 · '+mode,async t=>{
 const result=await fixture(t,mode).run();
 assert.equal(result.states.at(-1),'failed');
 assert.deepEqual(result.diagnostics.at(-1),{index:0,stage,code});
 assert.equal(result.clicks.filter(s=>s==='div.loginformbutton:visible').length,1);
 const submitted=stage==='等待采集完成';
 assert.equal(result.clicks.filter(s=>s==='start').length,submitted?1:0);
 assert.equal(result.clicks.filter(s=>s==='#run-log-tab:visible').length,submitted?2:1);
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
 assert.equal(result.states.at(-1),'downloaded');
 assert.equal(result.clicks.filter(s=>s==='start').length,1);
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
   assert.ok(!result.clicks.includes('a:visible,button:visible'));
  }
  if(mode==='authorization-timeout')assert.match(result.updates.at(-1)!.message,/超时/);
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
