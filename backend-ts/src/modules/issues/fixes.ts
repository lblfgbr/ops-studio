import type {Job,RunOwner} from '../osmu/jobs.js';
import {confirmedMerge} from './fix-completion.js';
import {issueSkills} from './issue-skills.js';
import {resolveSkills,skillIds,withSkillFiles,type SkillRef} from '../skills/skills.js';
import {codeDirectory,createRunDirectory,issueWorkspace,prepareRunRemoval,stageRunRemoval,restoreRunRemoval,removeRunDirectory} from './fix-workspace.js';
import {discussionHistory,discussionInbox,publicPlan,publicAnalysis} from './fix-discussion.js';
import {agentInput,evidenceText,type AgentPreview} from './agent-input.js';
import {agentMessage} from '../../infrastructure/agent-display.js';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,realpath,rename} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {noFileLogs,type LogSink} from '../../infrastructure/file-logs.js';
import {AnalysisError,commandResult,diagnosis,failureReason,FixError,fixLogger,MrRoleFailure,mrSetupLabel,PlanLengthError,type CommandFailure,type TestReport} from './fix-log.js';
import {runProcess,type ProcessResult} from '../../infrastructure/process.js';
import {durableSse} from '../../infrastructure/sse.js';
import {jsExecutionCommand} from '../autout/js-shell.js';
import {utRepairBranch} from '../autout/languages.js';
import {MrConfiguration} from '../autout/mr-settings.js';
import {attached,checkWorkspace,publish,mrDomain,maxChecks,PauseRecovery,type MrRecovery,type MrSnapshot,type Resume} from './fix-mr.js';
import {createRepairMr,pushRepairBranch} from './fix-mr-create.js';
import {RepairQueue} from '../autout/repair-queue.js';
import type {Dependency} from './rules.js';
import {branchName,repo,inspectSources,resolveSources,type Source,type Baseline} from './fix-repositories.js';
import {remoteBases,reviewReads,type ReviewScope} from './fix-remote.js';
import {cleanupLogInputs,expandLogs} from './log-workspace.js';
import {withKnowledgeChannel} from './knowledge-channel.js';
import {analysisRoutes,runMaterials,type LogCollection,type Materials} from './analysis.js';
import type {EnvironmentLink} from './issue-environment.js';
import {CorrectionBlocked,describeCorrection} from './fix-correction.js';
import {applyReview,checkedEditPath,continueReview,discussCode,liveReview,reviewCode,reviewRepositories,verify,type Execute} from './fix-code.js';
import {inspectPlanOutput} from './fix-plan-output.js';
import {canPublish,checkPublication,commitSubject,commitVerified,metadata,publicationDomain,websiteOutputs,type Checkpoint,type Publication} from './fix-publication.js';
import {compileDefaults,compileService,saveServiceCommand,serviceCommandSnapshot,validateServiceCommand} from './fix-compile.js';
import {designSnapshots} from './fix-design.js';
import {fixEvents} from './fix-events.js';
import {piStream} from './fix-pi.js';
import {forgetExperiencePlan,rememberExperiencePlan} from './experience-model.js';
import {preserveTrackedExperience} from './experience.js';
import {preserveReviewedExperience} from './retrospective.js';
import {screenshotItem,ScreenshotStore} from './screenshot-store.js';
import {isLocalIssue,issueId} from './issue-id.js';
import {priorRecognition,rememberRecognition,type Recognition,type RecognizedTicket} from './issue-recognition.js';

const target=z.object({
 id:issueId,repo,branch:branchName
}).strict();
const note=z.string().trim().max(4000);
const employee=z.string().trim().max(120).regex(/^[A-Za-z]+\d+$/);
const moduleTarget=target.omit({repo:true}).extend({repositories:z.array(repo).min(1)});
const extras={materials:runMaterials.optional(),skillIds:skillIds.optional()};
const selection=z.union([target.extend(extras),moduleTarget.extend(extras)]);
const start=z.object({items:z.array(selection).min(1).max(100),note:note.default(''),review:z.boolean().optional()}).strict();
const retry=z.object({review:z.boolean().optional()});
const mrControl=z.object({action:z.enum(['retry','apply-settings'])}).strict();
const round=z.object({turn:z.int().nonnegative(),version:z.int().nonnegative()}).strict();
const send=round.extend({message:note.transform(evidenceText).pipe(z.string().min(1).max(4000))});
const decision=z.object({version:z.number().int().positive()}).strict();
const compileInput=z.string().max(4096).refine(value=>{
 try{validateServiceCommand(value);return true;}catch{return false;}
}).optional();
const branchChoice=z.object({branch:branchName.nullable()}).strict();
const retarget=branchChoice.extend({version:decision.shape.version.optional()});
const reanalyze=decision.extend({item:selection,note});
const revision=decision.extend({note:note.min(1)}).transform(data=>({...data,type:'revise' as const}));
const runId=z.string().regex(/^[a-f0-9]{12}$/);
const eventCursor=z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative()).default(0);
const removal=z.object({seqs:z.array(runId).min(1)}).strict();
const removable=new Set(['已创建 MR','已合入','失败','UT 失败','已中断','待确认','已暂缓','等待补充']);
type Analysis=Awaited<ReturnType<typeof reviewCode>>;
type Draft=Analysis['draft']&{binding:string;scope?:ReviewScope};
type Plan=Analysis['summary']&{version:number;baseSha:string;hasDesign?:true;repo?:string};
type Build=ReturnType<typeof serviceCommandSnapshot>;
type Action={type:'start';previous:Run|undefined}|{type:'revise';note:string;held:boolean}|{type:'discuss';message:string}|{type:'approve';build:Build}|{type:'publish';publication:Publication;build:Build}|
 {type:'mr';origin:string|undefined;operation:Resume};
function owner(r:Pick<Run,'id'|'seq'>):RunOwner{
 return {id:r.id,seq:r.seq,workspaceVersion:2};
}
type ArchiveScope={services:string[];occurredAt?:string|undefined;environmentId?:number|undefined};
function logProgress(job:Job,choosing=false,archives?:ArchiveScope){
 return {jobId:job.id,environment:job.environment,...(archives?.services.length?{archives}:{}),...(job.product?{product:job.product}:{}),
  ...(choosing&&!job.product&&job.products&&job.products.length>1?{products:job.products}:{}),
  ...job.status==='queued'?{queued:true}:{},items:job.items.map(({service,state})=>({service,state}))};
}
export type Run=z.infer<typeof target>&{
 skills?:SkillRef[];
 workspaceVersion?:2;osmu?:ReturnType<typeof logProgress>;discussionTurn?:number;compilation?:string;
 suggestedBranch?:string;activeVersion?:string;recognitionStamp?:string;recognition?:Recognition;
 repositories?:string[];
 seq:string;state:string;step:number;title:string;note:string;source:string;dir:string;created:string;
 files:string[];sha:string;summary:string;tests:string;message:string;url:string;iid:string;attempt:number;superseded?:boolean;
 mrRetry?:true;mrRecovery?:MrRecovery;review?:boolean;plan?:Plan;previousPlan?:Plan;diagnostic?:ReturnType<typeof diagnosis>;
};
const active=(r:Run)=>r.state==='执行中'||r.state==='排队中'||r.state==='分析中';
const pending=(r:Run)=>r.state==='待确认'||r.state==='已暂缓';
const setupFailed=(r:Run)=>r.state==='失败'&&r.diagnostic?.code==='MR_SETUP_FAILED'&&attached(r);
const locked=(r:Run)=>active(r)||pending(r)||r.state==='等待补充'||r.state==='待核对'||!r.superseded&&setupFailed(r);
function scheduleRecovery(r:Run,readOnly=false){
 if(!setupFailed(r)||r.superseded)return;
 const recovery:MrRecovery=r.mrRecovery??{attempts:0,paused:false};
 if(readOnly||r.diagnostic?.timedOut||r.diagnostic?.hint==='认证失败或权限不足')recovery.readOnly=true;
 if(recovery.attempts>=maxChecks)recovery.paused=true;
 r.mrRecovery=recovery;
}
const fail=(message:string)=>Object.assign(Error(message),{statusCode:409});
const clean=(s:string)=>s.replace(/[\x00-\x1f\x7f]+/g,' ').trim();
const domain='issue-fix',draftDomain='issue-fix-draft',inputDomain='issue-fix-input';
export function hasActiveFix(store:TaskStore,id:string):boolean{
 return store.records<Run>(domain).some(r=>r.id===id&&active(r));
}
export function lockedFixIds(store:TaskStore){
 return new Set(store.records<Run>(domain).filter(locked).map(r=>r.id));
}
// Evidence is stored with the review input, never in the polled run list or command logs.
const analysisInput=z.object({
 title:z.string(),detail:z.string().default(''),note,
 images:z.object({status:z.string(),notes:z.array(z.string()),items:z.array(screenshotItem).optional()}).optional()
});
export type FixInput=Omit<z.input<typeof analysisInput>,'note'>&{context:string;hasScreenshots?:boolean|undefined;occurredAt?:string|undefined;environmentLink?:EnvironmentLink|undefined;moduleName?:string;versionCode?:string;legacyContext?:string;suggestedBranch?:string;activeVersion?:string;recognitionStamp?:string;recognition?:Recognition|undefined;dependencies?:Dependency[]};
type WorkInput=FixInput&{agent?:AgentPreview;materials?:Materials;collection?:LogCollection|undefined;
 acquisition?:ReturnType<ReturnType<typeof analysisRoutes>['acquisition']>;
 selection?:ReturnType<ReturnType<typeof analysisRoutes>['prepare']>};
