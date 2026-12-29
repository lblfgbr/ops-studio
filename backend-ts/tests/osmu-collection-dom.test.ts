import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import timers from 'node:timers/promises';
import {zipSync} from 'fflate';
import {chromium} from 'playwright-core';
import {collect,type SelectionCounts} from '../src/modules/osmu/browser.js';

const executablePath=[chromium.executablePath(),'/usr/bin/chromium','/usr/bin/google-chrome'].find(path=>existsSync(path));
const chinese={service:'swmfrontendservice',start:'2026-12-19 10:00:05',end:'2026-12-19 11:00:09',created:'2026-12-24 01:24:15'};
const english={service:'fmemateservice',start:'2026-12-24 08:00:00',end:'2026-12-24 09:00:00',created:'2026-12-24 11:16:40'};
const currentFile='log_20261224111640.080.zip',otherFile='log_20261224111640.081.zip';
const stamp=(ms:number)=>new Date(ms).toISOString().slice(0,19).replace('T',' ');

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
function checkbox(mode:string){
 if(mode==='calendar')return `<div class="ah-download-confirm-dialog-checkbox"><div class="eui_checkbox">
  <span class="eui_checkbox_span" onclick="console.debug('ignored-span')">□</span>
  <span class="eui_checkbox_label" onclick="toggle()">Written authorization obtained</span>
 </div></div>`;
 if(mode==='disabled')return `<div class="eui_checkbox" role="checkbox" aria-checked="false" onclick="this.setAttribute('aria-checked','true');console.debug('toggle')">已获得客户书面授权</div>`;
 if(mode==='warning')return '<div class="warn-information-download-dialog-check-box" onclick="toggle()">已获得客户书面授权</div>';
 if(mode==='unrelated')return '<div class="eui_checkbox" onclick="toggle()">是否订阅通知</div>';
 return `<label class="ah-download-confirm-dialog-checkbox"><input type="checkbox" ${mode==='checked'?'checked':''} onchange="toggle()">已获得客户书面授权</label>`;
}
function portal(range:string,mode:string){
 const en=mode==='calendar';
 const {service,start,end,created}=en?english:chinese;
 const now=Date.now()+(mode==='warning'?82000:0);
 const initial=mode==='warning'?[stamp(now-7200000),stamp(now)]:[stamp(now),stamp(now)];
 const blobName=en?currentFile:mode==='warning'?'download.zip':mode==='wrongFile'?otherFile:'';
 const interval=start+(en?' to ':' 至 ')+end;
 const headers=en?['Collection Scope','Namespace','Collection Time Range','Status','Progress','Created','Duration','File Name','Size','Remarks','Actions']:
  ['采集范围','命名空间','采集时间范围','创建时间','文件名','包大小','异常原因','操作'];
 const row=(stamp:string,file:string,period:string)=>`<tr><td>${service}(${service}-others-log)</td><td>mae</td><td>${period}</td>
  <td aria-label="状态"><span>${en?'Successful':'采集成功'}</span></td><td>100%</td><td>${stamp}</td><td>1s</td><td>${file}</td><td>91 KB</td><td>--</td>
  <td><a href="#" onclick="authorize('${file}');return false">${en?'Download':'下载'}</a><a href="#">${en?'Delete':'删除'}</a></td></tr>`;
 const stats=(filtered:boolean,picked:boolean)=>en?`Total records: ${filtered?3:307}, Selected: ${picked?3:0}1/${filtered?1:4}`:
  `总计: ${filtered?4:377}，已选: ${picked?4:0}1/${filtered?1:4}`;
 return `<!doctype html><meta charset="utf-8">
 <div id="login"><input id="username"><input id="value" type="password">
  <div class="loginformbutton" onclick="if(username.value&&document.querySelector('#value').value){login.hidden=true;tab.hidden=false}">登录</div>
 </div>
 <div hidden id="tab">
  ${en?`<div class="eui-dialog">Remind me after <button onclick="this.parentElement.hidden=true;document.getElementById('run-log-tab').disabled=false">OK</button></div>`:''}
  ${mode==='notice'?`<div class="ah-exception-notice" style="position:fixed;inset:0;z-index:1">
   <button aria-label="Close" onclick="console.debug('other')">×</button>
   <span>Exception</span><button onclick="this.parentElement.hidden=true;console.debug('close-login')">OK</button></div>`:''}
  <button id="run-log-tab" ${en?'disabled':''} onclick="types.hidden=false">${en?'Run Logs':'按运行日志采集'}</button>
 </div>
 <div hidden id="types"><button id="log-type_radio_1" onclick="panel.hidden=false">${en?'Service Logs':'服务日志'}</button></div>
 <div hidden id="panel">
  ${en?'<div hidden class="eui_doubleSelect">Total records: 999, Selected: 01/5</div>':''}
  <div class="eui_doubleSelect">
   <input class="eui_searchInput" onkeydown="if(event.key==='Enter'&&this.value==='${service}')filterService()">
   <button disabled id="move" class="eui_doubleSelect_button_all2R" onclick="stats.textContent='${stats(true,true)}';submitTask.disabled=false">&gt;&gt;</button>
   ${en?'':`<span class="eui_doubleSelect_footer" id="stats">${stats(false,false)}</span>`}
  </div>
  ${en?`<span style="display:contents" id="stats">${stats(false,false)}</span>`:''}
  ${en?picker('2026-12-24 09:16:40')+picker('2026-12-24 11:16:40'):
   initial.map(value=>`<input class="eui-datepicker-input" value="${value}" onchange="this.dataset.accepted=this.value">`).join('')}
  <button disabled id="submitTask" class="eui-btn-primary" onclick="${en?'notice.hidden=false':'submitCollection()'}">${en?'Start Collection':'开始采集'}</button>
 </div>
 <div hidden class="eui-dialog" id="notice">Some logs are outside this time range. Continue?
  <button id="testid-create-task-2nd-confirm-dialog-ok-btn" onclick="notice.hidden=true;submitCollection()">Yes</button>
 </div>
 <div hidden class="eui-message-dialog-pro" id="receipt">${en?'Task created successfully.':'提示任务创建成功。'}
  <div class="eui-message-dialog-pro-button-area"><button class="eui-btn-primary" aria-label="关闭提示" onclick="receipt.hidden=true;panel.hidden=true;tasks.hidden=false">${en?'OK':'确定'}</button></div>
 </div>
 <div hidden id="tasks">
  ${mode==='notice'?`<div class="eui-exception-notice-panel" style="position:fixed;inset:0;z-index:1">异常通知
   <button hidden onclick="console.debug('hidden')">确定</button>
   <button aria-label="收起通知" onclick="this.parentElement.hidden=true;console.debug('close-history')">确定</button></div>`:''}
  ${mode==='unsafeNotice'?`<div class="exception-notice">异常通知，确认下载授权<button onclick="console.debug('unsafe')">确定</button></div>`:''}
  ${mode==='formNotice'?`<div class="exception-notice"><input type="checkbox">
   <div class="exception-notice-body">Exception notification<button onclick="console.debug('unsafe')">OK</button></div></div>`:''}
  ${mode==='ambiguousNotice'?`<div class="exception-notice">异常通知<button onclick="console.debug('unsafe')">确定</button>
   <button onclick="console.debug('unsafe')">确定</button></div>`:''}
  <table><tr>${headers.map(header=>'<th>'+header+'</th>').join('')}</tr></table>
  <table><tbody id="rows">${row('2026-12-24 01:14:15','old.zip',interval)}${en?'':row(created,currentFile,range)}</tbody></table>
  ${en?'<button onclick="refreshTasks()">Refresh</button>':''}
 </div>
 <div hidden class="eui-dialog" id="permission">
  ${checkbox(mode)}
  <div class="eui-message-dialog-pro-button-area"><button ${mode==='checked'?'':'disabled'} class="eui-btn-primary" id="yes" onclick="confirmFile(this.dataset.path)">${en?'Yes':'是'}</button></div>
 </div>
 <div hidden class="eui-dialog" id="loadingPrompt">Loading…</div>
 <script>
  function filterService(){
   const update=()=>{stats.textContent='${stats(true,false)}';move.disabled=false};
   // Keep the unfiltered counts visible across several accelerated polls.
   if(${en}){console.debug('filter');setTimeout(update,180)}
   else update();
  }
  function accept(picker){
   const field=picker.parentElement.querySelector('input');
   const clock=Array.from(picker.querySelectorAll('ul'),column=>column.dataset.part);
   field.title=field.dataset.accepted=picker.dataset.day+' '+clock.join(':');
   picker.hidden=true;
  }
  async function submitCollection(){
   const fields=Array.from(document.querySelectorAll('.eui-datepicker-input'));
   const range=fields.map(field=>field.dataset.accepted);
   const controls=fields.map(field=>[field.readOnly,field.value,field.title]);
   await fetch('/tasks',{method:'POST',body:JSON.stringify(${en?'{range,controls}':'range'})});
   receipt.hidden=false;
  }
  function refreshTasks(){
   console.debug('refresh');
   if(rows.children.length===1){
    rows.insertAdjacentHTML('beforeend',${JSON.stringify(row(created,currentFile,range))});
    rows.lastElementChild.cells[3].textContent='Collecting';
    rows.lastElementChild.cells[4].textContent='50%';
    rows.lastElementChild.cells[7].textContent='--';
   }else if(rows.lastElementChild.cells[3].textContent==='Collecting'){
    rows.lastElementChild.cells[3].textContent='Successful';
    rows.lastElementChild.cells[4].textContent='100%';
   }else{
    rows.lastElementChild.cells[7].textContent='${currentFile}';
   }
  }
  function toggle(){console.debug('toggle');yes.disabled=!yes.disabled}
  async function confirmFile(path){
   console.debug('confirm');
   const suggested=${JSON.stringify(blobName)};
   if(!suggested){location.href=path;return}
   // OSMU can fetch the ZIP first, then ask Chromium to download the local Blob.
   const response=await fetch(path==='/${currentFile}'?'/archive':path);
   const link=document.createElement('a');
   link.href=URL.createObjectURL(await response.blob());
   link.download=suggested;
   document.body.appendChild(link);
   link.click();
   link.remove();
   URL.revokeObjectURL(link.href);
  }
  function authorize(file){
   console.debug('request');
   yes.dataset.path='/'+file;
   if(${mode==='direct'})location.href='/'+file;
   else if(${mode==='slowPrompt'}){
    loadingPrompt.hidden=false;
    setTimeout(()=>{loadingPrompt.hidden=true;permission.hidden=false},650);
   }else permission.hidden=false;
  }
 </script>`;
}

