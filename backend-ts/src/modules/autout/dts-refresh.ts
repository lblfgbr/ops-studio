import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute,normalize} from 'node:path';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import type {DtsSettings} from './dts-settings.js';

const endpoint='https://ssoproxysvr.cd-cloud-ssoproxysvr.szv.dragon.tools.huawei.com/ssoproxysvr/v2/tokens';
const hour=3600000;
const token=z.string().trim().max(16384).regex(/^[!-~]*$/).nullish();
const response=z.object({status:z.literal('ok'),result:z.object({newToken:token,token})});
type AuthorizationIssue='unconfigured'|'invalid-path'|'file-missing'|'file-unreadable'|'file-permissions'|'file-format'|'rejected'|'invalid-response';
type Status={enabled:boolean;last:number;next:number;problem:''|'authorization'|'network'|'storage';authorizationIssue?:AuthorizationIssue|''};
class AuthorizationRequired extends Error {
 constructor(readonly issue:AuthorizationIssue){super();}
}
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
  if(res.status>=500||res.status===429)throw Error();
  throw new AuthorizationRequired('rejected');
 }
 const parsed=response.safeParse(await res.json().catch((error:unknown)=>{
  if(error instanceof SyntaxError)throw new AuthorizationRequired('invalid-response');
  throw error;
 }));
 const value=parsed.success&&(parsed.data.result.newToken||parsed.data.result.token);
 if(!value)throw new AuthorizationRequired('invalid-response');
 return value;
}

export class DtsRefresh {
 private timer:NodeJS.Timeout|undefined;
 private running:AbortController|undefined;
 private state:Status;
 constructor(private readonly store:TaskStore,private readonly settings:DtsSettings,private readonly obtain=obtainDtsToken){
  this.state=store.getRecord<Status>('dts-settings','refresh')??{enabled:false,last:0,next:0,problem:''};
  this.schedule();
 }
 status(){
  let authorizationIssue=this.state.authorizationIssue??'';
  // The process may have restarted with different settings while a job was paused.
  if(this.obtain===obtainDtsToken)authorizationIssue=pathIssue()||(isPathIssue(authorizationIssue)?'':authorizationIssue);
  return {...this.state,...this.settings.status(),busy:!!this.running,authorizationIssue};
 }
 stop(){
  clearTimeout(this.timer);
  this.running?.abort();
  this.running=undefined;
 }
 private schedule(){
  clearTimeout(this.timer);
  if(!this.state.enabled||!this.state.next)return;
  this.timer=setTimeout(()=>{void this.refresh().catch(()=>{});},Math.max(0,this.state.next-Date.now()));
  this.timer.unref();
 }
 private save(state:Status){
  this.store.putRecord('dts-settings','refresh',state);
  this.state=state;
  this.schedule();
 }
 disable(){
  this.stop();
  this.save({...this.state,enabled:false,next:0,problem:'',authorizationIssue:''});
  return this.status();
 }
 async refresh(enabled=this.state.enabled){
  if(this.running)throw Object.assign(Error('DTS 正在刷新'),{statusCode:409});
  clearTimeout(this.timer);
  const controller=new AbortController();
  this.running=controller;
  let problem:Status['problem']='';
  let authorizationIssue:AuthorizationIssue|''='';
  try{
   const value=await this.obtain(AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]));
   if(!controller.signal.aborted)this.settings.save(value);
  }catch(error){
   if(error instanceof AuthorizationRequired){
    problem='authorization';
    authorizationIssue=error.issue;
    if(isPathIssue(authorizationIssue))enabled=this.state.enabled;
   }else problem=error instanceof Error&&'statusCode' in error?'storage':'network';
  }finally{
   if(this.running===controller)this.running=undefined;
  }
  if(!controller.signal.aborted){
   const now=Date.now();
   this.save({enabled,problem,authorizationIssue,last:problem?this.state.last:now,next:enabled&&problem!=='authorization'?now+hour:0});
  }
  return this.status();
 }
}
