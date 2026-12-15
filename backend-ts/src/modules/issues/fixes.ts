import {randomUUID} from 'node:crypto';
import {mkdir,realpath} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {noFileLogs,type LogSink} from '../../infrastructure/file-logs.js';
import {commandResult,failureReason,FixError,fixLogger} from './fix-log.js';
import {runProcess,type ProcessResult} from '../../infrastructure/process.js';
import {type AutoUtTask,mrUploadCommand,repositoryUrl} from '../autout/autout.js';
import {MrConfiguration} from '../autout/mr-settings.js';
import {MrWorkflow,newTracking} from '../autout/mr-workflow.js';
import {RepairQueue} from '../autout/repair-queue.js';
import {editCode,verify,type Execute} from './fix-code.js';

const repo=z.string().trim().regex(/^[A-Za-z0-9][\w.-]{0,119}$/).refine(v=>!v.includes('..')&&!v.endsWith('.'));
const target=z.object({
 id:z.string().regex(/^DTS\d{5,24}$/),repo,
 branch:z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/).refine(v=>!v.includes('..')&&!v.includes('//')&&!v.endsWith('/')&&!v.endsWith('.'))
}).strict();
const start=z.object({items:z.array(target).min(1).max(100),note:z.string().trim().max(4000).default('')}).strict();
const runId=z.string().regex(/^[a-f0-9]{12}$/);
const removal=z.object({seqs:z.array(runId).min(1)}).strict();
const removable=new Set(['已创建 MR','失败','UT 失败','已中断']);
type Run=z.infer<typeof target>&{
 seq:string;state:string;step:number;title:string;note:string;source:string;dir:string;created:string;
 files:string[];sha:string;summary:string;tests:string;message:string;url:string;iid:string;attempt:number;superseded?:boolean;
};
const active=(r:Run)=>r.state==='执行中'||r.state==='排队中';
const fail=(message:string)=>Object.assign(Error(message),{statusCode:409});
const clean=(s:string)=>s.replace(/[\x00-\x1f\x7f]+/g,' ').trim();
const domain='issue-fix';
export type FixInput={title:string;context:string};
type Runner=typeof runProcess;
export function fixRoutes(app:FastifyInstance,store:TaskStore,read:(id:string)=>FixInput,execute:Runner=runProcess,logs:LogSink=noFileLogs){
 const base='/api/issues/runs',queue=new RepairQueue(2),controller=new AbortController();
 const running=new Set<Promise<void>>(),config=new MrConfiguration(store);
 const all=()=>store.records<Run>(domain);
 const save=(r:Run)=>store.putRecord(domain,r.seq,r,r.created);
 for(const r of all())if(active(r)){
  r.state=r.step>=4?'待核对':'已中断';r.message='服务重启，任务未自动重放，请核对工作区及远端。';save(r);
  fixLogger(logs,r)('interrupted',{reason:r.message});
 }
 app.addHook('onClose',async()=>{controller.abort();await Promise.allSettled(running);});
 app.get(base,async()=>{
  const repositories=store.records<{url:string}>('auto-ut-repository').map(t=>t.url.split('/').pop()?.replace(/\.git$/,''));
  return {runs:all(),repositories:[...new Set([...repositories,...config.get().repositories.map(t=>t.repository),...store.records<{repository:string}>('auto-ut-governance').map(t=>t.repository)])].filter(v=>repo.safeParse(v).success)};
 });
 function launch(items:z.infer<typeof target>[],note:string,previous?:Run){
  const existing=all(),busy=new Set(existing.filter(r=>active(r)||r.state==='待核对').map(r=>r.id));
  const settings=store.getRecord<{config:{workspaceRoot:string}}>('auto-ut-report-config','main');
  const root=resolve(process.env.OPS_ISSUE_WORKSPACE||settings?.config.workspaceRoot||'data/platform','issues');
  const jobs=items.map(item=>{
   if(busy.has(item.id))throw fail(item.id+' 已有任务在处理或等待核对');
   busy.add(item.id);
   const info=read(item.id),seq=randomUUID().replaceAll('-','').slice(0,12);
   const url=repositoryUrl(store,item.repo),remote=new URL(url);
   if(!['ssh:','https:','http:'].includes(remote.protocol)||!remote.hostname.endsWith('.codehub.huawei.com')||remote.password||remote.search||remote.hash||(remote.protocol!=='ssh:'&&remote.username))throw fail('请检查 CodeHub 仓库地址，禁止内嵌凭据');
   const r:Run={...item,title:info.title,seq,state:'排队中',step:0,note,source:'fix/'+item.id+'-'+seq,
    dir:resolve(root,item.id,'run-'+seq,item.repo),created:new Date().toISOString(),files:[],sha:'',summary:'',tests:'',message:'',url:'',iid:'',attempt:(previous?.attempt??0)+1};
   return {r,url,context:info.context};
  });
  store.db.exec('BEGIN IMMEDIATE');
  try{for(const {r} of jobs)save(r);store.db.exec('COMMIT');}
  catch(error){store.db.exec('ROLLBACK');throw error;}
  for(const {r,url,context} of jobs){
   const promise=work(r,url,context,previous).finally(()=>running.delete(promise));
   running.add(promise);
  }
  return {ids:jobs.map(j=>j.r.seq)};
 }
 app.post(base,async req=>{
  const input=start.parse(req.body);
  return launch(input.items,input.note);
 });
 app.post(base+'/remove',async(req,reply)=>{
  const input=removal.safeParse(req.body);
  if(!input.success)return reply.code(400).send({message:'请选择有效的解决任务记录'});
  const selected=new Set(input.data.seqs);
  const latest=new Map<string,string>();
  store.db.exec('BEGIN IMMEDIATE');
  try{
   for(const seq of selected){
    const r=store.getRecord<Run>(domain,seq);
    if(!r)throw Object.assign(Error('解决任务记录不存在，请刷新后重试'),{statusCode:404});
    if(!removable.has(r.state))throw fail(r.id+' · '+r.state+' 的任务不可删除');
    if(r.created>(latest.get(r.id)??''))latest.set(r.id,r.created);
   }
   for(const seq of selected)store.deleteRecord(domain,seq);
   // Removing a newer attempt must not make a previous UT failure retryable again.
   for(const r of all()){
    if(r.state==='UT 失败'&&!r.superseded&&r.created<=(latest.get(r.id)??''))save({...r,superseded:true});
   }
   store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
  return {removed:[...selected]};
 });
 app.post(base+'/:seq/retry',async req=>{
  const {seq}=z.object({seq:runId}).parse(req.params);
  const r=store.getRecord<Run>(domain,seq);
  if(!r||r.superseded||r.state!=='UT 失败'||all().some(t=>t.id===r.id&&t.created>r.created))throw fail('只能重新修复最近一次 UT 失败任务');
  return launch([{id:r.id,repo:r.repo,branch:r.branch}],r.note,r);
 });
 async function work(r:Run,url:string,context:string,previous?:Run){
  const signal=controller.signal;
  const log=fixLogger(logs,r),queued=Date.now();
  log('queued',{repo:r.repo,branch:r.branch,previousSeq:previous?.seq});
  let release:(()=>void)|undefined,reason:string|undefined;
  try{
   release=await queue.acquire(signal);
   r.state='执行中';save(r);
   log('started',{waitMs:Date.now()-queued,source:r.source});
   const run:Execute=async(args,label,cwd=r.dir,input)=>{
    r.message=label;save(r);
    const pi=args[0]==='pi';
    let stdout='',observed=false;
    const collect=(line:string,stderr:boolean)=>{
     observed=true;
     if(!stderr&&stdout.length<600000)stdout+=line+'\n';
    };
    const started=Date.now(),timeoutMs=args[0]==='git'?600000:1800000;
    const tool=['git','mvn','npm','pi'].includes(args[0]!)?args[0]:'codehub-cli';
    log('command_start',{tool,label,timeoutMs});
    let result:ProcessResult;
    try{
     result=await execute(args,cwd,timeoutMs,undefined,pi?collect:undefined,input,signal,600000,true);
    }catch(error){
     log('command_error',{tool,label,durationMs:Date.now()-started,reason:failureReason(error,signal.aborted)});
     throw error;
    }
    const reply=(pi&&observed?stdout:result.output).trim();
    log('command_end',{tool,label,durationMs:Date.now()-started,...commandResult(result,pi&&!reply)});
    if(pi&&result.outputTruncated)throw new FixError('Pi 输出超过 60 万字符，请缩小修复范围');
    if(pi&&result.terminationReason==='timeout')throw new FixError('Pi 分析超过 30 分钟，请缩小修复范围');
    if(result.exitCode!==0||result.outputTruncated&&['pi','git','codehub-cli'].includes(args[0]!))throw new FixError(label+' 失败，退出码 '+result.exitCode);
    return reply;
   };
   const git=(...args:string[])=>run(['git',...args],'Git '+args[0]);
   const parent=dirname(r.dir);
   await mkdir(dirname(parent),{recursive:true});
   if(await realpath(dirname(parent))!==resolve(await realpath(dirname(dirname(parent))),r.id))throw new FixError('问题单目录不可为链接');
   await mkdir(parent);
   await run(['git','clone','--single-branch','--branch',r.branch,'--',url,r.repo],'拉取分支',parent);
   if(await git('branch','--show-current')!==r.branch)throw new FixError('未检出目标分支');
   const head=await git('rev-parse','HEAD');
   await git('switch','-c',r.source);
   r.step=1;save(r);log('stage',{baseSha:checkedSha(head)});
   const changes=await editCode(r.dir,run,JSON.stringify({单据:context,要求:r.note,上次失败:previous?.message,上次方案:previous?.summary}));
   r.files=changes.paths;r.summary=clean(changes.cause+'。'+changes.solution);r.step=2;save(r);
   log('stage',{language:changes.js?'JS':'Java',changedFiles:r.files.length,testFiles:changes.tests.length});
   await git('add','--',...r.files);
   const staged=(await git('diff','--cached','--name-only','--no-renames')).split('\n');
   if(staged.length!==r.files.length||staged.some(f=>!r.files.includes(f)))throw new FixError('暂存范围不匹配');
   const tree=await git('write-tree');
   r.tests=await verify(r.dir,run,changes,fields=>log('test_report',fields));
   r.step=3;save(r);log('stage',{tests:r.tests});
   if(await git('branch','--show-current')!==r.source||await git('rev-parse','HEAD')!==head||await git('write-tree')!==tree||await git('diff','--name-only')||await git('remote','get-url','origin')!==url)throw new FixError('验证期间工作区或分支发生变化');
   const title='['+r.id+'][fix] '+clean(r.title||changes.solution).slice(0,150);
   await git('commit','-m',title);
   if(await git('rev-parse','HEAD^{tree}')!==tree||await git('rev-parse','HEAD^')!==head)throw new FixError('提交与验证快照不一致');
   r.sha=await git('rev-parse','HEAD');r.step=4;save(r);log('stage',{sha:checkedSha(r.sha)});
   await publish(r,run,title,config,save,log);
   r.state='已创建 MR';r.step=5;r.message='已关联 DTS，等待评审';
  }catch(error){
   reason=failureReason(error,signal.aborted);
   r.state=signal.aborted&&r.step<4?'已中断':r.step===4?'待核对':r.step===2?'UT 失败':'失败';
   if(error instanceof Error&&!('code' in error)&&!(error instanceof SyntaxError)&&!(error instanceof z.ZodError))r.message=error.message.slice(0,250);
   else r.message=(r.message||'工作目录准备')+' 失败，请检查本机工具、权限和磁盘';
  }finally{
   log('finished',{durationMs:Date.now()-queued,reason,sha:checkedSha(r.sha),iid:/^\d+$/.test(r.iid)?r.iid:undefined});
   save(r);release?.();
  }
 }
}

const checkedSha=(value:string)=>/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)?value:undefined;
async function publish(r:Run,run:Execute,title:string,config:MrConfiguration,save:(r:Run)=>void,log:ReturnType<typeof fixLogger>){
 const mr=newTracking(config.snapshot(r.repo));mr.sha=r.sha;
 const task:AutoUtTask={id:r.seq,repository:r.repo,username:'',ticket:r.id,baseBranch:r.branch,repairBranch:r.source,
  reportedFailedTests:0,lineGoal:0,branchGoal:0,workspaceRoot:r.dir,executionMode:'AUTOMATIC',status:'PR_CREATING',
  nextStage:'PUBLISH',progress:80,attempts:1,message:'',pullRequestUrl:'',createdAt:r.created,updatedAt:r.created,
  history:[],liveEvents:[],liveSequence:0,governance:{mode:'NONE',coverageLow:false,maxClasses:0},mr};
 const workflow=new MrWorkflow({
  run:async(_,args,label)=>({exitCode:0,output:await run(args,label)}),
  save:()=>{r.url=task.pullRequestUrl;r.iid=mr.iid;save(r);},
  event:(_,message)=>{if(message.startsWith('MR 上传已返回成功'))log('upload_recovery',{reason:'上传响应缺少可确认的 MR 信息，查询远端'});},
  state:()=>{},loginWelink:async()=>false,notifySelf:async()=>{},repair:async()=>{throw new FixError('仅创建 MR');}
 });
 try{
  const output=await run(mrUploadCommand(task,title,r.summary+'。'+r.tests),'上传 CodeHub MR');
  await workflow.confirmUpload(task,output);
 }catch(error){
  log('upload_recovery',{reason:failureReason(error)});
  if(!await workflow.recoverUpload(task))throw new FixError('上传结果未确认，请核对远端，不会重复上传');
 }
 await workflow.setup(task);
 if(mr.phase!=='PIPELINE')throw new FixError('MR 已关闭或合入，请核对远端状态');
}
