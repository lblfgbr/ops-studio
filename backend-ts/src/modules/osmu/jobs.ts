import {randomUUID} from 'node:crypto';
import {constants, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, unlinkSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {join} from 'node:path';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {noFileLogs, type LogSink} from '../../infrastructure/file-logs.js';
import type {TaskStore} from '../../platform/store.js';
import type {EnvironmentService} from '../environment/environment.js';
import {collect, maxArchiveBytes, type CollectionStage, type Collector, type DiagnosticCode as BrowserCode, type SelectionCounts} from './browser.js';
import {inspectArchive} from './summary.js';

const domain='osmu-job';
const jobId=z.uuidv4();
const time=z.string().regex(/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/)
  .refine(value=>z.iso.date().safeParse(value.slice(0,10)).success);
const inputSchema=z.object({
  environmentId:z.number().int().positive(), start:time, end:time,
  services:z.array(z.string().trim().regex(/^[a-zA-Z0-9\u3400-\u9fff][a-zA-Z0-9\u3400-\u9fff._-]{0,127}$/)).min(1).max(80)
}).strict().refine(input=>input.start<input.end);

export type Job={
  id:string; environmentId:number; environment:string; start:string; end:string; createdAt:string;
  status:'queued'|'running'|'finished'|'interrupted';
  items:{service:string; state:'queued'|'running'|'authorization'|'skipped'|'failed'|'downloaded'; message:string; summary?:string; size?:number}[];
};
type Stored={job:Job; scope:string|undefined};
type Pending={record:Stored; url:string; username:string; current:(()=>boolean)|undefined};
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

function removeArchives(base:string,job:Job) {
  const directory=join(base,job.id);
  for(const path of [base,directory]){
    const info=lstatSync(path,{throwIfNoEntry:false});
    if(!info)return;
    if(!info.isDirectory()||realpathSync(path)!==path)throw unavailable();
  }
  // 先核对整个目录，再逐个清理，包括失败任务留下的空文件。不能递归删除未知内容。
  const names=new Set(job.items.map((_,index)=>index+'.zip'));
  const files=readdirSync(directory).map(name=>{
    if(!names.has(name))throw unavailable();
    const path=join(directory,name);
    archiveInfo(path);
    return path;
  });
  for(const path of files)unlinkSync(path);
  rmdirSync(directory);
}

async function inspect(directory:string,job:Job,index:number,file:ReturnType<typeof archive>,signal:AbortSignal):Promise<ArchiveResult|undefined> {
  const item=job.items[index];
  if(!item||signal.aborted)return;
  // 检查可能排队，读取前及删除空包前均需确认仍为本次下载的普通文件。
  const verify=()=>{
    const {info}=archive(directory,job,index), original=file.info;
    if(info.dev!==original.dev||info.ino!==original.ino||info.size!==original.size||info.ctimeMs!==original.ctimeMs)throw unavailable();
  };
  try{
    verify();
    const {summary,empty}=await inspectArchive(file.path,signal);
    if(signal.aborted)return;
    verify();
    if(empty){
      unlinkSync(file.path);
      item.state='skipped';
      item.message='日志包为空，已跳过';
      return 'archive_empty';
    }else{
      item.state='downloaded';
      item.size=file.info.size;
      if(summary)item.summary=summary;
      item.message=summary?'日志包已保存':'仅提供原包下载';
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
  const root=()=>join(realpathSync(dataDirectory),'osmu-logs');
  const waiting:Pending[]=[],active=new Map<Promise<void>,AbortController>();
  let closing=false,issuesRefreshing=false;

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
    record.job.status=interrupted?'interrupted':'finished';
    for(const item of record.job.items){
      if(['queued','running','authorization'].includes(item.state)){
        item.state='failed';
        item.message=interrupted?'采集中断，请人工重新发起':'未完成采集，请检查管理面和浏览器';
      }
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
      mkdirSync(dataDirectory,{recursive:true,mode:0o700});
      const base=root();
      mkdirSync(base,{recursive:true,mode:0o700});
      if(realpathSync(base)!==base)throw unavailable();
      directory=join(base,job.id);
      mkdirSync(directory,{mode:0o700});
    }catch{
      diagnostic(record,'准备目录','directory_failed');
      for(const item of job.items){
        item.state='failed';
        item.message='无法创建日志保存目录，请检查本地目录和权限';
      }
      return;
    }
    const path=(index:number)=>filePath(directory,job,index);
    signal.throwIfAborted();
    let checks=Promise.resolve();
    // The issue scope binds its summary to the analysis, independently of how the browser runs.
    const options:Parameters<Collector>[0]={...credentials,unattended:true,signal,path,start:job.start,end:job.end,services:job.items.map(item=>item.service),
      diagnose(index,stage,code,counts){
        if(!signal.aborted)diagnostic(record,stage,code,index,counts);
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
                const result=await inspect(directory,job,index,file,signal);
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
  function complete(record:Stored){
    try{finish(record,closing);}
    catch{app.log.error('写入日志采集任务状态失败');}
  }
  function schedule(){
    while(!closing&&active.size<maxConcurrent&&waiting.length){
      // DTS 抓取期间不能核对问题单范围，也不能让后来的任务越过队首。
      if(issuesRefreshing&&waiting[0]!.current)return;
      const next=waiting.shift()!,controller=new AbortController();
      const execution=dispatch(next,controller.signal)
        .catch(()=>{if(!closing)diagnostic(next.record,'采集任务','job_failed');})
        .finally(()=>{
          complete(next.record);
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
  function start(input:unknown,scope?:string,current?:()=>boolean):Job {
    const parsed=inputSchema.safeParse(input);
    if(!parsed.success)throw error(400,'请选择容器环境，填写 1 至 80 个服务和有效的起止时间');
    if(closing)throw error(503,'采集服务正在关闭，请稍后再试');
    const {environmentId,services,start,end}=parsed.data;
    const environment=environments.get(environmentId),credentials=management(environment);
    if(!credentials)throw error(400,'请配置容器环境的 HTTPS 管理面地址、账号和密码');
    const job:Job={id:randomUUID(),environmentId,environment:environment.name,start,end,createdAt:new Date().toISOString(),
      status:'queued',items:[...new Set(services)].map(service=>({service,state:'queued',message:'等待采集'}))};
    const record={job,scope};
    save(record);
    waiting.push({record,url:credentials.url,username:credentials.username,current});
    queueMicrotask(schedule);
    return structuredClone(job);
  }
  function read(id:string,...scopes:string[]):Job {
    const record=jobId.safeParse(id).success&&store.getRecord<Stored>(domain,id);
    if(!record||record.job.id!==id||scopes.length&&(record.scope===undefined||!scopes.includes(record.scope)))
      throw error(404,'采集任务不存在');
    return record.job;
  }
  app.addHook('onClose',async()=>{
    closing=true;
    for(const controller of active.values())controller.abort();
    for(const {record} of waiting.splice(0))complete(record);
    await Promise.all(active.keys());
  });

  const available=()=>environments.list().flatMap(environment=>{
    const credentials=management(environment);
    return credentials?[{id:environment.id,name:environment.name,url:new URL(credentials.url).origin}]:[];
  });
  app.get('/api/osmu/environments',async()=>({items:available()}));
  app.post('/api/osmu/jobs',async(req,reply)=>reply.code(202).send(start(req.body)));
  app.get('/api/osmu/jobs',async()=>({items:records().map(record=>record.job)}));
  app.get<{Params:{id:string}}>('/api/osmu/jobs/:id',async req=>read(req.params.id));
  app.delete<{Params:{id:string}}>('/api/osmu/jobs/:id',async(req,reply)=>{
    const job=read(req.params.id);
    if(job.status!=='finished'&&job.status!=='interrupted')throw error(409,'采集任务尚未结束，无法删除');
    store.db.exec('BEGIN IMMEDIATE');
    try{
      // 问题单用采集任务 ID 作为临时摘要凭据，同步失效，保留已完成的分析记录。
      store.db.prepare(`DELETE FROM domain_records WHERE id=? AND
        (domain=? OR (domain='issue-analysis-log' AND json_extract(payload,'$.log.source')='osmu'))`).run(job.id,domain);
      if(lstatSync(dataDirectory,{throwIfNoEntry:false}))removeArchives(root(),job);
      store.db.exec('COMMIT');
    }catch{
      store.db.exec('ROLLBACK');
      throw error(409,'无法删除采集记录，请检查本地日志目录和文件权限');
    }
    return reply.code(204).send();
  });
  app.get<{Params:{id:string;index:string}}>('/api/osmu/jobs/:id/files/:index',async(req,reply)=>{
    const job=read(req.params.id), index=Number(req.params.index), item=job.items[index];
    if(String(index)!==req.params.index||item?.state!=='downloaded')throw unavailable();
    try{
      const {path,info}=archive(join(root(),job.id),job,index);
      const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try{
        const current=await handle.stat();
        if(current.dev!==info.dev||current.ino!==info.ino||current.nlink!==1||current.size!==item.size)throw unavailable();
        const filename='osmu-'+item.service+'-'+job.start.replace(/\D/g,'')+'.zip';
        return reply.type('application/zip').header('Content-Disposition',"attachment; filename=\"osmu-logs.zip\"; filename*=UTF-8''"+encodeURIComponent(filename))
          .header('Content-Length',current.size).header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').send(handle.createReadStream());
      }catch{await handle.close();throw unavailable();}
    }catch{throw unavailable();}
  });
  return {start,read,available,setIssuesRefreshing};
}
