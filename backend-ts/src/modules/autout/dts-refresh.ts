import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import type {DtsSettings} from './dts-settings.js';

const endpoint='https://ssoproxysvr.cd-cloud-ssoproxysvr.szv.dragon.tools.huawei.com/ssoproxysvr/v2/tokens';
const hour=3600000;
const token=z.string().trim().min(1).max(16384).regex(/^[!-~]+$/);
const response=z.object({status:z.literal('ok'),result:z.object({newToken:token.optional(),token:token.optional()})});
type Status={enabled:boolean;last:number;next:number;problem:''|'authorization'|'network'|'storage'};
class AuthorizationRequired extends Error {}

// Only an explicitly provisioned, service-specific authorization file is used.
// Never read a browser profile or accept a target URL or file path from the web client.
async function authorize(){
 const path=process.env.OPS_DTS_SSO_COOKIE_FILE;
 if(!path||!isAbsolute(path))throw new AuthorizationRequired();
 const file=await open(path,'r');
 try{
  const stat=await file.stat();
  if(!stat.isFile()||stat.size>16384||(process.platform!=='win32'&&(stat.mode&0o077)))throw new AuthorizationRequired();
  const cookie=(await file.readFile('utf8')).trim();
  if(!/^[\x21-\x7e ]+$/.test(cookie)||!cookie.includes('='))throw new AuthorizationRequired();
  return cookie;
 }finally{await file.close();}
}
export async function obtainDtsToken(signal:AbortSignal,authorization=authorize,request=fetch){
 const cookie=await authorization().catch(()=>{throw new AuthorizationRequired();});
 const res=await request(endpoint,{method:'GET',headers:{cookie,accept:'application/json'},redirect:'manual',signal,cache:'no-store'});
 if(!res.ok){
  await res.body?.cancel();
  if(res.status>=500||res.status===429)throw Error();
  throw new AuthorizationRequired();
 }
 const parsed=response.safeParse(await res.json().catch(()=>null));
 const value=parsed.success&&(parsed.data.result.newToken??parsed.data.result.token);
 if(!value)throw new AuthorizationRequired();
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
 status(){return {...this.state,...this.settings.status(),busy:!!this.running};}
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
  this.save({...this.state,enabled:false,next:0,problem:''});
  return this.status();
 }
 async refresh(enabled=this.state.enabled){
  if(this.running)throw Object.assign(Error('DTS 正在刷新'),{statusCode:409});
  clearTimeout(this.timer);
  const controller=new AbortController();
  this.running=controller;
  let problem:Status['problem']='';
  try{
   const value=await this.obtain(AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]));
   if(!controller.signal.aborted)this.settings.save(value);
  }catch(error){
   problem=error instanceof AuthorizationRequired?'authorization':error instanceof Error&&'statusCode' in error?'storage':'network';
  }finally{
   if(this.running===controller)this.running=undefined;
  }
  if(!controller.signal.aborted){
   const now=Date.now();
   this.save({enabled,problem,last:problem?this.state.last:now,next:enabled&&problem!=='authorization'?now+hour:0});
  }
  return this.status();
 }
}
