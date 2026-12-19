import type {Browser,BrowserContext} from 'playwright-core';
import {AuthorizationRequired,endpoint,readDtsToken,rejectSsoResponse} from './dts-sso.js';

export interface DtsBrowserSession {
 login(signal:AbortSignal):Promise<string>;
 refresh(signal:AbortSignal):Promise<string>;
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

// An explicit local login owns one temporary context. Never open a user profile,
// inspect the login form or export browser storage to a file or the web client.
export class DtsBrowser implements DtsBrowserSession {
 private browser:Browser|undefined;
 private context:BrowserContext|undefined;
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
  const page=await context.newPage();
  try{
   const initial=await page.goto(endpoint,{waitUntil:'domcontentloaded',timeout:30000});
   if(initial&&!initial.ok())rejectSsoResponse(initial.status());
   // The service can return through a single-use ticket in the query string.
   // Only match its origin and path. The user completes SSO in the browser.
   await page.waitForURL(isTokenPage,{waitUntil:'domcontentloaded',timeout:300000});
  }catch(error){
   if(page.isClosed()||!browser.isConnected())throw new AuthorizationRequired('login-cancelled');
   throw error;
  }
  signal.throwIfAborted();
  if(page.isClosed())throw new AuthorizationRequired('login-cancelled');
  for(const window of context.pages())await window.close();
  // Prove the session can renew with no windows open before replacing the
  // saved Token or enabling hourly updates.
  return this.refresh(signal);
 }
 async refresh(signal:AbortSignal){
  signal.throwIfAborted();
  const context=this.context;
  if(!context||!this.browser?.isConnected())throw new AuthorizationRequired('login-required');
  try{
   const res=await context.request.get(endpoint,{
    headers:{accept:'application/json','cache-control':'no-store'},maxRedirects:0,maxRetries:0,timeout:15000
   });
   try{
    signal.throwIfAborted();
    if(!res.ok())rejectSsoResponse(res.status());
    return await readDtsToken(res);
   }finally{await res.dispose();}
  }catch(error){
   if(!this.context||!this.browser?.isConnected())throw new AuthorizationRequired('login-required');
   throw error;
  }
 }
 async close(){
  const browser=this.browser;
  this.browser=undefined;
  this.context=undefined;
  await browser?.close();
 }
}
