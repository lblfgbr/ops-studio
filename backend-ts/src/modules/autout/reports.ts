import {utLanguage,utPlanKey,utRepairBranch} from './languages.js';
import {dtsProduct} from './dts-product.js';
import type {UnifiedSchedules} from '../automation/schedules.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import type {TaskStore} from '../../platform/store.js';
import {noFileLogs,type LogSink} from '../../infrastructure/file-logs.js';
import {metric,QualityService,qualityCsv,releaseVersion,qualityInput,type QualityJob,type QualityRow} from '../quality/quality.js';
import {AutoUtService} from './autout.js';
const branch=z.string().trim().max(200).refine(v=>!v||/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v)&&!v.includes('..')&&!v.includes('//')&&!v.endsWith('/')&&!v.endsWith('.'));
const ident=z.string().trim().max(120).regex(/^[A-Za-z0-9._-]*$/);
export const reportConfig=z.object({domain:qualityInput.shape.domain,teams:qualityInput.shape.teams.default(['Access_智能驾舱组']),maxClasses:z.coerce.number().int().min(1).max(20).optional(),versions:z.array(z.object({version:releaseVersion,baseBranch:branch,ticket:ident.optional(),dtsProduct:dtsProduct.optional()})).min(1).max(10).refine(v=>new Set(v.map(x=>x.version)).size===v.length),dateMode:z.enum(['today','yesterday']),username:ident,ticket:ident,workspaceRoot:z.string().trim().max(4096),schedule:z.object({enabled:z.boolean(),frequency:z.enum(['daily','weekdays','weekly']),weekday:z.number().int().min(0).max(6),time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),timezone:z.enum(['Asia/Shanghai','UTC']),action:z.enum(['FETCH','REPAIR'])})});
export type ReportConfig=z.infer<typeof reportConfig>;
interface SavedConfig{config:ReportConfig;nextRunAt:string|null;}
export interface PlanItem{version:string;repository:string;language?:string;team?:string;repairSupported?:boolean;failedTests:number;lineCoverage:number;lineGoal:number;branchCoverage:number;branchGoal:number;baseBranch:string;repositoryUrl:string;repositoryCustomized:boolean;configured:boolean;repairBranch:string;}
export interface ReportRun{id:string;jobId:string;trigger:'MANUAL'|'SCHEDULE';status:'FETCHING'|'READY'|'PARTIAL'|'FAILED'|'INTERRUPTED';createdAt:string;config:ReportConfig;plan:PlanItem[];taskIds:string[];messages:string[];claimed:string[];versionResults?:Record<string,string>;}
export function nextRun(config:{schedule:Omit<ReportConfig['schedule'],'enabled'|'action'>},after=new Date()):string{
 const schedule=config.schedule,offset=schedule.timezone==='Asia/Shanghai'?8:0,wall=new Date(after.getTime()+offset*3600000),[h,m]=schedule.time.split(':').map(Number);
 for(let n=0;n<9;n++){const d=new Date(Date.UTC(wall.getUTCFullYear(),wall.getUTCMonth(),wall.getUTCDate()+n,h,m)),weekday=d.getUTCDay(),stamp=d.getTime()-offset*3600000;if(stamp<=after.getTime()||schedule.frequency==='weekdays'&&(weekday===0||weekday===6)||schedule.frequency==='weekly'&&weekday!==schedule.weekday)continue;return new Date(stamp).toISOString();}throw new Error('无法计算定时时间');
}
export function reportDate(config:{dateMode:ReportConfig['dateMode'];schedule:{timezone:ReportConfig['schedule']['timezone']}},now=new Date()){const offset=config.schedule.timezone==='Asia/Shanghai'?8:0;return new Date(now.getTime()+offset*3600000-(config.dateMode==='yesterday'?86400000:0)).toISOString().slice(0,10);}
const defaults:ReportConfig={domain:'Access',teams:['Access_智能驾舱组'],versions:[{version:'R27C10',baseBranch:''},{version:'R27C00',baseBranch:''}],dateMode:'yesterday',username:'',ticket:'',workspaceRoot:'',schedule:{enabled:false,frequency:'weekdays',weekday:1,time:'09:30',timezone:'Asia/Shanghai',action:'FETCH'}};
export function sameReportScope(left:ReportConfig,right:ReportConfig){const a=reportConfig.parse(left),b=reportConfig.parse(right);return a.domain===b.domain&&[...new Set(a.teams)].sort().join('\n')===[...new Set(b.teams)].sort().join('\n');}
export function versionTicket(config:ReportConfig,version:string){const row=config.versions.find(v=>v.version===version);return row?(row.ticket??(config.versions.length===1?config.ticket:'')):'';}
export function executionReady(config:ReportConfig){const tickets=config.versions.map(v=>versionTicket(config,v.version));return !!(config.username&&config.workspaceRoot&&config.versions.every(v=>v.baseBranch)&&tickets.every(Boolean)&&new Set(tickets).size===tickets.length);}
export class AutoUtReports{
 private deleting=new Set<string>();private starts=new Map<string,Promise<ReportRun>>();private timer:NodeJS.Timeout;private readonly completions=new Map<string,Promise<void>>();private fetching=false;private starting=false;private pending=new Set<Promise<unknown>>();private closed=false;
 constructor(private readonly store:TaskStore,private readonly quality:QualityService,private readonly autoUt:AutoUtService,private readonly logs:LogSink=noFileLogs,private readonly ownScheduler=true){
  for(const run of this.list().filter(r=>r.status==='FETCHING')){run.status='INTERRUPTED';run.messages.push('服务重启，需手动重新获取');this.save(run);}
  const saved=this.configuration();if(saved.nextRunAt&&Date.parse(saved.nextRunAt)<Date.now()){this.logs.task('auto-ut','report-scheduler',{time:new Date().toISOString(),message:'服务离线期间的计划已跳过，不补跑',scheduledAt:saved.nextRunAt});saved.nextRunAt=nextRun(saved.config);this.store.putRecord('auto-ut-report-config','main',saved);}
  this.timer=setInterval(()=>{if(!this.closed&&this.ownScheduler)this.track(this.tick());},15000);this.timer.unref();
 }
 private track<T>(promise:Promise<T>){this.pending.add(promise);void promise.catch(()=>this.logs.task('auto-ut','report-scheduler',{time:new Date().toISOString(),message:'报告调度异常，请检查任务记录'})).finally(()=>this.pending.delete(promise));return promise;}
 async close(){this.closed=true;clearInterval(this.timer);await Promise.allSettled(this.pending);}
 configuration():SavedConfig{const saved=this.store.getRecord<SavedConfig>('auto-ut-report-config','main')??{config:structuredClone(defaults),nextRunAt:null};return {...saved,config:reportConfig.parse(saved.config)};}
 configure(value:unknown){const config=reportConfig.parse(value);for(const previous of this.configuration().config.versions){const next=config.versions.find(v=>v.version===previous.version);if(this.versionLocked(previous.version,previous.baseBranch)&&(!next||next.baseBranch!==previous.baseBranch))throw Object.assign(Error('已有 UT 修复任务的版本不能移除或修改基础分支'),{statusCode:409});}if(config.schedule.enabled&&config.schedule.action==='REPAIR'&&!executionReady(config))throw Object.assign(new Error('自动修复必须填写各版本分支、用户名、各版本独立单号和工作目录'),{statusCode:400});const saved={config,nextRunAt:config.schedule.enabled?nextRun(config):null};this.store.putRecord('auto-ut-report-config','main',saved);return saved;}
 list(){return this.store.records<ReportRun>('auto-ut-report-run').map(run=>this.releaseDeletedClaims(this.currentCapabilities(run)));}get(id:string){const run=this.store.getRecord<ReportRun>('auto-ut-report-run',id);if(!run)throw Object.assign(new Error('报告获取记录不存在'),{statusCode:404});return this.releaseDeletedClaims(this.currentCapabilities(run));}
 private currentCapabilities(run:ReportRun):ReportRun{
  // Supported languages belong to this software version, not the saved report.
  // Keep the report metrics and execution claims intact when upgrading.
  return {...run,plan:(run.plan??[]).map(item=>{
   const language=utLanguage(item.language),ticket=versionTicket(run.config,item.version),mapping=this.store.getRecord<{url:string}>('auto-ut-repository',item.repository.toLowerCase());
   return {...item,repositoryUrl:mapping?.url??`ssh://git@szv-y.codehub.huawei.com:2222/MAE-M/Access/${item.repository}.git`,repositoryCustomized:!!mapping,repairSupported:language!==undefined,...(language==='JS'?{repairBranch:item.baseBranch&&run.config.username&&ticket?utRepairBranch(item.baseBranch,run.config.username,ticket):''}:{})};
  })};
 }
 private releaseDeletedClaims(run:ReportRun){
  // Only release confirmed creations that were explicitly deleted. A failed or
  // interrupted launch remains claimed: reading a report must not replay it.
  if(this.starting||!run.claimed?.length||!run.taskIds?.some(id=>this.store.getRecord('automation-record-hidden',id)))return run;
  const tasks=this.autoUt.tasks(),records=this.autoUt.governanceRecords();
  const released=run.plan.filter(p=>run.claimed.includes(utPlanKey(p))&&run.messages.filter(message=>message.startsWith(utPlanKey(p)+'：')).at(-1)===`${utPlanKey(p)}：已创建修复任务`).filter(p=>{
   const matches=(t:{repository:string;reportVersion?:string;baseBranch:string;language?:string})=>t.repository.toLowerCase()===p.repository.toLowerCase()&&utLanguage(t.language)===utLanguage(p.language)&&(t.reportVersion===p.version||!t.reportVersion&&t.baseBranch===p.baseBranch);
   return !tasks.some(matches)&&!records.some(t=>run.taskIds.includes(t.id)&&matches(t))&&!this.autoUt.blocksRepository(p.repository,p.version,p.baseBranch,p.language);
  }).map(utPlanKey);
  if(released.length){run.claimed=run.claimed.filter(key=>!released.includes(key));run.messages.push(...released.map(key=>`${key}：未完成任务已删除，可手动重新开始治理`));this.save(run);}
  return run;
 }
 private save(run:ReportRun){this.store.putRecord('auto-ut-report-run',run.id,run,run.createdAt);this.logs.task('auto-ut',run.id,{time:new Date().toISOString(),status:run.status,message:run.messages.at(-1)??'开始获取报告',taskIds:run.taskIds});}
 versionLocked(version:string,baseBranch:string){return this.autoUt.tasks().some(t=>(t.reportVersion===version||!t.reportVersion&&t.baseBranch===baseBranch)&&this.autoUt.blocksRepository(t.repository,version,baseBranch,t.language))||this.autoUt.archivedMrBlockers().some(t=>t.reportVersion===version||!t.reportVersion&&t.baseBranch===baseBranch);}
 assertCanCreate(id:string,version:string,username:string){
  const run=this.get(id),configured=this.configuration().config,entry=run.config.versions.find(v=>v.version===version),current=configured.versions.find(v=>v.version===version);
  if(!sameReportScope(run.config,configured))throw Object.assign(Error('查询范围已变化，请重新获取该版本报告。'),{statusCode:409});
  if(!entry||!current||current.baseBranch!==entry.baseBranch||configured.username!==username)throw Object.assign(Error('版本或执行配置已变化，请保存配置并重新获取该版本报告。'),{statusCode:409});
  if(this.versionLocked(version,entry.baseBranch))throw Object.assign(Error('该版本已有 UT 修复任务，不能重复建单或刷新报告。'),{statusCode:409});
  const part=this.quality.get(run.jobId).parts.find(p=>p.version===version&&p.kind==='ut');
  if(!['READY','PARTIAL'].includes(run.status)||part?.status!=='SUCCEEDED'||!run.plan.some(p=>p.version===version&&p.repairSupported!==false))throw Object.assign(Error('该版本没有已确认的待治理仓库，请先成功获取该版本异常报告。'),{statusCode:409});
  return run;
 }
 bindTicket(id:string,version:string,username:string,ticket:string){
  const run=this.get(id),record=this.store.records<{username:string;version?:string;ticket:string;status:string}>('dts-ticket').find(t=>t.username===username&&t.version===version&&t.ticket===ticket);
  if(record?.status!=='READY')throw Object.assign(Error('问题单尚未确认流转成功，不能用于自动启动。'),{statusCode:409});
  if(!run.config.versions.some(v=>v.version===version))throw Object.assign(Error('报告不包含该版本'),{statusCode:409});
  const saved=this.configuration();if(saved.config.username!==username)throw Object.assign(Error('执行用户已变化，请核对问题单'),{statusCode:409});
  const row=saved.config.versions.find(v=>v.version===version);if(!row)throw Object.assign(Error('该版本已移除'),{statusCode:409});row.ticket=ticket;
  this.store.putRecord('auto-ut-report-config','main',saved);
  const target=run.config.versions.find(v=>v.version===version)!;target.ticket=ticket;run.config.username=username;run.config.workspaceRoot=saved.config.workspaceRoot;this.save(run);return run;
 }
 fetchReport(trigger:'MANUAL'|'SCHEDULE'='MANUAL',snapshot?:ReportConfig,versions?:string[]){
  if(this.closed||this.fetching)throw Object.assign(new Error('报告正在获取，请等待本次完成'),{statusCode:409});const config=reportConfig.parse(snapshot??this.configuration().config);
  config.versions=config.versions.filter(v=>(!versions||versions.includes(v.version))&&!this.versionLocked(v.version,v.baseBranch));if(!config.versions.length)throw Object.assign(Error('没有可刷新的版本：已有 UT 修复任务的版本不能重复获取报告。'),{statusCode:409});
  const job=this.quality.start({versions:config.versions.map(v=>v.version),date:new Date().toISOString().slice(0,10),latest:true,domain:config.domain,teams:config.teams,kinds:['ut']});
  const run:ReportRun={id:randomUUID(),jobId:job.id,trigger,status:'FETCHING',createdAt:new Date().toISOString(),config,plan:[],taskIds:[],messages:[],claimed:[]};this.save(run);this.fetching=true;
  const completion=this.track(this.complete(run).finally(()=>{this.fetching=false;this.completions.delete(run.id);}));this.completions.set(run.id,completion);return run;
 }
 async remove(id:string){
  if(this.deleting.has(id))throw Object.assign(new Error('记录正在停止并清理'),{statusCode:409});
  const run=this.list().find(r=>r.id===id);if(!run)return;
  this.deleting.add(id);
  try{await this.quality.stop(run.jobId);await this.completions.get(id);await this.starts.get(id);
   this.store.deleteRecord('auto-ut-report-run',id);
  }finally{this.deleting.delete(id);}
 }
 async wait(id:string){await this.completions.get(id);return this.get(id);}
 private async complete(run:ReportRun){try{const job=await this.quality.wait(run.jobId);if(this.closed||this.deleting.has(run.id)){run.status='INTERRUPTED';this.save(run);return;}
  run.versionResults=Object.fromEntries(job.parts.filter(p=>p.kind==='ut').map(p=>[p.version,p.status]));run.plan=this.plan(job,run.config);run.status=job.status==='FAILED'?'FAILED':job.status==='INTERRUPTED'?'INTERRUPTED':job.status==='PARTIAL'?'PARTIAL':'READY';run.messages=job.parts.map(p=>`${p.version}：${p.message}`);this.save(run);
  if(run.trigger==='SCHEDULE'&&run.config.schedule.action==='REPAIR'&&['READY','PARTIAL'].includes(run.status))await this.start(run.id,'AUTOMATIC');
 }catch{if(this.deleting.has(run.id))return;run=this.get(run.id);run.messages.push('报告处理或自动修复启动失败，请检查配置和工作目录');if(run.status==='FETCHING')run.status='FAILED';this.save(run);}finally{this.logs.task('auto-ut',run.id,{time:new Date().toISOString(),status:run.status,messages:run.messages});}}
 private plan(job:QualityJob,config:ReportConfig):PlanItem[]{const plan:PlanItem[]=[];for(const part of job.parts){if(part.status!=='SUCCEEDED')continue;const baseBranch=config.versions.find(v=>v.version===part.version)!.baseBranch;
  for(const row of part.rows){const language=String(row['语言']??''),team=String(row['PL组']??'');if(!config.teams.includes(team))continue;const cpp=language==='Cpp',branchCoverage=cpp?1:metric(row['分支覆盖率'],true),branchGoal=cpp?0:Math.min(metric(row['分支覆盖率目标'],true),.7);const repository=String(row['代码仓']);if(!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(repository))throw new Error('代码仓名称无效');const mapping=this.store.getRecord<{url:string}>('auto-ut-repository',repository.toLowerCase());
   if(!(metric(row['失败用例'])>0||metric(row['行覆盖率'],true)<Math.min(metric(row['行覆盖率目标'],true),.8)||branchCoverage<branchGoal))continue;
   plan.push({version:part.version,repository,language,team,repairSupported:utLanguage(language)!==undefined,failedTests:metric(row['失败用例']),lineCoverage:metric(row['行覆盖率'],true),lineGoal:Math.min(metric(row['行覆盖率目标'],true),.8),branchCoverage,branchGoal,baseBranch,repositoryUrl:mapping?.url??`ssh://git@szv-y.codehub.huawei.com:2222/MAE-M/Access/${repository}.git`,repositoryCustomized:!!mapping,configured:!!baseBranch,repairBranch:baseBranch&&config.username&&versionTicket(config,part.version)?utRepairBranch(baseBranch,config.username,versionTicket(config,part.version)):''});
  }}return plan;
 }
 start(id:string,mode:'MANUAL'|'AUTOMATIC',selected?:string[],useCurrentConfig=false){
  if(this.deleting.has(id)||this.starts.has(id))throw Object.assign(new Error('记录正在停止或创建任务'),{statusCode:409});
  const work=this.startWork(id,mode,selected,useCurrentConfig).finally(()=>this.starts.delete(id));this.starts.set(id,work);return work;
 }
 private async startWork(id:string,mode:'MANUAL'|'AUTOMATIC',selected?:string[],useCurrentConfig=false){
  if(this.closed||this.starting)throw Object.assign(new Error('正在创建修复任务，请稍后重试'),{statusCode:409});const run=this.get(id);if(!['READY','PARTIAL'].includes(run.status))throw Object.assign(new Error('报告尚未就绪'),{statusCode:409});const selectedVersions=new Set(run.plan.filter(p=>p.repairSupported!==false&&(!selected||selected.includes(utPlanKey(p)))).map(p=>p.version));
  if(useCurrentConfig){const current=this.configuration().config;if(!sameReportScope(run.config,current))throw Object.assign(Error('查询范围已变化，请重新获取对应版本报告。'),{statusCode:409});for(const version of selectedVersions){const source=current.versions.find(v=>v.version===version),target=run.config.versions.find(v=>v.version===version);if(!source||!target||source.baseBranch!==target.baseBranch)throw Object.assign(Error('基础分支已变化，请重新获取对应版本报告。'),{statusCode:409});target.ticket=versionTicket(current,version);if(target.ticket&&current.versions.some(v=>v.version!==version&&versionTicket(current,v.version)===target.ticket))throw Object.assign(Error('不同版本必须使用独立问题单'),{statusCode:400});const known=this.store.records<{ticket:string;status:string;version?:string;username:string}>('dts-ticket').find(t=>t.ticket===target.ticket);if(known&&(known.status!=='READY'||known.version!==version||known.username!==current.username))throw Object.assign(Error('该版本问题单尚未流转成功或用户不匹配'),{statusCode:409});}run.config.username=current.username;run.config.workspaceRoot=current.workspaceRoot;run.config.maxClasses=current.maxClasses;}
  const scoped={...run.config,versions:run.config.versions.filter(v=>selectedVersions.has(v.version))};if(selectedVersions.size&&!executionReady(scoped))throw Object.assign(new Error('请在自动化设置填写执行用户和项目路径，并为所选版本配置独立单号。'),{statusCode:400});this.starting=true;
  try{const items=run.plan.filter(p=>p.repairSupported!==false&&(!selected||selected.includes(utPlanKey(p))));
   for(const item of items){if(this.deleting.has(id))break;const key=utPlanKey(item);if(run.claimed.includes(key))continue;
    // Reusing any unfinished/MR-bearing workspace would replay external side effects.
    await this.autoUt.refreshDeletedMrs(item.repository,item.version,item.baseBranch);if(this.deleting.has(id))break;
    if(this.autoUt.blocksRepository(item.repository,item.version,item.baseBranch,item.language)){run.messages.push(`${key}：已有执行记录，跳过；请在原任务中继续或处理 MR${this.autoUt.archivedMrBlockers().some(r=>r.repository.toLowerCase()===item.repository.toLowerCase()&&(r.reportVersion===item.version||!r.reportVersion&&r.baseBranch===item.baseBranch))?'；历史 MR 待核验，请查看“历史 MR 阻塞”':''}`);this.save(run);continue;}
    if(this.autoUt.workspaceBusy(item.repository,item.version,run.config.workspaceRoot)){run.messages.push(`${key}：工作目录被另一语言的未完成任务占用，请完成或删除原任务后手动启动`);this.save(run);continue;}
    run.claimed.push(key);this.save(run);
    const row:QualityRow={'代码仓':item.repository,'语言':item.language??'Java','PL组':item.team??'Access_智能驾舱组','失败用例':item.failedTests,'行覆盖率':item.lineCoverage,'行覆盖率目标':item.lineGoal,'分支覆盖率':item.branchCoverage,'分支覆盖率目标':item.branchGoal};
    try{const tasks=await this.autoUt.start(Buffer.from(qualityCsv({columns:Object.keys(row),rows:[row]})),run.config.username,versionTicket(run.config,item.version),item.baseBranch,run.config.workspaceRoot,mode,{version:item.version,reportId:run.id,maxClasses:run.config.maxClasses??5,reportAt:run.createdAt});run.taskIds.push(...tasks.map(t=>t.id));run.messages.push(`${key}：已创建修复任务`);}catch{run.messages.push(`${key}：启动失败，请检查工作目录；本次不会自动重试`);}this.save(run);
   }
   if(!items.length){run.messages.push('没有支持自动修复的异常仓库，未启动修复');this.save(run);}return run;
  }finally{this.starting=false;}
 }
 async tick(now=new Date()){
  const saved=this.configuration();if(!saved.config.schedule.enabled||!saved.nextRunAt||now.getTime()<Date.parse(saved.nextRunAt))return;
  const due=Date.parse(saved.nextRunAt);saved.nextRunAt=nextRun(saved.config,now);this.store.putRecord('auto-ut-report-config','main',saved);
  if(now.getTime()-due>60000||this.fetching||this.starting){this.logs.task('auto-ut','report-scheduler',{time:now.toISOString(),message:'跳过错过的时间点或重叠的报告任务'});return;}
  this.fetchReport('SCHEDULE');
 }
}
export function autoUtReportRoutes(app:FastifyInstance,service:AutoUtReports,schedules?:UnifiedSchedules){app.get('/api/auto-ut/report-settings',async()=>service.configuration());app.put('/api/auto-ut/report-settings',async req=>schedules?schedules.saveLegacyOnline(req.body):service.configure(req.body));app.post('/api/auto-ut/reports',async(req,reply)=>{const body=z.object({versions:z.array(releaseVersion).min(1).max(10).optional()}).parse(req.body??{});return reply.code(202).send(service.fetchReport('MANUAL',undefined,body.versions));});app.get('/api/auto-ut/reports',async()=>service.list());app.get('/api/auto-ut/reports/:id',async req=>service.get(z.object({id:z.uuid()}).parse(req.params).id));app.post('/api/auto-ut/reports/:id/tasks',async(req,reply)=>{const{id}=z.object({id:z.uuid()}).parse(req.params),body=z.object({mode:z.enum(['MANUAL','AUTOMATIC']).default('AUTOMATIC'),selected:z.array(z.string().max(160)).min(1).max(1000).optional()}).parse(req.body);return reply.code(202).send(await service.start(id,body.mode,body.selected,true));});}
