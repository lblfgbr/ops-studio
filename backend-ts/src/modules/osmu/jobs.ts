import {randomUUID} from 'node:crypto';
import {constants, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync} from 'node:fs';
import {copyFile, open} from 'node:fs/promises';
import {join} from 'node:path';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {noFileLogs, type LogSink} from '../../infrastructure/file-logs.js';
import type {TaskStore} from '../../platform/store.js';
import type {EnvironmentService} from '../environment/environment.js';
import {checkedRunDirectory, createRunDirectory} from '../issues/fix-workspace.js';
import {issueId} from '../issues/issue-id.js';
import {collect, maxArchiveBytes, type CollectionStage, type Collector, type DiagnosticCode as BrowserCode, type SelectionCounts} from './browser.js';
import {bundleLogs} from './bundle.js';
import {productName,productList} from './product-name.js';
import {inspectArchive,readEvidenceArchive,sameArchive} from './summary.js';

const domain='osmu-job';
const jobId=z.uuidv4();
const time=z.string().regex(/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/)
  .refine(value=>z.iso.date().safeParse(value.slice(0,10)).success);
export const osmuInputSchema=z.object({
  environmentId:z.number().int().positive(), start:time, end:time,
  services:z.array(z.string().trim().regex(/^[a-zA-Z0-9\u3400-\u9fff][a-zA-Z0-9\u3400-\u9fff._-]{0,127}$/)).min(1).max(80)
}).strict().refine(input=>input.start<input.end);

export type Job={
  id:string; environmentId:number; environment:string; start:string; end:string; createdAt:string;
  product?:string;products?:string[];productError?:string;
  status:'queued'|'running'|'finished'|'interrupted';
  items:{service:string; state:'queued'|'running'|'authorization'|'skipped'|'failed'|'downloaded'; message:string; summary?:string; size?:number; downloadable?:boolean}[];
};
const runOwner=z.object({id:issueId,seq:z.string().regex(/^[a-f0-9]{12}$/),workspaceVersion:z.literal(2)});
const selection=z.object({seq:runOwner.shape.seq,product:productName}).strict();
export type RunOwner=z.infer<typeof runOwner>;
type Stored={job:Job; scope:string|undefined;owner?:RunOwner;
  // 原包仍按数字序号保存。按产品、服务排列，客户端仍按服务序号下载。
  products?:string[];filenames?:Record<number,string>;startedAt?:string;finishedAt?:string;
  steps?:Record<number,string[]>;digests?:Record<number,string>;
};
type ProductWaiter={owner:RunOwner;accept:(job:Job)=>void;cancel:()=>void};
type Pending={record:Stored;url:string;username:string;current:(()=>boolean)|undefined;resolve:()=>void};
const maxConcurrent=2;
type ArchiveResult='archive_saved'|'archive_download_only'|'archive_empty'|'archive_failed';
type DiagnosticStage=CollectionStage|'采集任务'|'准备目录'|'检查日志包';
type DiagnosticCode=BrowserCode|ArchiveResult|'archive_too_large'|'archive_unavailable'|
  'job_started'|'job_finished'|'job_interrupted'|'directory_failed'|'collector_failed'|'job_failed';
const error=(statusCode:number,message:string)=>Object.assign(Error(message),{statusCode});
const unavailable=()=>error(404,'日志文件已丢失或不可访问，请重新采集');

function management(environment:ReturnType<EnvironmentService['get']>) {
  const {type,managementPlaneUrl:url,managementPlaneUser:username,managementPlanePassword:password}=environment;
  if(type!=='CONTAINER'||!url||!username||!password||!URL.canParse(url))return;
  const address=new URL(url);
  if(address.protocol!=='https:'||address.username||address.password)return;
  return {url,username,password};
}

// 目录只使用后端生成的任务 ID 和服务序号，不使用服务名和下载建议文件名。
function filePath(directory:string,job:Job,index:number) {
  if(!Number.isInteger(index)||!job.items[index]||realpathSync(directory)!==directory)throw unavailable();
  return join(directory,index+'.zip');
}
function archiveInfo(path:string) {
  const info=lstatSync(path);
  if(!info.isFile()||info.nlink!==1||realpathSync(path)!==path)throw unavailable();
  return info;
}
function archive(directory:string,job:Job,index:number) {
  const path=filePath(directory,job,index), info=archiveInfo(path);
  if(!info.size)throw unavailable();
  return {path,info};
}

