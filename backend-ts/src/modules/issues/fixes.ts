import {createHash,randomUUID} from 'node:crypto';
import {mkdir,realpath} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {noFileLogs,type LogSink} from '../../infrastructure/file-logs.js';
import {commandResult,diagnosis,failureReason,FixError,fixLogger,type CommandFailure,type TestReport} from './fix-log.js';
import {runProcess,type ProcessResult} from '../../infrastructure/process.js';
import {type AutoUtTask,mrUploadCommand,repositoryUrl} from '../autout/autout.js';
import {utRepairBranch} from '../autout/languages.js';
import {MrConfiguration} from '../autout/mr-settings.js';
import {MrWorkflow,newTracking} from '../autout/mr-workflow.js';
import {RepairQueue} from '../autout/repair-queue.js';
import {applyReview,editCode,reviewCode,verify,type Execute} from './fix-code.js';

const repo=z.string().trim().regex(/^[A-Za-z0-9][\w.-]{0,119}$/).refine(v=>!v.includes('..')&&!v.endsWith('.'));
const branchName=z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/)
 .refine(v=>!v.includes('..')&&!v.endsWith('.')&&!v.split('/').some(part=>!part||part.startsWith('.')||part.endsWith('.lock')));
const target=z.object({
 id:z.string().regex(/^DTS\d{5,24}$/),repo,branch:branchName
}).strict();
const note=z.string().trim().max(4000);
const employee=z.string().trim().max(120).regex(/^[A-Za-z]+\d+$/);
const start=z.object({items:z.array(target).min(1).max(100),note:note.default(''),review:z.boolean().optional()}).strict();
const retry=z.object({review:z.boolean().optional()});
const decision=z.object({version:z.number().int().positive()}).strict();
const branchChoice=z.object({branch:branchName.nullable()}).strict();
const retarget=branchChoice.extend({version:decision.shape.version.optional()});
const revision=decision.extend({note:note.min(1)}).transform(data=>({...data,type:'revise' as const}));
const runId=z.string().regex(/^[a-f0-9]{12}$/);
const removal=z.object({seqs:z.array(runId).min(1)}).strict();
const removable=new Set(['已创建 MR','失败','UT 失败','已中断','待确认','已暂缓']);
type Analysis=Awaited<ReturnType<typeof reviewCode>>;
type Draft=Analysis['draft']&{binding:string};
type Plan=Analysis['summary']&{version:number;baseSha:string};
type Action={type:'start';previous:Run|undefined}|{type:'revise';note:string}|{type:'approve'};
type Run=z.infer<typeof target>&{
 seq:string;state:string;step:number;title:string;note:string;source:string;dir:string;created:string;
 files:string[];sha:string;summary:string;tests:string;message:string;url:string;iid:string;attempt:number;superseded?:boolean;
 review?:boolean;plan?:Plan;previousPlan?:Plan;diagnostic?:ReturnType<typeof diagnosis>;
};
const active=(r:Run)=>r.state==='执行中'||r.state==='排队中'||r.state==='分析中';
const pending=(r:Run)=>r.state==='待确认'||r.state==='已暂缓';
const locked=(r:Run)=>active(r)||pending(r)||r.state==='待核对';
const fail=(message:string)=>Object.assign(Error(message),{statusCode:409});
const clean=(s:string)=>s.replace(/[\x00-\x1f\x7f]+/g,' ').trim();
const domain='issue-fix',draftDomain='issue-fix-draft';
export type FixInput={title:string;context:string};
type Runner=typeof runProcess;
type TargetSettings=(id:string)=>{suggestion:string;save:(branch:string|null)=>void};
function bind(r:Run,url:string,info:FixInput){
 return createHash('sha256').update(JSON.stringify([r.id,r.repo,r.branch,r.dir,r.source,r.plan,r.note,url,info.title,info.context])).digest('hex');
}
export function fixRoutes(app:FastifyInstance,store:TaskStore,read:(id:string)=>FixInput,execute:Runner=runProcess,logs:LogSink=noFileLogs,targets?:TargetSettings){
 const base='/api/issues/runs',queue=new RepairQueue(2),controller=new AbortController();
 const running=new Set<Promise<void>>(),config=new MrConfiguration(store);
 const all=()=>store.records<Run>(domain);
 const save=(r:Run)=>store.putRecord(domain,r.seq,r,r.created);
 const execution=()=>store.getRecord<{config:{workspaceRoot?:string;username?:unknown}}>('auto-ut-report-config','main')?.config;
 const configuredUser=()=>employee.safeParse(execution()?.username).data??'';
 for(const r of all())if(active(r)){
  const analyzing=r.state==='分析中';
  r.state=r.step>=4?'待核对':'已中断';r.message='服务重启，任务未自动重放，请核对工作区及远端。';
  r.diagnostic=diagnosis(r,r.message,analyzing);save(r);
  if(r.review)store.deleteRecord(draftDomain,r.seq);
  fixLogger(logs,r)('interrupted',{reason:r.message});
 }
 app.addHook('onClose',async()=>{controller.abort();await Promise.allSettled(running);});
 app.get(base,async()=>{
  const repositories=store.records<{url:string}>('auto-ut-repository').map(t=>t.url.split('/').pop()?.replace(/\.git$/,''));
  const username=configuredUser();
  return {runs:all(),username,repositories:[...new Set([...repositories,...config.get().repositories.map(t=>t.repository),...store.records<{repository:string}>('auto-ut-governance').map(t=>t.repository)])].filter(v=>repo.safeParse(v).success)};
 });
 function workspace(){
  return resolve(process.env.OPS_ISSUE_WORKSPACE||execution()?.workspaceRoot||'data/platform','issues');
 }
 function repairBranch(item:Pick<z.infer<typeof target>,'id'|'branch'>,username=configuredUser()){
  if(!username)throw fail('请在自动化设置的默认执行参数中填写完整工号（字母前缀和数字）');
  const source=utRepairBranch(item.branch,username,item.id);
  if(source.split('/').some(part=>part.length>255))throw fail('修复分支名称过长，请核对目标分支与工号');
  return source;
 }
 function checkSource(r:Run){
  if(r.source!==repairBranch(r))throw fail('工号或修复分支规则已变化，请删除旧方案后重新分析');
 }
 function repository(name:string){
  const url=repositoryUrl(store,name),remote=new URL(url);
  if(!['ssh:','https:','http:'].includes(remote.protocol)||!remote.hostname.endsWith('.codehub.huawei.com')||remote.password||remote.search||remote.hash||(remote.protocol!=='ssh:'&&remote.username))throw fail('请检查 CodeHub 仓库地址，禁止内嵌凭据');
  return url;
 }
 function enqueue(r:Run,url:string,info:FixInput,action:Action){
  const promise=work(r,url,info,action).finally(()=>running.delete(promise));
  running.add(promise);
 }
 function launch(items:z.infer<typeof target>[],note:string,review=false,previous?:Run,replaceTarget?:()=>void){
  const busy=new Set(all().filter(r=>locked(r)&&!(replaceTarget&&r.seq===previous?.seq)).map(r=>r.id));
  const root=workspace();
  const jobs=items.map(item=>{
   if(busy.has(item.id))throw fail(item.id+' 已有任务在处理或等待核对');
   busy.add(item.id);
   const info=read(item.id),seq=randomUUID().replaceAll('-','').slice(0,12);
   const url=repository(item.repo);
   const r:Run={...item,...(review?{review:true}:{}),title:info.title,seq,state:'排队中',step:0,note,source:repairBranch(item),
    dir:resolve(root,item.id,'run-'+seq,item.repo),created:new Date().toISOString(),files:[],sha:'',summary:'',tests:'',message:'',url:'',iid:'',attempt:(previous?.attempt??0)+1};
   return {r,url,info};
  });
  store.db.exec('BEGIN IMMEDIATE');
  try{
   // Invalidate the old approval and persist the ticket override together with the fresh analysis.
   if(previous&&replaceTarget){
    replaceTarget();
    previous.superseded=true;
    if(pending(previous)){
     previous.state='已中断';
     previous.message='目标分支已更换，旧方案已失效，未执行修复';
    }
    save(previous);
    store.deleteRecord(draftDomain,previous.seq);
   }
   for(const {r} of jobs)save(r);
   store.db.exec('COMMIT');
  }
  catch(error){store.db.exec('ROLLBACK');throw error;}
  for(const {r,url,info} of jobs)enqueue(r,url,info,{type:'start',previous});
  return {ids:jobs.map(j=>j.r.seq)};
 }
 app.post(base,async req=>{
  const input=start.parse(req.body);
  return launch(input.items,input.note,input.review);
 });
 if(targets){
  app.put('/api/issues/:id/target',async(req,reply)=>{
   const params=target.pick({id:true}).safeParse(req.params),body=branchChoice.safeParse(req.body);
   if(!params.success||!body.success)return reply.code(400).send({message:'请核对问题单号和目标分支格式'});
   const {id}=params.data;
   if(all().some(r=>r.id===id&&(!r.superseded||locked(r))))throw fail('问题单有关联任务，请核对任务状态，已有方案需换分支后重新分析');
   const username=configuredUser();
   if(body.data.branch&&username)repairBranch({id,branch:body.data.branch},username);
   targets(id).save(body.data.branch);
   return {id,targetBranch:body.data.branch};
  });
  app.post(base+'/:seq/retarget',async(req,reply)=>{
   const params=z.object({seq:runId}).safeParse(req.params),body=retarget.safeParse(req.body);
   if(!params.success||!body.success)return reply.code(400).send({message:'请核对任务编号、目标分支和方案版本'});
   const r=store.getRecord<Run>(domain,params.data.seq);
   if(!r)return reply.code(404).send({message:'解决任务记录不存在，请刷新后重试'});
   if(r.superseded||all().find(t=>t.id===r.id&&!t.superseded)?.seq!==r.seq||
      !(pending(r)||['失败','UT 失败','已中断'].includes(r.state))||
      (pending(r)&&(!r.review||!r.plan||body.data.version!==r.plan.version))||
      (body.data.version!==undefined&&body.data.version!==r.plan?.version))throw fail('任务状态或方案版本已改变，请刷新后重试');
   const settings=targets(r.id);
   const next=target.safeParse({id:r.id,repo:r.repo,branch:body.data.branch??settings.suggestion});
   if(!next.success)throw fail('无法推断有效的目标分支，请手动填写');
   if(next.data.branch===r.branch)throw fail('目标分支未变化，无需重新分析');
   return launch([next.data],r.note,true,r,()=>settings.save(body.data.branch));
  });
 }
 for(const action of ['approve','revise','hold'] as const){
  const schema=action==='revise'?revision:decision.transform(data=>({...data,type:action}));
  app.post(base+'/:seq/'+action,async(req,reply)=>{
   const params=z.object({seq:runId}).safeParse(req.params);
   const body=schema.safeParse(req.body);
   if(!params.success||!body.success)return reply.code(400).send({message:'请核对任务编号、方案版本与调整要求'});
   const {seq}=params.data,r=store.getRecord<Run>(domain,seq);
   if(!r)throw Object.assign(Error('解决任务记录不存在，请刷新后重试'),{statusCode:404});
   if(!r.review||!pending(r)||r.plan?.version!==body.data.version)throw fail('任务状态或方案版本已改变，请刷新后重试');
   if(body.data.type==='hold'){
    r.state='已暂缓';r.message='已保留只读方案，未执行修复';save(r);
   }else{
    checkSource(r);
    const info=read(r.id),url=repository(r.repo);
    // Claim this version synchronously before waiting for a worker.
    r.state='排队中';r.message=action==='approve'?'已确认，等待执行':'等待重新分析';save(r);
    enqueue(r,url,info,body.data.type==='revise'?body.data:{type:'approve'});
   }
   return {ids:[seq]};
  });
 }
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
   for(const seq of selected){store.deleteRecord(domain,seq);store.deleteRecord(draftDomain,seq);}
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
  const input=retry.parse(req.body??{});
  return launch([{id:r.id,repo:r.repo,branch:r.branch}],r.note,r.review||input.review,r);
 });
 async function work(r:Run,url:string,info:FixInput,action:Action){
  const previous=action.type==='start'?action.previous:undefined;
  const signal=controller.signal;
  const log=fixLogger(logs,r),queued=Date.now();
  const reports:TestReport[]=[];
  let failedCommand:CommandFailure|undefined;
  log('queued',{repo:r.repo,branch:r.branch,previousSeq:previous?.seq});
  let release:(()=>void)|undefined,reason:string|undefined;
  try{
   release=await queue.acquire(signal);
   r.state=r.review&&action.type!=='approve'?'分析中':'执行中';save(r);
   log('started',{waitMs:Date.now()-queued});
   const run:Execute=async(args,label,cwd=r.dir,input)=>{
    r.message=label;save(r);
    const pi=args[0]==='pi',stdoutOnly=pi||args[0]==='git'&&args[1]==='ls-remote';
    let stdout='',observed=false;
    const collect=(line:string,stderr:boolean)=>{
     observed=true;
     if(!stderr&&stdout.length<600000)stdout+=line+'\n';
    };
    const started=Date.now(),timeoutMs=args[0]==='git'?600000:1800000;
    const tool=['git','mvn','npm','pi'].includes(args[0]!)?args[0]!:'codehub-cli';
    const operation=label.split(' · ')[0]!;
    log('command_start',{tool,label,timeoutMs});
    let result:ProcessResult;
    try{
     result=await execute(args,cwd,timeoutMs,undefined,stdoutOnly?collect:undefined,input,signal,600000,true);
    }catch(error){
     failedCommand={tool,operation};
     log('command_error',{tool,label,durationMs:Date.now()-started,reason:failureReason(error,signal.aborted)});
     throw error;
    }
    const reply=(stdoutOnly&&observed?stdout:result.output).trim();
    const outcome=commandResult(result,pi&&!reply);
    log('command_end',{tool,label,durationMs:Date.now()-started,...outcome});
    if(outcome.exitCode!==0||outcome.timedOut||outcome.truncated||pi&&!reply){
     failedCommand={tool,operation,exitCode:outcome.exitCode,timedOut:outcome.timedOut,...(outcome.hint?{hint:outcome.hint}:{})};
    }else if(operation!=='核对已有MR')failedCommand=undefined;
    if(pi&&result.outputTruncated)throw new FixError('Pi 输出超过 60 万字符，请缩小修复范围');
    if(pi&&result.terminationReason==='timeout')throw new FixError('Pi 分析超过 30 分钟，请缩小修复范围');
    if(result.exitCode!==0||result.outputTruncated&&['pi','git','codehub-cli'].includes(args[0]!))throw new FixError(label+' 失败，退出码 '+result.exitCode);
    return reply;
   };
   const git=(...args:string[])=>run(['git',...args],'Git '+args[0]);
   const checkRemoteBranch=async()=>{
    checkSource(r);
    if(await git('ls-remote','--heads','origin','refs/heads/'+r.source))throw new FixError('远端已存在同名修复分支，请核对已有分支和 MR，不会覆盖或重复上传');
   };
   const parent=dirname(r.dir);
   if(action.type==='start'){
    await mkdir(dirname(parent),{recursive:true});
    if(await realpath(dirname(parent))!==resolve(await realpath(dirname(dirname(parent))),r.id))throw new FixError('问题单目录不可为链接');
    await mkdir(parent);
    await run(['git','clone','--single-branch','--branch',r.branch,'--',url,r.repo],'拉取分支',parent);
   }else{
    const root=workspace();
    if(r.dir!==resolve(root,r.id,'run-'+r.seq,r.repo)||await realpath(resolve(r.dir,'.git'))!==resolve(await realpath(root),r.id,'run-'+r.seq,r.repo,'.git'))throw new FixError('工作目录已变化，请重新发起分析');
   }
   if(await git('branch','--show-current')!==r.branch)throw new FixError('未检出目标分支');
   const head=await git('rev-parse','HEAD');
   if(action.type==='start'){
    r.step=1;save(r);log('stage',{baseSha:checkedSha(head)});
   }
   const context=()=>JSON.stringify({单据:info.context,要求:r.note,上次失败:previous?.message,上次方案:r.plan??previous?.summary});
   let draft:Draft|undefined;
   if(r.review){
    if(!checkedSha(head)||await git('remote','get-url','--all','origin')!==url||await git('remote','get-url','--push','--all','origin')!==url)throw new FixError('仓库地址或提交无效，请重新发起分析');
    if(action.type!=='start'){
     draft=store.getRecord<Draft>(draftDomain,r.seq);
     if(!draft||draft.binding!==bind(r,url,info)||r.plan?.baseSha!==head)throw new FixError('方案、单据、仓库或基线已变化，请重新发起分析');
     const remoteHead=await git('ls-remote','--exit-code','--refs','origin','refs/heads/'+r.branch);
     if(!remoteHead.split(/\r?\n/).includes(head+'\trefs/heads/'+r.branch))throw new FixError('远端目标分支已变化，请重新发起分析');
    }
    if(await git('status','--porcelain','--untracked-files=all','--ignored'))throw new FixError('工作区有其他改动，请重新发起分析');
    if(action.type!=='approve'){
     if(action.type==='revise')r.note=action.note;
     const analysis=await reviewCode(r.dir,run,context());
     if(await git('rev-parse','HEAD')!==head||await git('status','--porcelain','--untracked-files=all','--ignored'))throw new FixError('分析期间工作区已变化，请重新发起分析');
     if(r.plan)r.previousPlan=r.plan;
     r.plan={...analysis.summary,baseSha:head,version:(r.plan?.version??0)+1};
     store.putRecord(draftDomain,r.seq,{...analysis.draft,binding:bind(r,url,info)});
     r.state='待确认';r.message='只读分析完成，等待确认方案';return;
    }
    if(!draft||draft.binding!==bind(r,repository(r.repo),read(r.id)))throw new FixError('单据或仓库已变化，请重新发起分析');
   }
   await checkRemoteBranch();
   await git('switch','-c',r.source);
   const changes=draft?await applyReview(r.dir,draft):await editCode(r.dir,run,context());
   r.files=changes.paths;r.summary=clean(changes.cause+'。'+changes.solution);r.step=2;save(r);
   log('stage',{language:changes.js?'JS':'Java',changedFiles:r.files.length,testFiles:changes.tests.length});
   await git('add','--',...r.files);
   const staged=(await git('diff','--cached','--name-only','--no-renames')).split('\n');
   if(staged.length!==r.files.length||staged.some(f=>!r.files.includes(f)))throw new FixError('暂存范围不匹配');
   const tree=await git('write-tree');
   r.tests=await verify(r.dir,run,changes,fields=>{reports.push(fields);log('test_report',fields);});
   r.step=3;save(r);log('stage',{tests:r.tests});
   if(await git('branch','--show-current')!==r.source||await git('rev-parse','HEAD')!==head||await git('write-tree')!==tree||await git('diff','--name-only')||await git('remote','get-url','origin')!==url)throw new FixError('验证期间工作区或分支发生变化');
   const description=clean(changes.solution).slice(0,150).trim();
   if(!description)throw new FixError('缺少有效的修改内容，无法提交');
   const title='['+r.id+'][fix]'+description;
   await checkRemoteBranch();
   await git('commit','-m',title);
   if(await git('rev-parse','HEAD^{tree}')!==tree||await git('rev-parse','HEAD^')!==head)throw new FixError('提交与验证快照不一致');
   if(await git('show','-s','--format=%s','HEAD')!==title)throw new FixError('提交信息与修复内容不一致，已停止上传');
   r.sha=await git('rev-parse','HEAD');r.step=4;save(r);log('stage',{sha:checkedSha(r.sha)});
   await publish(r,run,title,config,save,log);
   r.state='已创建 MR';r.step=5;r.message='已关联 DTS，等待评审';
  }catch(error){
   reason=failureReason(error,signal.aborted);
   const analyzing=r.state==='分析中';
   r.state=signal.aborted&&r.step<4?'已中断':r.step===4?'待核对':r.step===2?'UT 失败':'失败';
   r.diagnostic=diagnosis(r,reason,analyzing,failedCommand,reports);
   r.message=r.diagnostic.hint?reason+' · '+r.diagnostic.hint:reason;
  }finally{
   log('finished',{durationMs:Date.now()-queued,reason,sha:checkedSha(r.sha),iid:/^\d+$/.test(r.iid)?r.iid:undefined});
   try{
    save(r);
    if(r.review&&!pending(r))store.deleteRecord(draftDomain,r.seq);
   }finally{release?.();}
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
