import {constants,existsSync} from 'node:fs';
import {copyFile,stat,unlink} from 'node:fs/promises';
import timers from 'node:timers/promises';
import {archiveResponse,archiveStatus,verifyDownload,type ArchiveResponse} from './download.js';
import {chooseProduct,ProductMismatch,readProducts,sameProducts,verifyProduct} from './products.js';
import type {Browser,CDPSession,Download,LaunchOptions,Locator,Page,Response} from 'playwright-core';
import {creationWindow,fillCollectionTime,initialClock,timeMatches,usesUtcClock,wallStamp,wallTime,
 type ClockCode,type InitialClock,type TimeEditCode} from './time.js';

export const maxArchiveBytes=512*1024*1024;
export type CollectionStage='启动浏览器'|'初始化会话'|'打开采集页面'|'检查管理面会话'|'登录管理面'|'打开运行日志'|'选择服务日志'|'选择显示方式'|
 '核对产品'|'搜索采集对象'|'选择采集对象'|'设置采集时间'|'核对采集参数'|'提交采集任务'|'核对创建提示'|
 '等待采集完成'|'定位下载链接'|'点击下载'|'等待下载授权'|'核对下载文件'|'保存日志包';
const failureHints={
 multiple_matches:'发现多个可见的同名控件，请检查页面是否重复打开。',
 blocked:'目标控件被遮挡，请检查 OSMU 是否有额外提示。',
 not_editable:'控件不可编辑，请检查页面是否加载完成。',
 closed:'OSMU 浏览器或会话已关闭。',
 navigating:'页面正在跳转或控件已被替换，请核对当前页面。',
 timeout:'等待页面或控件响应超时，请检查 OSMU 服务和网络。',
 disk_full:'本地磁盘空间不足。',file_denied:'本地文件被占用或无写入权限。',
 file_missing:'本地临时文件或目录不存在。',file_exists:'目标文件已存在，未覆盖。',
 download_failed:'浏览器未能完成下载，请检查下载权限或浏览器的拦截提示。',
 unexpected:'出现未识别的异常，请按任务编号查看 OSMU 采集诊断日志。'
};
export type SelectionCounts={total:number;picked:number;before?:number};
export type DiagnosticCode=keyof typeof failureHints|WebProbeFailure|'start'|'success'|'manual'|'service_mode'|'pod_mode'|'search_retry'|
 'search_unfiltered'|'list_loading'|'counts_missing'|'count_mismatch'|'transfer_unavailable'|
 'rejected'|'skipped'|'product_mismatch'|'task_mismatch'|'range_mismatch'|'history_missing'|'file_mismatch'|'no_receipt'|
 'history_opened'|'history_utc'|'history_poll'|'history_refresh'|'history_unmatched'|'history_progress'|
 'history_snapshot'|'history_no_snapshot'|'history_delta'|ClockCode|
 'download_origin'|'download_blob'|'download_renamed'|'download_generic'|'download_multiple'|'download_size'|'download_invalid_zip'|
 'headless'|'session_reused'|'download_prompt'|'download_disabled'|'download_confirmed'|'unknown_prompt'|TimeEditCode;
type Step=(stage:CollectionStage,code?:DiagnosticCode,counts?:SelectionCounts)=>void;
export type Collector=(input:{
 url:string;username:string;password:string;services:string[];start:string;end:string;
 unattended?:boolean;signal:AbortSignal;path:(index:number,filename?:string)=>string;
 products?:(available:string[])=>(string|undefined)[];
 diagnose?:(index:number,stage:CollectionStage,code:DiagnosticCode,counts?:SelectionCounts)=>void;
 update:(index:number,state:'running'|'authorization'|'skipped'|'failed'|'downloaded',message:string)=>void;
})=>Promise<void>;
type Input=Parameters<Collector>[0];
type Login=Pick<Input,'url'|'username'|'password'|'signal'|'unattended'>;
export type WebLogin=Login&{channel:'management'|'business'};
export type WebProbeFailure='web_origin'|'web_pin'|'web_browser'|'web_certificate'|'web_tls'|'web_timeout'|
 'web_http_auth'|'web_http_denied'|'web_http_missing'|'web_http_limit'|'web_http_server'|'web_http_client'|
 'web_dns'|'web_refused'|'web_connection'|'web_form'|'web_auth'|'web_unverified'|'web_login';

class CollectionError extends Error {
 constructor(message:string,readonly skip=false,readonly code:DiagnosticCode=skip?'skipped':'rejected',readonly counts?:SelectionCounts){super(message);}
}
class AccessError extends CollectionError {
 constructor(message:string,readonly reason:WebProbeFailure='web_login',code:DiagnosticCode=reason){super(message,false,code);}
}
// Only classify locally. Playwright call logs can include credentials, page
// text and URLs, so neither the error object nor its strings may be persisted.
function failureCode(error:unknown):keyof typeof failureHints{
 if(!(error instanceof Error))return 'unexpected';
 if('code' in error){
  switch(error.code){
   case 'ENOSPC':return 'disk_full';
   case 'EACCES':case 'EPERM':case 'EBUSY':return 'file_denied';
   case 'ENOENT':return 'file_missing';
   case 'EEXIST':return 'file_exists';
  }
 }
 const text=error.message;
 if(/strict mode violation/i.test(text))return 'multiple_matches';
 if(/target .*closed|page (?:has been )?closed|browser has been closed/i.test(text))return 'closed';
 if(/intercepts pointer events|obscured by/i.test(text))return 'blocked';
 if(/not editable|not an? .*input.*element/i.test(text))return 'not_editable';
 if(/execution context was destroyed|detached from|not attached to/i.test(text))return 'navigating';
 if(error.name==='TimeoutError'||/timeout \d+ms exceeded/i.test(text))return 'timeout';
 if(/^download\.(?:path|saveAs):/i.test(text))return 'download_failed';
 return 'unexpected';
}
const noLogs=()=>new CollectionError('指定时间范围内无日志，已跳过。',true);
const mismatch=()=>new CollectionError('无法核对本次采集任务，未下载文件。',false,'task_mismatch');
function rangeKey(value:string){
 return wallTime(value).replace(/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\s*(?:[-~～–—至到]|to)\s*(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)$/i,'$1~$2');
}
function sameRange(value:string,{start,end}:Pick<Input,'start'|'end'>){
 return rangeKey(value)===start+'~'+end;
}
const pause=(ms:number,signal:AbortSignal)=>timers.setTimeout(ms,undefined,{signal});
const emptyLogs=/(?:无|没有|未找到|不存在|未查询到|未采集到|未收集到)(?:可采集的?|相关|匹配的|任何|对应的)?日志|\bno (?:matching |available |corresponding )?logs?\b/i;
const emptyList=/(?:暂无|没有|未查询到|未找到|无)(?:匹配的?|对应的?)?(?:记录|数据|结果|服务|对象|Pod)|\bno (?:matching )?(?:records?|data|results?|services?|pods?|objects?)\b/i;
const dialogSelector='.eui-message-dialog-pro:visible,.eui-dialog:visible,[role=dialog]:visible,[class*="message-dialog"]:visible,[class*="modal"]:visible';
const permission=/授权|书面|同意|许可|下载|authori[sz]|consent|permission|approval|download|agree/i;
const success=/^(?:采集成功|任务成功|成功|已完成|采集完成|完成|success(?:ful)?|succeed(?:ed)?|completed|finish(?:ed)?)$/i;
const failed=/失败|异常|取消|中止|终止|fail|error|exception|cancel|abort|unsuccessful/i;
const serviceName=/^[a-z0-9\u3400-\u9fff][a-z0-9\u3400-\u9fff._-]{0,127}$/i;
const wholeService=(name:string)=>new RegExp('(?:^|[^a-z0-9_.])'+name.replace(/\./g,'\\.')+'(?=$|[^a-z0-9_.])','i');

function originOf(url:string){
 if(!URL.canParse(url))throw new CollectionError('请检查 OSMU 管理面地址。');
 const parsed=new URL(url);
 if(parsed.protocol!=='https:'||parsed.username||parsed.password)throw new CollectionError('请使用 HTTPS 管理面地址。');
 return parsed.origin;
}
function onOrigin(url:string,origin:string){
 if(!URL.canParse(url))return false;
 const parsed=new URL(url);
 return parsed.origin===origin&&!parsed.username&&!parsed.password;
}
type BrowserPurpose='probe'|'collection'|'unattended';
type BrowserSession={browser:Browser;ignoreHTTPSErrors:boolean;acceptDownloads:boolean;headless:boolean};
async function launch(signal:AbortSignal,purpose:BrowserPurpose):Promise<BrowserSession>{
 const headless=purpose!=='collection';
 const configured=purpose!=='probe'?process.env.OPS_OSMU_TLS_SPKI_SHA256?.trim():undefined;
 const pins=configured?configured.split(',').map(value=>value.trim()):[];
 if(pins.some(pin=>!/^[a-zA-Z0-9+/]{43}=$/.test(pin)||Buffer.from(pin,'base64').toString('base64')!==pin))
  throw new AccessError('OSMU 公钥指纹配置无效。','web_pin');
 const {chromium}=await import('playwright-core');
 const candidates:LaunchOptions[]=(headless?['chrome','msedge']:['msedge','chrome']).map(channel=>({channel}));
 if(purpose==='unattended'){
  candidates.push({}); // Playwright Chromium, if installed.
  if(process.platform==='linux'&&existsSync('/usr/bin/chromium'))candidates.push({executablePath:'/usr/bin/chromium'});
 }
 for(const candidate of candidates){
  signal.throwIfAborted();
  try{
   const browser=await chromium.launch({...candidate,chromiumSandbox:true,headless,timeout:15000,
    args:pins.length?['--ignore-certificate-errors-spki-list='+pins.join(',')]:[]});
   // The explicit SPKI exceptions must never be overridden by the context.
   return {browser,headless,ignoreHTTPSErrors:pins.length===0,acceptDownloads:purpose!=='probe'};
  }catch{/* Do not surface browser diagnostics, URLs or launch arguments. */}
 }
 throw new CollectionError(purpose==='unattended'?'无法启动 OSMU 浏览器，请检查本机 Chrome、Edge 或 Chromium。':
  '无法启动 OSMU 浏览器，请检查本机 Edge 或 Chrome。');
}