type Round={
 run:Run;controller:AbortController;restore:string;intent?:'stopped';done?:Promise<void>;reply?:string;
 inbox?:ReturnType<typeof discussionInbox>;
};
type Runner=typeof runProcess;
function fingerprint(plan:NonNullable<WorkInput['selection']>){
 return createHash('sha256').update(JSON.stringify([plan.osmuKey,plan.options,plan.log,plan.scopeId])).digest('hex');
}
type TargetSettings=(id:string)=>{suggestion:string;save:(branch:string|null)=>void};
function hasOsmuLog(info:WorkInput){
 const log=info.materials?.log;
 return log&&'source' in log&&log.source==='osmu';
}
function bind(r:Run,sources:Source[],info:WorkInput,bases:Baseline[],scope?:ReviewScope){
 // Only OSMU evidence depends on the incident time and linked environment.
 // Preserve existing bindings for unlinked tickets and other log sources.
 // Before the first plan exists there is no plan.baseSha to pin a single
 // repository. Once it exists, keep the established approval signature.
 const url=r.repositories||!r.plan&&bases.length?[sources,bases]:sources[0]!.url;
 return createHash('sha256').update(JSON.stringify([r.id,r.repo,r.branch,r.dir,r.source,r.plan,r.note,url,info.title,info.legacyContext??info.context,
  ...(info.materials?[info.materials]:[]),...(hasOsmuLog(info)?[info.occurredAt,...(info.environmentLink?.id?[info.environmentLink.id]:[])]:[]),
  ...(scope?[scope]:[]),...(r.skills?.length?[r.skills]:[])])).digest('hex');
}
export function fixRoutes(app:FastifyInstance,store:TaskStore,read:(id:string,prior?:Pick<Run,'branch'|'activeVersion'|'created'|'recognitionStamp'>&{hasMaterials:boolean},preview?:boolean)=>FixInput,execute:Runner=runProcess,logs:LogSink=noFileLogs,targets?:TargetSettings,screenshots=new ScreenshotStore(store),changed:()=>void=()=>{},waitForRefresh?:(signal:AbortSignal)=>Promise<void>){
 const base='/api/issues/runs',queue=new RepairQueue(2),controller=new AbortController();
 app.addHook('onReady',async()=>{
  if(await cleanupLogInputs(store))app.log.warn('存在未清理的日志解压目录，请核对任务目录和权限');
 });
 const materials=analysisRoutes(app,store,id=>read(id,undefined,true),controller.signal,{waitForRefresh});
 const running=new Set<Promise<void>>(),config=new MrConfiguration(store);
 function transaction(write:()=>void){
  store.db.exec('BEGIN IMMEDIATE');
  try{write();store.db.exec('COMMIT');}
  catch(error){store.db.exec('ROLLBACK');throw error;}
 }
 const events=fixEvents(store),history=discussionHistory(store,events.latest),designs=designSnapshots(store);
 const collecting=new Map<string,NonNullable<WorkInput['acquisition']>>();
 const live=new Map<string,Round>();
 function controls(r:Run){
  const current=live.get(r.seq),acquisition=collecting.get(r.seq);
  const enabled=!!r.review&&!r.superseded&&!controller.signal.aborted;
  const canStop=enabled&&!!current&&!current.intent&&active(r)&&(!acquisition||acquisition.choosing());
  const canSend=enabled&&!acquisition&&(canStop||!current&&(pending(r)||r.state==='等待补充'));
  return {turn:r.discussionTurn??0,canSend,canStop};
 }
 const all=()=>store.records<Run>(domain);
 const hasJob=store.db.prepare("SELECT 1 FROM domain_records WHERE domain='osmu-job' AND id=?");
 const save=(r:Run)=>{
  // A user can delete the original packages independently during analysis.
  if(r.osmu&&!hasJob.get(r.osmu.jobId))delete r.osmu;
  store.putRecord(domain,r.seq,r,r.created);
 };
 const saveInput=(r:Run,info:WorkInput)=>store.putRecord(inputDomain,r.seq,{
  ...analysisInput.parse({...info,note:r.note}),materials:info.materials,agent:info.agent,collection:info.collection
 },r.created);
 const execution=()=>store.getRecord<{config:{workspaceRoot?:string;username?:unknown}}>('auto-ut-report-config','main')?.config;
 const configuredUser=()=>employee.safeParse(execution()?.username).data??'';
 for(const r of all()){
  if(active(r)){
   if(r.workspaceVersion===2&&!r.osmu){
    const job=materials.osmu?.findRun?.(owner(r));
    if(job)r.osmu=logProgress(job);
   }
   const prior=r.discussionTurn?history.read(r.seq):undefined;
   const last=prior?.turns.at(-1);
   if(last?.status==='running'&&last.id===r.discussionTurn&&r.review&&r.plan&&r.step<2&&
      (r.state==='分析中'||r.state==='排队中'&&r.message!=='已确认，等待执行')){
    r.state=prior?.held?'已暂缓':'待确认';
    r.message='服务重启，本轮讨论已中断，保留原方案';
    events.append(r.seq,r.plan.version,{kind:'stage',title:'讨论已中断',body:r.message});
    transaction(()=>{history.finish(r,'interrupted');save(r);});
    continue;
   }
   const analyzing=r.state==='分析中',revising=r.state==='排队中'&&r.message==='等待重新分析';
   r.state=attached(r)?'失败':r.step>=4?'待核对':'已中断';
   r.message=attached(r)?'服务重启，MR 配置中断，仅核对远端状态':'服务重启，任务未自动重放，请核对工作区及远端。';
   if(!r.mrRecovery||!r.diagnostic)r.diagnostic=diagnosis(r,r.message,analyzing);
   scheduleRecovery(r,true);save(r);
   const version=analyzing||revising?(r.plan?.version??0)+1:r.plan?.version??1;
   events.append(r.seq,version,{kind:'error',title:'任务已中断',body:r.message});
   if(prior)history.finish(r,'interrupted');
   if(r.review)store.deleteRecord(draftDomain,r.seq);
   fixLogger(logs,r)('interrupted',{reason:r.message});
  }else{
   if(r.state==='待核对'&&attached(r)&&r.diagnostic?.code==='MR_RESULT_UNKNOWN'){
    // Older versions classified every publish-stage error as an unknown upload.
    const diagnostic=r.diagnostic,operation=mrSetupLabel(diagnostic.operation??'');
    const reason=operation&&diagnostic.tool==='codehub-cli'?
     operation+'失败'+(typeof diagnostic.exitCode==='number'?'，退出码 '+diagnostic.exitCode:''):
     diagnostic.reason==='MR 更新未确认生效，请核对权限或配置'?diagnostic.reason:'';
    if(!reason)continue;
    r.state='失败';r.message=reason;
    r.diagnostic={...diagnostic,code:'MR_SETUP_FAILED',stage:'完善 MR 信息',operation:operation??'核对 MR 配置',reason};
   }
   if(setupFailed(r)&&!r.superseded&&!r.mrRecovery){
    scheduleRecovery(r,/重启|中断|未确认生效/.test(r.diagnostic?.reason??''));save(r);
   }
  }
 }
 const heartbeat=setInterval(()=>{
  if(controller.signal.aborted)return;
  try{
   // records() is newest first. Claim synchronously, just like a manual retry.
   const seen=new Set<string>();
   for(const r of all()){
    if(r.superseded||seen.has(r.id))continue;
    seen.add(r.id);
    const recovery=r.mrRecovery;
    if(!setupFailed(r)||!recovery||recovery.paused||recovery.attempts>=maxChecks)continue;
    startMr(r,'heartbeat');
   }
  }catch{app.log.error('问题单 MR 自动核对调度失败');}
 },60_000);
 heartbeat.unref();
 app.addHook('onClose',async()=>{clearInterval(heartbeat);clearInterval(sweep);controller.abort();await Promise.allSettled(running);});
 async function defaults(r:Run,files:string[]){
  try{
   const root=workspace();
   if(!target.shape.id.safeParse(r.id).success||!runId.safeParse(r.seq).success||repo.safeParse(r.repo).data!==r.repo||
      r.dir!==resolve(codeDirectory(root,r),r.repo)||
      await realpath(r.dir)!==resolve(codeDirectory(await realpath(root),r),r.repo))return [];
   return await compileDefaults(r.dir,r.repo,store,files);
  }catch{
   // An unavailable checkout must not hide other tasks or suggest a guessed command.
   return [];
  }
 }
 app.get(base,async()=>{
  const repositories=store.records<{url:string}>('auto-ut-repository').map(t=>t.url.split('/').pop()?.replace(/\.git$/,''));
  const username=configuredUser();
  const runs=all();
  for(const run of runs){
   run.message=agentMessage(run.message);
   if(run.diagnostic){
    run.diagnostic.reason=agentMessage(run.diagnostic.reason);
    if(run.diagnostic.operation)run.diagnostic.operation=agentMessage(run.diagnostic.operation);
   }
  }
  const seen=new Set<string>();
  const visible=await Promise.all(runs.map(async r=>{
   const {discussionTurn,recognition:_,...run}=r;
   const current=!r.superseded&&!seen.has(r.id);
   if(current)seen.add(r.id);
   const build=current&&pending(r)&&r.repo?serviceCommandSnapshot(store,r.repo):undefined;
   const acquisition=collecting.get(r.seq);
   let progress=r.osmu;
   if(acquisition){
    try{
     const job=acquisition.progress();
     if(job)progress=logProgress(job,acquisition.choosing());
    }catch{/* The collection may have been removed independently. */}
   }
   // Unpack eligibility belongs to the scheduler, never to the browser.
   if(progress?.archives){progress={...progress};delete progress.archives;}
   const osmu=progress?{...progress,pending:!!acquisition}:acquisition?
    {items:acquisition.services.map(service=>({service,state:'queued'})),pending:true}:undefined;
   return {...run,osmu,...discussionTurn||r.review&&pending(r)?{discussion:controls(r)}:{},
    ...current&&canPublish(r,store)?{publishRetry:true}:{},
    ...build?{compileCommand:build.command,compileFromUt:build.fromUt,compileDefaults:await defaults(r,r.plan?.files??r.files)}:{}};
  }));
  return {runs:visible,username,repositories:[...new Set([...repositories,...config.get().repositories.map(t=>t.repository),...store.records<{repository:string}>('auto-ut-governance').map(t=>t.repository)])].filter(v=>repo.safeParse(v).success)};
 });
 app.get(base+'/:seq/plans/:version/design',async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  const params=z.object({seq:runId,version:z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.int())}).safeParse(req.params);
  if(!params.success)return reply.code(400).send({message:'请核对任务编号和方案版本'});
  const {seq,version}=params.data;
  const snapshot=designs.read(seq,version);
  if(!snapshot)return reply.code(404).send({message:'未找到该版本的详细设计'});
  // The plan and its diff were both built in file-map order, not edit order.
  // Restore only known paths in this response. Never replay edits or read a checkout.
  const masked='[路径已脱敏]';
  if(snapshot.seq===seq&&snapshot.version===version&&snapshot.files.some(file=>file.path===masked)){
   const run=store.getRecord<Run>(domain,seq);
   const plan=[run?.plan,run?.previousPlan].find(p=>p?.version===version);
   if(run?.seq===seq&&plan?.hasDesign&&plan.repo===snapshot.repo&&plan.baseSha===snapshot.baseSha&&
      plan.files.length===snapshot.files.length&&snapshot.files.every((file,i)=>file.path===masked||file.path===plan.files[i])){
    snapshot.files.forEach((file,i)=>{
     const path=plan.files[i];
     if(file.path!==masked||!file.redacted||file.hunks.length||!path||path.length>260)return;
     try{
      if(checkedEditPath(path,i)!==path)return;
      file.path=path;
      delete file.redacted;
     }catch{ /* Leave invalid legacy paths hidden. */ }
    });
   }
  }
  return snapshot;
 });
 app.get(base+'/:seq/input',async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  const params=z.object({seq:runId}).safeParse(req.params);
  if(!params.success)return reply.code(400).send({message:'请核对任务编号'});
  const {seq}=params.data;
  if(!store.getRecord<Run>(domain,seq))return reply.code(404).send({message:'解决任务记录不存在，请刷新后重试'});
  const record=store.getRecord<z.infer<typeof analysisInput>&{materials?:Materials;agent?:AgentPreview;collection?:LogCollection}>(inputDomain,seq);
  const {agent,...snapshot}=record??{};
  return {input:record?snapshot:null,...(req.headers['x-ops-agent-input']==='1'?{agent:agent??null}:{})};
 });
 app.get(base+'/:seq/events',async(req,reply)=>{
  const params=z.object({seq:runId}).safeParse(req.params);
  const query=z.object({after:eventCursor,tail:z.literal('1').optional()}).safeParse(req.query);
  const header=eventCursor.safeParse(req.headers['last-event-id']);
  if(!params.success||!query.success||!header.success)return reply.code(400).send({message:'请核对任务编号和事件序号'});
  const {seq}=params.data;
  const current=()=>store.getRecord<Run>(domain,seq);
  if(!current())return reply.code(404).send({message:'解决任务记录不存在，请刷新后重试'});
  durableSse(reply,n=>events.after(seq,n),()=>{
   const run=current();
   return !run||!active(run);
  },Math.max(header.data,query.data.after),query.data.tail==='1');
 });
 // A bounded read of the same public events for clients that cannot stream SSE.
 app.get(base+'/:seq/progress',async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  const params=z.object({seq:runId}).safeParse(req.params);
  const query=z.object({after:eventCursor}).safeParse(req.query);
  if(!params.success||!query.success)return reply.code(400).send({message:'请核对任务编号和事件序号'});
  const {seq}=params.data,run=store.getRecord<Run>(domain,seq);
  if(!run)return reply.code(404).send({message:'解决任务记录不存在，请刷新后重试'});
  const page=events.page(seq,query.data.after);
  return {...page,ended:!page.more&&!active(run)};
 });
 function workspace(){
  return issueWorkspace(store);
 }
 function repairBranch(item:Pick<z.infer<typeof target>,'id'|'branch'>,username=configuredUser()){
  if(!username)throw fail('请在配置中心的公共参数中填写完整工号（字母前缀和数字）');
  const source=utRepairBranch(item.branch,username,item.id);
  if(source.split('/').some(part=>part.length>255))throw fail('修复分支名称过长，请核对目标分支与工号');
  return source;
 }
 function checkSource(r:Run){
  if(r.source!==repairBranch(r))throw fail('工号或修复分支规则已变化，请删除旧方案后重新分析');
 }
 function reviewInput(r:Run){
  const snapshot=store.getRecord<{materials?:Materials;images?:FixInput['images'];collection?:LogCollection}>(inputDomain,r.seq);
  const info:WorkInput=read(r.id,{...r,hasMaterials:!!snapshot?.materials});
  // A new review paused before collection is not a legacy plan. Keep the
  // same ticket context that was signed on launch, without the old full KB.
  if(!r.plan&&r.discussionTurn)delete info.legacyContext;
  if(snapshot?.materials)info.materials=snapshot.materials;
  info.collection=snapshot?.collection;
  // A revision keeps its original preview IDs, even if the ticket was fetched again.
  if(snapshot)info.images=snapshot.images;
  if(r.recognitionStamp&&info.recognitionStamp&&r.recognitionStamp!==info.recognitionStamp)
   throw fail('识别配置已变更，请核对问题单后重新分析');
  return info;
 }
 function enqueue(r:Run,sources:Source[],info:WorkInput|undefined,action:Action){
  let slot:Round|undefined;
  if(r.review&&(action.type==='start'||action.type==='revise'||action.type==='discuss')){
   const held=r.state==='已暂缓'||action.type==='revise'&&action.held;
   slot={run:r,controller:new AbortController(),restore:r.plan?(held?'已暂缓':'待确认'):'等待补充'};
   transaction(()=>{
    history.start(r,action.type==='discuss'?action.message:action.type==='revise'?action.note:'',held);
    r.state='排队中';
    if(action.type==='discuss')r.message='等待 Agent 回复';
    save(r);
   });
   live.set(r.seq,slot);
  }
  const promise=work(r,sources,info,action,slot).finally(()=>{
   running.delete(promise);
   if(slot)live.delete(r.seq);
  });
  if(slot)slot.done=promise;
  running.add(promise);
 }
 function discuss(r:Run,message:string){
  checkSource(r);
  let info:WorkInput;
  try{info=reviewInput(r);}
  catch(error){
   // A paused initial checkout has no review screen for replacing stale
   // inputs. Keep its history and release it for a fresh, manual analysis.
   if(!r.plan&&error instanceof Error&&'statusCode' in error&&error.statusCode===409){
    r.state='已中断';r.message='原分析条件已变化，请核对问题单及分析范围后重新分析';
    r.diagnostic=diagnosis(r,r.message,true);save(r);
    events.append(r.seq,1,{kind:'error',title:r.state,body:r.message});
   }
   throw error;
  }
  // A temporary settings change is reversible. Refuse to expand the
  // selected scope and leave the stopped round available for continuation.
  const sources=resolveSources(store,info.dependencies,r),repositories=sources.map(s=>s.name);
  if(info.materials)materials.checkRevision(info.materials,repositories);
  else if(!r.plan){
   const scope=history.read(r.seq).scope;
   if(scope){
    info.selection=materials.prepare(info,{id:r.id,branch:r.branch,repositories,repositoryScope:r.repositories?'all':'single',
     materials:{services:scope.services,logId:scope.logId}});
    if(fingerprint(info.selection)!==scope.fingerprint)throw fail('资料范围已变化，请重新发起分析');
   }
  }
  enqueue(r,sources,info,{type:'discuss',message});
 }
 app.get(base+'/:seq/discussion',async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  const params=z.object({seq:runId}).safeParse(req.params);
  if(!params.success)return reply.code(400).send({message:'请核对任务编号'});
  const r=store.getRecord<Run>(domain,params.data.seq);
  if(!r)return reply.code(404).send({message:'解决任务记录不存在，请刷新后重试'});
  return {...controls(r),turns:history.read(r.seq).turns};
 });
 for(const action of ['discussion','stop'] as const){
  app.post(base+'/:seq/'+action,async(req,reply)=>{
   const params=z.object({seq:runId}).safeParse(req.params);
   const body=action==='discussion'?send.safeParse(req.body):round.safeParse(req.body);
   if(!params.success||!body.success)return reply.code(400).send({message:'请核对任务编号、轮次、方案版本和消息内容'});
   const {seq}=params.data,r=store.getRecord<Run>(domain,seq);
   if(!r)return reply.code(404).send({message:'解决任务记录不存在，请刷新后重试'});
   const {turn,canStop,canSend}=controls(r);
   if(body.data.turn!==turn||body.data.version!==(r.plan?.version??0)||!(action==='stop'?canStop:canSend))
    throw fail('任务状态、讨论轮次或方案版本已改变，请刷新后重试');
   const slot=live.get(seq);
   const message='message' in body.data&&typeof body.data.message==='string'?body.data.message:undefined;
   if(slot&&message){
    // Commit the boundary before steering. The scheduler keeps the same
    // queue position, checkout, evidence, controller and live SSE sequence.
    const current=slot.run,next={...current};
    transaction(()=>{
     history.finish(next,'continued');
     history.start(next,message,slot.restore==='已暂缓');
     save(next);
     events.append(seq,next.plan?.version??1,{kind:'stage',title:'收到补充',body:'将结合新消息接着分析。'});
    });
    Object.assign(current,next);
    slot.inbox?.append(message);
   }else if(slot){
    slot.intent='stopped';
    slot.controller.abort();
    await slot.done;
   }else if(message)discuss(r,message);
   return {ids:[seq]};
  });
 }
 function launch(items:z.infer<typeof selection>[],note:string,requestReview=false,previous?:Run,onReplace?:()=>void){
  const busy=new Set(all().filter(r=>locked(r)&&!(onReplace&&r.seq===previous?.seq)).map(r=>r.id));
  const root=workspace();
  const jobs=items.map(item=>{
   if(busy.has(item.id))throw fail(item.id+' 已有任务在处理或等待核对');
   if(store.getRecord<{handled?:boolean}>('issue-data',item.id)?.handled)throw fail(item.id+' 已归档，请刷新问题单列表');
   busy.add(item.id);
   const info:WorkInput=read(item.id),seq=randomUUID().replaceAll('-','').slice(0,12);
   const review=requestReview||isLocalIssue(item.id);
   if('repositories' in item&&!review)throw fail('按模块分析必须先审阅方案');
   const sources=resolveSources(store,info.dependencies,item);
   const selected=sources.length===1?sources[0]!.name:'';
   const {materials:choice,skillIds:requestedSkills,...scope}=item;
   const skills=resolveSkills(store,'issue',info.moduleName??'',requestedSkills);
   if(info.moduleName!==undefined){
    const request={id:item.id,branch:item.branch,repositories:sources.map(s=>s.name),
     repositoryScope:'repositories' in item?'all' as const:'single' as const,materials:choice};
    info.selection=materials.prepare(info,request);
    info.collection=materials.collection(info.selection,choice);
    info.acquisition=materials.acquisition(request,info.selection,owner({id:item.id,seq}),info.collection);
   }else if(choice?.osmu)throw fail('请先核对模块关联仓库');
   const r:Run={...scope,repo:selected,skills,
    ...(info.suggestedBranch?{suggestedBranch:info.suggestedBranch}:{}),
    ...(info.activeVersion===undefined?{}:{activeVersion:info.activeVersion}),
    ...(info.recognitionStamp===undefined?{}:{recognitionStamp:info.recognitionStamp}),
    ...(info.recognition?{recognition:info.recognition}:{}),
    ...('repositories' in item?{repositories:sources.map(s=>s.name)}:{}),...(review?{review:true}:{}),title:info.title,seq,state:'排队中',step:0,note,source:repairBranch(item),
    workspaceVersion:2,dir:resolve(codeDirectory(root,{id:item.id,seq,workspaceVersion:2}),selected),created:new Date().toISOString(),files:[],sha:'',summary:'',tests:'',message:info.acquisition?'等待采集服务日志':'',url:'',iid:'',attempt:(previous?.attempt??0)+1};
   return {r,sources,info,choice};
  });
  store.db.exec('BEGIN IMMEDIATE');
  try{
   // Invalidate the old approval and persist the ticket override together with the fresh analysis.
   if(previous&&onReplace){
    onReplace();
    previous.superseded=true;
    if(pending(previous)){
     previous.state='已中断';
     previous.message=previous.branch===jobs[0]?.r.branch?'已重新发起分析，旧方案已失效，未执行修复':'目标分支已更换，旧方案已失效，未执行修复';
    }
    save(previous);
    store.deleteRecord(draftDomain,previous.seq);history.discard(previous.seq);
   }
   for(const {r,info,sources,choice} of jobs){
    if(r.review){
     const scope=info.selection?{services:info.selection.services,...(choice?.logId?{logId:choice.logId}:{}),fingerprint:fingerprint(info.selection)}:undefined;
     history.write(r.seq,{turns:[],binding:bind(r,sources,info,[]),...(scope?{scope}:{})});
    }
    save(r);saveInput(r,info);
    screenshots.capture(r.id,r.seq,info.images?.items?.flatMap(item=>item.previewId?[item.previewId]:[])??[]);
   }
   store.db.exec('COMMIT');
  }
  catch(error){store.db.exec('ROLLBACK');throw error;}
  for(const {r,sources,info} of jobs)enqueue(r,sources,info,{type:'start',previous});
  return {ids:jobs.map(j=>j.r.seq)};
 }
 app.post(base,async req=>{
  const input=start.parse(req.body);
  return launch(input.items,input.note,input.review);
 });
 app.post(base+'/:seq/reanalyze',async(req,reply)=>{
  const params=z.object({seq:runId}).safeParse(req.params),body=reanalyze.safeParse(req.body);
  if(!params.success||!body.success)return reply.code(400).send({message:'请核对任务编号、方案版本、分析范围和要求'});
  const r=store.getRecord<Run>(domain,params.data.seq);
  if(!r)return reply.code(404).send({message:'解决任务记录不存在，请刷新后重试'});
  const {version,item,note}=body.data;
  if(r.id!==item.id||r.superseded||!pending(r)||!r.review||r.plan?.version!==version||
     all().find(t=>t.id===r.id&&!t.superseded)?.seq!==r.seq)throw fail('任务状态或方案版本已改变，请刷新后重试');
  if(item.branch!==r.branch&&!targets)throw fail('无法更换目标分支，请核对配置');
  const settings=item.branch===r.branch?undefined:targets?.(r.id);
  return launch([item],note,true,r,()=>settings?.save(item.branch));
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
   if(r.superseded||setupFailed(r)||all().find(t=>t.id===r.id&&!t.superseded)?.seq!==r.seq||
      !(pending(r)||['失败','UT 失败','已中断'].includes(r.state))||
      (pending(r)&&(!r.review||!r.plan||body.data.version!==r.plan.version))||
      (body.data.version!==undefined&&body.data.version!==r.plan?.version))throw fail('任务状态或方案版本已改变，请刷新后重试');
   const settings=targets(r.id);
   const next=selection.safeParse({id:r.id,...(r.repositories?{repositories:r.repositories}:{repo:r.repo}),branch:body.data.branch??settings.suggestion});
   if(!next.success)throw fail('无法推断有效的目标分支，请手动填写');
   if(next.data.branch===r.branch)throw fail('目标分支未变化，无需重新分析');
   return launch([next.data],r.note,true,r,()=>settings.save(body.data.branch));
  });
 }
 for(const action of ['approve','revise','hold'] as const){
  const schema=action==='revise'?revision:action==='approve'?
   decision.extend({command:compileInput}).transform(data=>({...data,type:'approve' as const})):
   decision.transform(data=>({...data,type:'hold' as const}));
  app.post(base+'/:seq/'+action,async(req,reply)=>{
   const params=z.object({seq:runId}).safeParse(req.params);
   const body=schema.safeParse(req.body);
   if(!params.success||!body.success)return reply.code(400).send({message:action==='approve'?
    '请检查方案版本及编译命令，仅支持 Maven 编译或 npm run build':'请核对任务编号、方案版本与调整要求'});
   const {seq}=params.data,r=store.getRecord<Run>(domain,seq);
   if(!r)throw Object.assign(Error('解决任务记录不存在，请刷新后重试'),{statusCode:404});
   if(!r.review||!pending(r)||r.plan?.version!==body.data.version)throw fail('任务状态或方案版本已改变，请刷新后重试');
   if(body.data.type==='hold'){
    r.state='已暂缓';r.message='已保留只读方案，未执行修复';save(r);
    events.append(r.seq,r.plan.version,{kind:'stage',title:r.state,body:r.message});
   }else{
    checkSource(r);
    const info=reviewInput(r),sources=resolveSources(store,info.dependencies,r);
    if(action==='revise'&&info.materials)materials.checkRevision(info.materials,sources.map(s=>s.name));
    if(action==='approve')materials.checkEvidence(info.materials);
    const held=r.state==='已暂缓';
    const command=body.data.type==='approve'?body.data.command:undefined;
    let build:Build={command:'',fromUt:false};
    // Claim this version synchronously before waiting for a worker.
    transaction(()=>{
     if(action==='approve'){
      if(command!==undefined)saveServiceCommand(store,r.repo,command);
      build=serviceCommandSnapshot(store,r.repo);
     }
     if(action==='approve'&&r.diagnostic?.correction){
      delete r.diagnostic;
      history.discard(r.seq);
     }
     r.state='排队中';r.message=action==='approve'?'已确认，等待执行':'等待重新分析';save(r);
    });
    enqueue(r,sources,info,body.data.type==='revise'?{...body.data,held}:{type:'approve',build});
   }
   return {ids:[seq]};
  });
 }
 // The preview grants a short-lived, single-use confirmation for one immutable
 // action. A client cannot choose the checkout, command arguments, MR or SHA.
 const previews=new Map<string,{token:string;expires:number;state:string;publication:Publication;build:Build}>();
 function latestPublication(seq:string){
  const r=store.getRecord<Run>(domain,seq);
  if(!r||controller.signal.aborted||!canPublish(r,store)||all().find(t=>t.id===r.id&&!t.superseded)?.seq!==seq)
   throw fail('仅可恢复最近一次有验证记录或本地提交的失败任务，请刷新后核对');
  checkSource(r);
  return r;
 }
 async function inspectPublication(r:Run,run:Execute,expected?:Publication){
  checkSource(r);
  const saved=store.getRecord<Checkpoint>(publicationDomain,r.seq);
  const origin=saved?.origin??resolveSources(store,read(r.id,undefined,true).dependencies,{repo:r.repo})[0]!.url;
  const result=await checkPublication(r,workspace(),origin,run,saved);
  if(expected&&JSON.stringify(expected)!==JSON.stringify(result))
   throw new FixError('核对后提交或远端 MR 已变化，请重新核对');
  return result;
 }
 app.post(base+'/:seq/publish-check',async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  const params=z.object({seq:runId}).safeParse(req.params);
  if(!params.success||!z.strictObject({}).safeParse(req.body??{}).success)
   return reply.code(400).send({message:'请核对任务编号及请求参数'});
  const {seq}=params.data,r=latestPublication(seq);
  const inspect:Execute=async(args,label,cwd=r.dir)=>{
   let stdout='',observed=false;
   const result=await execute(args,cwd,30000,undefined,(line,stderr)=>{
    observed=true;
    if(!stderr&&stdout.length<600000)stdout+=line+'\n';
   },undefined,controller.signal,600000,true);
   const outcome=commandResult(result,false);
   if(outcome.exitCode!==0||outcome.timedOut||outcome.truncated)
    throw new FixError(label+'失败，'+(outcome.hint??'请核对工作区与远端连接'));
   const output=observed?stdout:result.output;
   return args.includes('-z')?output.trimEnd():output.trim();
  };
  try{
   const publication=await inspectPublication(r,inspect),remote=publication.remote;
   const commands=remote.kind==='upload'?await defaults(r,r.files):undefined;
   const state=JSON.stringify(r);
   if(JSON.stringify(latestPublication(seq))!==state)throw new FixError('任务已变化，请刷新后重试');
   for(const [key,preview] of previews)if(preview.expires<=Date.now())previews.delete(key);
   const token=randomUUID(),build=remote.kind==='upload'?serviceCommandSnapshot(store,r.repo):{command:'',fromUt:false};
   const details=metadata(r);
   previews.set(seq,{token,expires:Date.now()+300000,state,publication,build});
   const response={...details,token,command:build.command,...commands?{compileFromUt:build.fromUt,compileDefaults:commands}:{}};
   if(remote.kind!=='upload')return {...response,action:remote.kind==='opened'?'attach':'merged',iid:remote.iid};
   if(remote.pushed)return {...response,action:'create',closedIids:remote.closedIids,sha:r.sha};
   if(remote.closedIids)return {...response,action:'recreate',closedIids:remote.closedIids};
   return {...response,action:r.sha?'upload':'commit'};
  }catch(error){throw fail('核对未通过，'+failureReason(error));}
 });
 app.post(base+'/:seq/publish-retry',async(req,reply)=>{
  const params=z.object({seq:runId}).safeParse(req.params);
  const body=z.strictObject({token:z.string().uuid(),command:compileInput}).safeParse(req.body);
  if(!params.success||!body.success)return reply.code(400).send({message:'请检查核对凭据和编译命令，仅支持 Maven 编译或 npm run build'});
  const {seq}=params.data,r=latestPublication(seq),preview=previews.get(seq);
  if(!preview||preview.token!==body.data.token||preview.expires<=Date.now()||preview.state!==JSON.stringify(r))
   throw fail('核对已过期或任务已变化，请重新核对');
  const {publication}=preview;
  if(publication.remote.kind!=='upload'&&body.data.command!==undefined)
   return reply.code(400).send({message:'已有 MR 无需编译'});
  if(publication.remote.kind==='upload'&&JSON.stringify(serviceCommandSnapshot(store,r.repo))!==JSON.stringify(preview.build))
   throw fail('服务编译命令已变化，请重新核对');
  previews.delete(seq);
  let build=preview.build;
  transaction(()=>{
   if(body.data.command!==undefined){
    saveServiceCommand(store,r.repo,body.data.command);
    build=serviceCommandSnapshot(store,r.repo);
   }
   delete r.diagnostic;
   r.state='排队中';r.message='等待复核提交及远端 MR';save(r);
  });
  enqueue(r,[],undefined,{type:'publish',publication,build});
  return {ids:[seq]};
 });
 app.post(base+'/:seq/mr-control',async(req,reply)=>{
  const params=z.object({seq:runId}).safeParse(req.params),body=mrControl.safeParse(req.body);
  if(!params.success||!body.success)return reply.code(400).send({message:'请核对任务编号和 MR 操作'});
  const {seq}=params.data,r=store.getRecord<Run>(domain,seq);
  if(!r)return reply.code(404).send({message:'解决任务记录不存在，请刷新后重试'});
  if(!setupFailed(r)||r.superseded||controller.signal.aborted||all().find(t=>t.id===r.id&&!t.superseded)?.seq!==seq)
   throw fail('仅可恢复最近一次已创建 MR 的配置失败任务');
  startMr(r,body.data.action);
  return {ids:[seq]};
 });
 function startMr(r:Run,action:Resume['type']){
  const snapshot=store.getRecord<MrSnapshot>(mrDomain,r.seq);
  if(action==='retry'&&!snapshot)throw fail('缺少原人员配置，请应用最新人员配置');
  if(!runId.safeParse(r.seq).success||!checkedSha(r.sha)||!r.source||action==='heartbeat'&&r.mrRetry&&!snapshot||
     snapshot&&(snapshot.iid!==r.iid||snapshot.url!==r.url||snapshot.sha!==r.sha)){
   if(action!=='heartbeat'||!r.mrRecovery)throw fail('原 MR 信息已变化，请核对任务记录');
   r.mrRecovery.paused=true;r.mrRecovery.lastError='原 MR 信息已变化，请核对任务记录';save(r);return;
  }
  let operation:Resume;
  if(action==='heartbeat'){
   if(!r.mrRecovery)return;
   r.mrRecovery.attempts++;
   operation={type:'heartbeat',snapshot};
  }else{
   delete r.diagnostic;delete r.mrRecovery;
   operation=action==='retry'&&snapshot?{type:'retry',snapshot}:{type:'apply-settings'};
  }
  r.state='排队中';r.message=action==='heartbeat'?'等待自动核对原 MR':'等待完善 MR 信息';save(r);
  enqueue(r,[],undefined,{type:'mr',origin:snapshot?.origin,operation});
 }
 // Keep removal of task records, archive ownership and optional local inbox
 // changes atomic. A rollback restores the original directory names too.
 const legacyCleanupDomain='issue-fix-cleanup';
 async function removeRuns(selected:Set<string>,mode:'delete'|'archive'){
  const finish=mode==='archive';
  const latest=new Map<string,string>(),jobs=new Set<string>();
  const plans=[...selected].map(seq=>{
   const r=store.getRecord<Run>(domain,seq);
   if(!r)throw Object.assign(Error('解决任务记录不存在，请刷新后重试'),{statusCode:404});
   if(!removable.has(r.state)||collecting.has(seq))throw fail(r.id+' · '+r.state+' 的任务不可删除');
   if(r.created>(latest.get(r.id)??''))latest.set(r.id,r.created);
   return {r,plan:prepareRunRemoval(store,r)};
  });
  const current=plans[0]!.r;
  try{
   transaction(()=>{
    if(finish){
     const siblings=all().filter(r=>r.id===current.id&&!r.superseded);
     if(current.superseded||siblings[0]?.seq!==current.seq||siblings.some(r=>!removable.has(r.state)))
      throw fail('仅可归档当前问题单最近一次已停止的任务');
     const ticket=store.getRecord<RecognizedTicket&{id:string;handled?:boolean}>('issue-data',current.id);
     if(!ticket||ticket.id!==current.id)throw fail('原问题单不存在，无法移至已处理');
     if(ticket.handled)throw fail('问题单已归档，请刷新后重试');
     // Keep only the labels before removing this run. Older task inputs
     // stored the module in materials, without a separate classification.
     rememberRecognition(ticket,ticket.recognition,current.recognition,priorRecognition(ticket));
     if(!ticket.recognition?.module){
      const input=store.getRecord<{materials?:Materials}>(inputDomain,current.seq);
      rememberRecognition(ticket,{module:input?.materials?.moduleName});
     }
     store.putRecord('issue-data',current.id,{...ticket,handled:true,ignored:false});
    }
    for(const {r,plan} of plans){
     const {seq}=r;
     if(finish){
      preserveReviewedExperience(store,r);
      preserveTrackedExperience(store,r);
     }
     if(plan){
      const owned=materials.osmu?.forgetRun?.(owner(r))??[];
      stageRunRemoval(store,plan,owned);
      for(const job of owned)jobs.add(job);
     }
     for(const key of [domain,draftDomain,inputDomain,mrDomain,publicationDomain,legacyCleanupDomain])store.deleteRecord(key,seq);
     history.remove(seq);
     forgetExperiencePlan(store,seq);
    }
    // Removing the current task must not reactivate an older stopped attempt.
    for(const r of all()){
     if(!r.superseded&&r.created<=(latest.get(r.id)??'')&&(removable.has(r.state)||canPublish(r,store))){
      delete r.mrRecovery;save({...r,superseded:true});
     }
    }
   });
  }catch(error){
   for(const {plan} of plans.reverse()){
    try{restoreRunRemoval(plan);}catch{app.log.error('无法还原解决任务目录，请人工核对工作区');}
   }
   throw error;
  }
  for(const seq of selected)previews.delete(seq);
  changed();
  const results=await Promise.allSettled([...plans.map(({plan})=>removeRunDirectory(plan)),
   ...[...jobs].map(async id=>logs.removeOsmuJob?.(id))]);
  if(results.some(result=>result.status==='rejected'))
   throw fail('本地任务记录已删除，部分文件未能清理，请人工核对任务目录和日志目录');
  return {removed:[...selected],...finish?{id:current.id}:{}};
 }
 app.post(base+'/remove',async(req,reply)=>{
  const input=removal.safeParse(req.body);
  if(!input.success)return reply.code(400).send({message:'请选择有效的解决任务记录'});
  return removeRuns(new Set(input.data.seqs),'delete');
 });
 app.post(base+'/:seq/finish',async(req,reply)=>{
  const params=z.object({seq:runId}).safeParse(req.params);
  if(!params.success||!z.object({}).strict().safeParse(req.body??{}).success)
   return reply.code(400).send({message:'请核对解决任务编号'});
  return removeRuns(new Set([params.data.seq]),'archive');
 });
 // A merge changes the task status only. The task and its files stay
 // available until the user explicitly archives or deletes the task.
 async function checkMerges(){
  for(const r of all()){
   if(controller.signal.aborted)return;
   if(r.workspaceVersion!==2||r.state!=='已创建 MR'||r.step!==5||r.superseded||!r.iid||!r.url)continue;
   if(!await confirmedMerge(r,execute,controller.signal))continue;
   if(controller.signal.aborted)return;
   // An archive, deletion or new attempt can race the remote read.
   const current=store.getRecord<Run>(domain,r.seq);
   if(!current||JSON.stringify(current)!==JSON.stringify(r))continue;
   store.putRecord(domain,r.seq,{...current,state:'已合入',message:'已核对同一提交的 MR 已合入。'},current.created);
   changed();
  }
 }
 let checking=false;
 const sweep=setInterval(()=>{
  if(checking||controller.signal.aborted)return;
  checking=true;
  const task=checkMerges().catch(()=>app.log.error('无法核对解决任务的合入状态'))
   .finally(()=>{checking=false;running.delete(task);});
  running.add(task);
 },5*60_000);
 sweep.unref();
 app.post(base+'/:seq/retry',async req=>{
  const {seq}=z.object({seq:runId}).parse(req.params);
  const r=store.getRecord<Run>(domain,seq);
  if(!r||r.superseded||r.state!=='UT 失败'||all().some(t=>t.id===r.id&&t.created>r.created))throw fail('只能重新修复最近一次 UT 失败任务');
  const input=retry.parse(req.body??{});
  return launch([{id:r.id,...(r.repositories?{repositories:r.repositories}:{repo:r.repo}),branch:r.branch}],r.note,r.review||input.review,r);
 });
 async function work(r:Run,sources:Source[],info:WorkInput|undefined,action:Action,slot?:Round){
  const previous=action.type==='start'?action.previous:undefined;
  const initialTurn=r.discussionTurn;
  let recovery:ReturnType<typeof history.read>['recovery'];
  let resumed=false,compiling=false,acquiring=false;
  const automatic=action.type==='mr'&&action.operation.type==='heartbeat';
  const signal=slot?AbortSignal.any([controller.signal,slot.controller.signal]):controller.signal;
  let incomplete:string|undefined,planned=false;
  let expanded:Awaited<ReturnType<typeof expandLogs>>|undefined;
  const closeLogs=async()=>{
   if(!expanded)return;
   try{await expanded.remove();}
   catch{app.log.warn('日志解压目录清理失败，请检查任务目录权限');}
   expanded=undefined;
  };
  const first=action.type==='start'||action.type==='discuss'&&!r.plan;
  const checkout=first&&r.step===0;
  const log=fixLogger(logs,r),queued=Date.now();
  const planning=first||action.type==='revise'||action.type==='discuss';
  // A discussion references the version being reviewed. Allocate a new
  // version only when the response contains a validated replacement.
  let version=planning&&action.type!=='discuss'?(r.plan?.version??0)+1:r.plan?.version??1;
  const stage=(title:string,body:string)=>events.append(r.seq,version,{kind:'stage',title,body});
  stage(planning?'等待分析':'等待执行',r.message||'任务已排队，等待空闲位置。');
  const reports:TestReport[]=[];
  let failedCommand:CommandFailure|undefined;
  if(automatic)log('mr_heartbeat',{round:r.mrRecovery?.attempts,readOnly:!!r.mrRecovery?.readOnly});
  log('queued',{repo:r.repo,branch:r.branch,previousSeq:previous?.seq});
  let release:(()=>void)|undefined,reason:string|undefined,failureStage:string|undefined;
  try{
   if(info?.acquisition&&info.selection){
    acquiring=true;
    collecting.set(r.seq,info.acquisition);
    stage('等待采集服务日志','采集到多个产品的日志时，请先在任务中选择一个产品再分析。');
    try{
     const {job,collection,logId,archives}=await info.acquisition.run(signal,current=>{
      // Keep the live list of choices out of persisted runs and SSE history.
      r.osmu=logProgress(current);
      r.message=current.product?'已选择日志产品，正在核对分析范围':'请选择日志产品后继续分析';
      save(r);
      if(!current.product)stage('等待选择日志产品','日志已采集。请选择一个产品，分析时只解压该产品的日志。');
     });
     r.osmu=logProgress(job,false,{services:archives,occurredAt:info.occurredAt,environmentId:info.environmentLink?.id});
     info.collection=collection;
     r.message='等待分析';
     transaction(()=>{
      if(r.review&&info.selection){
       const data=history.read(r.seq);
       data.scope={services:info.selection.services,...logId?{logId}:{},fingerprint:fingerprint(info.selection)};
       history.write(r.seq,data);
      }
      save(r);
      saveInput(r,info);
     });
     stage('日志采集结束',archives.length?'已获取日志包，准备解压。':collection?.included?'已获取脱敏摘要，继续分析。':'没有可用的日志摘要，将使用其他资料分析。');
    }finally{collecting.delete(r.seq);}
    acquiring=false;
   }
   release=await queue.acquire(signal);
   signal.throwIfAborted();
   r.state=r.review&&action.type!=='approve'&&action.type!=='mr'&&action.type!=='publish'?'分析中':'执行中';save(r);
   log('started',{waitMs:Date.now()-queued});
   if(action.type==='mr')stage('核对已有 MR','检查原合并请求及人员配置。');
   else stage('核对目标分支',checkout?'拉取目标分支并检查仓库基线。':'复核仓库基线和当前工作区。');
   const reads=reviewReads();
   // Keep the original task's versions through queueing, discussions and revisions.
   // Skill text only travels on Pi stdin, never in the command or task logs.
   const selectedSkills=planning?r.skills:undefined;
   let packages:ReturnType<typeof issueSkills>|undefined;
   let websiteBuilt=false;
   const run:Execute=async(args,label,cwd=r.dir,input,knowledge)=>{
    signal.throwIfAborted();
    const normalized=mrSetupLabel(label)??label;
    r.message=normalized;save(r);
    const pi=args[0]==='pi',stdoutOnly=pi||args[0]==='git'&&['ls-remote','diff','ls-files','ls-tree','merge-base','push'].includes(args[1]!)||
     args[0]==='codehub-cli'&&['list','view','create'].includes(args[2]!);
    const stream=pi?piStream(entry=>events.append(r.seq,version,entry),slot?.inbox?.acknowledge,path=>{
     const multi=sources.length>1&&(label.startsWith('Agent 自动纠正')||label.startsWith('Agent 分段生成第'));
     if(multi&&typeof path==='string')reads.observe(dirname(cwd),resolve(cwd,path));
     else reads.observe(cwd,path);
    },path=>!!expanded?.contains(cwd,path),path=>!!packages?.contains(cwd,path)):undefined;
    if(pi&&label.startsWith('Agent 自动纠正'))stage(label,'仅核对失败片段，保留其余修改。');
    if(pi&&label.startsWith('Agent 修正返回格式'))stage('校正方案格式','首份方案的格式未通过校验，正在重新生成。');
    if(args[0]==='mvn'||args[0]==='npm')stage(normalized,'正在执行项目验证。');
    let stdout='',observed=false;
    const collect=(line:string,stderr:boolean)=>{
     if(signal.aborted)return;
     observed=true;
     if(stderr)return;
     if(stream)stream.line(line);
     else if(stdout.length<600000)stdout+=line+'\n';
    };
    const started=Date.now(),timeoutMs=automatic?30_000:args[0]==='git'?600000:1800000;
    const tool=['git','mvn','npm','pi'].includes(args[0]!)?args[0]!:'codehub-cli';
    const operation=normalized.split(' · ')[0]!;
    log('command_start',{tool,label,timeoutMs});
    let result:ProcessResult;
    try{
     const web=args[0]==='npm'||args[0]==='mvn'&&cwd===resolve(r.dir,'website');
     const command=web?await jsExecutionCommand(args,cwd).catch(()=>{throw new FixError('未找到可用的 Git Bash，请检查 Git for Windows 和 AUTO_UT_GIT_BASH');}):args;
     // Segmented reads and correction runs can have a smaller tool set than the initial request.
     const active=pi&&input&&args.includes('--tools')?packages:undefined;
     // --no-skills disables automatic discovery. The single explicitly supplied
     // directory contains only this task's pinned packages, never extensions.
     const prompt=active?active.prompt(knowledge)+'\n'+input:input;
     const scoped=active?[...command,'--skill',active.root,'--extension',
      fileURLToPath(new URL('../../infrastructure/pi-issue-scope.js',import.meta.url))]:command;
     const roots=active?[...sources.map(source=>resolve(parent,source.name)),active.root]:undefined;
     if(roots&&expanded?.files&&r.osmu&&hasJob.get(r.osmu.jobId))roots.push(await expanded.path());
     result=await execute(scoped,cwd,timeoutMs,undefined,stdoutOnly?collect:undefined,prompt,signal,600000,true,knowledge,roots);
    }catch(error){
     failedCommand={tool,operation};
     log('command_error',{tool,label,durationMs:Date.now()-started,reason:failureReason(error,signal.aborted)});
     throw error;
    }
    signal.throwIfAborted();
    if(stream){
     if(!observed)for(const line of result.output.split(/\r?\n/))stream.line(line);
     stdout=stream.finish();
     // JSON mode repeats messages and includes tool payloads. The limit applies
     // to the final assistant answer, not the bounded raw process capture.
     result={...result,outputTruncated:stdout.length>600000||(!observed&&!!result.outputTruncated)};
    }
    const captured=stdoutOnly&&(stream||observed)?stdout:result.output;
    const reply=args[0]==='git'&&args.includes('-z')?captured.trimEnd():captured.trim();
    const answer=stream?.diagnostic(),lengthLimited=answer?.finishReason==='length';
    // A length stop is an incomplete answer. A pending supplement can replace it.
    const emptyReply=pi&&!reply&&!lengthLimited;
    const outcome=commandResult(result,emptyReply);
    const format=pi&&reply&&['Agent 定位并生成修改','Agent 修正返回格式','Agent 分段'].some(prefix=>label.startsWith(prefix))?
     inspectPlanOutput(reply):undefined;
    log('command_end',{tool,label,durationMs:Date.now()-started,...outcome,...answer,...format});
    if(outcome.exitCode!==0||outcome.timedOut||outcome.truncated||emptyReply){
     failedCommand={tool,operation,exitCode:outcome.exitCode,timedOut:outcome.timedOut,...(outcome.hint?{hint:outcome.hint}:{})};
    }else if(!['上传 CodeHub MR','创建 CodeHub MR'].includes(failedCommand?.operation??'')||!['核对已有MR','核对远端修复分支','核对远端 MR 详情'].includes(operation)){
     // Successful read-only checks must not erase the original upload diagnostic.
     failedCommand=undefined;
    }
    if(pi&&result.outputTruncated)throw new FixError('Agent 输出超过 60 万字符，请缩小修复范围');
    if(pi&&result.terminationReason==='timeout')throw new FixError('Agent 分析超过 30 分钟，请缩小修复范围');
    if(result.exitCode!==0&&args[0]==='codehub-cli'&&/^配置MR(reviewers|approvers|assignees)$/.test(label)&&!outcome.timedOut&&!outcome.truncated)
     throw new MrRoleFailure(normalized+'失败，退出码 '+result.exitCode,result.output);
    if(result.exitCode!==0||outcome.timedOut||result.outputTruncated&&['pi','git','codehub-cli'].includes(args[0]!))
     throw new FixError(normalized+' 失败，退出码 '+result.exitCode);
    if(lengthLimited)throw new PlanLengthError();
    if(args[0]==='mvn'&&cwd===resolve(r.dir,'website')&&args.includes('install'))websiteBuilt=true;
    return reply;
   };
   if(action.type==='mr'){
    const origin=await checkWorkspace(workspace(),r,action.origin,run);
    await publish(r,run,origin,action.operation,config,store,save,log);
    return;
   }
   const compile=async(checkpoint:Checkpoint,build?:Build)=>{
    compiling=true;r.step=2;delete r.compilation;save(r);
    log('stage',{stage:'服务编译'});
    r.compilation=await compileService(r.dir,r.repo,store,run,r.files,build?.command,websiteBuilt,build?.fromUt);
    if(websiteBuilt&&!checkpoint.generated){
     checkpoint.generated=await websiteOutputs(r.dir,run);
     store.putRecord(publicationDomain,r.seq,checkpoint,r.created);
    }
    compiling=false;r.step=r.sha?4:3;save(r);log('stage',{tests:r.tests,compilation:r.compilation});
   };
   const commit=async(checkpoint:Checkpoint)=>{
    stage('提交代码',r.tests+'，'+r.compilation);
    await commitVerified(r,checkpoint,run);
    r.step=4;save(r);log('stage',{sha:checkedSha(r.sha)});
   };
   if(action.type==='publish'){
    await inspectPublication(r,run,action.publication);
    const {checkpoint,remote}=action.publication;
    const attach=async(found:Extract<Publication['remote'],{iid:string}>)=>{
     r.iid=found.iid;r.url=found.url;r.step=4;
     if(found.kind==='merged'){
      r.step=5;r.state='已合入';r.message='已核对同一提交的 MR 已合入。';save(r);
     }else{
      stage('核对已有 MR','复用原提交，仅完善关联、标题和人员配置。');
      await publish(r,run,checkpoint.origin,{type:'attach'},config,store,save,log);
     }
    };
    if(remote.kind!=='upload')return await attach(remote);
    await compile(checkpoint,action.build);
    await inspectPublication(r,run,action.publication);
    if(!r.sha){
     await commit(checkpoint);
     await inspectPublication(r,run,action.publication);
    }
    const persist=()=>store.putRecord(publicationDomain,r.seq,checkpoint,r.created);
    if(!remote.pushed){
     stage('推送修复分支','仅新建分支，不覆盖已有分支。');
     await pushRepairBranch(r,run);
     checkpoint.pushed={source:r.source,branch:r.branch,sha:r.sha,closedIids:remote.closedIids??[]};
     // Persist the receipt before the next network call, including on legacy
     // tasks which did not previously have a publication checkpoint.
     persist();
     await inspectPublication(r,run,{checkpoint,remote:{...remote,pushed:true}});
    }
    if(!checkpoint.pushed)throw new FixError('未核实本任务推送的分支，已停止创建 MR');
    stage('创建 MR','已核对远端修复分支及提交，正在创建 MR。');
    const created=await createRepairMr(r,checkpoint.origin,checkpoint.pushed,run,persist,log);
    await attach(created);
    return;
   }
   if(!info)throw new FixError('缺少问题单信息');
   const checkEvidence=(repositories?:string[])=>{
    if(!info.materials)return;
    // A pause can occur before the first raw files are opened, even when
    // the archive has no legacy summary. Retain the original ticket scope.
    const scope=r.osmu?.archives;
    if(hasOsmuLog(info)||scope){
     if(!materials.logsEnabled())throw new FixError('服务日志能力已停用，请重新分析');
     const current=read(r.id,undefined,true);
     if(current.occurredAt!==(scope?scope.occurredAt:info.occurredAt))throw new FixError('问题单发生时间已变更，请重新获取日志或移除摘要后重新分析');
     if(current.environmentLink?.id!==(scope?scope.environmentId:info.environmentLink?.id))throw new FixError('问题单关联环境已变更，请重新获取日志或移除摘要后重新分析');
    }
    if(repositories)materials.checkRevision(info.materials,repositories);
    else materials.checkEvidence(info.materials);
   };
   const git=(...args:string[])=>run(['git',...args],'Git '+args[0]);
   const checkRemoteBranch=async()=>{
    checkSource(r);
    if(await git('ls-remote','--heads','origin','refs/heads/'+r.source))throw new FixError('远端已存在同名修复分支，请核对已有分支和 MR，不会覆盖或重复上传');
   };
   const root=workspace(),parent=codeDirectory(root,r);
   if(r.dir!==resolve(parent,r.repo))throw new FixError('工作目录已变化，请重新发起分析');
   const pin=first&&slot?history.read(r.seq):undefined;
   if(checkout){
    if(pin&&pin.binding!==bind(r,sources,info,[]))throw new FixError('分析输入或仓库已变化，请重新发起分析');
    if(r.workspaceVersion===2)createRunDirectory(store,r);
    else{
     await mkdir(dirname(parent),{recursive:true});
     if(await realpath(dirname(parent))!==resolve(await realpath(root),r.id))throw new FixError('问题单目录不可为链接');
    }
    signal.throwIfAborted();
    await mkdir(parent);
    incomplete=parent;
    for(const {name,url} of sources){
     await run(['git','clone','--single-branch','--branch',r.branch,'--',url,name],'拉取分支 · '+name,parent);
    }
   }
   if(await realpath(parent)!==codeDirectory(await realpath(root),r))throw new FixError('工作目录已变化，请重新发起分析');
   const bases=await inspectSources(parent,sources,r.branch,run);
   signal.throwIfAborted();
   incomplete=undefined;
   const reviewedHead=bases.find(base=>base.name===r.repo)?.sha??'';
   let accepted=bases,scope:ReviewScope|undefined;
   // Bring forward the prior decisions and test numbers, never source or diff.
   const lastDesign=r.plan?.hasDesign?designs.read(r.seq,r.plan.version)?.design:undefined;
   let draft:Analysis['draft']|undefined;
   const pinInputs=()=>{
    if(!pin)return;
    // Checkout and evidence collection may span several inline messages.
    const current=history.read(r.seq);
    current.binding=bind(r,sources,info,bases);
    if(info.materials)delete current.scope;
    history.write(r.seq,current);
   };
   if(first){
    if(!checkout&&pin?.binding!==bind(r,sources,info,bases))throw new FixError('分析输入或仓库基线已变化，请重新发起分析');
    if(!checkout)await remoteBases(parent,bases,r.branch,run);
    r.step=1;pinInputs();save(r);log('stage',{baseSha:checkedSha(reviewedHead)});
    if(info.selection){
     r.message='读取本次分析资料';save(r);
     stage('读取分析资料','汇总本次选用的问题单资料和仓库信息。');
     info.materials=await materials.collect(info.selection,{parent,bases,onFailure:event=>log('repository_knowledge_failed',event)},signal);
     signal.throwIfAborted();pinInputs();saveInput(r,info);
    }
   }else{
    const saved=store.getRecord<Draft>(draftDomain,r.seq);
    if(!saved||saved.binding!==bind(r,sources,info,bases,saved.scope)||!reviewedHead||r.plan?.baseSha!==reviewedHead)
     throw new FixError('方案、单据、仓库或基线已变化，请重新发起分析');
    scope=saved.scope;
    // A new discussion or revision can widen the original analysis scope.
    accepted=await remoteBases(parent,bases,r.branch,run,action.type==='approve'&&scope?
     {scope,repo:r.repo,edits:r.plan.files,citations:[r.plan.cause,r.plan.solution,...r.plan.evidence,JSON.stringify(lastDesign)].join('\n')}:undefined);
    draft=saved;
   }
   if(action.type!=='approve'){
    const names=sources.map(s=>s.name);
    const job=r.osmu;
    const openLogs=async()=>{
     if(!job?.archives||r.workspaceVersion!==2||!materials.osmu?.evidenceArchives||!info.materials)return;
     checkEvidence(names);
     stage('解压服务日志','正在递归解压本次所选产品的日志包，Agent 可按需读取未脱敏原文。');
     try{
      const archives=materials.osmu.evidenceArchives(job.jobId,owner(r),job.product,job.archives.services);
      expanded=await expandLogs(store,owner(r),archives,signal,job.archives.services.length-archives.length);
     }catch{signal.throwIfAborted();}
     checkEvidence(names);
     if(expanded&&!hasJob.get(job.jobId))await closeLogs();
     stage('服务日志解压结果',expanded?'已解压 '+expanded.files+' 个文件，跳过 '+expanded.skipped+' 项。':
      '当前日志包不可用，继续使用已有资料分析。');
     return expanded;
    };
    if(job?.archives&&info.materials&&materials.osmu){
     const input=await openLogs();
     if(first&&input?.files&&info.collection?.source==='osmu'){
      // Nested archives do not have to pass the legacy flat-text summary
      // scanner. Record only counts and scope, never paths or log contents.
      const {services}=input;
      const extra=services.filter(s=>info.collection?.source==='osmu'&&
       info.collection.items?.some(i=>i.service===s.service&&!i.included));
      if(extra.length){
       const original=materials.osmu.read(job.jobId),previous=info.materials.log;
       const lines=extra.map(s=>s.service+' · 已解压 '+s.files+' 个文件');
       if(previous)lines.unshift(previous.summary);
       info.collection.included=true;
       for(const i of info.collection.items??[])if(extra.some(s=>s.service===i.service))i.included=true;
       info.materials.log={source:'osmu',environment:original.environment,start:original.start,end:original.end,
        ...(job.product?{product:job.product}:{}),summary:lines.join('\n'),
        service:info.collection.items?.filter(i=>i.included).map(i=>i.service).join('、')??''};
       info.materials.logStatus='已解压服务日志';
       pinInputs();saveInput(r,info);
      }
     }
    }
    const evidence=agentInput(info,action.type==='revise'?action.note:r.note);
    const search=first&&info.selection&&info.materials?
     materials.followUp(info.selection,info.materials,()=>{signal.throwIfAborted();pinInputs();saveInput(r,info);}):undefined;
    stage('Agent 开始只读分析',action.type==='discuss'?'我会结合本轮消息和已有资料，核对相关代码。':action.type==='revise'?'我会结合调整要求，重新核对代码和上一版方案。':
     names.length>1?'我会对照 '+names.length+' 个仓库的代码，检查调用关系，确认问题出在哪个仓库。':
     '我会结合问题描述和目标分支的代码，查找原因和需要修改的位置。');
    const dir=sources.length>1?parent:r.dir;
    const discussionContext=()=>action.type==='discuss'||r.discussionTurn!==initialTurn?history.context(r.seq):undefined;
    const savedRecovery=action.type==='discuss'?history.read(r.seq).recovery:undefined;
    let partial:{answer:string}|(ReturnType<typeof publicAnalysis>&{repo:string})|undefined;
    let analysis:Awaited<ReturnType<typeof discussCode>>;
    for(;;){
     signal.throwIfAborted();
     const discussion=discussionContext();
     const resume=first&&discussion?.接续要求==='';
     const retry=savedRecovery?.retryable&&discussion?.接续要求===''&&/^(继续|继续分析|接着分析)[。！!]*$/.test(discussion.本轮消息)
      &&r.discussionTurn===initialTurn?savedRecovery:undefined;
     resumed=!!retry;
     const context=()=>{
      signal.throwIfAborted();checkEvidence(names);
      if(!info.agent&&first){
       info.agent=evidence.preview;
       saveInput(r,info);
      }
      const directory=expanded?.files&&job&&hasJob.get(job.jobId)?expanded.input(dir):undefined;
      return JSON.stringify({...evidence.data,分析资料:info.materials,服务日志目录:directory,上次失败:previous?.message,上次方案:discussion&&r.plan?publicPlan(r.plan):r.plan??previous?.summary,
       上次详细设计:lastDesign,上次仓库:discussion&&r.plan?r.repo:undefined,...discussion,前序分析:partial,接续定位:discussion&&(action.type!=='discuss'||savedRecovery&&discussion.接续要求==='')?true:undefined});
     };
     const inbox=slot?discussionInbox():undefined;
     if(slot&&inbox)slot.inbox=inbox;
     let result:typeof analysis|undefined;
     try{
      const analyze=()=>withKnowledgeChannel(search,signal,async env=>{
       if(retry)return continueReview(dir,run,names,retry.candidate,inbox);
       if(discussion&&(!resume||savedRecovery))return discussCode(dir,run,context,names,env,inbox);
       if(inbox)return liveReview(dir,run,context,names,env,inbox);
       return sources.length>1?reviewRepositories(parent,run,context,names,env):{...await reviewCode(r.dir,run,context,env),repo:r.repo};
      },inbox?.subscribe,packages?.references,packages?.script);
      if(!selectedSkills?.length)result=await analyze();
      else result=await withSkillFiles(store,selectedSkills,async(root,documents)=>{
       const logs=expanded;
       const logRoot=logs?.files&&job&&hasJob.get(job.jobId)?async()=>{
        checkEvidence(names);
        if(!hasJob.get(job.jobId))throw new FixError('本轮日志已不可用');
        return logs.path();
       }:undefined;
       packages=issueSkills(root,documents,selectedSkills,logRoot);
       try{return await analyze();}finally{packages=undefined;}
      },signal);
     }catch(error){
      // An obsolete, malformed reply must not consume a newer request.
      // Never replay a failed command, cancelled task or invalid workspace.
      if(!inbox?.pending()||signal.aborted||failedCommand||!(error instanceof FixError))throw error;
     }
     signal.throwIfAborted();
     stage(result&&'answer' in result?'核对答复':'校验修复方案','核对分析资料、目标仓库和代码基线。');
     checkEvidence(names);
     const after=await inspectSources(parent,sources,r.branch,run);
     signal.throwIfAborted();
     if(JSON.stringify(bases)!==JSON.stringify(after))throw new FixError('分析期间工作区已变化，请重新发起分析');
     // A supplement may arrive during final validation, after Pi exited,
     // or on a CLI without steering. Fold only the public summary forward.
     if(result&&!inbox?.pending()&&expanded){
      await closeLogs();
      signal.throwIfAborted();
      checkEvidence(names);
      // Cleanup may take time for large archives. A message accepted during
      // that window needs a fresh directory and its own analysis.
      if(inbox?.pending())await openLogs();
     }
     if(result&&!inbox?.pending()){analysis=result;break;}
     if(result)partial='answer' in result?result:{repo:result.repo,...publicAnalysis(result.summary)};
     stage('接续分析','已保留前面核实的资料，正在结合补充消息分析。');
    }
    const current=discussionContext();
    const instruction=resumed?savedRecovery?.instruction:current?.接续要求??current?.本轮消息;
    if('answer' in analysis){
     if(!slot)throw new FixError('缺少讨论轮次');
     slot.reply=analysis.answer;
     r.state=slot.restore;
     r.message=r.plan?'已答复，保留原方案':'已答复，等待补充';
     stage('Agent 已答复',r.message);return;
    }
    if(analysis.attempts||analysis.escaped){
     const summary=[analysis.attempts?'已自动纠正 '+analysis.attempts+' 次':'',analysis.escaped?'已保留 '+analysis.escaped+' 处国际化资源转义':''].filter(Boolean).join('，');
     stage('方案校验通过',summary+'。');
     log('plan_correction',{attempts:analysis.attempts,escaped:analysis.escaped,validated:true});
    }
    const selected=bases.find(base=>base.name===analysis.repo);
    if(!selected)throw new FixError('分析未定位到唯一的关联仓库');
    version=(r.plan?.version??0)+1;
    const next:Run={...r,repo:selected.name,dir:resolve(parent,selected.name)};
    if(next.diagnostic?.correction)delete next.diagnostic;
    if(instruction){
     const updated=[action.type==='revise'?'':r.note,instruction].filter(Boolean).join('\n');
     // The input summary field has a 4,000 character limit. Full messages
     // remain in the discussion, even when several long inputs are combined.
     next.note=Array.from(updated).slice(-4000).join('');
    }else if(action.type==='revise')next.note=action.note;
    // Publish the plan, matching draft, input snapshot and completed turn
    // together. A restart must never pair V1 with V2's edit proposal.
    transaction(()=>{
     if(!isLocalIssue(next.id))rememberExperiencePlan(store,next,info.versionCode,analysis.draft.proposal,sources.find(s=>s.name===next.repo)?.url);
     events.append(r.seq,version,{kind:'result',title:'定位结果',body:analysis.summary.cause});
     events.append(r.seq,version,{kind:'result',title:'建议修改',body:analysis.summary.solution});
     if(!next.review&&analysis.automatic)return;
     if(action.type==='revise'||current)saveInput(next,{...info,agent:evidence.preview});
     next.review=true;
     if(r.plan)next.previousPlan=r.plan;
     next.plan={...analysis.summary,baseSha:selected.sha,version,repo:selected.name,hasDesign:true};
     designs.write({...publicAnalysis(analysis.summary),...analysis.detail,seq:r.seq,repo:selected.name,baseSha:selected.sha,version});
     // Earlier reads or citations lost in an excerpt may be missing from the
     // approval scope. Require an unchanged remote baseline in either case.
     const inputs=resumed||analysis.excerpted?[]:reads.scope(bases,analysis.draft.proposal.basis,info.materials,scope);
     store.putRecord(draftDomain,r.seq,{...analysis.draft,scope:inputs,binding:bind(next,sources,info,bases,inputs)});
     stage('方案 V'+version+' 已生成','计划修改 '+next.plan.files.length+' 个文件，等待确认。');
     next.state='待确认';next.message='只读分析完成，等待确认方案';
     save(next);
     if(slot)history.finish(next,'planned');
    });
    Object.assign(r,next);
    if(next.review){planned=true;return;}
    draft=analysis.draft;
   }else{
    const current=reviewInput(r);
    if(!draft||bind(r,sources,info,bases)!==bind(r,resolveSources(store,current.dependencies,r),current,bases))
     throw new FixError('单据或仓库已变化，请重新发起分析');
   }
   const head=accepted.find(base=>base.name===r.repo)!.sha;
   const advanced=accepted.filter((base,i)=>base.sha!==bases[i]!.sha);
   if(advanced.length){
    await remoteBases(parent,accepted,r.branch,run);
    log('stage',{baseSha:head,advancedRepositories:advanced.length});
   }
   const url=sources.find(s=>s.name===r.repo)!.url;
   await checkRemoteBranch();
   // Remote checks can take minutes. Recheck the signed local inputs last.
   if(action.type==='approve'&&JSON.stringify(await inspectSources(parent,sources,r.branch,run))!==JSON.stringify(bases))
    throw new FixError('分析期间工作区已变化，请重新发起分析');
   checkEvidence();
   stage('应用修复方案','切换到修复分支，应用已校验的修改。');
   await git('switch','-c',r.source,...(head!==reviewedHead?[head]:[]));
   if(head!==reviewedHead&&(await git('rev-parse','HEAD')!==head||await git('status','--porcelain','--untracked-files=all','--ignored')))
    throw new FixError('工作目录已变化，请重新发起分析');
   const changes=await applyReview(r.dir,draft);
   r.files=changes.paths;r.summary=clean(changes.cause+'。'+changes.solution);r.step=2;save(r);
   log('stage',{language:changes.suites.map(s=>s.js?'JS':'Java').join('+')||'text',changedFiles:r.files.length,
    testFiles:changes.suites.reduce((n,s)=>n+s.tests.length,0),resources:changes.resources});
   stage('验证代码变更','检查 '+r.files.length+' 个文件的改动和暂存范围。');
   await git('add','--',...r.files.map(path=>':(literal)'+path));
   const staged=(await git('diff','--cached','--name-only','--no-renames','-z')).split('\0').filter(Boolean);
   if(staged.length!==r.files.length||staged.some(f=>!r.files.includes(f)))throw new FixError('暂存范围不匹配');
   const tree=await git('write-tree');
   await git('diff','--cached','--check');
   r.tests=await verify(r.dir,run,changes,fields=>{reports.push(fields);log('test_report',fields);});
   const checkpoint:Checkpoint={base:head,tree,origin:url,subject:commitSubject(r,changes.solution),bases:accepted,sources};
   if(websiteBuilt)checkpoint.generated=await websiteOutputs(r.dir,run);
   store.putRecord(publicationDomain,r.seq,checkpoint,r.created);
   await compile(checkpoint,action.type==='approve'?action.build:undefined);
   if(action.type==='approve'){
    const local=await inspectSources(parent,sources,r.branch,run,{name:r.repo,branch:r.source});
    if(local.some(({name,sha},i)=>sha!==(name===r.repo?head:bases[i]!.sha)))
     throw new FixError('验证期间工作区或分支发生变化');
    await remoteBases(parent,accepted,r.branch,run);
   }
   await checkRemoteBranch();
   if(await git('branch','--show-current')!==r.source||await git('rev-parse','HEAD')!==head||await git('write-tree')!==tree||
      await git('diff','--name-only')||await git('remote','get-url','--all','origin')!==url||await git('remote','get-url','--push','--all','origin')!==url)
    throw new FixError('验证期间工作区或分支发生变化');
   checkEvidence();
   await commit(checkpoint);
   checkEvidence();
   stage('推送并创建 MR','提交已生成，正在创建合并请求。');
   await publish(r,run,url,{type:'upload'},config,store,save,log);
  }catch(error){
   if(incomplete&&(slot?.intent||action.type==='discuss')){
    // Never reuse a cancelled or failed partial checkout as a trusted baseline.
    try{await rename(incomplete,incomplete+'.partial-'+randomUUID());}
    catch{app.log.warn('未完成的检出目录无法移开，后续拉取将拒绝复用。');}
   }
   if(slot?.intent){
    if(acquiring){
     r.state='已中断';
     r.message='已取消日志产品选择，未启动分析';
     stage('任务已中断',r.message);return;
    }
    r.state=slot.restore;
    r.message=r.plan?'本轮已停止，保留原方案':'本轮已停止，可发送消息继续';
    stage('本轮已停止',r.message);return;
   }
   reason=failureReason(error,signal.aborted);
   if(error instanceof CorrectionBlocked&&!signal.aborted&&slot){
    const detail=error.correction;
    const prior=history.read(r.seq);
    const instruction=resumed?prior.recovery?.instruction:action.type==='revise'?action.note:
     action.type==='discuss'||r.discussionTurn!==initialTurn?history.context(r.seq).本轮消息:'';
    recovery={candidate:error.candidate,instruction:instruction??'',retryable:error.retryable};
    r.state=slot.restore;
    r.diagnostic=diagnosis(r,reason,true,failedCommand,reports,undefined,detail);
    r.message=r.plan?'新草案待修正，保留原方案':'已保留分析草案，可发送消息继续修正';
    slot.reply=error.reply;
    log('plan_correction',{index:detail.index,matches:detail.matches,attempts:detail.attempts,validated:false,reason});
    stage('方案待修正',describeCorrection(detail));
    return;
   }
   // A stale baseline cannot be fixed by resending a chat message. Keep the
   // original history, but expose the existing manual reanalysis action.
   const changed=action.type==='discuss'&&!r.plan&&error instanceof FixError&&/已变化|已变更|工作区有其他改动/.test(error.message);
   if(slot&&!changed&&(action.type==='discuss'||r.plan&&(signal.aborted||r.discussionTurn!==initialTurn))){
    r.state=slot.restore;
    r.message=signal.aborted?'服务关闭，本轮讨论已中断':'本轮讨论失败，'+reason;
    return;
   }
   const analyzing=r.state==='分析中';
   r.state=signal.aborted&&r.step<4?'已中断':r.step===4&&!attached(r)?'待核对':r.step===2&&!compiling&&action.type!=='publish'?'UT 失败':'失败';
   const diagnostic=diagnosis(r,reason,analyzing,failedCommand,reports,error instanceof AnalysisError?error.candidates:undefined,
    error instanceof CorrectionBlocked?error.correction:undefined);
   if(acquiring)diagnostic.stage='采集服务日志';
   failureStage=diagnostic.stage;
   r.message=diagnostic.hint?reason+' · '+diagnostic.hint:reason;
   if(automatic&&r.mrRecovery){
    // Keep the original failure and a separate safe explanation of the last check.
    r.mrRecovery.lastError=r.message;
    r.mrRecovery.paused=error instanceof PauseRecovery||r.mrRecovery.attempts>=maxChecks;
    if(signal.aborted||diagnostic.hint==='认证失败或权限不足')r.mrRecovery.readOnly=true;
   }else{
    r.diagnostic=diagnostic;
    scheduleRecovery(r,signal.aborted||error instanceof PauseRecovery||reason.includes('未确认生效'));
   }
  }finally{
   if(expanded)await closeLogs();
   log('finished',{...(failureStage?{stage:failureStage}:{}),durationMs:Date.now()-queued,reason,sha:checkedSha(r.sha),iid:/^\d+$/.test(r.iid)?r.iid:undefined});
   try{
    if(!planned)transaction(()=>{
     save(r);
     if(r.step===5)store.deleteRecord(publicationDomain,r.seq);
     if(reason)events.append(r.seq,action.type==='discuss'?r.plan?.version??1:version,{kind:'error',title:r.state==='失败'&&r.diagnostic?r.diagnostic.stage+'失败':r.state,body:r.message});
     else if(r.step===5)stage(r.state,r.message);
     if(slot){
      const status=slot.intent??(signal.aborted?'interrupted':reason?'failed':'answered');
      history.finish(r,status,slot.reply,recovery);
     }
     if(r.review&&!pending(r))store.deleteRecord(draftDomain,r.seq);
    });
   }finally{release?.();}
  }
 }
}

const checkedSha=(value:string)=>/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)?value:undefined;
