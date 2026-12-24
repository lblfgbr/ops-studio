import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import timers from 'node:timers/promises';
import {zipSync} from 'fflate';
import {chromium} from 'playwright-core';
import {collect} from '../src/modules/osmu/browser.js';

const executablePath=[chromium.executablePath(),'/usr/bin/chromium','/usr/bin/google-chrome'].find(path=>existsSync(path));
const chinese={service:'swmfrontendservice',start:'2026-12-19 10:00:05',end:'2026-12-19 11:00:09',created:'2026-12-24 01:24:15'};
const english={service:'fmemateservice',start:'2026-12-24 08:00:00',end:'2026-12-24 09:00:00',created:'2026-12-24 11:16:40'};

function picker(now:string){
 return `<div>
  <input class="eui-datepicker-input" readonly title="${now}" value="${now}">
  <button class="eui-datepicker-icon-calendar" onclick="this.nextElementSibling.hidden=false">Calendar</button>
  <div hidden class="eui-date-picker-panel">
   <button class="eui-picker-inner-cell current" title="2026-12-01">1</button>
   <button class="eui-picker-inner-cell current" title="2026-12-24" onclick="this.parentElement.dataset.day=this.title">24</button>
   ${[['08','09'],['00','01'],['00','01']].map(values=>`<ul class="eui-time-panel-column" onclick="this.dataset.part=event.target.textContent">
    ${values.map(value=>'<li>'+value+'</li>').join('')}</ul>`).join('')}
   <div class="eui-datetime-picker-footer-right"><button onclick="accept(this.closest('.eui-date-picker-panel'))">OK</button></div>
  </div>
 </div>`;
}
function portal(now:string,range:string,en:boolean){
 const {service,start,end,created}=en?english:chinese;
 const interval=start+(en?' to ':' 至 ')+end;
 const headers=en?['Collection Scope','Namespace','Collection Time Range','Status','Progress','Created','Duration','File Name','Size','Remarks','Actions']:
  ['采集范围','命名空间','采集时间范围','创建时间','文件名','包大小','异常原因','操作'];
 const row=(stamp:string,file:string,period:string)=>`<tr><td>${service}(${service}-others-log)</td><td>mae</td><td>${period}</td>
  <td aria-label="状态"><span>${en?'Successful':'采集成功'}</span></td><td>100%</td><td>${stamp}</td><td>1s</td><td>${file}</td><td>91 KB</td><td>--</td>
  <td><a href="#" onclick="authorize('${file}');return false">${en?'Download':'下载'}</a><a href="#">${en?'Delete':'删除'}</a></td></tr>`;
 const stats=(filtered:boolean,picked:boolean)=>en?`Total records: ${filtered?3:306}, Selected: ${picked?3:0}1/${filtered?1:4}`:
  `总计: ${filtered?4:377}，已选: ${picked?4:0}1/${filtered?1:4}`;
 return `<!doctype html><meta charset="utf-8">
 <div id="login"><input id="username"><input id="value" type="password">
  <div class="loginformbutton" onclick="if(username.value&&document.querySelector('#value').value){login.hidden=true;tab.hidden=false}">登录</div>
 </div>
 <div hidden id="tab">
  ${en?`<div class="eui-dialog">Remind me after <button onclick="this.parentElement.hidden=true;document.getElementById('run-log-tab').disabled=false">OK</button></div>`:''}
  <button id="run-log-tab" ${en?'disabled':''} onclick="types.hidden=false">${en?'Run Logs':'按运行日志采集'}</button>
 </div>
 <div hidden id="types"><button id="log-type_radio_1" onclick="panel.hidden=false">${en?'Service Logs':'服务日志'}</button></div>
 <div hidden id="panel">
  <div class="eui_doubleSelect">
   <input class="eui_searchInput" onkeydown="if(event.key==='Enter'&&this.value==='${service}'){stats.textContent='${stats(true,false)}';move.disabled=false}">
   <button disabled id="move" class="eui_doubleSelect_button_all2R" onclick="stats.textContent='${stats(true,true)}';submitTask.disabled=false">&gt;&gt;</button>
   <span class="eui_doubleSelect_footer" id="stats">${stats(false,false)}</span>
  </div>
  ${en?picker('2026-12-24 09:16:40')+picker('2026-12-24 11:16:40'):
   `<input class="eui-datepicker-input" value="${now}" onchange="this.dataset.accepted=this.value">`.repeat(2)}
  <button disabled id="submitTask" class="eui-btn-primary" onclick="${en?'notice.hidden=false':'submitCollection()'}">${en?'Start Collection':'开始采集'}</button>
 </div>
 <div hidden class="eui-dialog" id="notice">Some logs are outside this time range. Continue?
  <button id="testid-create-task-2nd-confirm-dialog-ok-btn" onclick="notice.hidden=true;submitCollection()">Yes</button>
 </div>
 <div hidden class="eui-message-dialog-pro" id="receipt">${en?'Task created successfully.':'提示任务创建成功。'}
  <div class="eui-message-dialog-pro-button-area"><button class="eui-btn-primary" aria-label="关闭提示" onclick="receipt.hidden=true;panel.hidden=true;tasks.hidden=false">${en?'OK':'确定'}</button></div>
 </div>
 <div hidden id="tasks">
  <table><tr>${headers.map(header=>'<th>'+header+'</th>').join('')}</tr></table>
  <table>${row('2026-12-24 01:14:15','old.zip',interval)}${row(created,'current.zip',range)}</table>
 </div>
 <div hidden class="eui-dialog" id="permission">
  <label class="ah-download-confirm-dialog-checkbox"><input type="checkbox" onchange="yes.disabled=!this.checked">${en?'Written authorization obtained':'已获得客户书面授权'}</label>
  <div class="eui-message-dialog-pro-button-area"><button disabled class="eui-btn-primary" id="yes" onclick="location.href=this.dataset.path">${en?'Yes':'是'}</button></div>
 </div>
 <script>
  function accept(picker){
   const field=picker.parentElement.querySelector('input');
   const clock=Array.from(picker.querySelectorAll('ul'),column=>column.dataset.part);
   field.title=field.dataset.accepted=picker.dataset.day+' '+clock.join(':');
   picker.hidden=true;
  }
  async function submitCollection(){
   const range=Array.from(document.querySelectorAll('.eui-datepicker-input'),field=>field.dataset.accepted);
   await fetch('/tasks',{method:'POST',body:JSON.stringify(range)});
   receipt.hidden=false;
  }
  function authorize(file){yes.dataset.path='/'+file;permission.hidden=false}
 </script>`;
}

