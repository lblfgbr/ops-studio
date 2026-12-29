import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import type {SshOperations,SshTarget} from '../../infrastructure/ssh.js';
import type {TaskStore} from '../../platform/store.js';
import {probeAddress,probeWebLogin,type WebLogin,type WebProbeFailure} from '../osmu/browser.js';
import type {EnvironmentService} from './environment.js';

const hour=3_600_000;
const retryInterval=2*hour;
const channel=z.enum(['ssh','management','business']);
type Channel=z.infer<typeof channel>;
type Environment=ReturnType<EnvironmentService['get']>;
type Target={channel:'ssh';connection:SshTarget}|Omit<WebLogin,'signal'>;
const channels=(environment:Environment):Channel[]=>environment.type==='BUILD'?['ssh']:['ssh','management','business'];
const params=z.object({id:z.string().regex(/^[1-9]\d*$/).pipe(z.coerce.number<string>().int().positive()),channel});
const empty=z.object({}).strict().optional();
const error=(statusCode:number,message:string)=>Object.assign(Error(message),{statusCode});
const webReasons={
 web_origin:'登录页面地址不匹配或访问被安全规则拦截。',
 web_pin:'浏览器公钥指纹配置无效。',
 web_browser:'无法启动浏览器或创建独立登录会话，请检查 Edge 或 Chrome。',
 web_certificate:'网页证书验证失败，请检查证书信任链或公钥指纹。',
 web_tls:'网页 TLS 安全连接失败。',
 web_timeout:'网页探测超时，请检查网络和页面响应。',
 web_dns:'网页地址无法解析，请检查域名和 DNS。',
 web_refused:'网页服务拒绝连接，请检查端口和服务状态。',
 web_connection:'网页连接失败，无法打开登录页面。',
 web_http_auth:'登录入口要求额外认证（HTTP 401）。',
 web_http_denied:'登录入口拒绝访问（HTTP 403），请核对访问权限。',
 web_http_missing:'登录入口不存在（HTTP 404），请核对地址。',
 web_http_limit:'登录入口限制了请求频率（HTTP 429），请稍后手动复测。',
 web_http_server:'登录入口返回服务器错误（HTTP 5xx），请检查前台服务或网关。',
 web_http_client:'登录入口拒绝请求（HTTP 4xx），请检查访问地址和权限。',
 web_form:'未找到可用的登录表单，或无法完成表单提交。',
 web_auth:'网页明确提示认证失败，请核对账号和密码。',
 web_unverified:'未检测到登录成功标志，请核对页面状态。',
 web_login:'网页登录未完成，未获取到具体原因。'
} satisfies Record<WebProbeFailure,string>;
const reasons={
 ...webReasons,
 ssh_dns:'SSH 地址无法解析，请检查主机名和 DNS。',
 ssh_refused:'SSH 端口拒绝连接，请检查端口和服务状态。',
 ssh_timeout:'SSH 连接超时，请检查网络和服务状态。',
 ssh_auth:'SSH 认证失败，请核对账号、密码和登录权限。',
 ssh_key:'SSH 主机校验失败，请检查主机密钥和协议配置。',
 ssh_connection:'SSH 连接失败，未获取到具体原因。',
 failed:'登录未通过，已暂停自动探测。请检查连接和账号后手动复测。',
 interrupted:'上次探测中断，已暂停。请核对后手动复测。',
 changed:'探测期间配置已变更，已暂停。请核对新配置后手动复测。',
 shared:'相同地址和账号的登录未通过，已暂停。请核对后手动复测。'
};
type Reason=keyof typeof reasons|'';
const saved=z.object({
 state:z.enum(['running','healthy','paused']),checked_at:z.number().nullable(),next_at:z.number().nullable(),
 reason:z.custom<Reason>(value=>typeof value==='string'&&(value===''||Object.hasOwn(reasons,value)))
});
function sshFailure(error:string|null):Reason{
 // SshOperations.test already classifies transport errors. Do not pass
 // through unknown diagnostics or infer a cause from their contents.
 switch(error){
  case '地址无法解析':return 'ssh_dns';
  case '端口拒绝连接':return 'ssh_refused';
  case '连接超时':return 'ssh_timeout';
  case '账号或密码错误':return 'ssh_auth';
  case 'SSH 主机校验失败':return 'ssh_key';
  default:return 'ssh_connection';
 }
}
function webAddress(url:string|null){
 const parsed=url&&URL.parse(url);
 if(parsed&&parsed.protocol==='https:'&&!parsed.username&&!parsed.password)return parsed;
}

// Keep account identities in memory only. Different saved passwords for the
// same account must not bypass the retry interval after a failure.
function identity(target:Target){
 if(target.channel==='ssh'){
  const {host,port,username}=target.connection;
  return JSON.stringify(['ssh',host.trim().toLowerCase(),port,username]);
 }
 return JSON.stringify(['web',new URL(target.url).origin,target.username.toLowerCase()]);
}
function sameLogin(previous:Target,current:Target|undefined){
 if(!current||previous.channel!==current.channel)return false;
 if(previous.channel==='ssh'&&current.channel==='ssh')
  return identity(previous)===identity(current)&&previous.connection.password===current.connection.password;
 return previous.channel!=='ssh'&&current.channel!=='ssh'&&previous.url===current.url&&
  previous.username===current.username&&previous.password===current.password;
}