for(const [mode,title] of [
 ['ok','Chromium 从 OSMU 登录到保存本次服务日志，跳过旧任务并等待本人授权'],
 ['wrongRange','Chromium 平台忽略指定时间时，既不下载默认时段也不取同一指定时段的旧包'],
 ['calendar','Chromium 无头英文采集读取独立统计，设置日历、二次确认、刷新后授权下载同源 Blob'],
 ['warning','Chromium 中文无头采集识别比网关快 82 秒的两小时默认日历，授权后按同源响应核对通用 Blob 名'],
 ['wrongFile','Chromium 无头采集拒绝同源 Blob 中毫秒不同的任务包名'],
 ['disabled','Chromium 无头采集在授权已勾选但下载仍被禁用时不强行确认'],
 ['checked','Chromium 无头采集不重复勾选已确认的书面授权'],
 ['direct','Chromium 无头采集可在没有确认弹窗时直接保存下载'],
 ['notice','Chromium 收起遮挡运行日志和下载链接的中英文异常通知后只提交、下载一次'],
 ['unsafeNotice','Chromium 不把涉及下载授权的异常通知当作普通提醒'],
 ['formNotice','Chromium 不自动确认带有交互表单的嵌套异常通知'],
 ['ambiguousNotice','Chromium 不点击含多个确认按钮的异常通知'],
 ['slowPrompt','Chromium 等待延迟加载的授权弹窗，期间不重复点击下载'],
 ['unrelated','Chromium 无头采集遇到无关弹窗不勾选或确认']
] as const)
test(title,
 {skip:executablePath?false:'未安装测试用 Chromium'},async t=>{
 const en=mode==='calendar',wrongRange=mode==='wrongRange',unattended=mode!=='ok'&&!wrongRange;
 const {service,start,end,created}=en?english:chinese;
 const zone=process.env.TZ;
 process.env.TZ='Asia/Shanghai';
 t.after(()=>{if(zone===undefined)delete process.env.TZ;else process.env.TZ=zone;});
 // Keep the platform, HTTP gateway and client clocks independent of Chromium startup time.
 const server=Date.parse(created.replace(' ','T')+(en?'+08:00':'Z'))-(mode==='warning'?82000:0);
 t.mock.timers.enable({apis:['Date'],now:server+(en?2420:0)});
 const root=mkdtempSync(join(tmpdir(),'osmu-collection-')),path=join(root,'0.zip');
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const browser=await chromium.launch({headless:true,executablePath:executablePath!});
 t.after(()=>browser.close());
 const context=await browser.newContext({acceptDownloads:true}),page=await context.newPage();
 const range=wrongRange?'2026-12-23 23:24:04 至 2026-12-24 01:24:04':start+(en?' to ':' 至 ')+end;
 const archive=Buffer.from(zipSync({'current.log':Buffer.from('fixture')}));
 const posts:unknown[]=[],downloads:string[]=[],events:string[]=[],states:string[]=[],actions:string[]=[],messages:string[]=[];
 const selected:SelectionCounts[]=[];
 page.on('console',message=>{if(message.type()==='debug')actions.push(message.text());});
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!=='https://management.invalid')return route.abort();
  if(url.pathname==='/adminhomeui/index.html')return route.fulfill({contentType:'text/html',body:portal(range,mode)});
  if(url.pathname==='/tasks'&&req.method()==='POST'){
   posts.push(req.postDataJSON());
   return route.fulfill({headers:{Date:new Date(server).toUTCString()},body:'ok'});
  }
  if(url.pathname.endsWith('.zip')||url.pathname==='/archive'){
   downloads.push(url.pathname);
   const name=url.pathname==='/archive'?currentFile:url.pathname.slice(1);
   return route.fulfill({contentType:'application/zip',headers:{'Content-Disposition':'attachment; filename="'+name+'"'},body:archive});
  }
  return route.abort();
 });
 const launch=t.mock.method(chromium,'launch',async()=>browser);
 t.mock.method(browser,'newContext',async()=>context);
 t.mock.method(context,'newPage',async()=>page);
 const delay=timers.setTimeout;
 t.mock.method(timers,'setTimeout',(ms:number)=>delay(Math.min(ms,30)));
 const run=collect({url:'https://management.invalid',username:'fixture',password:'fixture',services:[service],start,end,unattended,
  signal:AbortSignal.timeout(30000),path:()=>path,update:(_,state,message)=>{states.push(state);messages.push(message);},
  diagnose:(_,stage,code,counts)=>{
   events.push(stage+'/'+code);
   if(stage==='选择采集对象'&&code==='success'&&counts)selected.push(counts);
  }});
 if(mode==='ok'){
  // Exercise the collector's explicit interactive mode independently of the job routes.
  const permission=page.getByRole('checkbox',{name:'已获得客户书面授权'});
  await permission.waitFor({timeout:20000}).catch(error=>assert.fail(String(error)+' '+events.join(',')));
  assert.equal(await permission.isChecked(),false);
  assert.equal(states.at(-1),'authorization');
  assert.deepEqual(downloads,[]);
  await permission.check();
  await page.getByRole('button',{name:'是',exact:true}).click();
 }
 await run;
 const options=launch.mock.calls[0]?.arguments[0];
 assert.equal(launch.mock.callCount(),1);
 assert.equal(options?.headless,unattended);
 assert.equal(options?.channel,unattended?'chrome':'msedge');
 assert.equal(states.includes('authorization'),mode==='ok',events.join(','));
 if(en){
  assert.deepEqual(selected,[{before:307,total:3,picked:3}],events.join(','));
  assert.ok(events.includes('设置采集时间/time_panel'));
  assert.ok(events.includes('核对创建提示/history_clock_calendar'),events.join(','));
  assert.ok(!events.includes('核对创建提示/manual'));
  assert.ok(messages.some(message=>message.includes('50%')),events.join(','));
  assert.deepEqual(posts,[{range:[start,end],controls:[
   [true,'2026-12-24 09:16:40',start],[true,'2026-12-24 11:16:40',end]
  ]}]);
 }else assert.deepEqual(posts,[[start,end]]);
 if(wrongRange||mode==='unrelated'||mode==='disabled'){
  assert.equal(states.at(-1),'failed',events.join(','));
  if(wrongRange)assert.ok(events.includes('等待采集完成/range_mismatch'));
  else if(mode==='disabled')assert.ok(events.includes('等待下载授权/download_disabled'),events.join(','));
  else assert.ok(events.some(event=>event.endsWith('/download_prompt')),events.join(','));
  assert.deepEqual(actions,wrongRange?[]:mode==='disabled'?['request','toggle']:['request']);
  assert.ok(!existsSync(path));
  assert.deepEqual(downloads,[]);
  return;
 }
 const clicks=mode==='direct'?[]:mode==='checked'?['confirm']:['toggle','confirm'];
 assert.deepEqual(actions,[...(mode==='notice'?['close-login','close-history']:[]),
  ...(en?['filter','refresh','refresh','refresh']:[]),'request',...(en?['ignored-span']:[]),...clicks]);
 assert.deepEqual(downloads,[en||mode==='warning'||mode==='wrongFile'?'/archive':'/'+currentFile]);
 if(mode==='wrongFile'){
  assert.equal(states.at(-1),'failed',events.join(','));
  assert.ok(events.includes('核对下载文件/file_mismatch'),events.join(','));
  assert.equal(existsSync(path),false);
  return;
 }
 assert.equal(states.at(-1),'downloaded',events.join(','));
 assert.ok(events.includes('选择显示方式/service_mode'));
 assert.ok(events.includes('核对创建提示/success'));
 if(!unattended)assert.ok(events.includes('等待采集完成/history_utc'));
 if(en||mode==='warning')assert.ok(events.includes('核对下载文件/download_blob'),events.join(','));
 if(mode==='warning'){
  assert.ok(events.includes('核对创建提示/history_clock_drift'),events.join(','));
  assert.ok(events.includes('核对下载文件/download_generic'),events.join(','));
 }
 assert.deepEqual(readFileSync(path),archive);
});

