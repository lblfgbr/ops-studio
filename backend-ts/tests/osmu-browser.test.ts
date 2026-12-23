import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import timers from 'node:timers/promises';
import {chromium,type BrowserContextOptions,type LaunchOptions} from 'playwright-core';
import {collect,history,selection,matchTask,type Collector} from '../src/modules/osmu/browser.js';

const start='2026-04-26 07:08:09',end='2026-04-26 07:18:09';
const service='演示查询',pod='app-'+service+'-blue-01';
const headers=['Task ID','Created By','Object','Time Range','Created','File Name','Status'];
const current=['task1','test-user',pod,start+' - '+end,'2026-04-26 07:20:00','fixture.zip','Success'];
const recent=['task2','someone-else',pod,start+' - '+end,'2026-04-26 07:21:00','later.zip','Success'];
const old=['task0','test-user',pod,start+' - '+end,'2026-04-26 07:19:00','old.zip','Success'];
const target={start,end,username:'test-user',taskId:'',names:new Set([pod]),prior:new Set(history([[headers,old]])!.map(r=>r.key))};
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

const confirmButton='#testid-create-task-2nd-confirm-dialog-ok-btn';
const prompts={
 'time-prompt':'部分日志可能不在采集时间范围内，是否继续？',
 'changed-time':'Some logs are outside this time range.',
 'change-window':'部分日志不在采集时间范围内，是否调整时间范围？',
 'authorization':'部分日志不在时间范围内，请确认已获取客户书面授权。',
 'interactive':'Some logs are outside this time range.',
 'empty-prompt':'该时间范围内没有日志'
};
type Mode=keyof typeof prompts|'ok'|'concurrent'|'cancelled'|'no-logs'|'empty'|'time'|'selection'|'failure'|'login'|'certificate'|'foreign'|'authorization-timeout'|'wrong-file'|'portal'|'expired'|'limited'|'ambiguous';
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
 const portal=mode==='portal'||mode==='expired';
 const controller=new AbortController();
 let pages=0,selected=false,started=false,filled=0,closed=false,checks=0,confirmed=false;
 const message=Object.entries(prompts).find(([key])=>key===mode)?.[1];
 const input:Parameters<Collector>[0]={
  url:'https://management.invalid',username:target.username,password:'private-password',
  services:['login','certificate','foreign','expired','limited'].includes(mode)?[service,'another']:[service],
  start,end,path:()=>file,signal:controller.signal,
  update:(index,state,message)=>updates.push({index,state,message})
 };
 const api=(selector:string)=>{
  const control={
   first:()=>control,or:()=>control,isEnabled:async()=>mode!=='empty',filter:()=>control,locator:api,getByRole:()=>api('modal'),
   count:async()=>selector==='input.eui-datepicker-input:visible'?2:selector==='modal'||selector.includes('role=checkbox')&&mode!=='interactive'?0:1,
   innerText:async()=>'',isVisible:async()=>{
    if(selector===confirmButton)return !!message&&started&&!confirmed;
    if(selector==='#run-log-tab')return portal?mode==='portal'&&visits.length===3:mode!=='login'&&clicks.includes('div.loginformbutton:visible');
    if(selector.startsWith('#username:visible'))return mode==='login';
    return true;
   },
   waitFor:async()=>{
    if((mode==='login'||mode==='expired')&&selector==='#run-log-tab')throw Error('private-login-diagnostic');
    if(selector===confirmButton&&!confirmed)throw Error('unanswered');
   },
   fill:async()=>{filled++;if(selector==='#username:visible'||selector==='#value:visible')loginSteps.push(selector);},press:async()=>{},inputValue:async()=>service,
   click:async()=>{
    if(selector==='div.loginformbutton'||selector==='div.loginformbutton:visible'&&mode==='ambiguous')
     throw Error('strict mode violation');
    if(selector==='div.loginformbutton:visible')loginSteps.push(selector);
    clicks.push(selector);
    if(selector===confirmButton)confirmed=true;
    if(selector.includes('all2R'))selected=true;
    if(selector==='start'){started=true;if(mode==='cancelled')controller.abort();}
   },
   allTextContents:async()=>message&&started&&!confirmed?[message]:[],
   evaluate:async()=>({summary:'Total records: '+(mode==='empty'?0:1)+' Selected: '+(selected&&mode!=='selection'?1:0),names:[pod]}),
   evaluateAll:async(_fn:unknown,values?:string[])=>{
    if(selector==='table:visible'){
     const status=mode==='failure'?'Failed':mode==='no-logs'?'No logs':'Success';
     const rows=[headers,old,recent];
     if(started){
      rows.push([...current.slice(0,-1),status]);checks++;
      if(mode==='concurrent'&&checks>1)rows.push(['task3',...current.slice(1)]);
     }
     return [rows];
    }
    if(values)return;
    return [[mode==='time'||mode==='changed-time'&&started?end:start,null],[end,null]];
   }
  };
  return control;
 };
 const cdp={on:()=>{},send:async()=>{}},events=new EventEmitter(),frame={};
 const page={
  context:()=>context,locator:api,getByRole:(_role:string,{name}:{name:RegExp})=>api(name instanceof RegExp&&name.test('Start Collection')?'start':'other'),
  goto:async(url:string)=>{
   visits.push(url);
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
  bringToFront:async()=>{},close:async()=>{},
  waitForEvent:async()=>{
   if(mode==='authorization-timeout')throw Object.assign(Error('private-timeout'),{name:'TimeoutError'});
   return {suggestedFilename:()=>mode==='wrong-file'?'unrelated.zip':'fixture.zip',url:()=>input.url+'/files',
    cancel:async()=>{},path:async()=>temp,delete:async()=>{}};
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
  assert.doesNotMatch(JSON.stringify(updates),/test-user|private-|management\.invalid|fixture\.zip/);
  return {pages,filled,started,clicks,updates,file,loginSteps,visits,states:updates.map(u=>u.state)};
 }
 return {run,input,launch,controller};
}
test('自签名管理面有隐藏的同名登录按钮时，只点击一次可见按钮，仍由用户授权下载',async t=>{
 const {run}=fixture(t,'ok');
 const result=await run();
 assert.equal(result.states.at(-1),'downloaded');
 assert.equal(result.visits.length,1);
 assert.deepEqual(result.loginSteps,['#username:visible','#value:visible','wait:500','div.loginformbutton:visible']);
 assert.ok(result.states.includes('authorization'));
 assert.equal(readFileSync(result.file,'utf8'),'synthetic-data');
 assert.deepEqual(result.clicks,['div.loginformbutton:visible','#run-log-tab','#log-type_radio_1','#show-type_radio_1','.eui_doubleSelect_button_all2R:visible','start','a:visible,button:visible']);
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
  if(['empty','selection','time','failure','concurrent','no-logs'].includes(mode))assert.ok(!result.states.includes('authorization'));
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
