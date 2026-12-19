import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute,normalize} from 'node:path';
import {SsoSessionStore,type SessionState} from '../sso/session-store.js';
import {DtsBrowser,type DtsBrowserSession} from './dts-browser.js';
import {AuthorizationRequired,endpoint,readDtsToken,rejectSsoResponse,type AuthorizationIssue} from './dts-sso.js';
import type {TaskStore} from '../../platform/store.js';
import type {DtsSettings} from './dts-settings.js';

const hour=3600000;
type Status={enabled:boolean;last:number;next:number;problem:''|'authorization'|'network'|'storage';authorizationIssue?:AuthorizationIssue|'';mode?:'browser'|'file'};
function pathIssue(path=process.env.OPS_DTS_SSO_COOKIE_FILE??''){
 return !path.trim()?'unconfigured':isAbsolute(path)?'':'invalid-path';
}
function isPathIssue(issue:Status['authorizationIssue']){
 return issue==='unconfigured'||issue==='invalid-path';
}

// Only an explicitly provisioned, service-specific authorization file is used.
// Never read a browser profile or accept a target URL or file path from the web client.
async function authorize(){
 const path=process.env.OPS_DTS_SSO_COOKIE_FILE??'';
 const issue=pathIssue(path);
 if(issue)throw new AuthorizationRequired(issue);
 const file=await open(normalize(path),constants.O_RDONLY|constants.O_NONBLOCK);
 try{
  const stat=await file.stat();
  if(!stat.isFile())throw new AuthorizationRequired('file-unreadable');
  if(process.platform!=='win32'&&(stat.mode&0o077))throw new AuthorizationRequired('file-permissions');
  if(stat.size>16384)throw new AuthorizationRequired('file-format');
  const cookie=(await file.readFile('utf8')).trim();
  if(!/^[\x21-\x7e ]+$/.test(cookie)||!/^[^\s;:=]+=/.test(cookie))throw new AuthorizationRequired('file-format');
  return cookie;
 }finally{await file.close();}
}
export async function obtainDtsToken(signal:AbortSignal,authorization=authorize,request=fetch){
 const cookie=await authorization().catch((error:unknown)=>{
  if(error instanceof AuthorizationRequired)throw error;
  throw new AuthorizationRequired(error instanceof Error&&'code' in error&&error.code==='ENOENT'?'file-missing':'file-unreadable');
 });
 const res=await request(endpoint,{method:'GET',headers:{cookie,accept:'application/json'},redirect:'manual',signal,cache:'no-store'});
 if(!res.ok){
  await res.body?.cancel();
  rejectSsoResponse(res.status);
 }
 return readDtsToken(res);
}

