import {constants} from 'node:fs';
import {copyFile,stat,unlink} from 'node:fs/promises';
import timers from 'node:timers/promises';
import type {Browser,CDPSession,Download,Locator,Page,Response} from 'playwright-core';

export const maxArchiveBytes=512*1024*1024;
export type CollectionStage='启动浏览器'|'初始化会话'|'打开采集页面'|'登录管理面'|'打开运行日志'|'选择服务日志'|'选择显示方式'|
 '读取历史列表'|'返回采集表单'|'搜索采集对象'|'选择采集对象'|'设置采集时间'|'核对采集参数'|'提交采集任务'|'核对创建提示'|
 '等待采集完成'|'定位下载链接'|'点击下载'|'等待下载授权'|'核对下载文件'|'保存日志包';
const failureHints={
 multiple_matches:'发现多个可见的同名控件，请检查页面是否重复打开。',
 blocked:'目标控件被遮挡，请检查 OSMU 窗口中的提示框。',
 not_editable:'控件不可编辑，请检查页面是否加载完成。',
 closed:'浏览器窗口或会话已关闭，请保持 OSMU 窗口打开。',
 navigating:'页面正在跳转或控件已被替换，请核对当前页面。',
 timeout:'等待页面或控件响应超时，请检查 OSMU 窗口。',
 disk_full:'本地磁盘空间不足。',file_denied:'本地文件被占用或无写入权限。',
 file_missing:'本地临时文件或目录不存在。',file_exists:'目标文件已存在，未覆盖。',
 download_failed:'浏览器未能完成下载，请检查下载权限或浏览器的拦截提示。',
 unexpected:'出现未识别的异常，请按任务编号查看 OSMU 采集诊断日志。'
};
export type SelectionCounts={total:number;picked:number;matched:number;rows?:number;withService?:number};
export type DiagnosticCode=keyof typeof failureHints|WebProbeFailure|'start'|'success'|'manual'|'service_mode'|'pod_mode'|'filtered_service'|
 'search_changed'|'search_unfiltered'|'list_loading'|'counts_missing'|'count_mismatch'|'service_mismatch'|'labels_incomplete'|'transfer_unavailable'|
 'rejected'|'skipped'|'selection_mismatch'|'task_mismatch'|'range_mismatch'|'history_missing'|'file_mismatch'|'no_receipt'|
 'history_opened'|'history_empty'|'history_unstable'|'reopen_entry';