for(const [mode,title] of [
 ['ok','Chromium 从 OSMU 登录到保存本次服务日志，跳过旧任务并等待本人授权'],
 ['wrongRange','Chromium 平台忽略指定时间时，既不下载默认时段也不取同一指定时段的旧包'],
 ['calendar','Chromium 英文服务日志通过只读日历设置时间，核对二次提示后下载本次日志']
] as const)
test(title,
 {skip:executablePath?false:'未安装测试用 Chromium'},async t=>{
 const en=mode==='calendar',wrongRange=mode==='wrongRange';
 const {service,start,end,created}=en?english:chinese;
 const zone=process.env.TZ;
 process.env.TZ='Asia/Shanghai';
 t.after(()=>{if(zone===undefined)delete process.env.TZ;else process.env.TZ=zone;});
 const root=mkdtempSync(join(tmpdir(),'osmu-collection-')),path=join(root,'0.zip');
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const browser=await chromium.launch({headless:true,executablePath:executablePath!});
 t.after(()=>browser.close());
 const context=await browser.newContext({acceptDownloads:true}),page=await context.newPage();
 const range=wrongRange?'2026-12-23 23:24:04 至 2026-12-24 01:24:04':start+(en?' to ':' 至 ')+end;
 const archive=Buffer.from(zipSync({'current.log':Buffer.from('fixture')}));
 const posts:unknown[]=[],downloads:string[]=[],events:string[]=[],states:string[]=[];
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!=='https://management.invalid')return route.abort();
  if(url.pathname==='/adminhomeui/index.html')return route.fulfill({contentType:'text/html',body:portal(new Date().toISOString().slice(0,19).replace('T',' '),range,en)});
  if(url.pathname==='/tasks'&&req.method()==='POST'){
   posts.push(req.postDataJSON());
   return route.fulfill({headers:{Date:new Date(created.replace(' ','T')+(en?'':'Z')).toUTCString()},body:'ok'});
  }
  if(url.pathname.endsWith('.zip')){
   downloads.push(url.pathname);
   return route.fulfill({contentType:'application/zip',headers:{'Content-Disposition':'attachment; filename="'+url.pathname.slice(1)+'"'},body:archive});
  }
  return route.abort();
 });
 t.mock.method(chromium,'launch',async()=>browser);
 t.mock.method(browser,'newContext',async()=>context);
 t.mock.method(context,'newPage',async()=>page);
 const delay=timers.setTimeout;
 t.mock.method(timers,'setTimeout',(ms:number)=>delay(Math.min(ms,30)));
 const run=collect({url:'https://management.invalid',username:'fixture',password:'fixture',services:[service],start,end,
  signal:AbortSignal.timeout(30000),path:()=>path,update:(_,state)=>states.push(state),
  diagnose:(_,stage,code)=>events.push(stage+'/'+code)});
 if(wrongRange){
  await run;
  assert.deepEqual(posts,[[start,end]]);
  assert.equal(states.at(-1),'failed',events.join(','));
  assert.ok(events.includes('等待采集完成/range_mismatch'));
  assert.ok(!states.includes('authorization')&&!existsSync(path));
  assert.deepEqual(downloads,[]);
  return;
 }
 // Only the test operator interacts with the permission prompt.
 const permission=page.getByRole('checkbox',{name:en?'Written authorization obtained':'已获得客户书面授权'});
 await permission.waitFor({timeout:20000}).catch(error=>assert.fail(String(error)+' '+events.join(',')));
 if(en){
  assert.ok(events.includes('设置采集时间/time_panel'));
  assert.ok(!events.includes('核对创建提示/manual'));
  assert.deepEqual(await page.locator('.eui-datepicker-input').evaluateAll(fields=>fields.map(el=>
   el instanceof HTMLInputElement?[el.readOnly,el.value,el.title]:[])),[
   [true,'2026-12-24 09:16:40',start],[true,'2026-12-24 11:16:40',end]
  ]);
 }
 assert.equal(await permission.isChecked(),false);
 assert.equal(states.at(-1),'authorization');
 assert.deepEqual(downloads,[]);
 await permission.check();
 await page.getByRole('button',{name:en?'Yes':'是',exact:true}).click();
 await run;
 assert.equal(states.at(-1),'downloaded',events.join(','));
 assert.ok(events.includes('选择显示方式/service_mode'));
 assert.ok(events.includes('核对创建提示/success'));
 assert.equal(events.includes('等待采集完成/history_utc'),!en);
 assert.deepEqual(posts,[[start,end]]);
 assert.deepEqual(downloads,['/current.zip']);
 assert.deepEqual(readFileSync(path),archive);
});