export class DtsRefresh {
 private timer:NodeJS.Timeout|undefined;
 private running:{controller:AbortController;login:boolean}|undefined;
 private browser:DtsBrowserSession|undefined;
 private state:Status;
 private restored=false;
 constructor(private readonly store:TaskStore,private readonly settings:DtsSettings,private readonly obtain=obtainDtsToken,
  private readonly createSession:(saved?:SessionState)=>DtsBrowserSession=saved=>new DtsBrowser(saved),
  private readonly sessions=new SsoSessionStore(store,endpoint)){
  this.state=store.getRecord<Status>('dts-settings','refresh')??{enabled:false,last:0,next:0,problem:''};
  if(this.state.mode==='browser'&&this.state.enabled&&this.state.next)this.restore();
  this.schedule();
 }
 private restore(){
  try{
   const saved=this.sessions.read();
   if(saved){
    const now=Date.now()/1000;
    const cookies=saved.cookies.filter(c=>c.expires===-1||c.expires>now);
    // Some intranet deployments grant a Token without any cookies. In
    // that case let the next scheduled request check the service directly.
    if(cookies.length||!saved.cookies.length){
     this.browser=this.createSession({cookies,origins:[]});
     this.restored=true;
     return;
    }
    this.sessions.clear();
   }
   // Earlier versions kept the session only in memory. Never open a login
   // window from startup or infer authentication from a saved DTS Token.
   this.state={...this.state,next:0,problem:'authorization',authorizationIssue:'login-required'};
  }catch{
   this.state={...this.state,next:0,problem:'storage',authorizationIssue:''};
  }
 }
 private mode(){
  if(this.browser||this.state.mode==='browser'&&this.state.enabled)return 'browser';
  return this.obtain===obtainDtsToken&&pathIssue()==='unconfigured'?'browser':'file';
 }
 status(){
  const mode=this.mode();
  let authorizationIssue=this.state.authorizationIssue??'';
  // Keep the original file diagnostics available to older clients.
  if(this.obtain===obtainDtsToken&&(mode==='file'||this.state.mode!=='browser')){
   authorizationIssue=pathIssue()||(isPathIssue(authorizationIssue)?'':authorizationIssue);
  }
  return {...this.state,...this.settings.status(),mode,restored:this.restored,busy:!!this.running,loginPending:!!this.running?.login,authorizationIssue};
 }
 private releaseBrowser(){
  const browser=this.browser;
  this.browser=undefined;
  this.restored=false;
  return browser?.close().catch(()=>{});
 }
 stop(){
  clearTimeout(this.timer);
  this.running?.controller.abort();
  this.running=undefined;
  return this.releaseBrowser();
 }
 private schedule(){
  clearTimeout(this.timer);
  if(!this.state.enabled||!this.state.next)return;
  this.timer=setTimeout(()=>{void this.refresh().catch(()=>{});},Math.max(0,this.state.next-Date.now()));
  this.timer.unref();
 }
 private save(state:Status,value?:string,session?:SessionState){
  // Commit the Token, rotated login state and refresh time together.
  const {db}=this.store;
  db.exec('BEGIN IMMEDIATE');
  try{
   if(value!==undefined)this.settings.save(value);
   if(!state.enabled||!state.next||state.mode!=='browser')this.sessions.clear();
   else if(session)this.sessions.save(session);
   this.store.putRecord('dts-settings','refresh',state);
   db.exec('COMMIT');
  }catch(error){
   if(db.isTransaction)db.exec('ROLLBACK');
   throw error;
  }
  this.state=state;
  this.schedule();
 }
 disable(){
  void this.stop();
  this.save({...this.state,enabled:false,next:0,problem:'',authorizationIssue:''});
  return this.status();
 }
 private checkIdle(){
  if(this.running)throw Object.assign(Error('DTS 正在刷新'),{statusCode:409});
 }
 login(){
  this.checkIdle();
  if(this.mode()!=='browser'||this.browser)throw Object.assign(Error('请先关闭当前自动刷新'),{statusCode:409});
  this.browser=this.createSession();
  void this.run(true,true).catch(()=>{});
  return this.status();
 }
 async refresh(enabled=this.state.enabled){
  this.checkIdle();
  return this.run(enabled,false);
 }
 private async run(enabled:boolean,login:boolean){
  clearTimeout(this.timer);
  const controller=new AbortController();
  this.running={controller,login};
  const {signal}=controller;
  const mode=this.browser||this.state.mode==='browser'&&this.state.enabled?'browser':'file';
  let result:{value:string;session:SessionState|undefined}|undefined;
  let problem:Status['problem']='';
  let authorizationIssue:AuthorizationIssue|''='';
  const timeout=setTimeout(()=>controller.abort(),login?300000:15000);
  try{
   if(mode==='browser'&&!this.browser)throw new AuthorizationRequired('login-required');
   const browser=this.browser;
   const request=async()=>{
    const value=await (browser?(login?browser.login(signal):browser.refresh(signal)):this.obtain(signal));
    signal.throwIfAborted();
    const session=await browser?.sessionState();
    return {value,session};
   };
   result=await Promise.race([request(),new Promise<never>((_,reject)=>{
    signal.addEventListener('abort',()=>reject(Error()),{once:true});
   })]);
   signal.throwIfAborted();
  }catch(error){
   result=undefined;
   if(signal.aborted&&login){
    problem='authorization';
    authorizationIssue='login-timeout';
   }else if(error instanceof AuthorizationRequired){
    problem='authorization';
    authorizationIssue=error.issue;
   }else problem='network';
   if(login||isPathIssue(authorizationIssue))enabled=this.state.enabled;
  }finally{
   clearTimeout(timeout);
  }
  // A cancelled request can still finish after a manual save or a new login.
  if(this.running?.controller!==controller)return this.status();
  this.running=undefined;
  if(problem&&(login||problem==='authorization'))void this.releaseBrowser();
  const now=Date.now();
  const schedule=enabled&&problem!=='authorization'&&(mode==='file'||!!this.browser);
  const next=schedule?now+hour:0;
  try{
   this.save({mode,enabled,problem,authorizationIssue,last:problem?this.state.last:now,next},result?.value,result?.session);
   if(!problem)this.restored=false;
  }catch{
   // Even when SQLite cannot record the failure, keep the job recoverable.
   if(login)void this.releaseBrowser();
   this.state={mode,enabled:login?this.state.enabled:enabled,problem:'storage',last:this.state.last,next:login?0:next};
   this.schedule();
  }
  return this.status();
 }
}