// Chromium's request interception also sees every hop of a redirect chain,
// including a redirect that resends a login POST. Never send it off-origin.
async function restrict(page:Page,origin:string){
 const cdp=await page.context().newCDPSession(page);
 cdp.on('Fetch.requestPaused',({requestId,request})=>{
  const action=onOrigin(request.url,origin)?cdp.send('Fetch.continueRequest',{requestId}):
   cdp.send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
  void action.catch(()=>page.close().catch(()=>{}));
 });
 await cdp.send('Page.enable');
 await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]});
 return cdp;
}
function navigationFailure(error:unknown):WebProbeFailure{
 if(!(error instanceof Error))return 'web_connection';
 // Inspect Chromium's error identifier only. URL, call log and other raw
 // diagnostics must never become a stored reason or appear in a response.
 const message=error.message.replace(/^page\.goto:\s*/,'');
 const code=/^(?:net::)?((?:ERR_|SSL_ERROR_)[A-Z0-9_]+)\b/.exec(message)?.[1];
 if(code?.startsWith('ERR_CERT_')||code?.startsWith('ERR_CERTIFICATE_'))return 'web_certificate';
 if(code?.startsWith('ERR_SSL_')||code?.startsWith('SSL_ERROR_'))return 'web_tls';
 if(error.name==='TimeoutError'||/^Timeout \d+ms exceeded\b/.test(message)||
  code==='ERR_CONNECTION_TIMED_OUT'||code==='ERR_TIMED_OUT')return 'web_timeout';
 if(code==='ERR_NAME_NOT_RESOLVED'||code==='ERR_NAME_RESOLUTION_FAILED')return 'web_dns';
 if(code==='ERR_CONNECTION_REFUSED')return 'web_refused';
 if(code==='ERR_BLOCKED_BY_CLIENT')return 'web_origin';
 return 'web_connection';
}

const managementEntry='/adminhomeui/index.html#/data-collection';
const formEntry=(product?:string)=>managementEntry+(product?'?product='+encodeURIComponent(product):'');
// OSMU can keep a hidden copy of the login button in the DOM. Filter before
// Playwright's strict match, and never pick the first of two visible controls.
const userField='#username:visible',passwordField='#value:visible',loginButton='div.loginformbutton:visible';
const logTab='#run-log-tab:visible',podMode='#show-type_radio_1:visible';
const formControls=[userField,passwordField,loginButton];

function checkLoginOrigin(page:Page,origin:string,signal:AbortSignal){
 signal.throwIfAborted();
 if(!onOrigin(page.url(),origin))throw new AccessError('OSMU 登录页面地址不匹配，本批已停止。','web_origin');
}

function httpFailure(status:number):WebProbeFailure{
 return status===401?'web_http_auth':status===403?'web_http_denied':status===404?'web_http_missing':
  status===429?'web_http_limit':status>=500?'web_http_server':'web_http_client';
}

// Both planes may have a custom entry, the management portal or only a root
// redirect. Do not carry tokens from a pasted URL into a background probe.
export function probeAddress(url:URL){
 const route=/^#\/[\w./-]*$/.test(url.hash)?url.hash:'';
 return url.origin+url.pathname+route;
}

async function openLoginForm(page:Page,origin:string,input:Login,alreadyTriedLogPage=false){
 const url=new URL(input.url);
 const entries=new Set<string>();
 const configured=probeAddress(url);
 if(configured!==origin+'/')entries.add(configured);
 entries.add(origin+managementEntry);
 entries.add(origin+'/');
 if(alreadyTriedLogPage)entries.delete(origin+managementEntry);
 let failure:WebProbeFailure='web_form';
 for(const entry of entries){
  input.signal.throwIfAborted();
  let response;
  try{response=await page.goto(entry,{waitUntil:'domcontentloaded',timeout:30000});}
  catch(error){
   failure=navigationFailure(error);
   if(failure==='web_timeout'||failure==='web_connection')continue;
   break;
  }
  checkLoginOrigin(page,origin,input.signal);
  if(response&&response.status()>=400){
   failure=httpFailure(response.status());
   if(failure==='web_http_limit')break;
   continue;
  }
  try{
   await Promise.all(formControls.map(selector=>page.locator(selector).waitFor({state:'visible',timeout:8000})));
   return;
  }catch{failure='web_form';}
 }
 throw new AccessError('未能打开 OSMU 登录入口。',failure);
}