function serviceFiles({job,products}:Stored,index:number) {
  const count=job.items.length/(products?.length||1);
  if(!Number.isInteger(count)||index<0||!Number.isInteger(index)||index>=count)throw unavailable();
  return (products?.length?products:[undefined]).map((product,n)=>{
    const slot=n*count+index;
    return {product,slot,item:job.items[slot]!};
  });
}

// 选定产品的服务索引和下载索引必须映射到同一批原包，不能从其它产品补齐缺失服务。
function selectedOffset({job,products}:Stored){
  if(!products?.length||!job.product||!job.products?.includes(job.product)||job.productError)throw unavailable();
  const index=products.indexOf(job.product),count=job.items.length/products.length;
  if(index<0||!Number.isInteger(count))throw unavailable();
  return index*count;
}

// 不合并不同产品的摘要。问题单在选定产品之前只展示按服务汇总的进度。
function publicJob(record:Stored):Job {
  const {job,products,scope}=record;
  if(!products?.length)return job;
  if(scope!==undefined&&job.product){
    const offset=selectedOffset(record);
    return {...job,items:job.items.slice(offset,offset+job.items.length/products.length)};
  }
  const items=job.items.slice(0,job.items.length/products.length).map((first,index)=>{
    const files=serviceFiles(record,index),service=first.service;
    const pending=files.find(f=>['running','authorization'].includes(f.item.state))??files.find(f=>f.item.state==='queued');
    if(pending)return {service,state:pending.item.state,message:pending.product+' · '+pending.item.message};
    const downloaded=files.filter(f=>f.item.state==='downloaded');
    const failed=files.filter(f=>f.item.state==='failed');
    if(!downloaded.length){
      const result=failed[0]??files[0]!;
      return {service,state:result.item.state,message:result.product+' · '+result.item.message};
    }
    const hint=scope===undefined&&downloaded.length>1?'，下载后按产品分目录查看':'';
    const message=downloaded.map(f=>f.product).join('、')+' · '+downloaded.length+' 个原包'+hint+
      (failed.length?'；采集失败 '+failed.map(f=>f.product).join('、'):'');
    return {service,state:'downloaded' as const,message,size:downloaded.reduce((n,f)=>n+f.item.size!,0),
      ...(scope!==undefined?{downloadable:false}:{}),
      ...(scope===undefined&&files.length===1&&first.summary?{summary:first.summary}:{})};
  });
  return {...job,items};
}

function downloadFile(directory:string,job:Job,slot:number){
  const {path,info}=archive(directory,job,slot);
  if(info.size!==job.items[slot]?.size||info.size>maxArchiveBytes)throw unavailable();
  return async()=>{
    if(filePath(directory,job,slot)!==path)throw unavailable();
    const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const current=await handle.stat();
      if(current.nlink!==1||!sameArchive(current,info))throw unavailable();
      return handle.createReadStream();
    }catch{await handle.close();throw unavailable();}
  };
}

function archives(base:string,job:Job) {
  const directory=join(base,job.id);
  for(const path of [base,directory]){
    const info=lstatSync(path,{throwIfNoEntry:false});
    if(!info)return;
    if(!info.isDirectory()||realpathSync(path)!==path)throw unavailable();
  }
  // 先核对整个目录，再逐个清理，包括失败任务留下的空文件。不能递归删除未知内容。
  const names=new Set(job.items.map((_,index)=>index+'.zip'));
  return readdirSync(directory).map(name=>{
    if(!names.has(name))throw unavailable();
    const path=join(directory,name);
    return {name,path,info:archiveInfo(path)};
  });
}

type Files=NonNullable<ReturnType<typeof archives>>;
function unchanged(files:Files|undefined,expected:Files){
  if(!files||files.length!==expected.length)throw unavailable();
  for(const {name,info} of expected){
    const current=files.find(file=>file.name===name)?.info;
    if(!current||!sameArchive(current,info))throw unavailable();
  }
}
function removeArchives(base:string,job:Job) {
  const files=archives(base,job);
  if(!files)return;
  for(const file of files)unlinkSync(file.path);
  rmdirSync(join(base,job.id));
}

