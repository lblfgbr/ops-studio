import timers from 'node:timers/promises';
import type {APIRequestContext,Browser,BrowserContext,Page} from 'playwright-core';
import type {SessionState} from '../sso/session-store.js';
import {AuthorizationRequired,endpoint,readDtsToken,rejectSsoResponse} from './dts-sso.js';

export interface DtsBrowserSession {
 login(signal:AbortSignal):Promise<string>;
 refresh(signal:AbortSignal):Promise<string>;
 sessionState():Promise<SessionState>;
 close():Promise<void>;
}

async function launch(signal:AbortSignal){
 const {chromium}=await import('playwright-core');
 for(const channel of ['msedge','chrome']){
  signal.throwIfAborted();
  try{
   return await chromium.launch({channel,headless:false,chromiumSandbox:true,timeout:15000});
  }catch{/* Try the other installed browser without exposing launch diagnostics. */}
 }
 throw new AuthorizationRequired('browser-unavailable');
}

const target=new URL(endpoint);
function isTokenPage(url:URL){
 return url.origin===target.origin&&url.pathname===target.pathname&&!url.username&&!url.password;
}

// The fixed service advertises an interactive login through its 401 headers.
// A challenge can select a path and one application ID, never a different site.
const portalOrigin='https://login.huawei.com';
function loginPortal(headers:Record<string,string>){
 const address=headers['x-login-url']?.trim()??'';
 const app=headers['x-login-appid']?.trim()??'';
 const id=app.startsWith('x_app_id=')?app.slice('x_app_id='.length):app;
 if(!URL.canParse(address)||/[\\?#\u0000-\u001f]/.test(address)||!/^[-\w.~]{1,256}$/.test(id)){
  throw new AuthorizationRequired('rejected');
 }
 const url=new URL(address);
 if(url.origin!==portalOrigin||!url.href.startsWith(portalOrigin+'/')||url.username||url.password){
  throw new AuthorizationRequired('rejected');
 }
 url.pathname=url.pathname.replace(/\/+$/,'')+'/';
 url.searchParams.set('x_app_id',id);
 return url.href;
}

function requestToken(request:APIRequestContext,timeout:number){
 return request.get(endpoint,{
  headers:{accept:'application/json','cache-control':'no-store'},maxRedirects:0,maxRetries:0,timeout
 });
}

const redirects=[301,302,303,307,308];
async function preflight(context:BrowserContext){
 const res=await requestToken(context.request,20000);
 try{
  const status=res.status();
  if(status===401)return {portal:loginPortal(res.headers())};
  // Older installations redirect the browser or serve an HTML sign-in page.
  if(redirects.includes(status)||status===200&&res.headers()['content-type']?.includes('text/html')){
   return {portal:endpoint};
  }
  if(status!==200)rejectSsoResponse(status);
  return {token:await readDtsToken(res)};
 }finally{await res.dispose();}
}

// Only an explicit login may wait for an uncompleted challenge. The enclosing
// refresh job enforces the five-minute limit and closes the context on abort.
async function waitForLogin(context:BrowserContext,page:Page,signal:AbortSignal){
 let leftAt:number|undefined,visited=false;
 for(;;){
  signal.throwIfAborted();
  const res=await requestToken(context.request,10000).catch(()=>undefined);
  if(res){
   try{
    signal.throwIfAborted();
    const status=res.status();
    if(status===200){
     // The portal can still be completing authentication after a page change.
     try{return await readDtsToken(res);}
     catch(error){
      if(!(error instanceof AuthorizationRequired&&error.issue==='invalid-response'))throw error;
     }
    }else if(status!==401&&!redirects.includes(status)&&status<500)rejectSsoResponse(status);
   }finally{await res.dispose();}
  }
  signal.throwIfAborted();
  // Some portals finish SSO away from the Token endpoint. Allow the redirects
  // to settle before asking the browser to establish the service session once.
  const url=new URL(page.url());
  if(url.origin===portalOrigin||url.protocol!==target.protocol)leftAt=undefined;
  else if(!visited){
   leftAt??=Date.now();
   if(Date.now()-leftAt>=5000){
    visited=true;
    await page.goto(endpoint,{waitUntil:'domcontentloaded',timeout:30000}).catch(()=>{});
   }
  }
  await timers.setTimeout(3000,undefined,{signal});
 }
}

function loginRedirect(location:string|undefined){
 if(!location||!URL.canParse(location,endpoint))return false;
 const url=new URL(location,endpoint);
 return !url.username&&!url.password&&(url.origin===portalOrigin||
  url.origin===target.origin&&['/auth','/login'].includes(url.pathname));
}

async function renew(request:APIRequestContext,signal:AbortSignal){
 signal.throwIfAborted();
 const res=await requestToken(request,15000);
 try{
  signal.throwIfAborted();
  if(!res.ok()){
   const status=res.status();
   if(status===401||redirects.includes(status)&&loginRedirect(res.headers().location)){
    throw new AuthorizationRequired('rejected');
   }
   // A permission failure, rate limit or service outage is not a login challenge.
   throw Error();
  }
  try{return await readDtsToken(res);}
  catch{throw Error();}
 }finally{await res.dispose();}
}

// Only an explicit local login opens an isolated browser. A remembered session
// can renew through the fixed request API without opening a desktop window.
export class DtsBrowser implements DtsBrowserSession {
 private browser:Browser|undefined;
 private context:BrowserContext|undefined;
 constructor(private saved?:SessionState){}
 async login(signal:AbortSignal){
  const browser=await launch(signal);
  if(signal.aborted){
   await browser.close();
   signal.throwIfAborted();
  }
  this.browser=browser;
  const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',viewport:null});
  this.context=context;
  context.once('close',()=>{this.context=undefined;});
  const challenge=await preflight(context);
  signal.throwIfAborted();
  if(challenge.token!==undefined)return challenge.token;
  const page=await context.newPage();
  const closed=new AbortController();
  const onClose=()=>closed.abort();
  page.once('close',onClose);
  let value:string|undefined;
  try{
   const initial=await page.goto(challenge.portal,{waitUntil:'domcontentloaded',timeout:60000});
   if(initial&&!initial.ok())rejectSsoResponse(initial.status());
   if(challenge.portal===endpoint){
    await page.waitForURL(isTokenPage,{waitUntil:'domcontentloaded',timeout:300000});
   }else{
    value=await waitForLogin(context,page,AbortSignal.any([signal,closed.signal]));
   }
  }catch(error){
   if(page.isClosed()||!browser.isConnected())throw new AuthorizationRequired('login-cancelled');
   throw error;
  }finally{page.off('close',onClose);}
  signal.throwIfAborted();
  if(page.isClosed()||!browser.isConnected())throw new AuthorizationRequired('login-cancelled');
  for(const window of context.pages())await window.close();
  signal.throwIfAborted();
  if(!this.context||!browser.isConnected())throw new AuthorizationRequired('login-required');
  // A successful poll is already a background request. Do not issue a second
  // Token when the first one is valid.
  return value??this.refresh(signal);
 }
 async sessionState():Promise<SessionState>{
  if(this.context&&this.browser?.isConnected()){
   this.saved={cookies:await this.context.cookies(endpoint),origins:[]};
  }
  if(!this.saved)throw new AuthorizationRequired('login-required');
  return this.saved;
 }
 async refresh(signal:AbortSignal){
  signal.throwIfAborted();
  if(this.context&&this.browser?.isConnected())return renew(this.context.request,signal);
  const saved=this.saved;
  if(!saved)throw new AuthorizationRequired('login-required');
  const {request}=await import('playwright-core');
  signal.throwIfAborted();
  const client=await request.newContext({storageState:saved});
  try{
   const value=await renew(client,signal);
   const updated=await client.storageState();
   signal.throwIfAborted();
   this.saved=updated;
   return value;
  }finally{await client.dispose();}
 }
 async close(){
  const browser=this.browser;
  this.browser=undefined;
  this.context=undefined;
  this.saved=undefined;
  await browser?.close();
 }
}