const credentialRejection=/密码(?:错误|不正确)(?!时|的情况下)|(?:账号|帐号|账户|用户名)或密码(?:有误|无效)|\b(?:invalid|incorrect) (?:credentials|user(?:name)?|password)\b/i;
const authenticationFailure=/认证失败|身份验证失败|\bauthentication failed\b/i;
const rejection=new RegExp(credentialRejection.source+'|'+authenticationFailure.source,'i');
const loginOrError=/(?:login|sign[-_]?in|\/(?:error|forbidden|unauthorized|denied|40[134]|5\d\d)(?:[/.?#]|$))/i;

function pageRoute(address:string){
 const url=new URL(address);
 return url.pathname+url.hash.split('?')[0];
}

function loginMarker(page:Page){
 return page.locator(logTab).or(
  page.locator('button:visible,a:visible,[role=button]:visible,[role=menuitem]:visible')
   .filter({hasText:/^\s*(?:退出登录|退出系统|注销|注销登录|log\s*out|sign\s*out)\s*$/i})
 ).first();
}

// Only retain matching lines for this attempt. Never persist page contents.
function rejectionLines(text:string){
 return text.split(/[\r\n]+/).map(line=>line.trim()).filter(line=>rejection.test(line)&&
  !/^(?:上次|上一次|最近一次)(?:登录)?(?:认证|身份验证)失败(?:时间|日期|记录)/.test(line));
}
async function probeText(page:Page){
 return page.locator('body').innerText({timeout:500}).catch(()=>'');
}

async function verifyProbe(page:Page,origin:string,signal:AbortSignal,before:string,landing:{status:number},initial:Set<string>){
 const marker=loginMarker(page);
 const form=page.locator(formControls.join(',')).first();
 const alert=page.locator('[role=alert]:visible,[aria-live=assertive]:visible').filter({hasText:rejection}).first();
 const menu=page.locator('nav:visible,[role=navigation]:visible,[role=menubar]:visible').first();
 const entry=pageRoute(before);
 let previous='',deniedAt='';
 for(let i=0;i<30;i++){
  await page.waitForTimeout(500);
  checkLoginOrigin(page,origin,signal);
  const current=page.url(),route=pageRoute(current);
  const text=await probeText(page);
  const visible=await form.isVisible();
  const signedIn=!visible&&await marker.isVisible();
  const changed=route!==entry&&!loginOrError.test(route);
  // The business dashboard can show authentication alarms as ordinary data.
  // A URL alone is not evidence that the login completed.
  const portal=changed&&new URL(current).pathname==='/ossfacewebsite/index.html';
  const dashboard=!visible&&portal&&await menu.isVisible();
  const errors=rejectionLines(text).filter(line=>!visible||!initial.has(line));
  const explicit=errors.length>0&&(errors.some(line=>credentialRejection.test(line)||/登录失败/.test(line))||await alert.isVisible());
  checkLoginOrigin(page,origin,signal);
  if(current!==page.url()){previous='';continue;}
  if(landing.status>=400)throw new AccessError('无法打开登录后的页面。',httpFailure(landing.status));
  // A transient notice can precede the actual portal redirect. Observe this
  // single submission until it settles, never click again or accept a mere
  // disappearance of the notice as a successful login.
  if(explicit)throw new AccessError('网页认证失败。','web_auth');
  if(errors.length&&!signedIn&&!dashboard){deniedAt=route;previous='';continue;}
  if(visible||loginOrError.test(route)){previous='';continue;}
  if(deniedAt&&!signedIn&&!dashboard&&!(portal&&deniedAt!==route)){previous='';continue;}
  if(signedIn||(changed&&text.trim())){
   if(current===previous)return;
   previous=current;
  }else previous='';
 }
 if(deniedAt)throw new AccessError('网页认证失败。','web_auth');
 throw new AccessError('未确认网页登录结果。','web_unverified');
}

async function openLogPage(page:Page,origin:string,signal:AbortSignal,product?:string){
 let response;
 // Chromium can reject goto() for a 404 with an empty response body.
 // Only a confirmed same-origin document response permits this fallback.
 let missing=false;
 const observe=(res:Response)=>{
  if(res.request().isNavigationRequest()&&res.frame()===page.mainFrame())
   missing=res.status()===404&&onOrigin(res.url(),origin);
 };
 page.on('response',observe);
 try{response=await page.goto(origin+formEntry(product),{waitUntil:'domcontentloaded',timeout:30000});}
 catch(error){
  if(missing&&error instanceof Error&&error.message.includes('net::ERR_HTTP_RESPONSE_CODE_FAILURE')){
   // Let the browser commit its internal error page before opening the portal.
   await page.waitForURL(url=>url.protocol==='chrome-error:',{waitUntil:'commit',timeout:3000}).catch(()=>{});
   signal.throwIfAborted();
   return false;
  }
  const reason=navigationFailure(error);
  if(reason==='web_certificate'||reason==='web_tls')
   throw new AccessError('管理面证书验证失败，请检查信任链或预置公钥指纹，本批已停止。',reason);
  throw new AccessError('无法连接 OSMU 管理面，本批已停止。',reason);
 }finally{page.off('response',observe);}
 checkLoginOrigin(page,origin,signal);
 if(response?.status()===404)return false;
 if(response&&response.status()>=400)throw new AccessError('无法连接 OSMU 管理面，本批已停止。',httpFailure(response.status()));
 return page.locator(logTab+','+userField).first().waitFor({timeout:30000})
  .then(()=>true,()=>false);
}

async function signIn(page:Page,origin:string,input:Login,session:{submitted:boolean},purpose:'probe'|Step,product?:string){
 const probe=purpose==='probe';
 if(probe)await openLoginForm(page,origin,input);
 else if(!await openLogPage(page,origin,input.signal,product)){
  // Some installations expose the log route only after a portal login.
  if(session.submitted)throw new AccessError('未找到 OSMU 登录表单或运行日志页，本批已停止。','web_form');
  await openLoginForm(page,origin,input,true);
 }
 const unattended=!probe&&input.unattended;
 if(unattended)await pause(3000,input.signal);
 let first=Date.now();
 const tab=page.locator(logTab);
 const check=()=>checkLoginOrigin(page,origin,input.signal);
 check();
 const needsLogin=probe||!await tab.isVisible();
 if(needsLogin&&session.submitted){
  // A new page can briefly render the sign-in form while checking its session.
  await tab.waitFor({timeout:10000}).catch(()=>{throw new AccessError('OSMU 会话已失效，本批已停止，未重复登录。');});
 }else if(needsLogin){
  if(!probe)purpose('登录管理面');
  session.submitted=true;
  let submitted=false;
  try{
   await page.locator(userField).fill(input.username);
   check();
   await page.locator(passwordField).fill(input.password);
   // The OSMU form debounces password input even when its submit control is visible.
   await page.waitForTimeout(500);
   const initial=new Set(probe?rejectionLines(await probeText(page)):[]);
   check();
   const before=page.url(),landing={status:0};
   if(probe)page.on('response',response=>{
    if(response.request().isNavigationRequest()&&response.frame()===page.mainFrame())landing.status=response.status();
   });
   await page.locator(loginButton).click();
   submitted=true;
   first=Date.now();
   if(unattended)await pause(8000,input.signal);
   if(probe)await verifyProbe(page,origin,input.signal,before,landing,initial);
   else{
    await loginMarker(page).waitFor({timeout:30000});
    check();
    // A signed-in portal is not a log page. Reuse its session, never resubmit.
    if(!await tab.isVisible()&&pageRoute(page.url())!==managementEntry&&
       !await page.locator(formControls.join(',')).first().isVisible()){
     if(!await openLogPage(page,origin,input.signal,product))
      throw new AccessError('未找到 OSMU 登录表单或运行日志页，本批已停止。','web_form');
    }
    await tab.waitFor({timeout:30000});
   }
  }catch(error){
   if(error instanceof AccessError)throw error;
   const code=failureCode(error);
   if(!probe&&code!=='unexpected')
    throw new AccessError('登录管理面失败，'+failureHints[code],submitted?'web_unverified':'web_form',code);
   throw new AccessError('OSMU 登录未成功，请核实管理面账号和登录状态，本批已停止。',submitted?'web_unverified':'web_form');
  }
 }
 check();
 return first;
}
async function dismissReminder(page:Page,signal?:AbortSignal){
 const extra=signal?',[class*="dialog"]:visible':'';
 const dialogs=page.locator(dialogSelector+',[class*="drawer"]:visible'+extra)
  .filter({hasText:/稍后提醒|Remind me after/i,hasNotText:permission});
 const ok=/^\s*(?:确定|OK)\s*$/i;
 const reminder=dialogs.getByRole('button',{name:ok}).or(dialogs.locator('button:visible').filter({hasText:ok}));
 if(await reminder.count()===1){
  signal?.throwIfAborted();
  await reminder.click();
  if(signal)await pause(1000,signal);
 }
 if(!signal)return;
 // A fixed exception notice can cover the last row's download link. Check
 // the outer notice, not a nested title/body that omits its other controls.
 const notice=page.locator('[class*="exception-notice"]:not([class*="exception-notice"] *):visible')
  .filter({hasText:/异常通知|exception/i,hasNotText:permission,
   hasNot:page.locator('input,select,textarea,[role=checkbox],.eui_checkbox,.ah-download-confirm-dialog-checkbox,.warn-information-download-dialog-check-box')});
 if(await notice.count()!==1)return;
 const dismiss=notice.locator('button:visible').filter({hasText:ok});
 if(await dismiss.count()===1&&await dismiss.isEnabled()){
  signal.throwIfAborted();
  await dismiss.click();
  await pause(1000,signal);
 }
}
async function runLogTab(page:Page,signal:AbortSignal,step:Step,first?:number){
 step('打开运行日志');
 await dismissReminder(page,first===undefined?undefined:signal);
 await page.locator(logTab).click();
 if(first!==undefined)await pause(3000,signal);
 step('选择服务日志');
 await page.locator('#log-type_radio_1:visible').click();
 const initial=first===undefined?undefined:await initialClock(page,first);
 // The optional Pod mode is rendered asynchronously after choosing service logs.
 step('选择显示方式');
 const pods=page.locator(podMode);
 await pause(1000,signal);
 if(await pods.isVisible()){
  await pods.click();
  await pause(initial?2000:500,signal);
  step('选择显示方式','pod_mode');
 }else step('选择显示方式','service_mode');
 return initial;
}

// Only statistics cross the browser boundary. EUI can render one shared
// footer, or a separate footer for each side of the transfer control.
export async function listCounts(control:Locator,after:boolean){
 return control.evaluate((button,after)=>{
  let root=button.closest<HTMLElement>('.eui_doubleSelect')??button.parentElement;
  while(root&&root!==document.body&&!root.querySelector('#run-log-tab, input.eui-datepicker-input')){
   const footers=Array.from(root.querySelectorAll<HTMLElement>('.eui_doubleSelect_footer,footer'))
    .filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden');
   // Pick the pane before extracting either value. A missing number on
   // the left must never be filled from the right-hand counter.
   const text=footers.at(after?-1:0)?.innerText??root.innerText;
   if(/总计|Total/i.test(text)&&/已选|Selected/i.test(text)){
    // The page indicator may be glued to the selected count, e.g. 41/1
    // means four selected on page one of one.
    const pane=text.split(/(?=总计|total\b)/i).filter(v=>/^(?:总计|total\b)/i.test(v)).at(after?-1:0)??text;
    const summary=pane.replace(/((?:已选(?:择)?|selected(?:\s+records)?)\s*[:：]?\s*\d+)1\s*\/\s*[1-9]\d*\b/i,'$1 ');
    return {total:Number(summary.match(/(?:总计|total(?:\s+records)?)\s*[:：]?\s*(\d+)/i)?.[1]),
     picked:Number(summary.match(/(?:已选(?:择)?|selected(?:\s+records)?)\s*[:：]?\s*(\d+)/i)?.[1]),
     busy:!!root.closest('[aria-busy=true]')||!!root.querySelector('[aria-busy=true]')};
   }
   if(footers.length)break;
   root=root.parentElement;
  }
  return {total:NaN,picked:NaN,busy:false};
 },after);
}

// In unattended mode EUI may render the counters outside the transfer
// control. The first doubleSelect can even be a hidden template. Read only
// the numeric summary, never return service names or page text to Node.
export async function pageListCounts(page:Page,after:boolean){
 return page.locator('body').evaluate((body,after)=>{
  const candidates:{total:number;picked:number;inside:boolean}[]=[];
  const counts=/(?:总计|total(?:\s*records)?)\s*[:：]?\s*(\d+).*?(?:已选(?:择)?|selected(?:\s*records)?)\s*[:：]?\s*(\d+)(\s*\/\s*\d+)?/i;
  const normalize=(raw:string)=>raw.replace(/[\u200b-\u200d\ufeff]/g,'').replace(/\s+/g,' ').trim();
  let busy=false;
  for(const el of body.querySelectorAll('*')){
   const raw=el.textContent??'';
   if(raw.length>512)continue;
   const text=normalize(raw);
   if(text.length>140)continue;
   const match=counts.exec(text);
   if(!match||(text.match(/总计|Total/ig)??[]).length!==1||(text.match(/已选|Selected/ig)??[]).length!==1)continue;
   // An ancestor's textContent also contains stale hidden and busy footers.
   // A display:contents footer, on the other hand, has no bounding box.
   if(el.closest('li,[role=option],script,style')||Array.from(el.children).some(child=>counts.test(normalize(child.textContent??''))))continue;
   let hidden=getComputedStyle(el).visibility==='hidden';
   for(let parent:Element|null=el;parent&&!hidden;parent=parent.parentElement)hidden=getComputedStyle(parent).display==='none';
   if(hidden)continue;
   if(el.closest('[aria-busy=true]')){busy=true;continue;}
   // A search resets the page to 1. "Selected: 31/1" means 3 selected.
   const digits=match[2]!;
   const picked=match[3]&&digits.length>1&&digits.endsWith('1')?digits.slice(0,-1):digits;
   candidates.push({total:Number(match[1]),picked:Number(picked),inside:!!el.closest('.eui_doubleSelect')});
  }
  const pane=candidates.at(after?-1:0);
  return pane?{...pane,busy:false}:{total:NaN,picked:NaN,inside:false,busy};
 },after);
}

async function searchField(page:Page){
 const editable=':visible:not(:disabled):not([readonly])';
 const search=page.locator('input.eui_searchInput'+editable);
 if(await search.count()>1){
  const left=page.locator('.eui_doubleSelect_left input.eui_searchInput'+editable);
  if(await left.count()===1)return left;
  const scoped=page.locator('.eui_doubleSelect input.eui_searchInput'+editable);
  if(await scoped.count())return scoped.first();
 }
 if(await search.count())return search.first();
 return page.locator(
  'input:is(.eui_searchInput,[placeholder*="名称"],[placeholder*="name" i],[placeholder*="pod" i],[type=search])'+editable).first();
}
async function transferButton(page:Page){
 const move=page.locator('.eui_doubleSelect_button_all2R:visible');
 if(await move.count())return move;
 const button=page.locator('button:visible').filter({hasText:/^\s*>>\s*$/});
 return await button.count()?button:page.locator('[class*="doubleSelect"] >> text=">>"');
}
// OSMU filters by substring. An object such as "api2" alone must not turn
// "api" into a product match. Some versions show counters without object rows.
async function matchesListedService(page:Page,service:string){
 const list=page.locator('.eui_doubleSelect:visible').first();
 if(!await list.count())return true;
 return list.evaluate((element,whole)=>{
  const panel=element.querySelector<HTMLElement>('.eui_doubleSelect_left')??element;
  if(!(panel instanceof HTMLElement))return false;
  const items=Array.from(panel.querySelectorAll<HTMLElement>('li,[role=option]'))
   .filter(row=>!row.closest('.eui_paging')&&row.getClientRects().length&&getComputedStyle(row).visibility!=='hidden')
   .map(row=>row.innerText.trim()).filter(Boolean);
  const listed=items.length?items:panel.innerText.split(/\r?\n/).slice(2).map(line=>line.trim())
   .filter(line=>line&&!/^(?:总计|已选|total\b|selected\b|[<>]+|[\d/\s]+$)/i.test(line));
  return !listed.length||listed.some(name=>whole.test(name));
 },wholeService(service));
}
async function configure(page:Page,service:string,input:Input,index:number,step:Step,product?:string){
 step('搜索采集对象');
 await dismissReminder(page,input.unattended?input.signal:undefined);
 const search=await searchField(page);
 async function read(after:boolean):Promise<SelectionCounts&{busy:boolean;inside?:boolean}>{
  if(input.unattended)return pageListCounts(page,after);
  const move=await transferButton(page);
  return listCounts(await move.count()===1?move:search,after);
 }
 // Wait for two settled readings. Polling never replays a transfer or a
 // collection request. The search itself can be repeated once below.
 const observe=async(expected?:number,initial?:number):Promise<SelectionCounts>=>{
  // Give the initial list and the transfer up to 12s, and a delayed
  // filter another 6s before considering a second search.
  const last=input.unattended?(initial===undefined?40:20):11;
  let previous:SelectionCounts|undefined,inside:boolean|undefined;
  for(let pass=0;pass<=last;pass++){
   if(pass)await pause(300,input.signal);
   const {total,picked,busy,inside:area}=await read(expected!==undefined);
   if(busy||!Number.isSafeInteger(total)||!Number.isSafeInteger(picked)){
    previous=undefined;
    if(pass<last)continue;
    if(busy)throw new CollectionError('采集对象列表仍在加载，请稍后核对。',false,'list_loading');
    throw new CollectionError('未读到采集对象列表中的总数和已选数，未提交任务。',false,'counts_missing');
   }
   const ready=expected!==undefined?picked===expected:
    !input.unattended||pass===last||total>0&&(initial===undefined||total<initial);
   if(ready&&previous?.total===total&&previous.picked===picked&&area===inside)return {total,picked};
   previous={total,picked};
   inside=area;
  }
  if(expected!==undefined&&previous&&previous.picked!==expected)
   throw new CollectionError('应选 '+expected+' 项，页面显示已选 '+previous.picked+' 项，未提交任务。',false,'count_mismatch',previous);
  throw new CollectionError('采集对象列表持续变化，未提交任务。',false,'list_loading');
 };
 const initial=await observe();
 const before=initial.total;
 if(input.unattended&&initial.picked)
  throw new CollectionError('搜索前列表已有选中对象，未提交任务。',false,'count_mismatch',initial);
 if(input.unattended&&!before)throw new CollectionError('该产品没有可采集对象，已跳过。',true,'skipped',initial);
 const filter=async()=>{
  await search.fill(service);
  await pause(500,input.signal);
  await search.press('Enter');
  await pause(3000,input.signal);
  return {...await observe(undefined,before),before};
 };
 let counts=await filter();
 if(counts.total>0&&counts.total===before){
  step('搜索采集对象','search_retry',counts);
  counts=await filter();
 }
 if(counts.total===0)throw new CollectionError('没有对应服务，已跳过。',true,'skipped',counts);
 if(counts.total===before)
  throw new CollectionError('重搜后列表总数仍未变化，未全选。',false,'search_unfiltered',counts);
 if(input.unattended&&(counts.total>before||counts.picked))
  throw new CollectionError('搜索后总数增加或已有选中对象，未全选。',false,'count_mismatch',counts);
 if(input.unattended&&!await matchesListedService(page,service))
  throw new CollectionError('未找到完整匹配服务关键字的对象，已跳过。',true,'skipped',counts);
 step('搜索采集对象','success',counts);
 await verifyProduct(page,product);
 step('选择采集对象');
 const move=await transferButton(page);
 if(await move.count()!==1||!await move.isEnabled())
  throw new CollectionError('未找到唯一可用的全选按钮，未提交任务。',false,'transfer_unavailable',counts);
 input.signal.throwIfAborted();
 await move.click();
 await pause(2000,input.signal);
 step('选择采集对象','success',{...await observe(counts.total),before});
 step('设置采集时间');
 const utc=!input.unattended&&await usesUtcClock(page);
 await setTime(page,input,index,step);
 step('核对采集参数');
 const snapshot=await previousRows(page,input,product);
 await dismissReminder(page,input.unattended?input.signal:undefined);
 if(input.unattended){
  for(const row of await readHistory(page)??[]){
   if(!snapshot.prior.has(row.key)){
    delete snapshot.latest;
    snapshot.prior.add(row.key);
   }
  }
 }
 if(input.unattended)step('核对采集参数',snapshot.latest===undefined?'history_no_snapshot':'history_snapshot');
 step('核对采集参数','success',{...await observe(counts.total),before});
 await checkTime(page,input);
 return {...snapshot,utc};
}
async function setTime(page:Page,input:Input,index:number,step:Step){
 try{
  if(await fillCollectionTime(page,input,code=>step('设置采集时间',code))){
   step('设置采集时间','success');
   return;
  }
 }catch(error){
  input.signal.throwIfAborted();
  step('设置采集时间',failureCode(error));
  if(page.isClosed())throw new CollectionError('OSMU 窗口已关闭，未开始采集。');
 }
 if(input.unattended)throw new CollectionError('无法自动确认 OSMU 采集时间，未提交任务。',false,'time_rejected');
 await page.bringToFront();
 step('设置采集时间','manual');
 input.update(index,'authorization','请在 2 分钟内将 OSMU 时间设为 '+input.start+' 至 '+input.end+' 并点击空白处。校准后自动开始，请勿手动提交。');
 let stable=false;
 for(let attempt=0;attempt<120;attempt++){
  await pause(1000,input.signal);
  const matches=await timeMatches(page,input);
  if(matches&&stable){
   step('设置采集时间','success');
   return;
  }
  stable=matches;
 }
 throw new CollectionError('未能在 2 分钟内确认指定时间范围，未开始采集。',false,'timeout');
}
async function checkTime(page:Page,input:Input){
 if(!await timeMatches(page,input))
  throw new CollectionError('时间范围回读不一致，未开始采集。',false,'range_mismatch');
}

type HistoryRow={key:string;id:string;user:string;namespace:string;objects:string;range:string;created:string;file:string;status:string;progress?:number;downloadable?:boolean;product?:string};
const productColumn=/^(?:产品(?:名称|名)?|product(?: name)?)$/i;
const statusColumn=/^(?:(?:采集)?(?:任务)?状态|(?:collection )?(?:task )?status)$/i;
const progressColumn=/^(?:采集进度|进度|(?:collection |task )?progress)$/i;
const fileColumn=/^(?:日志包名称|(?:日志|压缩)?文件(?:名|名称)?|(?:log |archive )?file(?:\s*name)?)$/i;
// EUI can omit the status, progress and duration labels while still rendering
// those three cells. Require all eight anchors in order before using offsets.
function scopeHeader(labelsWithProduct:string[]){
 const row=labelsWithProduct.filter(label=>!productColumn.test(label));
 if(row.length<8||row.length>11)return false;
 const labels=row.map(v=>v.replace(/(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g,'')).filter(Boolean);
 let index=0;
 const next=(rx:RegExp)=>{
  if(!rx.test(labels[index]??''))return false;
  index++;
  return true;
 };
 if(!next(/^(?:采集范围|采集对象|collection (?:scope|objects?)|scope)$/i)||
    !next(/^(?:命名空间|name\s*space)$/i)||!next(/^(?:(?:采集)?时间范围|(?:collection )?time (?:range|period))$/i))return false;
 next(statusColumn);
 next(progressColumn);
 if(!next(/^(?:创建时间|created(?: at| on| time)?|creation time|create time)$/i))return false;
 next(/^(?:(?:采集)?(?:耗时|时长|用时)|(?:collection )?duration|elapsed time|time taken)$/i);
 return next(fileColumn)&&next(/^(?:包大小|大小|(?:package |archive |file )?size)$/i)&&
  next(/^(?:异常原因|备注|(?:exception |failure )?reason|cause of (?:exception|failure)|remarks?)$/i)&&
  next(/^(?:操作|operations?|actions?)$/i)&&index===labels.length;
}
const isHeader=(row:string[])=>row.some(v=>statusColumn.test(v))&&row.some(v=>fileColumn.test(v))||scopeHeader(row);
function historyRow(id:string,user:string,namespace:string,objects:string,range:string,created:string,file:string,status:string,progress?:string,product?:string):HistoryRow{
 const key=JSON.stringify([id,user,namespace,objects,rangeKey(range),wallTime(created),product]);
 const row:HistoryRow={key,id,user,namespace,objects,range,created,file,status,...(product===undefined?{}:{product})};
 const percent=/^(\d{1,3}(?:\.\d{1,2})?)\s*[%％]$/.exec(progress??'');
 if(percent&&Number(percent[1])<=100)row.progress=Number(percent[1]);
 return row;
}
export function history(tables:string[][][],busy:boolean[]=[]){
 const records:HistoryRow[]=[];
 let found=false;
 for(const [index,table] of tables.entries()){
  const header=table.findIndex(isHeader);
  if(header<0)continue;
  const head=table[header]!;
  const scoped=scopeHeader(head);
  const col=(rx:RegExp)=>head.findIndex(h=>rx.test(h));
  const status=col(statusColumn),file=col(fileColumn),progress=col(progressColumn);
  const created=col(/创建时间|创建于|^created(?: at| on| time)?$|create time|creation time/i);
  const objects=col(/对象|服务名|^采集范围$|object|^(?:collection )?scope$|service name|pod name/i);
  const range=col(/时间范围|时间段|采集时间|日志时间|time range|time period|collection time/i);
  const id=col(/^(?:任务(?:ID|编号|号)|task (?:id|no\.?|number))$/i);
  const user=col(/创建人|创建者|操作员|用户名|created by|creator|operator|user ?name/i);
  const namespace=col(/^(?:命名空间|name\s*space)$/i);
  const product=col(productColumn);
  if(product!==head.findLastIndex(h=>productColumn.test(h)))return;
  if(!scoped&&[created,objects,range].includes(-1))continue;
  if(busy[index])return null;
  found=true;
  // EUI can put column labels and data in separate, adjacent tables.
  // A title row, a header for another table or an arbitrary 11-column
  // table is not sufficient evidence of a task's identity.
  let data=table.slice(header+1).filter(cells=>cells.some(Boolean));
  const adjacent=tables[index+1]??[];
  if(!data.length&&!adjacent.some(isHeader)){
   // A busy search table elsewhere on the page must not hide a complete
   // history. Only defer for the header table or its potential data table.
   if(!adjacent.length||scoped||adjacent[0]?.length===head.length){
    if(busy[index+1])return null;
    data=adjacent;
   }
  }
  for(const cells of data){
   if(scoped){
    if(!cells.length||cells.length===1&&emptyList.test(cells[0]!)||isHeader(cells))continue;
    // EUI may omit status/progress/duration labels. A product column among
    // these optional fields cannot be assigned a position by guesswork.
    if(product>2&&cells.length!==head.length&&product<head.length-4)return;
    const offset=product<=2?product:cells.length-head.length+product;
    const fields=product<0?cells:cells.filter((_,i)=>i!==offset);
    const expanded=fields.length===11;
    if(!expanded&&fields.length!==8||product>=0&&!cells[offset])return;
    const row=historyRow('','',fields[1]!,fields[0]!,fields[2]!,fields[expanded?5:3]!,fields[expanded?7:4]!,expanded?fields[3]!:'',expanded?fields[4]:undefined,cells[offset]);
    if(!row.objects||!row.range||!row.created)return;
    // In the eight-cell view require an explicit download action and no
    // reported exception. The unique visible link is checked again at click.
    if(!expanded)row.downloadable=/^(?:--?|—)?$/.test(fields[6]!)&&/^(?:下载(?:\s*删除)?|Download(?:\s*Delete)?)$/i.test(fields[7]!);
    records.push(row);
    continue;
   }
   if(cells.length!==head.length||isHeader(cells)||user>=0&&!cells[user])continue;
   records.push(historyRow(cells[id]??'',cells[user]??'',cells[namespace]??'',cells[objects]!,cells[range]!,cells[created]!,cells[file]!,cells[status]!,cells[progress],cells[product]));
  }
 }
 return found?records:undefined;
}
async function readHistory(page:Page){
 const snapshot=await page.locator('table:visible').evaluateAll(tables=>({
  busy:tables.map(table=>!!table.closest('[aria-busy=true]')||!!table.querySelector('tbody[aria-busy=true]')),
  rows:tables.map(table=>Array.from(table.querySelectorAll('tr'),row=>Array.from(row.querySelectorAll(':scope > th,:scope > td'),cell=>
   (cell.textContent??'').trim().replace(/\s+/g,' '))))
 }));
 return history(snapshot.rows,snapshot.busy);
}
const historyButton=/^\s*(?:历史任务列表|历史任务|Historical\s+Tasks|Histor(?:y|ical)\s+Task\s+List)\s*$/i;
function historyControl(page:Page,name:RegExp=historyButton){
 return page.getByRole('button',{name}).or(page.locator('button:visible').filter({hasText:name}));
}
type Snapshot={prior:Set<string>;latest?:number};
async function snapshot(page:Page,rows:HistoryRow[],signal:AbortSignal):Promise<Snapshot>{
 const prior=new Set(rows.map(row=>row.key));
 const times=rows.map(row=>wallStamp(row.created));
 if(!rows.length||prior.size!==rows.length||!times.every(Number.isFinite))return {prior};
 await pause(600,signal);
 const next=await readHistory(page);
 if(next?.length===rows.length&&next.every((row,i)=>row.key===rows[i]!.key))return {prior,latest:Math.max(...times)};
 for(const row of next??[])prior.add(row.key);
 return {prior};
}
// The form loses its selections if we open history there. An optional tab
// can reuse the existing session, but must never log in or submit a task.
async function previousRows(page:Page,input:Input,product?:string):Promise<Snapshot>{
 const rows=await readHistory(page)??[];
 if(!input.unattended)return {prior:new Set(rows.map(row=>row.key))};
 const {signal}=input;
 if(rows.length||await historyControl(page).count()!==1)return snapshot(page,rows,signal);
 const origin=originOf(input.url);
 let other:Page|undefined;
 try{
  other=await page.context().newPage();
  await restrict(other,origin);
  other.setDefaultTimeout(4500);
  other.on('popup',popup=>{void popup.close().catch(()=>{});});
  await other.goto(origin+formEntry(product),{waitUntil:'domcontentloaded',timeout:9000});
  await other.locator(logTab+','+userField).first().waitFor();
  if(!onOrigin(other.url(),origin)||await other.locator(userField).count())return {prior:new Set()};
  await dismissReminder(other,signal);
  const open=historyControl(other);
  if(!await open.count()){
   await other.locator(logTab).click();
   await other.locator('#log-type_radio_1:visible').click();
  }
  if(product)await chooseProduct(other,product,signal);
  signal.throwIfAborted();
  await open.click();
  for(let pass=0;pass<12;pass++){
   await pause(250,signal);
   const visible=await readHistory(other);
   if(visible?.length)return await snapshot(other,visible,signal);
  }
 }catch{signal.throwIfAborted();}
 finally{await other?.close().catch(()=>{});}
 return {prior:new Set()};
}

// When history is a separate page, a receipt without a task ID cannot
// distinguish an earlier download for the same interval. Observe the clock
// on the submission itself. This never shifts the requested log interval.
type CreationWindow={from:number;to:number};
async function submit(page:Page,origin:string,input:Input,index:number,step:Step,initial?:InitialClock,product?:string){
 const before=Date.now();
 const offsets:number[]=[];
 const observe=(response:Response)=>{
  if(!onOrigin(response.url(),origin)||!response.ok()||
     !['POST','PUT','PATCH'].includes(response.request().method()))return;
  const date=Date.parse(response.headers().date??'');
  if(Number.isFinite(date))offsets.push(date-Date.now());
 };
 page.on('response',observe);
 try{
  const receipt=await start(page,input,index,step,product);
  if(initial){
   const created=creationWindow(initial,before,Date.now(),offsets);
   step('核对创建提示',created.source);
   return {...receipt,created};
  }
  const difference=offsets.at(-1)??0;
  const offset=Math.abs(difference)<1000?0:difference;
  // OSMU creation times and HTTP Date have one-second precision. Allow
  // the server a short time to publish the job, never extend this while polling.
  const from=Math.floor((before+offset)/1000)*1000;
  return {...receipt,created:{from,to:Date.now()+offset+5000}};
 }finally{page.off('response',observe);}
}
type Target=Pick<Input,'username'|'start'|'end'>&Snapshot&{utc?:boolean;taskId:string;keyword:string;created:CreationWindow;unattended?:boolean;confirmed?:boolean;product?:string};
function serviceMatches(row:Pick<HistoryRow,'objects'>,target:Pick<Target,'keyword'>){
 return wholeService(target.keyword).test(row.objects);
}
function addedRow(rows:HistoryRow[],target:Target){
 const {prior,latest,created}=target;
 if(!target.unattended||target.taskId||!target.confirmed||latest===undefined||!prior.size||rows.length!==prior.size+1)return;
 const keys=new Set(rows.map(row=>row.key));
 if(keys.size!==rows.length)return;
 for(const key of prior)if(!keys.has(key))return;
 const row=rows.find(item=>!prior.has(item.key))!;
 const when=wallStamp(row.created);
 // A delayed old row can never move the creation window backwards.
 if(when>latest&&when>created.to&&when<=created.to+180000)return row;
}
function inScope(row:HistoryRow,target:Target){
 if(target.prior.has(row.key)||!row.created||row.user&&row.user!==target.username)return false;
 if(target.taskId)return row.id===target.taskId;
 if(target.unattended){
  const when=wallStamp(row.created);
  return when>=target.created.from&&when<=target.created.to;
 }
 // Even an inline snapshot can be partial. A previously unseen row
 // might be an old task which was still loading at submission time.
 const stamp=wallTime(row.created);
 if(!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp))return false;
 const when=Date.parse(stamp.replace(' ','T')+(target.utc?'Z':''));
 return when>=target.created.from&&when<=target.created.to;
}
export function matchTask(rows:HistoryRow[],target:Target){
 const added=addedRow(rows,target);
 const matches=rows.filter(row=>(row.product===undefined||row.product===target.product)&&
  sameRange(row.range,target)&&(!target.unattended||serviceMatches(row,target))&&
  (inScope(row,target)||row===added&&(!row.user||row.user===target.username)));
 if(matches.length>1)throw mismatch();
 const row=matches[0];
 if(!row)return;
 // Without a receipt ID, guard against downloading another job's archive.
 // Check the single new task's scope as a whole, never parse individual
 // search results, Pod names or log categories.
 if(!target.unattended&&!target.taskId&&!serviceMatches(row,target))return;
 if(emptyLogs.test(row.status)||emptyLogs.test(row.file))throw noLogs();
 if(failed.test(row.status))throw new CollectionError('OSMU 采集失败，未下载文件。');
 return row;
}
const confirmation='#testid-create-task-2nd-confirm-dialog-ok-btn:visible';
async function start(page:Page,input:Input,index:number,step:Step,product?:string){
 step('提交采集任务');
 const startLabel=/^\s*(?:开\s*始\s*采\s*集|Start\s+Collection)\s*$/i;
 // A different aria-label can mask the button's visible EUI text. Resolve
 // the union before clicking so two actionable buttons still fail strict mode.
 await page.getByRole('button',{name:startLabel}).or(page.locator('button:visible').filter({hasText:startLabel})).click();
 step('核对创建提示');
 input.update(index,'running','已点击开始采集，正在核对 OSMU 创建提示。');
 const dialogs=page.locator(dialogSelector);
 const confirm=page.locator(confirmation);
 const receipt=dialogs.filter({hasText:/任务创建成功|成功创建任务|task (?:has been )?created successfully|successfully created (?:the )?task/i});
 let confirmed=false;
 for(let attempt=0;attempt<(input.unattended?60:16);attempt++){
  await pause(250,input.signal);
  const message=(await dialogs.allTextContents()).join(' ');
  if(emptyLogs.test(message))throw noLogs();
  if(await confirm.isVisible()){
   if(confirmed)continue;
   const prompt=dialogs.filter({has:confirm});
   const text=(await prompt.allTextContents()).join(' ');
   const changesRange=/修改|改选|更改|调整|切换|扩[大展]|默认|所有日志|全部日志|change|adjust|switch|expand|extend|default|all logs/i;
   const timeNotice=/日志|logs?/i.test(text)&&/时间范围|时间段|time (?:range|period|window)/i.test(text)&&
    /不在|超出|范围外|outside|out of|not within|exceed/i.test(text);
   const interactive=await prompt.locator('input,[role=checkbox],.eui_checkbox,.warn-information-download-dialog-check-box,.ah-download-confirm-dialog-checkbox').count();
   confirmed=true;
   if(timeNotice&&!interactive&&!permission.test(text)&&!changesRange.test(text)){
    await checkTime(page,input);
    await verifyProduct(page,product);
    input.signal.throwIfAborted();
    await confirm.click();
   }else{
    if(input.unattended)throw new CollectionError('OSMU 要求额外确认，无法安全继续。请核对平台任务，未重复提交。',false,'unknown_prompt');
    await page.bringToFront();
    step('核对创建提示','manual');
    input.update(index,'authorization','请在 OSMU 窗口核对采集提示并自行处理，勿更改时间范围。');
    await confirm.waitFor({state:'hidden',timeout:120000})
     .catch(()=>{throw new CollectionError('等待采集确认超时，未下载文件。',false,'timeout');});
    input.update(index,'running','正在核对本次采集任务。');
   }
   if(!input.unattended)attempt=0;
   continue;
  }
  if(!await receipt.count()){
   if(input.unattended&&attempt>=15&&!await dialogs.count()&&(await readHistory(page))?.length)break;
   continue;
  }
  const text=await receipt.first().innerText();
  if(permission.test(text))throw mismatch();
  const taskId=text.match(/(?:任务(?:编号|ID|号)|task (?:id|number|no\.?))\s*[:：#]\s*([a-z0-9_-]+)/i)?.[1]??'';
  const ok=receipt.getByRole('button',{name:/^(确定|OK)$/i}).or(
   receipt.locator('.eui-message-dialog-pro-button-area button.eui-btn-primary:visible').filter({hasText:/^\s*(?:确定|OK)\s*$/i}));
  if(await ok.count()===1)await ok.click();
  else if(input.unattended)throw mismatch();
  step('核对创建提示','success');
  return {taskId,confirmed:true};
 }
 if(input.unattended&&await dialogs.count())
  throw new CollectionError('OSMU 创建提示未关闭或无法识别，请核对平台任务，未重复提交。',false,'unknown_prompt');
 step('核对创建提示','no_receipt');
 return {taskId:'',confirmed:false};
}
const readyToDownload=(row:HistoryRow)=>success.test(row.status)||row.downloadable===true;
async function waitForTask(page:Page,target:Target,signal:AbortSignal,step:Step,notify?:(message:string)=>void){
 const started=Date.now();
 let key='',otherRange=false,otherTask=false,otherTime=false,opened=false,seen=false;
 let until=started+60000,maxPasses=12,loading=false;
 const open=historyControl(page),refresh=historyControl(page,/^\s*(?:刷新|Refresh)\s*$/i);
 async function click(control:Locator,code:'history_opened'|'history_refresh'){
  if(await control.count()!==1||!await control.isEnabled())return false;
  signal.throwIfAborted();
  await control.click();
  step('等待采集完成',code);
  return true;
 }
 // Give the success dialog time to transition to history by itself.
 if(target.unattended)await pause(1000,signal);
 for(let attempt=0;attempt<5;attempt++){
  if(await readHistory(page)!==undefined)break;
  await pause(300,signal);
 }
 for(let pass=0;pass<maxPasses&&Date.now()<until;pass++){
  signal.throwIfAborted();
  const rows=await readHistory(page);
  loading=rows===null;
  if(rows)seen=true;
  const row=matchTask(rows??[],target);
  const waited='已等待 '+Math.floor((Date.now()-started)/1000)+' 秒。';
  if(row){
   if(key&&key!==row.key)throw mismatch();
   if(!key){
    key=row.key;
    if(!inScope(row,target))step('等待采集完成','history_delta');
    // Once identified, even a slow collection gets the full five minutes.
    until=Date.now()+300000;
    maxPasses=pass+60;
   }
   step('等待采集完成','history_progress');
   notify?.('已核对本次任务，'+(row.progress===undefined?'':'采集进度 '+row.progress+'%，')+waited);
   if(readyToDownload(row)){
    if(/^.+\.zip$/i.test(row.file))return row;
    // OSMU can publish 100% before it assigns the archive name. Keep
    // polling the locked task and never click a placeholder download.
    if(!target.unattended)throw mismatch();
   }
  }else{
   // With no receipt ID another user's task may appear before ours.
   // A different task in the same interval is not a time picker failure.
   if(target.unattended&&rows?.length)otherTime=otherTask=otherRange=false;
   for(const candidate of rows??[]){
    const same=sameRange(candidate.range,target);
    const service=!target.unattended||serviceMatches(candidate,target);
    if(inScope(candidate,target)){
     if(same)otherTask=true;
     else if(service&&/\d{2}:\d{2}:\d{2}/.test(candidate.range))otherRange=true;
    }else if(service&&same&&!target.taskId&&(!candidate.user||candidate.user===target.username)&&!target.prior.has(candidate.key))otherTime=true;
   }
   const reason=loading?'历史任务列表正在加载':!rows?'尚未识别历史任务列表':
    key?'正在重新核对本次任务':otherTask?'同一时段的任务与本次采集对象不符':
    otherRange?'新任务的采集时段与指定范围不一致':otherTime?'同一时段的任务创建时间与本次提交不符':'尚未找到本次新任务';
   step('等待采集完成',rows?.length?'history_unmatched':'history_poll');
   notify?.(reason+'，'+waited);
   if(target.taskId&&otherRange)break;
  }
  if(!target.unattended&&!seen&&rows===undefined&&pass>=3)throw new CollectionError('未能识别 OSMU 历史任务列表，请核对采集结果。未重复提交。',false,'history_missing');
  // Some deployments expose only Refresh. An inline list may still show
  // yesterday's records until refreshed or the dedicated history is opened.
  if(!loading&&(target.unattended||!seen||pass%3===0)){
   if(!seen&&!opened&&await click(open,'history_opened')){
    opened=true;
    await pause(500,signal);
    continue;
   }
   if(!await click(refresh,'history_refresh')&&seen&&!opened&&!row)opened=await click(open,'history_opened');
  }
  await pause(5000,signal);
 }
 if(!key&&otherTask)throw mismatch();
 if(!key&&otherRange)throw new CollectionError('OSMU 历史任务中的时间与指定范围不一致，未下载文件。',false,'range_mismatch');
 if(!key){
  const reason=otherTime?'同一时段的任务创建时间与本次提交不符，请核对 OSMU 时钟和时区。':
   loading?'历史任务列表仍在加载，请在 OSMU 核对采集结果。':'未在历史列表中找到本次新任务，请在 OSMU 核对是否创建成功。';
  throw new CollectionError(reason+'未重复提交或下载。',false,'timeout');
 }
 throw new CollectionError('等待本次采集完成超时，未下载文件。',false,'timeout');
}
async function save(download:Download,path:string,signal:AbortSignal,verify?:{size:number|undefined}){
 const cancel=()=>{void download.cancel().catch(()=>{});};
 signal.addEventListener('abort',cancel,{once:true});
 let copied=false;
 try{
  signal.throwIfAborted();
  const file=await download.path();
  signal.throwIfAborted();
  const size=(await stat(file)).size;
  if(!size)throw noLogs();
  if(size>maxArchiveBytes)throw new CollectionError('日志包超过 512 MiB，已停止下载。');
  if(verify){
   if(verify.size!==undefined&&verify.size!==size)
    throw new CollectionError('日志包大小与下载响应不一致，未保存文件。',false,'download_size');
   const status=await archiveStatus(file,size,signal);
   if(status==='empty')throw noLogs();
   if(status!=='valid')throw new CollectionError('下载内容不是有效的 ZIP 日志包，未保存文件。',false,'download_invalid_zip');
   // Chromium may report several downloads from a single action in separate events.
   await pause(250,signal);
  }
  await copyFile(file,path,constants.COPYFILE_EXCL);
  copied=true;
  signal.throwIfAborted();
 }catch(error){
  if(copied)await unlink(path).catch(()=>{});
  throw error;
 }finally{
  signal.removeEventListener('abort',cancel);
  await download.delete().catch(()=>{});
 }
}
// Only acknowledge the dedicated download dialog opened by our verified link.
// Do not act on other checkboxes (for example service selection or reminders).
async function confirmDownload(page:Page,origin:string,signal:AbortSignal,received:()=>boolean){
 const primary='.eui-message-dialog-pro-button-area button.eui-btn-primary:visible';
 const checkboxes='.ah-download-confirm-dialog-checkbox:visible,.warn-information-download-dialog-check-box:visible';
 const written=/书面授权|已获(?:得|取)?.{0,16}授权|written\s+(?:authori[sz]ation|consent|permission|approval)/i;
 const unexpected=()=>new CollectionError('未能识别唯一的 OSMU 下载授权提示，已停止下载。',false,'download_prompt');
 const dialogs=page.locator(dialogSelector);
 const prompts=dialogs.filter({has:page.locator(primary)}).filter({hasText:written});
 // EUI may use both a role=dialog wrapper and a message dialog inside it.
 const prompt=prompts.filter({hasNot:prompts});
 const yes=prompt.locator(primary).filter({hasText:/^\s*(?:是|确定|确认|下载|Yes|OK|Confirm|Download)\s*$/i});
 // Some EUI versions mount the empty dialog before loading its contents.
 // Allow the full v3 wait for a unique prompt or a direct download.
 for(let pass=0;pass<60;pass++){
  if(received())return false;
  signal.throwIfAborted();
  if(!onOrigin(page.url(),origin))throw mismatch();
  if(await prompt.count()===1&&await yes.count()===1)break;
  await pause(250,signal);
 }
 if(received())return false;
 if(!await dialogs.count())return false; // Direct download may still be starting.
 if(await prompt.count()!==1||await yes.count()!==1)throw unexpected();
 const specific=prompt.locator(checkboxes);
 const box=await specific.count()?specific:prompt.locator('.eui_checkbox:visible').filter({hasText:written});
 if(await box.count()!==1||await prompt.locator('input[type=checkbox]').count()>1||
    await prompt.locator('.eui_checkbox:visible').count()>1)throw unexpected();
 const checked=()=>box.evaluate(el=>{
  const input=el.matches('input[type=checkbox]')?el:el.querySelector('input[type=checkbox]');
  if(input instanceof HTMLInputElement)return input.checked;
  const aria=el.getAttribute('aria-checked')??el.querySelector('[aria-checked]')?.getAttribute('aria-checked');
  return aria===null||aria===undefined?null:aria==='true';
 });
 const ready=async()=>await yes.isEnabled()&&await checked()!==false;
 // Some versions only respond to a click on the inner span or label. Wait
 // for the button to enable between attempts, never toggle a checked box off.
 for(const part of [box.locator('input[type=checkbox]:visible'),box.locator('.eui_checkbox_span:visible'),
  box.locator('.eui_checkbox_label:visible'),box]){
  if(received())return false;
  if(await ready())break;
  if(await checked()===true||await part.count()!==1)continue;
  signal.throwIfAborted();
  if(!onOrigin(page.url(),origin))throw mismatch();
  try{await part.click({timeout:2000});}
  catch(error){
   // A styled checkbox can cover its native input. Only try another
   // part of the same control, never force a click through an overlay.
   if(!['blocked','timeout'].includes(failureCode(error)))throw error;
  }
  for(let n=0;n<5&&!await ready();n++)await pause(200,signal);
 }
 for(let n=0;n<10&&!await ready();n++)await pause(200,signal);
 if(received())return false;
 if(!await ready())throw new CollectionError('下载授权未生效，确认按钮仍不可用。',false,'download_disabled');
 signal.throwIfAborted();
 if(!onOrigin(page.url(),origin))throw mismatch();
 await yes.click({timeout:3000});
 return true;
}

async function downloadRow(page:Page,cdp:CDPSession,row:HistoryRow,target:Target,input:Input,index:number,origin:string,step:Step){
 // The history table can reorder or be replaced between polling and clicking.
 // Check for concurrent matches again and keep the locator bound to every field.
 if(!input.unattended)await page.bringToFront();
 await dismissReminder(page,input.unattended?input.signal:undefined);
 // Auto-refresh can mark the history table busy between seeing 100% and
 // checking the link. Only wait for that explicit loading state.
 let historyRows=await readHistory(page);
 if(input.unattended){
  for(let pass=0;historyRows===null&&pass<12;pass++){
   await pause(250,input.signal);
   historyRows=await readHistory(page);
  }
  if(historyRows===null)throw new CollectionError('下载前历史任务列表仍在加载，未下载文件。',false,'list_loading');
 }
 const fresh=matchTask(historyRows??[],target);
 if(fresh?.key!==row.key||fresh.file!==row.file||!readyToDownload(fresh))throw mismatch();
 let rows=page.locator('table:visible tr:visible');
 for(const name of [row.file,row.created,row.range,row.objects,row.namespace,row.user,row.id,row.product,fresh.status]){
  if(!name)continue;
  // Match the same cell text as readHistory. A tooltip or an aria-label
  // can replace the accessible name of an otherwise identical EUI cell.
  const exact=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s+');
  rows=rows.filter({has:page.locator('td:visible,th:visible').filter({hasText:new RegExp('^\\s*'+exact+'\\s*$')})});
 }
 const link=rows.locator('a:visible,button:visible').filter({hasText:/^\s*(下载|Download)\s*$/i});
 if(target.product)await verifyProduct(page,target.product,true);
 if(await rows.count()!==1||await link.count()!==1||!onOrigin(page.url(),origin))throw mismatch();
 const timeout=AbortSignal.timeout(120000),limit=new AbortController(),duplicate=new AbortController();
 const signal=AbortSignal.any([input.signal,timeout,limit.signal,duplicate.signal]);
 cdp.on('Page.downloadProgress',event=>{
  if(event.receivedBytes>maxArchiveBytes||event.totalBytes>maxArchiveBytes)limit.abort();
 });
 input.signal.throwIfAborted();
 if(input.unattended)input.update(index,'running','正在请求下载本次任务的日志包。');
 else input.update(index,'authorization','如 OSMU 显示授权提示，请在原窗口核实并亲自确认下载。');
 step('点击下载');
 let clicked=false,received=false;
 const responses:ArchiveResponse[]=[];
 const observe=(response:Response)=>{
  if(received||responses.length>=2)return;
  try{
   const evidence=archiveResponse(response,origin,row.file);
   if(evidence)responses.push(evidence);
  }catch{responses.push({matches:false,size:undefined});}
 };
 const track=(file:Download)=>{
  if(received){
   duplicate.abort();
   void file.cancel().catch(()=>{});
  }
  received=true;
 };
 if(input.unattended){
  page.on('response',observe);
  page.on('download',track);
 }
 try{
  const [file]=await Promise.all([
   page.waitForEvent('download',{timeout:120000}).then(file=>{received=true;return file;}),
   link.click().then(async()=>{
    clicked=true;
    step('等待下载授权');
    if(input.unattended&&!received){
     input.update(index,'running','正在自动确认下载授权。');
     if(await confirmDownload(page,origin,signal,()=>received))step('等待下载授权','download_confirmed');
     if(!received)input.update(index,'running','正在等待 OSMU 返回日志包。');
    }
   })
  ]);
  step('核对下载文件');
  let verify:{size:number|undefined}|undefined;
  if(input.unattended){
   if(file.page()!==page||!page.url().startsWith('https://')||!onOrigin(page.url(),origin)){
    await file.cancel().catch(()=>{});
    throw new CollectionError('下载来源与本次采集页面不符，未保存文件。',false,'download_origin');
   }
   const identity=verifyDownload(file.url(),origin,file.suggestedFilename(),row.file,responses);
   if('error' in identity){
    await file.cancel().catch(()=>{});
    throw new CollectionError(identity.error==='download_origin'?'下载来源与管理面不符，未保存文件。':
     '下载文件名与本次任务不一致或无法核实，未保存文件。',false,identity.error);
   }
   if(identity.blob)step('核对下载文件','download_blob');
   if(identity.name!=='exact')step('核对下载文件',identity.name==='generic'?'download_generic':'download_renamed');
   verify={size:identity.size};
  }else if(!onOrigin(file.url(),origin)||file.suggestedFilename()!==row.file){
   await file.cancel();
   throw new CollectionError('下载来源或文件名与本次任务不一致，未保存文件。',false,'file_mismatch');
  }
  step('保存日志包');
  input.update(index,'running','正在保存本次采集的日志包。');
  await save(file,input.path(index,row.file),signal,verify);
 }catch(error){
  if(duplicate.signal.aborted)throw new CollectionError('本次操作触发多个下载，未保存文件。',false,'download_multiple');
  if(limit.signal.aborted)throw new CollectionError('日志包超过 512 MiB，已停止下载。');
  if(timeout.aborted||clicked&&error instanceof Error&&error.name==='TimeoutError')
   throw new CollectionError('等待授权或下载超时，未保存文件。',false,'timeout');
  throw error;
 }finally{
  if(input.unattended){
   page.off('response',observe);
   page.off('download',track);
  }
 }
}

// Some OSMU versions omit both creator and task ID. Two searches such as
// "api" and "api-gateway" could then both accept the first visible history row.
// Take the second snapshot only after the conflicting service has finished.
const collecting=new Set<{origin:string;start:string;end:string;keyword:string;done:Promise<void>}>();
async function withHistoryScope(origin:string,input:Input,index:number,keyword:string,run:()=>Promise<void>){
 const {start,end}=input;
 const prior=[...collecting].filter(row=>row.origin===origin&&row.start===start&&row.end===end&&
  (serviceMatches({objects:keyword},row)||serviceMatches({objects:row.keyword},{keyword})));
 if(prior.length)input.update(index,'running','正在等待同一管理面相同时段的相似服务采集完成。');
 const done=Promise.allSettled(prior.map(row=>row.done)).then(()=>{
  input.signal.throwIfAborted();
  return run();
 });
 const entry={origin,start,end,keyword,done};
 collecting.add(entry);
 try{await done;}
 finally{collecting.delete(entry);}
}

type Batch={submitted:boolean;available?:string[];selected:(string|undefined)[]};
async function collectService(page:Page,input:Input,index:number,service:string,origin:string,batch:Batch,step:Step){
 const {signal}=input,slot=Math.floor(index/input.services.length);
 const cdp=await restrict(page,origin);
 page.setDefaultTimeout(15000);
 page.on('popup',popup=>{void popup.close().catch(()=>{});});
 const reuse=batch.submitted;
 input.update(index,'running',reuse?'正在检查本批 OSMU 管理面会话。':'正在打开管理面并搜索采集对象。');
 step('检查管理面会话');
 const first=await signIn(page,origin,input,batch,step,batch.selected[slot]);
 if(reuse){
  step('检查管理面会话','session_reused');
  input.update(index,'running','已复用本批管理面会话，正在搜索采集对象。');
 }
 const initial=await runLogTab(page,signal,step,input.unattended?first:undefined);
 checkLoginOrigin(page,origin,signal);
 step('核对产品');
 const available=await readProducts(page,signal);
 if(batch.available){
  if(!sameProducts(batch.available,available))throw new ProductMismatch();
 }else{
  if(!input.products&&available.length>1)throw new ProductMismatch();
  const selected=input.products?input.products([...available]):[available[0]];
  if(new Set(selected).size!==selected.length||
     selected.some(name=>name===undefined?available.length>0:!available.includes(name)))throw new ProductMismatch();
  batch.available=available;
  batch.selected=selected;
  if(!selected.length)return;
 }
 const product=batch.selected[slot];
 // readProducts returns the verified current value first.
 if(available[0]!==product)await chooseProduct(page,product,signal);
 step('核对产品','success');
 const selection=await configure(page,service,input,index,step,product);
 await verifyProduct(page,product);
 signal.throwIfAborted();
 if(!onOrigin(page.url(),origin))throw mismatch();
 input.update(index,'running','正在向 OSMU 提交采集任务。');
 const receipt=await submit(page,origin,input,index,step,initial,product);
 const target={username:input.username,start:input.start,end:input.end,...selection,...receipt,keyword:service,unattended:!!input.unattended,
  ...(product?{product}:{})};
 step('等待采集完成');
 if(selection.utc&&!receipt.taskId)step('等待采集完成','history_utc');
 const notify=(message:string)=>input.update(index,'running',message);
 notify('正在历史任务列表中核对本次采集的服务和时段。');
 const row=await waitForTask(page,target,signal,step,notify);
 signal.throwIfAborted();
 step('定位下载链接');
 input.update(index,'running','采集成功，正在核对下载链接。');
 await downloadRow(page,cdp,row,target,input,index,origin,step);
 signal.throwIfAborted();
 step('保存日志包','success');
 input.update(index,'downloaded','日志包已保存。');
}

async function isolatedContext({browser,headless,ignoreHTTPSErrors,acceptDownloads}:BrowserSession,origin:string){
 const context=await browser.newContext({
  ignoreHTTPSErrors,acceptDownloads,serviceWorkers:'block',viewport:headless&&acceptDownloads?{width:1280,height:720}:null
 });
 await context.route('**/*',route=>onOrigin(route.request().url(),origin)?route.continue():route.abort('blockedbyclient'));
 await context.routeWebSocket('**/*',socket=>{
  if(onOrigin(socket.url().replace(/^wss:/,'https:'),origin))socket.connectToServer();
  else void socket.close();
 });
 return context;
}

// A probe must verify the configured credentials in its own session. Never
// enter collection mode, dismiss a prompt, or reuse an interactive session.
export async function probeWebLogin(input:WebLogin,report?:(reason:WebProbeFailure)=>void):Promise<boolean>{
 const {signal}=input;
 let session:BrowserSession|undefined;
 let stage:WebProbeFailure='web_origin';
 const close=()=>{void session?.browser.close().catch(()=>{});};
 try{
  const origin=originOf(input.url);
  signal.throwIfAborted();
  stage='web_browser';
  session=await launch(signal,'probe');
  signal.addEventListener('abort',close,{once:true});
  signal.throwIfAborted();
  const context=await isolatedContext(session,origin);
  const page=await context.newPage();
  await restrict(page,origin);
  page.setDefaultTimeout(15000);
  page.on('popup',popup=>{void popup.close().catch(()=>{});});
  stage='web_login';
  await signIn(page,origin,input,{submitted:false},'probe');
  return true;
 }catch(error){
  report?.(error instanceof AccessError?error.reason:stage);
  return false;
 }
 finally{
  signal.removeEventListener('abort',close);
  await session?.browser.close().catch(()=>{});
 }
}

export const collect:Collector=async input=>{
 const {signal}=input,origin=originOf(input.url);
 const batch:Batch={submitted:false,selected:[undefined]};
 let stage:CollectionStage='启动浏览器';
 let current=0;
 const step:Step=(next,code='start',counts)=>{
  stage=next;
  input.diagnose?.(current,next,code,counts);
 };
 function report(cause:unknown,stopBatch=true){
  signal.throwIfAborted();
  const invalidProduct=cause instanceof ProductMismatch||stage==='核对产品';
  if(invalidProduct||cause instanceof AccessError||!batch.available)stopBatch=true;
  const error=invalidProduct?new CollectionError(new ProductMismatch().message,false,'product_mismatch'):cause;
  const known=error instanceof CollectionError,code=failureCode(error);
  step(stage,known?error.code:code,known?error.counts:undefined);
  const message=known?error.message:stage+'失败，'+failureHints[code];
  const end=stopBatch?input.services.length*batch.selected.length:current+1;
  for(let i=current;i<end;i++)input.update(i,known&&error.skip?'skipped':'failed',message);
  return stopBatch;
 }
 let session:BrowserSession;
 step('启动浏览器');
 if(input.unattended)step('启动浏览器','headless');
 try{session=await launch(signal,input.unattended?'unattended':'collection');}
 catch(error){
  report(error);
  return;
 }
 const close=()=>{void session.browser.close().catch(()=>{});};
 signal.addEventListener('abort',close,{once:true});
 try{
  signal.throwIfAborted();
  step('初始化会话');
  let context;
  try{context=await isolatedContext(session,origin);}
  catch(error){report(error);return;}
  // The first form binds product slots. Keep service indexes stable within
  // each product, including misses, so callbacks never refer to a different ZIP.
  for(let index=0;index<input.services.length*batch.selected.length;index++){
   const service=input.services[index%input.services.length]!;
   signal.throwIfAborted();
   current=index;
   step('打开采集页面');
   let page;
   try{page=await context.newPage();}
   catch(error){report(error);return;}
   try{
    if(!serviceName.test(service))throw new CollectionError('请检查服务名或 Pod 关键字格式。');
    await withHistoryScope(origin,input,index,service,()=>collectService(page,input,index,service,origin,batch,step));
   }catch(error){
    if(report(error,false))return;
   }finally{await page.close().catch(()=>{});}
  }
 }finally{
  signal.removeEventListener('abort',close);
  await session.browser.close().catch(()=>{});
 }
};