async function waitFor(execution:Promise<void>,signal:AbortSignal){
  signal.throwIfAborted();
  // 取消的是当前分析的等待，不能中止其它任务正在使用的管理面会话。
  await new Promise<void>((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    execution.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
  signal.throwIfAborted();
}

function sameOwner(a:RunOwner,b:RunOwner){
  return a.workspaceVersion===b.workspaceVersion&&a.seq===b.seq&&a.id===b.id;
}

async function inspect(directory:string,record:Stored,index:number,file:ReturnType<typeof archive>,signal:AbortSignal):Promise<ArchiveResult|undefined> {
  const {job}=record;
  const item=job.items[index];
  if(!item||signal.aborted)return;
  // 检查可能排队，读取前及删除空包前均需确认仍为本次下载的普通文件。
  const verify=()=>{
    if(!sameArchive(archive(directory,job,index).info,file.info))throw unavailable();
  };
  try{
    verify();
    const issue=record.scope!==undefined;
    const {summary,empty,digest}=await inspectArchive(file.path,signal,issue?file.info:undefined);
    if(signal.aborted)return;
    verify();
    if(issue&&!digest)throw unavailable();
    if(empty){
      unlinkSync(file.path);
      item.state='skipped';
      item.message='日志包为空，已跳过';
      return 'archive_empty';
    }else{
      item.state='downloaded';
      item.size=file.info.size;
      if(summary)item.summary=summary;
      if(digest)(record.digests??={})[index]=digest;
      item.message=summary||issue?'日志包已保存':'仅提供原包下载';
      return summary?'archive_saved':'archive_download_only';
    }
  }catch{
    if(signal.aborted)return;
    item.state='failed';
    item.message='日志包检查失败';
    return 'archive_failed';
  }
}

export function osmuRoutes(app:FastifyInstance,store:TaskStore,environments:Pick<EnvironmentService,'get'|'list'>,
  dataDirectory:string,collector:Collector=collect,logs:LogSink=noFileLogs) {
  const save=(record:Stored)=>store.putRecord(domain,record.job.id,record,record.job.createdAt);
  const records=()=>store.records<Stored>(domain);
  const waiting:Pending[]=[],active=new Map<Promise<void>,AbortController>();
  const choosing=new Map<string,ProductWaiter>();
  const completions=new Map<string,Promise<void>>();
  let closing=false,issuesRefreshing=false;
  const moving=new Map<string,{owner:RunOwner;execution:Promise<void>}>();
  function root(owner?:RunOwner,create=false){
    if(!owner){
      if(create)mkdirSync(dataDirectory,{recursive:true,mode:0o700});
      return join(realpathSync(dataDirectory),'osmu-logs');
    }
    const directory=create?createRunDirectory(store,owner):checkedRunDirectory(store,owner);
    if(!directory)throw unavailable();
    return join(directory,'logs');
  }
  function prepare(owner?:RunOwner){
    const base=root(owner,true);
    if(!lstatSync(base,{throwIfNoEntry:false}))mkdirSync(base,{mode:0o700});
    if(!lstatSync(base).isDirectory()||realpathSync(base)!==base)throw unavailable();
    return base;
  }

  // 只写固定阶段、诊断码和指定计数。服务按序号定位，不能透传状态文案、浏览器异常或问题单上下文。
  function diagnostic({job,scope}:Stored,stage:DiagnosticStage,code:DiagnosticCode,index?:number,counts?:SelectionCounts) {
    try{
      if(!jobId.safeParse(job.id).success)return;
      if(index!==undefined&&(!Number.isInteger(index)||!job.items[index]))return;
      const safeCounts:Partial<SelectionCounts>={};
      if(counts&&['搜索采集对象','选择采集对象','核对采集参数'].includes(stage)){
        for(const key of ['total','picked','before'] as const){
          const value=counts[key];
          if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)safeCounts[key]=value;
        }
      }
      const now=new Date(),count=(state:Job['items'][number]['state'])=>job.items.filter(item=>item.state===state).length;
      logs.task('osmu',job.id,{
        time:now.toISOString(),jobId:job.id,source:scope===undefined?'container':'issue',stage,code,
        elapsedMs:Math.max(0,now.getTime()-Date.parse(job.createdAt)),
        ...(index===undefined?{total:job.items.length}:{item:index+1}),
        ...(Object.keys(safeCounts).length?{counts:safeCounts}:{}),
        ...(code==='job_finished'||code==='job_interrupted'?{downloaded:count('downloaded'),skipped:count('skipped'),failed:count('failed')}:{})
      });
    }catch{/* 诊断日志不可用时仍需继续采集和保存状态。 */}
  }

  function finish(record:Stored,interrupted:boolean) {
    if(record.startedAt)record.finishedAt=new Date().toISOString();
    record.job.status=interrupted?'interrupted':'finished';
    for(const item of record.job.items){
      if(['queued','running','authorization'].includes(item.state)){
        item.state='failed';
        item.message=interrupted?'采集中断，请人工重新发起':'未完成采集，请检查管理面和浏览器';
      }
    }
    const {products,job}=record;
    if(record.scope!==undefined&&products?.length&&!interrupted&&!job.productError){
      // 全批检查完成后，按实际下载结果取并集。无摘要但可核对的原包也是候选。
      const count=job.items.length/products.length;
      const saved=products.filter((_,n)=>job.items.slice(n*count,(n+1)*count).some(item=>item.state==='downloaded'));
      if(saved.length)job.products=saved;
      if(saved.length===1)job.product=saved[0]!;
    }
    save(record);
    diagnostic(record,'采集任务',interrupted?'job_interrupted':'job_finished');
  }
  for(const record of records()){
    if(['queued','running'].includes(record.job.status))finish(record,true);
  }

  async function run(record:Stored,credentials:NonNullable<ReturnType<typeof management>>,signal:AbortSignal) {
    const {job}=record;
    job.status='running';
    save(record);
    diagnostic(record,'采集任务','job_started');
    let directory:string;
    try{
      directory=join(prepare(record.owner),job.id);
      mkdirSync(directory,{mode:0o700});
    }catch{
      diagnostic(record,'准备目录','directory_failed');
      for(const item of job.items){
        item.state='failed';
        item.message='无法创建日志保存目录，请检查本地目录和权限';
      }
      return;
    }
    const startedAt=new Date().toISOString(),services=job.items.map(item=>item.service);
    const steps:Record<number,string[]>={};
    const path=(index:number,filename?:string)=>{
      const target=filePath(directory,job,index);
      if(filename&&/^log_\d{14}(?:\.\d{1,6})?\.zip$/i.test(filename))(record.filenames??={})[index]=filename;
      return target;
    };
    function rejectProduct(message:string){
      job.productError=message;
      for(const item of job.items){item.state='failed';item.message=message;}
      save(record);
      return [];
    }
    signal.throwIfAborted();
    let checks=Promise.resolve();
    // The issue scope binds its downloads to the analysis, independently of how the browser runs.
    const options:Parameters<Collector>[0]={...credentials,unattended:true,signal,path,start:job.start,end:job.end,services,
      products(names){
        if(!productList.safeParse(names).success||names.some(name=>name===credentials.password||name===credentials.username))
          return rejectProduct('无法安全核对产品，请检查管理面产品列表');
        record.products=names;
        record.startedAt=startedAt;
        // Keep a separate slot even for services absent from the current product.
        for(let n=1;n<names.length;n++){
          for(const service of services)job.items.push({service,state:'queued',message:'等待采集'});
        }
        save(record);
        return names.length?names:[undefined];
      },
      diagnose(index,stage,code,counts){
        if(!signal.aborted){
          if(code==='product_mismatch'||stage==='核对产品'&&code!=='start'&&code!=='success')
            job.productError='无法核对 OSMU 产品，请检查管理面后重新采集';
          // 仅下载固定步骤和诊断码，不包含调用参数、管理面文本或原始日志。
          if(record.scope===undefined&&job.items[index]&&code!=='history_poll'&&code!=='history_progress'){
            const lines=steps[index]??=[];
            if(lines.length<64)lines.push(new Date().toISOString()+' '+stage+' '+code);
          }
          diagnostic(record,stage,code,index,counts);
        }
      },
      update(index,state,message){
        const item=job.items[index];
        if(!item||signal.aborted)return;
        if(state==='downloaded'){
          try{
            const file=archive(directory,job,index);
            if(file.info.size>maxArchiveBytes){
              state='failed';message='日志文件超过大小限制';
              diagnostic(record,'检查日志包','archive_too_large',index);
            }else{
              state='running';
              message='正在检查日志包';
              checks=checks.then(async()=>{
                const result=await inspect(directory,record,index,file,signal);
                if(result)diagnostic(record,'检查日志包',result,index);
                save(record);
              }).catch(()=>{app.log.error('写入日志检查状态失败');});
            }
          }catch{
            state='failed';message='日志文件为空或不可访问';
            diagnostic(record,'检查日志包','archive_unavailable',index);
          }
        }
        item.state=state;
        item.message=[credentials.username,credentials.password,credentials.url].some(value=>message.includes(value))
          ?'请检查管理面采集状态':message;
        save(record);
      }
    };
    try{await collector(options);}
    catch{if(!signal.aborted)diagnostic(record,'采集任务','collector_failed');}
    await checks;
    if(record.products&&record.scope===undefined)record.steps=steps;
  }

  // 排队期间只保留原管理面和账号用于核对，执行时再读取密码和问题单范围。
  async function dispatch({record,url,username,current}:Pending,signal:AbortSignal) {
    if(signal.aborted)return;
    try{
      const credentials=management(environments.get(record.job.environmentId));
      if(credentials?.url===url&&credentials.username===username&&(!current||current()))
        return run(record,credentials,signal);
    }catch{/* 环境或问题单已不可用，不将原始异常写入任务。 */}
    for(const item of record.job.items){
      item.state='failed';
      item.message='采集环境或问题单范围已变化，请核对后重新发起';
    }
    diagnostic(record,'采集任务','job_failed');
  }
  function complete({record,resolve}:Pending){
    try{finish(record,closing);}
    catch{app.log.error('写入日志采集任务状态失败');}
    completions.delete(record.job.id);
    resolve();
  }
  function schedule(){
    while(!closing&&active.size<maxConcurrent&&waiting.length){
      // DTS 抓取期间不能核对问题单范围，也不能让后来的任务越过队首。
      if(issuesRefreshing&&waiting[0]!.current)return;
      const next=waiting.shift()!,controller=new AbortController();
      const execution=dispatch(next,controller.signal)
        .catch(()=>{if(!closing)diagnostic(next.record,'采集任务','job_failed');})
        .finally(()=>{
          complete(next);
          active.delete(execution);
          schedule();
        });
      active.set(execution,controller);
    }
  }
  function setIssuesRefreshing(value:boolean){
    issuesRefreshing=value;
    if(!value&&waiting.length)queueMicrotask(schedule);
  }
  function start(input:unknown,scope?:string,current?:()=>boolean,owner?:RunOwner):Job {
    const parsed=osmuInputSchema.safeParse(input);
    if(!parsed.success)throw error(400,'请选择容器环境，填写 1 至 80 个服务和有效的起止时间');
    if(closing)throw error(503,'采集服务正在关闭，请稍后再试');
    const {environmentId,services,start,end}=parsed.data;
    const environment=environments.get(environmentId),credentials=management(environment);
    if(!credentials)throw error(400,'请配置容器环境的 HTTPS 管理面地址、账号和密码');
    const job:Job={id:randomUUID(),environmentId,environment:environment.name,start,end,createdAt:new Date().toISOString(),
      status:'queued',items:[...new Set(services)].map(service=>({service,state:'queued',message:'等待采集'}))};
    if(owner&&!scope)throw error(400,'请核对问题单的采集范围');
    const record:Stored={job,scope,...(owner?{owner:runOwner.parse(owner)}:{})};
    save(record);
    // 从入队即跟踪本次任务，等待者不依赖两个执行槽的结束顺序。
    completions.set(job.id,new Promise<void>(resolve=>{
      waiting.push({record,url:credentials.url,username:credentials.username,current,resolve});
    }));
    queueMicrotask(schedule);
    return structuredClone(job);
  }
  function stored(id:string,...scopes:string[]):Stored {
    const record=jobId.safeParse(id).success&&store.getRecord<Stored>(domain,id);
    if(!record||record.job.id!==id||scopes.length&&(record.scope===undefined||!scopes.includes(record.scope)))
      throw error(404,'采集任务不存在');
    return record;
  }
  const read=(id:string,...scopes:string[])=>publicJob(stored(id,...scopes));
  async function wait(id:string,signal:AbortSignal){
    signal.throwIfAborted();
    const completion=completions.get(id);
    if(completion)await waitFor(completion,signal);
    return read(id);
  }
  // 只有已经归档到解决任务的采集才能进入等待。此时浏览器名额已释放。
  async function waitForProduct(id:string,owner:RunOwner,signal:AbortSignal):Promise<Job>{
    signal.throwIfAborted();
    if(closing)throw error(503,'采集服务正在关闭');
    const record=stored(id),{job,owner:bound}=record;
    if(!bound||!sameOwner(bound,owner)||record.scope===undefined||job.status!=='finished')
      throw error(409,'采集结果与解决任务不匹配');
    if(job.product||!job.products||job.products.length<2||job.productError)return publicJob(record);
    ensureFinished(job);
    return new Promise<Job>((resolve,reject)=>{
      function clear(){
        choosing.delete(id);
        signal.removeEventListener('abort',cancel);
      }
      function cancel(){
        clear();
        reject(signal.reason??error(503,'采集服务正在关闭'));
      }
      choosing.set(id,{owner:bound,accept(job){clear();resolve(job);},cancel});
      signal.addEventListener('abort',cancel,{once:true});
    });
  }
  const byRun=store.db.prepare(`SELECT id FROM domain_records WHERE domain=?
    AND json_extract(payload,'$.owner.id')=? AND json_extract(payload,'$.owner.seq')=?
    AND json_extract(payload,'$.owner.workspaceVersion')=? ORDER BY created_at DESC, rowid DESC`);
  function findRun(owner:RunOwner){
    const row=byRun.get(domain,owner.id,owner.seq,owner.workspaceVersion);
    return row?read(String(row.id)):undefined;
  }
  function ensureFinished(job:Job){
    if(moving.has(job.id))throw error(409,'正在归档采集任务');
    if(choosing.has(job.id))throw error(409,'正在等待选择日志产品');
    if(job.status!=='finished'&&job.status!=='interrupted')throw error(409,'采集任务尚未结束，无法删除');
  }
  // Internal, lazy access for a single issue run. Never fall back to another
  // product or an older download without a collection-time digest.
  function evidenceArchives(id:string,target:RunOwner,product:string|undefined,services:string[]){
    const owner=runOwner.parse(target),allowed=new Set(services);
    function selected(){
      const record=stored(id),{job,scope,owner:bound,products}=record;
      if(!bound||!sameOwner(owner,bound)||!scope||job.status!=='finished'||job.productError||
         job.product!==product||!!products?.length!==!!product)throw unavailable();
      ensureFinished(job);
      const offset=products?.length?selectedOffset(record):0;
      return {record,offset,count:job.items.length/(products?.length||1)};
    }
    const {record,offset,count}=selected();
    return record.job.items.slice(offset,offset+count).flatMap(({service,state,size},i)=>{
      const slot=offset+i,digest=record.digests?.[slot];
      if(!allowed.has(service)||state!=='downloaded'||!size||size>maxArchiveBytes||!digest)return [];
      // The caller may defer reading. Check both the binding and the managed
      // path again on either side of the asynchronous read.
      function verify(){
        const current=selected(),item=current.record.job.items[slot];
        if(current.offset!==offset||current.count!==count||current.record.scope!==record.scope||
           item?.service!==service||item.state!=='downloaded'||
           item.size!==size||current.record.digests?.[slot]!==digest)throw unavailable();
        const file=archive(join(root(owner),id),current.record.job,slot);
        if(file.info.size!==size)throw unavailable();
        return file;
      }
      return [{service,async read(signal:AbortSignal){
        signal.throwIfAborted();
        try{
          const {path,info}=verify();
          const bytes=await readEvidenceArchive(path,signal,info,digest);
          signal.throwIfAborted();
          const current=verify();
          if(path!==current.path||!sameArchive(info,current.info))throw unavailable();
          return bytes;
        }catch{
          signal.throwIfAborted();
          throw unavailable();
        }
      }}];
    });
  }
  // A failed cross-device move may have left the source in place. Never
  // claim cleanup succeeded, or retry removing files on another volume.
  function checkSource(job:Job){
    if(lstatSync(join(dataDirectory,'osmu-logs',job.id),{throwIfNoEntry:false}))
      throw error(409,'原采集目录仍存在，请人工核对 osmu-logs 下本次采集的文件');
  }
  function forget(id:string){
    // 问题单用采集任务 ID 作为临时摘要凭据，同步失效，保留已完成的分析记录。
    store.db.prepare(`DELETE FROM domain_records WHERE id=? AND
      (domain=? OR (domain='issue-analysis-log' AND json_extract(payload,'$.log.source')='osmu'))`).run(id,domain);
  }
  // 调用者在同一事务内清理任务，文件由所属工作目录的清理流程统一处理。
  function forgetRun(owner:RunOwner){
    for(const target of moving.values())if(sameOwner(owner,target.owner))throw error(409,'正在归档采集任务');
    const jobs=byRun.all(domain,owner.id,owner.seq,owner.workspaceVersion).map(row=>read(String(row.id)));
    for(const job of jobs){ensureFinished(job);checkSource(job);}
    for(const job of jobs)forget(job.id);
    return jobs.map(job=>job.id);
  }
  async function transfer(record:Stored,owner:RunOwner){
    const {job}=record,base=root(),source=join(base,job.id),files=archives(base,job);
    if(job.items.some((item,i)=>item.state==='downloaded'&&files?.find(f=>f.name===i+'.zip')?.info.size!==item.size))
      throw unavailable();
    const destination=prepare(owner),folder=join(destination,job.id);
    if(lstatSync(folder,{throwIfNoEntry:false}))throw unavailable();
    if(!files)return save({...record,owner});
    // 同盘只移动任务目录。跨盘逐个异步复制，复制结束前仍从原目录下载。
    try{renameSync(source,folder);}
    catch(cause){
      if(!(cause instanceof Error&&'code' in cause&&cause.code==='EXDEV'))throw cause;
      mkdirSync(folder,{mode:0o700});
      const copied:Files=[];
      try{
        for(const file of files){
          if(realpathSync(folder)!==folder)throw unavailable();
          const path=join(folder,file.name);
          await copyFile(file.path,path,constants.COPYFILE_EXCL);
          const info=archiveInfo(path);
          copied.push({name:file.name,path,info});
          if(info.size!==file.info.size)throw unavailable();
        }
        if(root(owner)!==destination)throw unavailable();
        unchanged(archives(base,job),files);
        unchanged(archives(destination,job),copied);
        save({...record,owner});
      }catch(failure){
        // 只在仍为本次创建的文件时回滚，保留原目录与原绑定。
        unchanged(archives(destination,job),copied);
        removeArchives(destination,job);
        throw failure;
      }
      removeArchives(base,job);
      return;
    }
    try{save({...record,owner});}
    catch(cause){renameSync(folder,source);throw cause;}
  }
  // Preflight before invalidating an existing plan. Recheck again when the
  // queued/manual collection finishes, since ownership may have changed.
  function forRun(id:string,owner:RunOwner,...scopes:string[]){
    if(!scopes.length)throw error(404,'采集任务不存在');
    const record=stored(id,...scopes);
    if(moving.has(id))throw error(409,'正在归档采集任务');
    if(record.owner&&!sameOwner(record.owner,owner))throw error(409,'采集任务已关联其它分析任务');
    return record;
  }
  async function bindRun(id:string,target:RunOwner,...scopes:string[]){
    const owner=runOwner.parse(target),record=forRun(id,owner,...scopes),{job}=record;
    ensureFinished(job);
    if(record.owner)return publicJob(record);
    const execution=transfer(record,owner);
    moving.set(id,{owner,execution});
    try{
      await execution;
      return publicJob(record);
    }catch{
      if(stored(id,...scopes).owner)checkSource(job);
      throw error(409,'无法归档采集记录，请检查工作目录和文件权限');
    }finally{moving.delete(id);}
  }
  app.addHook('onClose',async()=>{
    closing=true;
    for(const controller of active.values())controller.abort();
    for(const pending of waiting.splice(0))complete(pending);
    for(const waiter of choosing.values())waiter.cancel();
    await Promise.all(active.keys());
    await Promise.allSettled([...moving.values()].map(task=>task.execution));
  });

  const available=()=>environments.list().flatMap(environment=>{
    const credentials=management(environment);
    return credentials?[{id:environment.id,name:environment.name,url:new URL(credentials.url).origin}]:[];
  });
  app.get('/api/osmu/environments',async()=>({items:available()}));
  app.post('/api/osmu/jobs',async(req,reply)=>reply.code(202).send(start(req.body)));
  // 等待状态只属于当前解决任务。取消或重启后，不再提示选择，用户也可清理历史记录。
  function jobView(record:Stored){
    const job=publicJob(record);
    return choosing.has(job.id)?{...job,awaitingProduct:true}:job;
  }
  app.get('/api/osmu/jobs',async()=>({items:records().map(jobView)}));
  app.get<{Params:{id:string}}>('/api/osmu/jobs/:id',async req=>jobView(stored(req.params.id)));
  app.post<{Params:{id:string}}>('/api/osmu/jobs/:id/product',async(req,reply)=>{
    const parsed=selection.safeParse(req.body);
    if(!parsed.success)throw error(400,'请核对解决任务和日志产品');
    const {id}=req.params,{seq,product}=parsed.data,waiter=choosing.get(id);
    if(!waiter||waiter.owner.seq!==seq)throw error(409,'任务未在等待选择日志产品，请刷新后核对');
    const record=stored(id),{job,owner}=record;
    if(!owner||!sameOwner(owner,waiter.owner)||job.status!=='finished'||job.product||job.productError||
      !job.products?.includes(product))throw error(409,'日志产品与本次采集不匹配，请刷新后核对');
    job.product=product;
    const result=publicJob(record);
    save(record);
    waiter.accept(result);
    return reply.header('Cache-Control','no-store').send(result);
  });
  app.delete<{Params:{id:string}}>('/api/osmu/jobs/:id',async(req,reply)=>{
    const {job,owner}=stored(req.params.id);
    ensureFinished(job);
    if(owner)checkSource(job);
    store.db.exec('BEGIN IMMEDIATE');
    try{
      forget(job.id);
      if(owner){
        // 清除本次原包入口，保留已生成的分析、其它作业快照和原始创建时间。
        store.db.prepare(`UPDATE domain_records SET payload=json_remove(payload,'$.osmu'),updated_at=?
          WHERE domain='issue-fix' AND id=? AND json_extract(payload,'$.id')=?
          AND json_extract(payload,'$.osmu.jobId')=?`).run(new Date().toISOString(),owner.seq,owner.id,job.id);
        const directory=checkedRunDirectory(store,owner);
        if(directory)removeArchives(join(directory,'logs'),job);
      }else if(lstatSync(dataDirectory,{throwIfNoEntry:false}))removeArchives(root(),job);
      store.db.exec('COMMIT');
    }catch{
      store.db.exec('ROLLBACK');
      throw error(409,'无法删除采集记录，请检查本地日志目录和文件权限');
    }
    try{logs.removeOsmuJob?.(job.id);}catch{app.log.error('无法清理 OSMU 采集诊断日志');}
    return reply.code(204).send();
  });
  app.get<{Params:{id:string;index:string}}>('/api/osmu/jobs/:id/files/:index',async(req,reply)=>{
    const record=stored(req.params.id),{job,owner,products,filenames}=record;
    const index=Number(req.params.index),item=publicJob(record).items[index];
    if(String(index)!==req.params.index||item?.state!=='downloaded'||item.downloadable===false)throw unavailable();
    try{
      const directory=join(root(owner),job.id);
      const filename='osmu-'+item.service+'-'+job.start.replace(/\D/g,'')+'.zip';
      const disposition="attachment; filename=\"osmu-logs.zip\"; filename*=UTF-8''"+encodeURIComponent(filename);
      reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff');
      if(products&&record.scope===undefined){
        const files=serviceFiles(record,index);
        const saved=files.filter(f=>f.item.state==='downloaded');
        const report=['OSMU · '+job.id,'开始 '+record.startedAt,'状态 '+job.status+(record.finishedAt?' · '+record.finishedAt:''),
          ...files.flatMap(({slot,item})=>['#'+(slot+1)+' '+item.state+(item.size?' '+item.size+' bytes':''),
            ...record.steps?.[slot]??[]])].join('\r\n')+'\r\n';
        const stream=bundleLogs(record.startedAt??job.createdAt,report,saved.map(({product,slot,item})=>({
          ...(product&&saved.length>1?{product}:{}),filename:filenames?.[slot]??'logs.zip',size:item.size!,
          open:downloadFile(directory,job,slot)
        })));
        return reply.type('application/zip').header('Content-Disposition',disposition).send(stream);
      }
      // Historical jobs and issue runs retain their original direct ZIP endpoint.
      const slot=products?.length?selectedOffset(record)+index:index;
      const stream=await downloadFile(directory,job,slot)();
      return reply.type('application/zip').header('Content-Disposition',disposition)
        .header('Content-Length',item.size).send(stream);
    }catch{throw unavailable();}
  });
  const checkRun=(id:string,owner:RunOwner,...scopes:string[])=>publicJob(forRun(id,owner,...scopes));
  return {start,read,available,setIssuesRefreshing,wait,waitForProduct,checkRun,bindRun,findRun,forgetRun,evidenceArchives};
}