const productForm=`
<div class="eui_paging"><button class="eui_selectCom">20</button></div>
<div class="eui_selectCom" hidden>wrong</div>
<script>
 const picker=document.createElement('button'), menu=document.createElement('div');
 picker.className='eui_selectCom';
 // The server silently ignores ?product=... and always opens the empty product.
 picker.textContent='MAE-0';
 panel.prepend(picker,menu);
 const list=document.querySelector('.eui_doubleSelect'),search=list.querySelector('input');
 const item=document.createElement('li');
 list.appendChild(item);
 function resetProduct(name){
  picker.textContent=name;
  menu.replaceChildren();
  search.value=item.textContent='';
  stats.textContent='总计: '+(name==='MAE-0'?0:377)+'，已选: 01/4';
 }
 resetProduct('MAE-0');
 picker.onclick=()=>{
  for(const name of ['MAE-0','MAE-1','MAE-2','MAE-3','MAE-4']){
   if(name===picker.textContent)continue;
   const option=document.createElement('div');
   option.className='eui_popup_option';
   option.textContent=name;
   option.onclick=()=>resetProduct(name);
   menu.appendChild(option);
  }
 };
 document.onkeydown=e=>{if(e.key==='Escape')menu.replaceChildren()};
 search.onkeydown=e=>{
  if(e.key!=='Enter')return;
  const hit=search.value==='${chinese.service}'&&picker.textContent!=='MAE-3';
  filterService();
  item.textContent=search.value+(hit?'-pod':'2-pod');
 };
 if(localStorage.getItem('session')){login.hidden=true;tab.hidden=false;}
 document.querySelector('.loginformbutton').addEventListener('click',()=>{
  console.debug('login');localStorage.setItem('session','yes');
 });
 move.addEventListener('click',()=>{
  console.debug('move:'+picker.textContent);
  if(picker.textContent==='MAE-4')picker.textContent='mae-4';
 });
 submitTask.addEventListener('click',()=>console.debug('submit:'+picker.textContent));
</script>`;
test('Chromium 在一次登录中依次采集所有命中产品，排除分页、空产品和子串，切换产品时禁止错采',
 {skip:executablePath?false:'未安装测试用 Chromium'},async t=>{
 const {service,start,end,created}=chinese,range=start+' 至 '+end;
 const server=Date.parse(created.replace(' ','T')+'Z');
 t.mock.timers.enable({apis:['Date'],now:server});
 const root=mkdtempSync(join(tmpdir(),'osmu-products-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const browser=await chromium.launch({headless:true,executablePath:executablePath!});
 t.after(()=>browser.close());
 const archive=Buffer.from(zipSync({'current.log':Buffer.from('fixture')}));
 const context=await browser.newContext({acceptDownloads:true}),open=context.newPage.bind(context);
 const events:string[]=[],posts:string[]=[],downloads:string[]=[];
 t.mock.method(chromium,'launch',async()=>browser);
 t.mock.method(browser,'newContext',async()=>context);
 const pages=t.mock.method(context,'newPage',async()=>{
  const page=await open();
  page.on('console',message=>{if(message.type()==='debug')events.push(message.text());});
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.pathname==='/adminhomeui/index.html')
    return route.fulfill({contentType:'text/html',body:portal(range,'direct')+productForm});
   if(url.pathname==='/tasks'&&req.method()==='POST'){
    posts.push(req.url());
    return route.fulfill({headers:{Date:new Date(server).toUTCString()},body:'ok'});
   }
   if(url.pathname==='/'+currentFile){
    downloads.push(url.pathname);
    return route.fulfill({contentType:'application/zip',headers:{'Content-Disposition':'attachment; filename="'+currentFile+'"'},body:archive});
   }
   return route.abort();
  });
  return page;
 });
 const delay=timers.setTimeout;
 t.mock.method(timers,'setTimeout',(ms:number)=>delay(Math.min(ms,5)));
 const updates:string[]=[],files:string[]=[],names:string[][]=[];
 await collect({url:'https://management.invalid',username:'fixture',password:'fixture',services:[service],start,end,unattended:true,
  signal:AbortSignal.timeout(300000),products:available=>{names.push(available);return available;},
  path:(i,name)=>{files.push(i+':'+name);return join(root,i+'.zip');},
  update:(i,state)=>{if(state!=='running')updates.push(i+':'+state);}
 });
 assert.deepEqual(names,[['MAE-0','MAE-1','MAE-2','MAE-3','MAE-4']]);
 assert.deepEqual(updates,['0:skipped','1:downloaded','2:downloaded','3:skipped','4:failed']);
 assert.deepEqual(events,['login','move:MAE-1','submit:MAE-1','request','move:MAE-2','submit:MAE-2','request','move:MAE-4']);
 assert.deepEqual(files,['1:'+currentFile,'2:'+currentFile]);
 assert.deepEqual(readFileSync(join(root,'1.zip')),archive);
 assert.deepEqual(readFileSync(join(root,'2.zip')),archive);
 assert.equal(pages.mock.callCount(),5);
 assert.equal(posts.length,2);
 assert.equal(downloads.length,2);
});