type Step=(stage:CollectionStage,code?:DiagnosticCode,counts?:SelectionCounts)=>void;
export type Collector=(input:{
 url:string;username:string;password:string;services:string[];start:string;end:string;
 signal:AbortSignal;path:(index:number)=>string;
 diagnose?:(index:number,stage:CollectionStage,code:DiagnosticCode,counts?:SelectionCounts)=>void;
 update:(index:number,state:'running'|'authorization'|'skipped'|'failed'|'downloaded',message:string)=>void;
})=>Promise<void>;
type Input=Parameters<Collector>[0];
type Login=Pick<Input,'url'|'username'|'password'|'signal'>;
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
const wrongSelection=()=>new CollectionError('采集对象与服务不一致或未能核实选中数量，已停止。',false,'selection_mismatch');
// Normalize date punctuation only. Dropping all non-digits would silently
// equate 07:00:00 PM with 07:00:00 or discard a time-zone marker.
const wallTime=(value:string)=>value.trim().replace(/(\d{4})[-./年](\d{2})[-./月](\d{2})日?[T\s]+/g,'$1-$2-$3 ');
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
const collectionTimes='input.eui-datepicker-input:visible';
const success=/^(?:采集成功|任务成功|成功|已完成|采集完成|完成|success(?:ful)?|succeed(?:ed)?|completed|finish(?:ed)?)$/i;
const failed=/失败|异常|取消|中止|终止|fail|error|exception|cancel|abort|unsuccessful/i;
const serviceName=/^[a-z0-9\u3400-\u9fff][a-z0-9\u3400-\u9fff._-]{0,127}$/i;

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
type BrowserPurpose='probe'|'collection';
type BrowserSession={browser:Browser;ignoreHTTPSErrors:boolean;acceptDownloads:boolean};
async function launch(signal:AbortSignal,purpose:BrowserPurpose):Promise<BrowserSession>{
 const headless=purpose==='probe';
 const configured=purpose==='collection'?process.env.OPS_OSMU_TLS_SPKI_SHA256?.trim():undefined;
 const pins=configured?configured.split(',').map(value=>value.trim()):[];
 if(pins.some(pin=>!/^[a-zA-Z0-9+/]{43}=$/.test(pin)||Buffer.from(pin,'base64').toString('base64')!==pin))
  throw new AccessError('OSMU 公钥指纹配置无效。','web_pin');
 const {chromium}=await import('playwright-core');
 for(const channel of headless?['chrome','msedge']:['msedge','chrome']){
  signal.throwIfAborted();
  try{
   const browser=await chromium.launch({channel,chromiumSandbox:true,headless,timeout:15000,
    args:pins.length?['--ignore-certificate-errors-spki-list='+pins.join(',')]:[]});
   // The explicit SPKI exceptions must never be overridden by the context.
   return {browser,ignoreHTTPSErrors:pins.length===0,acceptDownloads:purpose==='collection'};
  }catch{/* Do not surface browser diagnostics, URLs or launch arguments. */}
 }
 throw new CollectionError('无法打开 OSMU 窗口，请检查本机 Edge 或 Chrome。');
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

async function openLogPage(page:Page,origin:string,signal:AbortSignal){
 let response;
 // Chromium can reject goto() for a 404 with an empty response body.
 // Only a confirmed same-origin document response permits this fallback.
 let missing=false;
 const observe=(res:Response)=>{
  if(res.request().isNavigationRequest()&&res.frame()===page.mainFrame())
   missing=res.status()===404&&onOrigin(res.url(),origin);
 };
 page.on('response',observe);
 try{response=await page.goto(origin+managementEntry,{waitUntil:'domcontentloaded',timeout:30000});}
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

async function signIn(page:Page,origin:string,input:Login,session:{submitted:boolean},probe=false){
 if(probe)await openLoginForm(page,origin,input);
 else if(!await openLogPage(page,origin,input.signal)){
  // Some installations expose the log route only after a portal login.
  if(session.submitted)throw new AccessError('未找到 OSMU 登录表单或运行日志页，本批已停止。','web_form');
  await openLoginForm(page,origin,input,true);
 }
 const tab=page.locator(logTab);
 const check=()=>checkLoginOrigin(page,origin,input.signal);
 check();
 const needsLogin=probe||!await tab.isVisible();
 if(needsLogin&&session.submitted){
  // A new page can briefly render the sign-in form while checking its session.
  await tab.waitFor({timeout:10000}).catch(()=>{throw new AccessError('OSMU 会话已失效，本批已停止，未重复登录。');});
 }else if(needsLogin){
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
   if(probe)await verifyProbe(page,origin,input.signal,before,landing,initial);
   else{
    await loginMarker(page).waitFor({timeout:30000});
    check();
    // A signed-in portal is not a log page. Reuse its session, never resubmit.
    if(!await tab.isVisible()&&pageRoute(page.url())!==managementEntry&&
       !await page.locator(formControls.join(',')).first().isVisible()){
     if(!await openLogPage(page,origin,input.signal))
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
}
async function dismissReminder(page:Page){
 const reminder=page.locator(dialogSelector+',[class*="drawer"]:visible').filter({hasText:/稍后提醒|Remind me after/i,hasNotText:permission})
  .getByRole('button',{name:/^(确定|OK)$/i});
 if(await reminder.count()===1)await reminder.click();
}
async function runLogTab(page:Page,signal:AbortSignal,step:Step){
 step('打开运行日志');
 await dismissReminder(page);
 await page.locator(logTab).click();
 step('选择服务日志');
 await page.locator('#log-type_radio_1:visible').click();
 // The optional Pod mode is rendered asynchronously after choosing service logs.
 step('选择显示方式');
 const pods=page.locator(podMode);
 await pause(1000,signal);
 if(await pods.isVisible()){
  await pods.click();
  await pause(500,signal);
  step('选择显示方式','pod_mode');
 }else step('选择显示方式','service_mode');
}

type Selection={summary:string;names:string[];busy?:boolean};
function counters(text:string,after=false){
 // EUI may append the first page number directly to the count ("已选: 41/1").
 // In a two-panel transfer control the last footer belongs to the destination.
 const summary=text.replace(/((?:已选(?:择)?|selected(?:\s+records)?)\s*[:：]?\s*\d+)1\s*\/\s*[1-9]\d*\b/ig,'$1 ');
 const count=(pattern:RegExp)=>Number([...summary.matchAll(pattern)].at(after?-1:0)?.[1]);
 return {total:count(/(?:总计|total(?:\s+records)?)\s*[:：]?\s*(\d+)/ig),
  picked:count(/(?:已选(?:择)?|selected(?:\s+records)?)\s*[:：]?\s*(\d+)/ig)};
}
function compactLabel(text:string){
 return text.replace(/[\u200b\u00ad\ufeff]/g,'').trim().replace(/\s*[（(]\s*/g,'(').replace(/\s*[）)]/g,')');
}
// A service can occupy several rows, each with a category of its own.
// Keep the service boundary exact even if another service contains the query.
function serviceObject(label:string,service:string){
 const name=compactLabel(label).toLowerCase(),key=service.toLowerCase();
 if(name===key)return key;
 const pair=name.match(/^([^\s()/]+)(?:\(([^()]+)\)|(?:\s+|\s*\/\s*)([^\s()/]+))$/);
 if(pair&&pair[1]!==key)return;
 const category=pair?.[2]??pair?.[3]??name;
 if(category.startsWith(key+'-')&&/^[\w\u3400-\u9fff.-]+[.-]log$/.test(category))return category;
}
// A search result is a display label, not a history scope. Once OSMU has
// narrowed the list, verify the service token without imposing a category
// suffix, fixed column order or punctuation on the whole row.
function displaysService(label:string,key:string){
 const text=compactLabel(label).toLowerCase();
 if(/^(?:搜索词|搜索关键字|搜索结果|关键字|关键词|search(?: term| results?)?|keyword)\s*[:：\s]/i.test(text))return false;
 const tokens:string[]=text.match(/[a-z0-9\u3400-\u9fff._-]+/g)??[];
 // A matching category inside another service's scope is not sufficient.
 for(const part of text.matchAll(/([a-z0-9\u3400-\u9fff._-]+)\(([^()]*)\)/g)){
  const owner=part[1]!,detail=part[2]!;
  if(!serviceObject(owner,key)&&(owner.includes(key)||detail.includes(key)))return false;
  if(owner===key&&/^[a-z0-9_.]+-/.test(detail)&&!detail.startsWith(key+'-'))return false;
 }
 if(tokens.some(token=>/[.-]log$/.test(token)&&token!==key&&!token.startsWith(key+'-')))return false;
 if(tokens.includes(key))return true;
 // "api-admin | api-admin-access-log" belongs to api-admin. A category
 // alone can prove the service only if there is no separate owner field.
 const identifiers=tokens.filter(token=>/[a-z]/.test(token)||token.includes(key));
 return identifiers.length===1&&!!serviceObject(identifiers[0]!,key);
}
type SelectionCheck={names:Set<string>;counts:SelectionCounts;code:'success'|'filtered_service'};
function checkSelection(state:Selection,service:string,expected:number|undefined,serviceMode:boolean,filtered:boolean):SelectionCheck{
 const {total,picked}=counters(state.summary,expected!==undefined);
 if(!serviceName.test(service))throw wrongSelection();
 if(state.busy)throw new CollectionError('采集对象列表仍在加载，请稍后核对。',false,'list_loading');
 if(expected===undefined&&(picked===0||Number.isNaN(picked))&&(total===0||Number.isNaN(total)&&emptyList.test(state.summary)))
  throw new CollectionError('没有对应服务，已跳过。',true);
 if(!Number.isSafeInteger(total)||!Number.isSafeInteger(picked))
  throw new CollectionError('未读到采集对象列表中的总数和已选数，未提交任务。',false,'counts_missing');
 // Include all rendered rows in diagnostics, including ancillary text.
 const key=service.toLowerCase();
 const containsService=(name:string)=>compactLabel(name).toLowerCase().includes(key);
 const candidates=state.names.filter(containsService);
 const labels=state.names.map(name=>serviceMode?serviceObject(name,key):containsService(name)?compactLabel(name):undefined);
 const matched=labels.filter((name):name is string=>!!name);
 const foreign=labels.length!==matched.length;
 const names=new Set(matched);
 const counts={total,picked,matched:matched.length,rows:state.names.length,withService:candidates.length};
 if(picked!==(expected??0))
  throw new CollectionError('应选 '+(expected??0)+' 项，页面显示已选 '+picked+' 项，未提交任务。',false,'count_mismatch',counts);
 const required=expected??total;
 if(serviceMode&&filtered&&required>0&&(foreign||matched.length!==required)){
  // EUI can expose an extra header or footer as a row. Count each result
  // once, even when both its service and category contain the query.
  const extra=state.names.filter(name=>!containsService(name));
  const conflicting=extra.some(name=>/[.-]log\b|[\w.-]+\s*[(（][^()（）]+[）)]/i.test(name));
  if(!conflicting&&candidates.length===required&&candidates.every(label=>displaysService(label,key))){
   const identities=matched.length===required?names:new Set([key]);
   return {names:identities,counts:{...counts,matched:required},code:'filtered_service'};
  }
  // A counters-only destination is useful only after the source objects
  // were verified and the move changed the selected count from zero to N.
  if(expected!==undefined&&(total===expected||total===0)&&state.names.every(name=>!name.trim()))
   return {names:new Set([key]),counts,code:'filtered_service'};
 }
 if(serviceMode&&foreign)
  throw new CollectionError('采集列表中有无法匹配目标服务的对象，未提交任务。',false,'service_mismatch',counts);
 // Count physical rows in service mode, but keep the full, distinct Pod
 // identity check when the transfer list is in Pod mode.
 if(!required||(serviceMode?matched.length:names.size)!==required)
  throw new CollectionError('需要核对 '+required+' 项，识别到 '+matched.length+' 项匹配对象，未提交任务。',false,'labels_incomplete',counts);
 return {names,counts:{total,picked,matched:required},code:'success'};
}
export function selection(state:Selection,service:string,expected?:number,serviceMode=false){
 return checkSelection(state,service,expected,serviceMode,false).names;
}
export async function selected(control:Locator,after:boolean):Promise<Selection>{
 return control.evaluate((button,{emptyPattern,after})=>{
  const empty=new RegExp(emptyPattern,'i');
  const visible=(el:HTMLElement)=>el.getClientRects().length>0&&getComputedStyle(el).visibility!=='hidden';
  // Prefer the common transfer list, not a "no data" label in just its left
  // pane after moving rows. Never use a history table or the entire page.
  let root=button.closest<HTMLElement>('.eui_doubleSelect')??button.parentElement;
  let absent='';
  while(root&&root!==document.body&&!root.querySelector('#run-log-tab, input.eui-datepicker-input')){
   const text=root.innerText;
   if(/总计|Total/i.test(text)&&/已选|Selected/i.test(text)){
    const busy=!!root.closest('[aria-busy=true]')||!!root.querySelector('[aria-busy=true]');
    const side=root.querySelector<HTMLElement>(after?'.eui_doubleSelect_right':'.eui_doubleSelect_left');
    // The pane can also contain a search echo, select-all header and a
    // pagination UL. Only the data list describes the transfer objects.
    const listSelector='[role=listbox],.eui_doubleSelect_list';
    const lists=Array.from((side??root).querySelectorAll<HTMLElement>(listSelector)).filter(visible);
    const panel=(lists.length===1?lists[0]:!side&&lists.length===2?lists[after?1:0]:undefined)??side??root;
    const controls='footer,nav,thead,[class*="pagin" i],[class*="pager" i],[class*="eui_page" i],'+
     '.eui_doubleSelect_page,.eui_doubleSelect_footer,.eui_doubleSelect_title,[aria-hidden=true]';
    const dataRow=(el:HTMLElement)=>visible(el)&&!el.closest(controls);
    const items='li,[role=option],[role=treeitem],tr:has(td),[class*="doubleSelect"][class$="_item"]';
    // A layout table or tree node may enclose the entire list. Read the
    // individual options, never a wrapper with all labels concatenated.
    const rows=Array.from(panel.querySelectorAll<HTMLElement>(items)).filter(el=>dataRow(el)&&!el.querySelector(items));
    const field=(el:HTMLElement)=>{
     const text=el.innerText.trim().replace(/^[☐☑✓✔]\s*/,'');
     const full=el.title||el.getAttribute('aria-label')||el.querySelector<HTMLElement>('[title]')?.title;
     return full&&(!text||/…|\.\.\./.test(text)||/^(?:应用|服务|运行|访问|错误|其他)日志$/.test(text))?full.trim():text;
    };
    const label=(el:HTMLElement)=>{
     // Keep a qualified object together, separate from the row number and
     // namespace. A second qualified object is never auxiliary metadata.
     if(el instanceof HTMLTableRowElement){
      const cells=Array.from(el.cells).filter(dataRow).map(field).filter(Boolean);
      if(cells.length>1&&/^\d+$/.test(cells[0]!))cells.shift();
      if(cells.length===2&&/[)）]$/.test(cells[0]!)&&/^[\w.-]+$/.test(cells[1]!)&&!/[.-]log$/i.test(cells[1]!))return cells[0]!;
      return cells.join(' ');
     }
     const text=field(el);
     const name=el.querySelector<HTMLElement>('.eui_doubleSelect_item_name');
     if(name&&visible(name)){
      const object=field(name);
      if(/[)）]$/.test(object)&&text.startsWith(object)&&/^(运行中|Running)$/i.test(text.slice(object.length).trim()))return object;
     }
     // Adjacent inline spans have no separator in innerText. Require the
     // same prefix in both fields before interpreting the second as a log.
     const fields=Array.from(el.querySelectorAll<HTMLElement>(':scope > span')).filter(dataRow).map(field);
     if(fields.length===2&&fields.join('')===text&&fields[1]!.startsWith(fields[0]+'-'))return fields.join(' ');
     return text;
    };
    if(rows.length)return {summary:text,names:rows.map(label),busy};
    if(panel.matches(listSelector)){
     const children=Array.from(panel.querySelectorAll<HTMLElement>(':scope > div,:scope > label')).filter(dataRow);
     if(children.length)return {summary:text,names:children.map(label),busy};
    }
    // Plain div lists have no option role. Preserve row boundaries and
    // remove only the actual footer and transfer controls.
    const names=panel.innerText.replace(/\s*[（(]\s*/g,'(').replace(/\s*[）)]/g,')')
     .replace(/(?:总计|total(?:\s+records)?)\s*[:：]?\s*\d+[\s,，]*(?:已选(?:择)?|selected(?:\s+records)?)\s*[:：]?\s*\d+(?:\s*\/\s*\d+)?/ig,'')
     .split(/\r?\n/).map(v=>v.trim()).filter(v=>v&&!/^(?:[<>]{1,2}|\d+\s*\/\s*\d+|上一页|下一页|prev(?:ious)?|next)$/i.test(v));
    return {summary:text,names,busy};
   }
   if(empty.test(text)||/(?:总计|Total(?: records)?)\s*[:：]?\s*0\b/i.test(text))absent=text;
   root=root.parentElement;
  }
  return {summary:absent,names:[]};
 },{emptyPattern:emptyList.source,after});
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
async function configure(page:Page,service:string,input:Input,index:number,step:Step){
 const prior=await baseline(page,originOf(input.url),input.signal,step);
 step('搜索采集对象');
 await dismissReminder(page);
 const serviceMode=!await page.locator(podMode).isVisible();
 const search=await searchField(page);
 const readSource=async()=>{
  const transfer=await transferButton(page);
  return selected(await transfer.count()===1?transfer:search,false);
 };
 // The service grid loads independently from the search field. A transient
 // empty grid cannot establish that Enter narrowed the original list.
 let before=await readSource();
 for(let pass=0;serviceMode&&pass<8;pass++){
  const {total,picked}=counters(before.summary);
  if(!before.busy&&Number.isSafeInteger(total)&&total>0&&Number.isSafeInteger(picked))break;
  await pause(350,input.signal);
  before=await readSource();
 }
 const initial=counters(before.summary);
 await search.fill(service);
 await pause(500,input.signal);
 await search.press('Enter');
 // The filter and the two panes render independently. Wait for two matching
 // observations; never replay the transfer or submit while the list changes.
 const observe=async(expected?:number)=>{
  let stable='';
  const after=expected!==undefined;
  for(let pass=0;pass<18;pass++){
   await pause(pass===0?(after?600:1500):350,input.signal);
   const move=await transferButton(page);
   const state=await selected(await move.count()===1?move:search,after);
   const {total,picked}=counters(state.summary,after);
   try{
    if(!after){
     const query=(await search.inputValue()).trim();
     if(query!==service&&(query||!(initial.total>total)))
      throw new CollectionError('搜索框未保留指定关键字，未选择任何对象。',false,'search_changed');
    }
    const filtered=!before.busy&&initial.picked===0&&Number.isSafeInteger(initial.total)&&initial.total>(expected??total);
    const result=checkSelection(state,service,expected,serviceMode,filtered);
    const signature=JSON.stringify([result.counts,[...result.names].sort(),
     result.code==='filtered_service'?state.names:undefined]);
    if(stable===signature)return {...result,move};
    stable=signature;
   }catch(error){
    if(!(error instanceof CollectionError))throw error;
    stable='';
    if(pass===17){
     if(!after&&initial.total===total&&initial.picked===picked&&total>0&&!state.busy&&
        error.code!=='search_changed'&&JSON.stringify(before.names)===JSON.stringify(state.names))
      throw new CollectionError('搜索后列表未变化，无法确认过滤结果，未全选。',false,'search_unfiltered',error.counts);
     throw error;
    }
   }
  }
  throw new CollectionError('采集对象列表持续变化，未提交任务。',false,'list_loading');
 };
 const {names:found,counts,move,code}=await observe();
 let names=found;
 step('搜索采集对象',code,counts);
 step('选择采集对象');
 if(await move.count()!==1||!await move.isEnabled())
  throw new CollectionError('未找到唯一可用的全选按钮，未提交任务。',false,'transfer_unavailable',counts);
 const checkPicked=async(stage:'选择采集对象'|'核对采集参数')=>{
  const picked=await observe(counts.total);
  // The destination may display only the service while the source showed
  // its log categories, or vice versa. Retain the more specific identities.
  const bare=(labels:Set<string>)=>serviceMode&&labels.size===1&&labels.has(service.toLowerCase());
  if(bare(names))names=picked.names;
  else if(!bare(picked.names)&&(names.size!==picked.names.size||[...names].some(n=>!picked.names.has(n))))
   throw new CollectionError('已选对象与搜索结果不一致，未提交任务。',false,'selection_mismatch',picked.counts);
  step(stage,picked.code,picked.counts);
 };
 input.signal.throwIfAborted();
 await move.click();
 await checkPicked('选择采集对象');
 step('设置采集时间');
 await setTime(page,input,index,step);
 step('核对采集参数');
 await dismissReminder(page);
 await checkPicked('核对采集参数');
 // Include tasks submitted by others while this form was being configured.
 for(const row of await readHistory(page)??[])prior.add(row.key);
 await checkTime(page,input);
 return {names,prior,serviceMode,objectCount:counts.total};
}
async function timeMatches(page:Page,input:Input){
 // The HTML value attribute can still hold the page-load default after a
 // successful edit. Check the live values, then verify the actual task range.
 const actual=await page.locator(collectionTimes).evaluateAll(els=>els.map(el=>
  el instanceof HTMLInputElement&&el!==document.activeElement?el.value:''));
 return actual.length===2&&wallTime(actual[0]!)===input.start&&wallTime(actual[1]!)===input.end;
}
async function setTime(page:Page,input:Input,index:number,step:Step){
 const times=page.locator(collectionTimes);
 if(await times.count()!==2)throw new CollectionError('无法定位采集时间范围，已停止。');
 // Commit each editable EUI field with a real focus change. Never overwrite
 // a read-only picker with JS: the displayed value can diverge from its model.
 for(const [i,value] of [input.start,input.end].entries()){
  const field=times.nth(i);
  try{
   if(!await field.isEditable())continue;
   await field.fill(value,{timeout:3000});
   await field.press('Tab',{timeout:3000});
  }catch(error){
   input.signal.throwIfAborted();
   step('设置采集时间',failureCode(error));
   if(page.isClosed())throw new CollectionError('OSMU 窗口已关闭，未开始采集。');
   // A picker may switch to read-only or replace its input while editing.
   break;
  }
 }
 await pause(1000,input.signal);
 if(await timeMatches(page,input))return;
 await page.bringToFront();
 step('设置采集时间','manual');
 input.update(index,'authorization','请在 2 分钟内将 OSMU 时间设为 '+input.start+' 至 '+input.end+' 并点击空白处。校准后自动开始，请勿手动提交。');
 let stable=false;
 for(let attempt=0;attempt<120;attempt++){
  await pause(1000,input.signal);
  const matches=await timeMatches(page,input);
  if(matches&&stable)return;
  stable=matches;
 }
 throw new CollectionError('未能在 2 分钟内确认指定时间范围，未开始采集。',false,'timeout');
}
async function checkTime(page:Page,input:Input){
 if(!await timeMatches(page,input))
  throw new CollectionError('时间范围回读不一致，未开始采集。',false,'range_mismatch');
}

type HistoryRow={key:string;id:string;user:string;objects:string;range:string;created:string;file:string;status:string;downloadable?:boolean};
const statusColumn=/^(?:(?:采集)?(?:任务)?状态|(?:collection )?(?:task )?status)$/i;
const fileColumn=/^(?:日志包名称|(?:日志|压缩)?文件(?:名|名称)?|(?:log |archive )?file(?:\s*name)?)$/i;
// EUI can omit the status, progress and duration labels while still rendering
// those three cells. Only infer their positions for this exact history layout.
const scopeHead=['采集范围','命名空间','采集时间范围','创建时间','文件名','包大小','异常原因','操作'];
function scopeHeader(row:string[]){
 if(row.length!==8&&row.length!==11)return false;
 const labels=row.map(v=>v.replace(/\s+/g,''));
 const columns=labels.length===8?[0,1,2,3,4,5,6,7]:[0,1,2,5,7,8,9,10];
 if(!columns.every((n,i)=>labels[n]===scopeHead[i]))return false;
 return labels.length===8||(!labels[3]||statusColumn.test(labels[3]))&&(!labels[4]||/^(?:采集)?进度$/.test(labels[4]))&&
  (!labels[6]||/^(?:采集)?(?:耗时|时长|用时)$/.test(labels[6]));
}
const isHeader=(row:string[])=>row.some(v=>statusColumn.test(v))&&row.some(v=>fileColumn.test(v))||scopeHeader(row);
function historyRow(id:string,user:string,objects:string,range:string,created:string,file:string,status:string):HistoryRow{
 const key=JSON.stringify([id,user,objects,rangeKey(range),wallTime(created)]);
 return {key,id,user,objects,range,created,file,status};
}
export function history(tables:string[][][]){
 const records:HistoryRow[]=[];
 let found=false;
 for(const [index,table] of tables.entries()){
  const header=table.findIndex(isHeader);
  if(header<0)continue;
  const head=table[header]!;
  const scoped=scopeHeader(head);
  const col=(rx:RegExp)=>head.findIndex(h=>rx.test(h));
  const status=col(statusColumn),file=col(fileColumn);
  const created=col(/创建时间|创建于|^created(?: at| on| time)?$|create time|creation time/i);
  const objects=col(/对象|服务名|^采集范围$|object|service name|pod name/i);
  const range=col(/时间范围|时间段|采集时间|日志时间|time range|time period|collection time/i);
  const id=col(/^(?:任务(?:ID|编号|号)|task (?:id|no\.?|number))$/i);
  const user=col(/创建人|创建者|操作员|用户名|created by|creator|operator|user ?name/i);
  if(!scoped&&[created,objects,range].includes(-1))continue;
  found=true;
  // EUI can put column labels and data in separate, adjacent tables.
  // A title row, a header for another table or an arbitrary 11-column
  // table is not sufficient evidence of a task's identity.
  let data=table.slice(header+1);
  const adjacent=tables[index+1]??[];
  if(!data.length&&adjacent.length&&!adjacent.some(isHeader)&&(scoped||adjacent[0]?.length===head.length))data=adjacent;
  for(const cells of data){
   if(scoped){
    if(!cells.length||cells.length===1&&emptyList.test(cells[0]!)||isHeader(cells))continue;
    const expanded=cells.length===11;
    if(!expanded&&cells.length!==8)return;
    const row=historyRow('','',cells[0]!,cells[2]!,cells[expanded?5:3]!,cells[expanded?7:4]!,expanded?cells[3]!:'');
    if(!row.objects||!row.range||!row.created)return;
    // In the eight-cell view require an explicit download action and no
    // reported exception. The unique visible link is checked again at click.
    if(!expanded)row.downloadable=/^(?:--?|—)?$/.test(cells[6]!)&&/^下载(?:\s*删除)?$/.test(cells[7]!);
    records.push(row);
    continue;
   }
   if(cells.length!==head.length||isHeader(cells)||user>=0&&!cells[user])continue;
   records.push(historyRow(cells[id]??'',cells[user]??'',cells[objects]!,cells[range]!,cells[created]!,cells[file]!,cells[status]!));
  }
 }
 return found?records:undefined;
}
async function readHistory(page:Page){
 const snapshot=await page.locator('table:visible').evaluateAll(tables=>{
  // A visible header with a separate, still-loading body is not an empty
  // history. Keep this distinct from a page with no history section.
  if(tables.some(table=>table.closest('[aria-busy=true]')||table.querySelector('tbody[aria-busy=true]')))return null;
  return tables.map(table=>Array.from(table.querySelectorAll('tr'),row=>Array.from(row.querySelectorAll(':scope > th,:scope > td'),cell=>
   (cell.textContent??'').trim().replace(/\s+/g,' '))));
 });
 return snapshot===null?null:history(snapshot);
}
const historyButton=/^(?:历史任务列表|历史任务|Historical Tasks|Historical Task List|History Task List)$/i;
async function restoreForm(page:Page,origin:string,signal:AbortSignal,step:Step){
 step('返回采集表单');
 checkLoginOrigin(page,origin,signal);
 const modal=page.locator(dialogSelector+',[class*="drawer"]:visible').filter({has:page.locator('table:visible')});
 const close=modal.getByRole('button',{name:/^(关闭(?:历史任务(?:列表)?)?|返回|Close(?: History)?|Back)$/i});
 if(await close.count()===1){
  await close.click();
  await modal.first().waitFor({state:'hidden',timeout:3000}).catch(()=>{});
 }
 // Some installations replace the entire form, others cover it with an
 // unclosable history view. Do not click a stale tab through the overlay.
 if(!await modal.count()&&await page.locator(collectionTimes).count()===2){
  const search=await searchField(page);
  if(await search.isVisible()&&await search.click({trial:true,timeout:1000}).then(()=>true,()=>false))return;
 }
 checkLoginOrigin(page,origin,signal);
 step('返回采集表单','reopen_entry');
 // A hash-only goto may leave the history DOM intact. Start a fresh GET
 // in this tab, keeping its session storage without replaying a login POST.
 await page.goto('about:blank',{waitUntil:'commit'});
 signal.throwIfAborted();
 if(!await openLogPage(page,origin,signal))
  throw new AccessError('读取历史后无法返回 OSMU 采集页面，本批已停止。','web_form');
 const tab=page.locator(logTab);
 await tab.waitFor({timeout:10000}).catch(()=>{
  throw new AccessError('读取历史后未能恢复运行日志页，请检查会话是否过期。未重复登录。','web_unverified');
 });
 checkLoginOrigin(page,origin,signal);
 await runLogTab(page,signal,step);
}
async function baseline(page:Page,origin:string,signal:AbortSignal,step:Step){
 step('读取历史列表');
 let rows=await readHistory(page);
 // Give the inline history a chance to render before leaving the form.
 for(let attempt=0;!rows&&attempt<3;attempt++){
  await pause(400,signal);
  rows=await readHistory(page);
 }
 const toggle=page.getByRole('button',{name:historyButton});
 const opened=rows===undefined&&await toggle.count()===1;
 if(opened){
  checkLoginOrigin(page,origin,signal);
  await toggle.click();
  step('读取历史列表','history_opened');
 }
 // Rendering the header can precede listing existing tasks. Do not accept
 // the first transient empty frame as proof that all later rows are new.
 let seen=rows!==undefined;
 for(let attempt=0;attempt<25;attempt++){
  const previous=rows;
  await pause(400,signal);
  rows=await readHistory(page);
  if(rows!==undefined)seen=true;
  if(rows&&previous&&(rows.length||attempt===24)&&rows.length===previous.length&&
   rows.every((row,i)=>row.key===previous[i]?.key)){
   step('读取历史列表',rows.length?'success':'history_empty');
   const prior=new Set(rows.map(r=>r.key));
   if(opened)await restoreForm(page,origin,signal,step);
   checkLoginOrigin(page,origin,signal);
   return prior;
  }
 }
 if(seen)throw new CollectionError('OSMU 历史任务列表持续变化，无法核对已有任务，未开始采集。',false,'history_unstable');
 throw new CollectionError('未能识别 OSMU 历史任务列表，请核对表头和查看权限。未开始采集。',false,'history_missing');
}

type Target=Pick<Input,'username'|'start'|'end'>&{names:Set<string>;prior:Set<string>;taskId:string;service?:string;objectCount?:number};
function sameObjects(label:string,target:Target){
 const objects=compactLabel(label).replace(/\)(?=[\w\u3400-\u9fff])/g,') ').split(/[\s,，、;；]+/).filter(Boolean);
 if(!target.service)return objects.length===target.names.size&&objects.every(name=>target.names.has(name))&&
  new Set(objects).size===objects.length;
 // A service-only installation may summarize several log categories in a
 // single cell. Verify the exact service and any categories we could read.
 const service=target.service.toLowerCase();
 const expected=new Set([...target.names].map(name=>serviceObject(name,service)));
 if(!expected.size||expected.has(undefined)||!objects.length)return false;
 const actual=objects.map(name=>{
  const exact=serviceObject(name,service);
  if(exact||!expected.has(service))return exact;
  // A custom category may lack a "-log" suffix. Require both the explicit
  // service owner and its exact prefix inside the history parentheses.
  const pair=name.toLowerCase().match(/^([^()]+)\(([\w\u3400-\u9fff.-]+)\)$/);
  if(pair?.[1]===service&&pair[2]!.startsWith(service+'-'))return pair[2];
 });
 if(actual.some(name=>!name))return false;
 if(objects.length===1){
  if(expected.has(actual[0]))return true;
  return expected.has(service)&&objects[0]!.includes('(');
 }
 if(expected.size===1&&expected.has(service))return actual.length===target.objectCount;
 return new Set(actual).size===expected.size&&actual.length===expected.size&&actual.every(name=>expected.has(name));
}
function inScope(row:HistoryRow,target:Target){
 return !target.prior.has(row.key)&&!!row.created&&(!row.user||row.user===target.username)&&
  (!target.taskId||row.id===target.taskId)&&sameObjects(row.objects,target);
}
export function matchTask(rows:HistoryRow[],target:Target){
 const matches=rows.filter(row=>sameRange(row.range,target)&&inScope(row,target));
 if(matches.length>1)throw mismatch();
 const row=matches[0];
 if(!row)return;
 if(emptyLogs.test(row.status)||emptyLogs.test(row.file))throw noLogs();
 if(failed.test(row.status))throw new CollectionError('OSMU 采集失败，未下载文件。');
 return row;
}
const confirmation='#testid-create-task-2nd-confirm-dialog-ok-btn:visible';
async function start(page:Page,input:Input,index:number,step:Step){
 step('提交采集任务');
 const startLabel=/^\s*(?:开\s*始\s*采\s*集|Start\s+Collection)\s*$/i;
 // A different aria-label can mask the button's visible EUI text. Resolve
 // the union before clicking so two actionable buttons still fail strict mode.
 await page.getByRole('button',{name:startLabel}).or(page.locator('button:visible').filter({hasText:startLabel})).click();
 step('核对创建提示');
 const dialogs=page.locator(dialogSelector);
 const confirm=page.locator(confirmation);
 const receipt=dialogs.filter({hasText:/任务创建成功|成功创建任务|task (?:has been )?created successfully|successfully created (?:the )?task/i});
 let confirmed=false;
 for(let attempt=0;attempt<16;attempt++){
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
    input.signal.throwIfAborted();
    await confirm.click();
   }else{
    await page.bringToFront();
    step('核对创建提示','manual');
    input.update(index,'authorization','请在 OSMU 窗口核对采集提示并自行处理，勿更改时间范围。');
    await confirm.waitFor({state:'hidden',timeout:120000})
     .catch(()=>{throw new CollectionError('等待采集确认超时，未下载文件。',false,'timeout');});
    input.update(index,'running','正在核对本次采集任务。');
   }
   attempt=0;
   continue;
  }
  if(!await receipt.count())continue;
  const text=await receipt.first().innerText();
  if(permission.test(text))throw mismatch();
  const taskId=text.match(/(?:任务(?:编号|ID|号)|task (?:id|number|no\.?))\s*[:：#]\s*([a-z0-9_-]+)/i)?.[1]??'';
  const ok=receipt.getByRole('button',{name:/^(确定|OK)$/i});
  if(await ok.count()===1)await ok.click();
  step('核对创建提示','success');
  return taskId;
 }
 step('核对创建提示','no_receipt');
 return '';
}
const readyToDownload=(row:HistoryRow)=>success.test(row.status)||row.downloadable===true;
async function waitForTask(page:Page,target:Target,signal:AbortSignal){
 const until=Date.now()+300000;
 let key='',otherRange=false;
 for(let pass=0;pass<60&&Date.now()<until;pass++){
  signal.throwIfAborted();
  const rows=await readHistory(page);
  const row=matchTask(rows??[],target);
  if(row){
   if(key&&key!==row.key)throw mismatch();
   key=row.key;
   if(readyToDownload(row)){
    if(!row.file||!/^.+\.zip$/i.test(row.file))throw mismatch();
    return row;
   }
  }else if(rows?.some(r=>inScope(r,target)&&/\d{2}:\d{2}:\d{2}/.test(r.range))){
   // With no receipt ID another user's task may appear before ours.
   // Keep looking for the requested range but never download the default.
   otherRange=true;
   if(target.taskId)break;
  }
  if(pass%3===0){
   const refresh=page.getByRole('button',{name:/^(刷新|Refresh)$/i});
   const history=page.getByRole('button',{name:historyButton});
   if(rows===undefined&&await history.count()===1)await history.click();
   else if(rows!==null&&await refresh.count()===1)await refresh.click();
  }
  await pause(5000,signal);
 }
 if(!key&&otherRange)throw new CollectionError('OSMU 历史任务中的时间与指定范围不一致，未下载文件。',false,'range_mismatch');
 throw new CollectionError('等待本次采集完成超时，未下载文件。',false,'timeout');
}
async function save(download:Download,path:string,signal:AbortSignal){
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
async function downloadRow(page:Page,cdp:CDPSession,row:HistoryRow,target:Target,input:Input,index:number,origin:string,step:Step){
 // The history table can reorder or be replaced between polling and clicking.
 // Check for concurrent matches again and keep the locator bound to every field.
 await page.bringToFront();
 await dismissReminder(page);
 const fresh=matchTask(await readHistory(page)??[],target);
 if(fresh?.key!==row.key||fresh.file!==row.file||!readyToDownload(fresh))throw mismatch();
 let rows=page.locator('table:visible tr:visible');
 for(const name of [row.file,row.created,row.range,row.objects,row.user,row.id,fresh.status]){
  if(name)rows=rows.filter({has:page.getByRole('cell',{name,exact:true}).or(page.getByRole('gridcell',{name,exact:true}))});
 }
 const link=rows.locator('a:visible,button:visible').filter({hasText:/^\s*(下载|Download)\s*$/i});
 if(await rows.count()!==1||await link.count()!==1||!onOrigin(page.url(),origin))throw mismatch();
 const timeout=AbortSignal.timeout(120000),limit=new AbortController();
 const signal=AbortSignal.any([input.signal,timeout,limit.signal]);
 cdp.on('Page.downloadProgress',event=>{
  if(event.receivedBytes>maxArchiveBytes||event.totalBytes>maxArchiveBytes)limit.abort();
 });
 input.signal.throwIfAborted();
 input.update(index,'authorization','如 OSMU 显示授权提示，请在原窗口核实并亲自确认下载。');
 step('点击下载');
 let clicked=false;
 try{
  const [file]=await Promise.all([page.waitForEvent('download',{timeout:120000}),link.click().then(()=>{
   clicked=true;
   step('等待下载授权');
  })]);
  step('核对下载文件');
  if(!onOrigin(file.url(),origin)||file.suggestedFilename()!==row.file){
   await file.cancel();
   throw new CollectionError('下载来源或文件名与本次任务不一致，未保存文件。',false,'file_mismatch');
  }
  step('保存日志包');
  input.update(index,'running','正在保存本次采集的日志包。');
  await save(file,input.path(index),signal);
 }catch(error){
  if(limit.signal.aborted)throw new CollectionError('日志包超过 512 MiB，已停止下载。');
  if(timeout.aborted||clicked&&error instanceof Error&&error.name==='TimeoutError')
   throw new CollectionError('等待授权或下载超时，未保存文件。',false,'timeout');
  throw error;
 }
}

async function collectService(page:Page,input:Input,index:number,service:string,origin:string,session:{submitted:boolean},step:Step){
 const {signal}=input;
 const cdp=await restrict(page,origin);
 page.setDefaultTimeout(15000);
 page.on('popup',popup=>{void popup.close().catch(()=>{});});
 input.update(index,'running','正在打开管理面并核实服务。');
 step('登录管理面');
 await signIn(page,origin,input,session);
 await runLogTab(page,input.signal,step);
 const {names,prior,serviceMode,objectCount}=await configure(page,service,input,index,step);
 signal.throwIfAborted();
 if(!onOrigin(page.url(),origin))throw mismatch();
 input.update(index,'running','正在采集，等待本次任务完成。');
 const taskId=await start(page,input,index,step);
 const target={username:input.username,start:input.start,end:input.end,names,prior,taskId,...(serviceMode?{service,objectCount}:{})};
 step('等待采集完成');
 const row=await waitForTask(page,target,signal);
 signal.throwIfAborted();
 step('定位下载链接');
 await downloadRow(page,cdp,row,target,input,index,origin,step);
 signal.throwIfAborted();
 step('保存日志包','success');
 input.update(index,'downloaded','日志包已保存。');
}

async function isolatedContext({browser,ignoreHTTPSErrors,acceptDownloads}:BrowserSession,origin:string){
 const context=await browser.newContext({
  ignoreHTTPSErrors,acceptDownloads,serviceWorkers:'block',viewport:null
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
  await signIn(page,origin,input,{submitted:false},true);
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
 let stage:CollectionStage='启动浏览器';
 let current=0;
 const step:Step=(next,code='start',counts)=>{
  stage=next;
  input.diagnose?.(current,next,code,counts);
 };
 function report(error:unknown,stopBatch:boolean){
  signal.throwIfAborted();
  const known=error instanceof CollectionError,code=failureCode(error);
  step(stage,known?error.code:code,known?error.counts:undefined);
  const message=known?error.message:stage+'失败，'+failureHints[code];
  const end=stopBatch?input.services.length:current+1;
  for(let i=current;i<end;i++)input.update(i,known&&error.skip?'skipped':'failed',message);
 }
 let session:BrowserSession;
 step('启动浏览器');
 try{session=await launch(signal,'collection');}
 catch(error){
  report(error,true);
  return;
 }
 const login={submitted:false};
 const close=()=>{void session.browser.close().catch(()=>{});};
 signal.addEventListener('abort',close,{once:true});
 try{
  signal.throwIfAborted();
  step('初始化会话');
  let context;
  try{context=await isolatedContext(session,origin);}
  catch(error){report(error,true);return;}
  for(const [index,service] of input.services.entries()){
   signal.throwIfAborted();
   current=index;
   step('打开采集页面');
   let page;
   try{page=await context.newPage();}
   catch(error){report(error,true);return;}
   try{
    if(!serviceName.test(service))throw wrongSelection();
    await collectService(page,input,index,service,origin,login,step);
   }catch(error){
    const stop=error instanceof AccessError;
    report(error,stop);
    if(stop)return;
   }finally{await page.close().catch(()=>{});}
  }
 }finally{
  signal.removeEventListener('abort',close);
  await session.browser.close().catch(()=>{});
 }
};