export function environmentProbeRoutes(app:FastifyInstance,store:TaskStore,
 environments:Pick<EnvironmentService,'list'|'get'|'target'>,ssh:Pick<SshOperations,'test'>,web=probeWebLogin){
 const db=store.db;
 db.exec(`
  CREATE TABLE IF NOT EXISTS environment_probes(
   environment_id INTEGER NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
   channel TEXT NOT NULL, state TEXT NOT NULL, checked_at INTEGER, next_at INTEGER,
   reason TEXT NOT NULL DEFAULT '', PRIMARY KEY(environment_id,channel)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS invalidate_environment_probe AFTER UPDATE ON environments
  BEGIN
   DELETE FROM environment_probes WHERE environment_id=NEW.id AND state='healthy' AND (
    OLD.type IS NOT NEW.type OR
    channel='ssh' AND (OLD.host IS NOT NEW.host OR OLD.ssh_port IS NOT NEW.ssh_port OR
     OLD.ssh_user IS NOT NEW.ssh_user OR OLD.password IS NOT NEW.password) OR
    channel='management' AND (OLD.management_plane_url IS NOT NEW.management_plane_url OR
     OLD.management_plane_user IS NOT NEW.management_plane_user OR OLD.management_plane_password IS NOT NEW.management_plane_password) OR
    channel='business' AND (OLD.business_plane_url IS NOT NEW.business_plane_url OR
     OLD.business_plane_user IS NOT NEW.business_plane_user OR OLD.business_plane_password IS NOT NEW.business_plane_password)
   );
  END;
 `);
 // Older versions left failed checks unscheduled. Only a completed login
 // failure is retryable, never a shared hold or an inconclusive attempt.
 db.prepare(`UPDATE environment_probes SET next_at=checked_at+?
  WHERE state='paused' AND next_at IS NULL AND checked_at IS NOT NULL
   AND reason NOT IN ('shared','interrupted','changed')`).run(retryInterval);
 const read=db.prepare('SELECT state,checked_at,next_at,reason FROM environment_probes WHERE environment_id=? AND channel=?');
 const write=db.prepare(`INSERT INTO environment_probes(environment_id,channel,state,checked_at,next_at,reason)
  VALUES(?,?,?,?,?,?) ON CONFLICT(environment_id,channel) DO UPDATE SET
   state=excluded.state,checked_at=excluded.checked_at,next_at=excluded.next_at,reason=excluded.reason`);
 const record=(id:number,kind:Channel)=>{
  const row=read.get(id,kind);
  return row?saved.parse(row):undefined;
 };
 function target(env:Environment,kind:Channel):Target|undefined{
  if(kind==='ssh'){
   try{return {channel:kind,connection:environments.target(env)};}
   catch{return;}
  }
  if(env.type==='BUILD')return;
  const [url,username,password]=kind==='management'?
   [env.managementPlaneUrl,env.managementPlaneUser,env.managementPlanePassword]:
   [env.businessPlaneUrl,env.businessPlaneUser,env.businessPlanePassword];
  const address=webAddress(url);
  if(!address||!username||!password)return;
  return {channel:kind,url:probeAddress(address),username,password};
 }
 function view(env:Environment,kind:Channel){
  const row=record(env.id,kind),configured=!!target(env,kind);
  const url=kind==='management'?env.managementPlaneUrl:kind==='business'?env.businessPlaneUrl:null;
  const requiresHttps=!!url&&!webAddress(url);
  const state=!configured&&row?.state!=='paused'?'unconfigured':row?.state??'pending';
  const message=requiresHttps?'请改用不含账号密码的 HTTPS 地址，未尝试登录。':
   !configured?(kind==='ssh'?'请检查 SSH 登录配置。':'请配置 HTTPS 地址、账号和密码。'):
   row?.reason?reasons[row.reason]:state==='running'?'正在探测':state==='healthy'?'登录成功':'等待首次探测';
  return {environmentId:env.id,environmentName:env.name,type:env.type,channel:kind,state,message,configured,requiresHttps,
   lastCheckedAt:row?.checked_at!=null?new Date(row.checked_at).toISOString():null,
   nextCheckAt:configured&&row?.next_at!=null?new Date(row.next_at).toISOString():null};
 }

 const shutdown=new AbortController();
 const active=new Map<string,Promise<void>>();
 let polling:Promise<void>|undefined;
 function pauseShared(account:string){
  for(const env of environments.list())for(const kind of channels(env)){
   const login=target(env,kind);
   if(!login||identity(login)!==account)continue;
   const row=record(env.id,kind);
   // The most recent failure owns the retry, even when a different copy
   // of the account was manually checked during the waiting period.
   if(!row||row.state==='healthy'||(row.state==='paused'&&row.next_at!==null))
    write.run(env.id,kind,'paused',row?.checked_at??null,null,'shared');
  }
 }
 // A crash may have happened just after submitting the credentials. Block
 // the other saved copies of that account before resuming the scheduler.
 for(const row of db.prepare("SELECT environment_id,channel FROM environment_probes WHERE state='running'").all()){
  const login=target(environments.get(Number(row.environment_id)),channel.parse(row.channel));
  if(login)pauseShared(identity(login));
 }
 db.exec("UPDATE environment_probes SET state='paused',reason='interrupted',next_at=NULL WHERE state='running'");
 async function attempt(env:Environment,login:Target){
  const {id}=env,kind=login.channel;
  // Claim before the first external operation. A crash leaves a durable
  // running row that startup converts to a manual check, never a retry.
  write.run(id,kind,'running',record(id,kind)?.checked_at??null,null,'');
  let failure:Reason=kind==='ssh'?'ssh_connection':'web_login';
  const signal=AbortSignal.any([shutdown.signal,AbortSignal.timeout(90_000)]);
  try{
   if(kind==='ssh'){
    const result=await ssh.test(login.connection);
    failure=result.status==='REACHABLE'?'':sshFailure(result.error);
   }else{
    const ok=await web({...login,signal},reason=>{
     if(typeof reason==='string'&&Object.hasOwn(webReasons,reason))failure=reason;
    });
    if(ok===true)failure='';
   }
  }catch{/* Never record transport diagnostics or browser output. */}
  if(signal.aborted)failure=shutdown.signal.aborted?'interrupted':kind==='ssh'?'ssh_timeout':'web_timeout';
  if(failure)pauseShared(identity(login));
  if(record(id,kind)){ // A deletion cascades to this row. Never recreate it.
   const current=target(environments.get(id),kind);
   const reason=shutdown.signal.aborted?'interrupted':!sameLogin(login,current)?'changed':failure;
   const now=Date.now();
   const next=reason==='interrupted'||reason==='changed'?null:now+(reason?retryInterval:hour);
   write.run(id,kind,reason?'paused':'healthy',now,next,reason);
  }
 }
 function run(env:Environment,login:Target){
  const account=identity(login);
  const task=attempt(env,login).finally(()=>{active.delete(account);});
  active.set(account,task);
  return task;
 }
 async function poll(){
  const list=environments.list(),blocked=new Set<string>();
  for(const env of list)for(const kind of channels(env)){
   const row=record(env.id,kind);
   if(row?.state!=='paused')continue;
   const login=target(env,kind);
   if(login)blocked.add(identity(login));
  }
  for(const {id} of list)for(const kind of channel.options){
   if(shutdown.signal.aborted)return;
   const row=record(id,kind);
   if(row&&(row.state==='running'||row.next_at===null||row.next_at>Date.now()))continue;
   let env:Environment;
   try{env=environments.get(id);}catch{break;}
   const login=target(env,kind);
   if(!login)continue;
   const account=identity(login);
   if(active.has(account))continue;
   // Existing copies are paused on failure. Only block newly configured
   // copies here, so a successful manual retest keeps its new schedule.
   if(!row&&blocked.has(account)){
    write.run(id,kind,'paused',null,null,'shared');
    continue;
   }
   await run(env,login);
  }
 }
 function tick(){
  if(polling||shutdown.signal.aborted)return Promise.resolve();
  polling=poll().finally(()=>{polling=undefined;});
  return polling;
 }
 const timer=setInterval(()=>{
  void tick().catch(()=>app.log.error('无法更新环境探测状态'));
 },60_000);
 timer.unref();
 app.addHook('onClose',async()=>{
  clearInterval(timer);
  shutdown.abort();
  await Promise.allSettled([polling,...active.values()]);
 });
 app.get('/api/environment-probes',async()=>({items:environments.list().flatMap(env=>channels(env).map(kind=>view(env,kind)))}));
 async function manual(req:FastifyRequest,retryOnly:boolean){
  const result=params.safeParse(req.params);
  if(!result.success||!empty.safeParse(req.body).success||!empty.safeParse(req.query).success)
   throw error(400,'请核对环境和探测通道');
  const {id,channel:kind}=result.data;
  const env=environments.get(id),login=target(env,kind);
  if(!login)throw error(400,'请先补全此通道的登录配置，网页地址须使用 HTTPS');
  const state=record(id,kind)?.state;
  if(state==='running'||active.has(identity(login))||shutdown.signal.aborted)throw error(409,'正在执行探测，请稍后再试');
  if(retryOnly&&state!=='paused')throw error(409,'只有已暂停的通道可以手动复测');
  await run(env,login);
  return view(environments.get(id),kind);
 }
 app.post('/api/environment-probes/:id/:channel/retry',req=>manual(req,true));
 app.post('/api/environment-probes/:id/:channel/probe',req=>manual(req,false));
 return {tick};
}
