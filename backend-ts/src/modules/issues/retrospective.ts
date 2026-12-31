import {randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {localVersion} from '../../../../shared/issue-version.js';
import type {TaskStore} from '../../platform/store.js';
import type {osmuRoutes} from '../osmu/jobs.js';
import {evidenceText} from './agent-input.js';
import {historicalMaterials,type Materials} from './analysis.js';
import type {Description} from './experience.js';
import {experienceText} from './experience-evidence.js';
import {experienceProse} from './experience-model.js';
import {retrospectiveLinks,retrospectiveMrs} from './experience-source.js';
import {versionScope,type VersionScope} from './experience-versions.js';
import type {FixInput,Run} from './fixes.js';
import {issueId} from './issue-id.js';
import {checkLesson,draftRetrospective,replayRetrospective,type RetroContext} from './retrospective-model.js';
import {attemptDomain,beginReview,sameReport,type ReviewActivity,type ReviewFailure} from './retrospective-activity.js';
import {openResearch,type ResearchOptions} from './retrospective-research.js';
import {decisionKey,lessonText,libraryDomain,retrospectiveDomain as domain,reviewDecisions,reviewSource,skippedDomain,
 type LibraryEntry,type LibraryNote,type SavedReview} from './retrospective-record.js';

type Dependencies=Pick<ResearchOptions,'currentScope'|'openCode'|'materials'>&{
 describe:(id:string)=>Description|undefined;
 mrs?:typeof retrospectiveMrs;draft?:typeof draftRetrospective;replay?:typeof replayRetrospective;
};
type Plan=NonNullable<RetroContext['plan']>&{branch:string};
type Snapshot=Pick<FixInput,'title'|'detail'|'images'>&{materials?:Materials};
const identity=z.object({id:issueId});
const guardDomain='issue-retrospective-approval-guard';
const runSeq=z.union([z.literal(''),z.string().regex(/^[a-f0-9]{12}$/)]);
const selection=z.object({seq:runSeq.optional()});
const providedText=z.string().trim().max(6000).default('').refine(value=>!value||value.length>=2&&clean(value,6000)===value);
const generate=z.object({urls:z.array(z.string().trim().min(1).max(2048)).max(5).default([]),
 rootCause:providedText,manual:providedText,
 seq:runSeq,revision:z.uuid().nullable()}).strict()
 .refine(body=>!!body.manual||body.urls.length>0);
type Reviewing=ReviewActivity&{body:z.infer<typeof generate>;plan?:Plan};
const progressQuery=z.object({seq:runSeq,id:z.uuid().optional(),after:z.coerce.number().int().nonnegative().default(0)});
const clean=(value:string,limit=800)=>experienceText(evidenceText(value),limit);
const scopeField=(limit:number)=>z.string().trim().min(1).max(limit).refine(value=>
 /[\p{L}\d]/u.test(value)&&!/[<>\r\n\t\u2028\u2029]|!\[|\\u00|(?:^|\s)@\S/.test(value)&&clean(value,limit)===value);
const manualText=(limit:number)=>z.string().trim().max(limit)
 .transform(value=>value.replace(/\s+/g,' ')).pipe(experienceProse(limit));
const indexesField=z.array(z.int().min(0).max(4)).max(5).refine(items=>new Set(items).size===items.length);
const noteScope=z.union([z.string().trim().length(0),manualText(240)]);
const noteStage=z.enum(['模块识别','类型判断','问题解决']);
function scopeText(scope:string,allModules=false,versions:VersionScope='current'){
 if(scope&&!['仅限当前模块和版本','仅限当前版本','无额外条件'].includes(scope))return scope;
 if(versions==='all')return '无额外条件';
 return allModules?'仅限当前版本':'仅限当前模块和版本';
}
const finish=z.discriminatedUnion('action',[
 selection.extend({action:z.literal('skip'),revision:z.uuid().nullable()}).strict(),
 selection.extend({action:z.literal('confirm'),revision:z.uuid().nullable(),approval:z.uuid().nullable(),
  approvalGuard:z.uuid().nullable().default(null),
  module:z.union([z.literal(''),scopeField(120)]),version:scopeField(160),
  indexes:indexesField,allModuleIndexes:indexesField.default([]),
  versionScopes:z.record(z.string().regex(/^[0-4]$/),versionScope).default({}),
  manual:z.object({symptom:manualText(120),method:manualText(260),
   scope:noteScope.default(''),stage:noteStage,allModules:z.boolean().optional(),versionScope:versionScope.optional()
  }).strict().optional()
 }).strict().refine(body=>body.allModuleIndexes.every(i=>body.indexes.includes(i)),{path:['allModuleIndexes']})
  .refine(body=>Object.keys(body.versionScopes).every(key=>body.indexes.includes(Number(key))),{path:['versionScopes']})
  .refine(body=>!!body.module||body.indexes.length===body.allModuleIndexes.length&&(!body.manual||body.manual.allModules),{path:['module']})
]);
const revision=z.object({revision:z.uuid()}).strict();
const update=revision.extend({index:z.int().nonnegative(),text:manualText(420),stage:noteStage,
 allModules:z.boolean(),scope:noteScope,module:scopeField(120).optional(),versionScope:versionScope.optional()});
const edit=revision.extend({items:z.array(z.object({take:z.boolean(),
 draft:experienceProse(420).refine(value=>evidenceText(value)===value)}).strict()).min(1).max(5)});
const fail=(message:string,statusCode=409)=>Object.assign(Error(message),{statusCode});

function plans(store:TaskStore,id:string):Plan[]{
 const rows=store.db.prepare(`SELECT payload FROM domain_records WHERE domain='issue-fix'
  AND json_extract(payload,'$.id')=? ORDER BY created_at DESC,rowid DESC`).all(id);
 return rows.flatMap(row=>{
  const run:Run=JSON.parse(String(row.payload));
  const {seq,branch}=run;
  const prior=store.getRecord<Omit<Plan,'seq'|'branch'>>('issue-experience-plan',seq);
  const cause=clean(prior?.cause??run.plan?.cause??'',600);
  const solution=clean(prior?.solution??run.plan?.solution??'',1000);
  if(!cause&&!solution)return [];
  return [{seq,branch,revision:prior?.revision??run.plan?.version??0,cause,solution}];
 });
}

// Only a published lesson may outlive its run. Keep the sanitized comparison
// text for edit validation, never the task input, raw edits or workspace.
function bindToTicket(store:TaskStore,entry:LibraryEntry,plan:RetroContext['plan']){
 const source=reviewSource(store,entry.id);
 if(!source)return;
 const archivedPlan=plan&&{seq:plan.seq,revision:plan.revision,cause:plan.cause,solution:plan.solution};
 store.putRecord(libraryDomain,entry.id,{...entry,source,seq:undefined,archivedPlan});
}

export function preserveReviewedExperience(store:TaskStore,{id,seq}:Pick<Run,'id'|'seq'>){
 const entry=store.getRecord<LibraryEntry>(libraryDomain,id);
 if(!entry||entry.id!==id||entry.seq!==seq||!entry.source||entry.source!==reviewSource(store,id,seq))return;
 bindToTicket(store,entry,plans(store,id).find(p=>p.seq===seq));
}

// Older archives removed the run without recording whether the lesson was
// current. Restore these approvals once, never on normal reads or later deletes.
function restoreArchivedReviews(store:TaskStore){
 const migration='archived-review-v1';
 if(store.getRecord('issue-migrations',migration))return;
 store.db.exec('BEGIN IMMEDIATE');
 try{
  const rows=store.db.prepare(`SELECT e.id,e.payload FROM domain_records e
   JOIN domain_records t ON t.domain='issue-data' AND t.id=e.id
   LEFT JOIN domain_records r ON r.domain='issue-fix' AND r.id=json_extract(e.payload,'$.seq')
   WHERE e.domain=? AND r.id IS NULL AND json_extract(e.payload,'$.seq') IS NOT NULL
    AND json_extract(t.payload,'$.id')=e.id AND json_type(t.payload,'$.handled')='true'
    AND NOT coalesce(json_extract(t.payload,'$.ignored'),0)`).all(libraryDomain);
  for(const row of rows){
   const entry:LibraryEntry=JSON.parse(String(row.payload));
   if(entry.id!==row.id||!entry.seq||!runSeq.safeParse(entry.seq).success||!entry.source||!entry.notes?.length)continue;
   const saved=store.getRecord<SavedReview>(domain,entry.id);
   const plan=saved?.source===entry.source&&saved.record.plan?.seq===entry.seq?saved.record.plan:undefined;
   // Give the recovered approval a new revision so an old open form or
   // pending solution cannot act on a previously unverifiable reference.
   bindToTicket(store,{...entry,revision:randomUUID()},plan);
  }
  store.putRecord('issue-migrations',migration,{completed:true});
  store.db.exec('COMMIT');
 }catch(error){store.db.exec('ROLLBACK');throw error;}
}

function context(store:TaskStore,info:Description,selected?:Plan):RetroContext{
 const {id,module,version,type}=info;
 const snapshot=selected?store.getRecord<Snapshot>('issue-fix-input',selected.seq):undefined;
 const current=!selected?store.getRecord<{ai?:{images?:FixInput['images']}}>('issue-data',id):undefined;
 const materials:string[]=[],observations:string[]=[];
 function add(list:string[],source:string,value:string){
  const text=clean(value,720);
  if(text)list.push(clean(source,80)+' · '+text);
 }
 const notes=snapshot?.images?.notes??current?.ai?.images?.notes??[];
 for(const note of notes.slice(0,5))add(observations,selected?'任务截图摘要':'当前截图摘要',note);
 if(snapshot?.materials){
  const history=historicalMaterials(store,id,snapshot.materials);
  if(history.log)add(observations,'任务日志摘要',history.log.summary);
  for(const ref of history.knowledge.slice(0,8))add(materials,'任务资料 '+ref.name,ref.excerpt);
  for(const repo of history.repositories)for(const ref of repo.refs)
   if(materials.length<12)add(materials,'仓内资料 '+repo.repository+' '+ref.location,ref.excerpt);
 }
 const input:RetroContext={id,module,version,type,materials,observations,branch:selected?.branch||info.branch,
  title:clean(snapshot?.title??info.title,500),ticket:clean(snapshot?.detail??info.ticket,8000)};
 if(selected){
  const {seq,revision,cause,solution}=selected;
  input.plan={seq,revision,cause,solution};
 }
 return input;
}

export function retrospectiveRoutes(app:FastifyInstance,store:TaskStore,deps:Dependencies){
 const path='/api/issues/:id/retrospective',busy=new Set<string>(),stop=new AbortController();
 // Replays and confirmations share the lock but have no generation to resume.
 const running=new Map<string,{snapshot:Reviewing;ensureCurrent:()=>void}>();
 function reviewing(id:string,requested?:string){
  const task=running.get(id);
  // An explicit empty seq selects the ticket alone, not any historical run.
  if(!task||requested!==undefined&&requested!==task.snapshot.body.seq)return;
  try{task.ensureCurrent();}catch{return;}
  return task.snapshot;
 }
 restoreArchivedReviews(store);
 store.db.exec(`CREATE TRIGGER IF NOT EXISTS issue_retrospective_skip_cleanup
  AFTER DELETE ON domain_records WHEN OLD.domain='issue-fix' BEGIN
   DELETE FROM domain_records WHERE domain='${skippedDomain}' AND id=json_extract(OLD.payload,'$.id')||':'||OLD.id;
  END`);
 app.addHook('preClose',async()=>stop.abort());
 const published=(id:string)=>store.getRecord<LibraryEntry>(libraryDomain,id);
 // An interrupted process cannot resume the external reads. An unfinished marker
 // becomes a failure on restart without replaying the request or saving its inputs.
 function lastFailure(id:string,requested?:string){
  if(running.has(id))return;
  const last=store.getRecord<ReviewFailure>(attemptDomain,id);
  if(last&&(requested===undefined||requested===last.seq))return last;
 }
 const saved=(id:string)=>store.getRecord<SavedReview>(domain,id);
 function read(id:string,requested?:string){
  const info=deps.describe(id);
  if(!info)throw fail('问题单不存在，请刷新列表',404);
  const {module,version,branch}=info,prior=saved(id),record=prior?.record??null;
  const seq=requested===undefined?record?.plan?.seq:requested||undefined;
  const lastSkip=store.getRecord<{source:string}>(skippedDomain,decisionKey(id,seq));
  const source=reviewSource(store,id,record?.plan?.seq);
  const stale=!!prior&&(prior.record.module!==module||prior.record.version!==version||source!==prior.source);
  const skipped=!!lastSkip?.source&&lastSkip.source===(seq===record?.plan?.seq?source:reviewSource(store,id,seq));
  const entry=published(id),approvalGuard=store.getRecord<string>(guardDomain,id)??null;
  const savedScope=entry?.source&&entry.source===reviewSource(store,id,entry.seq)?{module:entry.module,version:entry.version}:null;
  const data={lastFailure:lastFailure(id,requested),approval:entry?.revision??null,approvalGuard,count:entry?.notes.length??0,savedScope,
   plans:plans(store,id),module,version,branch,record,busy:busy.has(id),stale,skipped};
  return {info,data,prior};
 }
 function check(id:string,expected:string|null,replace=false){
  const state=read(id);
  if(state.data.busy)throw fail('复盘正在进行，请稍后再试');
  if((state.data.record?.revision??null)!==expected)throw fail('复盘已更新，请重新打开');
  if(!replace&&state.data.stale)throw fail('问题单或对照方案已变化，请重新生成复盘');
  if(state.info.working)throw fail('问题单正在识别，请稍后再试');
  return state;
 }
 // Hold no SQLite transaction while waiting on external reads. Recheck both
 // the selected task and its inputs before replacing any previous approval.
 async function analyze(id:string,expected:string|null,request?:z.infer<typeof generate>){
  const {info,data,prior}=check(id,expected,!!request);
  const seq=request?request.seq:prior?.record.plan?.seq;
  const selected=data.plans.find(p=>p.seq===seq);
  if(seq&&!selected)throw fail('对照方案已失效，请重新选择');
  const source=reviewSource(store,id,seq);
  if(!source)throw fail('请先恢复问题单再复盘');
  const input=context(store,info,selected);
  const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(request?600000:300000)]);
  function ensureCurrent(){
   signal.throwIfAborted();
   const latest=deps.describe(id);
   if(!latest||latest.working||reviewSource(store,id,seq)!==source||(saved(id)?.record.revision??null)!==expected||
     JSON.stringify(context(store,latest,selected))!==JSON.stringify(input))
    throw fail('问题单、原始资料或方案已更新，请重新打开复盘');
  }
  let attempt:ReviewFailure|undefined;
  let failure='修复 MR 核对失败，请检查链接和读取权限。';
  busy.add(id);
  try{
   let next:SavedReview;
   if(request){
    const {activity,emit,mr}=beginReview();
    attempt={id:activity.id,start:activity.start,seq:request.seq,reason:'上次复盘中断，未保存新报告。'};
    store.putRecord(attemptDomain,id,attempt);
    const urls=request.urls.length?retrospectiveLinks(request.urls).map(m=>m.url):[];
    const {rootCause,manual}=request;
    const body={urls,rootCause,manual,seq:request.seq,revision:request.revision};
    running.set(id,{ensureCurrent,snapshot:{...activity,body,...(selected?{plan:selected}:{})}});
    emit('阶段','核对修复材料','正在核对原分析和本次提交的修复材料');
    emit('复盘','读取问题单和复盘材料',selected?'原任务 #'+selected.seq+' · V'+selected.revision:'未选择原分析',
     ['修复 MR '+urls.length+' 个',rootCause&&'已提供问题根因',manual&&'已提供正确方案'].filter(Boolean).join(' · '),'document');
    const mrs=urls.length?await (deps.mrs?deps.mrs(urls,signal):retrospectiveMrs(urls,signal,undefined,mr)):[];
    if(deps.mrs)mrs.forEach(mr);
    ensureCurrent();
    failure='读取对照资料失败，请核对原任务及代码版本。';
    emit('阶段','准备对照资料','正在读取 Skill、原任务日志和代码版本');
    const branch=input.branch;
    const research=await openResearch(store,input,mrs,signal,{
     emit,
     osmu:app.hasDecorator('osmu')?app.getDecorator<ReturnType<typeof osmuRoutes>>('osmu'):undefined,
     currentScope:deps.currentScope,openCode:deps.openCode,materials:deps.materials,ensureCurrent,
     clues:[input.title,rootCause,manual,input.ticket]
    });
    failure='本次分析未完成，请检查模型和复盘资料。';
    let result;
    try{
     result=await (deps.draft??draftRetrospective)(store,input,mrs,signal,manual,rootCause,research);
    }finally{await research.close();}
    research.check();
    next={source,record:{...(rootCause?{rootCause}:{}),manual,
     revision:activity.id,activity,created:new Date().toISOString(),module:input.module,version:input.version,branch,plan:input.plan,
     mrs:mrs.map(({url,repo,iid,sha,file,branch,merged,state,headSha,baseSha})=>({
      url,repo,iid,sha,file,branch,merged,...(state?{state}:{}),...(headSha?{headSha}:{}),...(baseSha?{baseSha}:{})
     })),
     solution:result.solution,
     findings:result.findings.map(f=>({...f,take:false}))
    }};
    if(prior){
     next.record.previousTime=prior.record.created;
     next.record.sameAsPrevious=sameReport(prior.record,next.record);
    }
    failure='本轮报告未能保存。';
    emit('阶段','保存本轮报告','核对任务和资料版本，保存报告与执行记录');
    emit('复盘','保存本轮复盘','已生成新的复盘报告',undefined,'check');
   }else{
    const lessons=prior?.record.findings.filter(f=>f.take&&f.kind!=='保留待核实项').map(lessonText);
    if(!prior||!lessons?.length)throw fail('请先选择至少一条建议供本次验证');
    const {plan:_,...original}=input;
    const replay=await (deps.replay??replayRetrospective)(store,original,lessons,signal);
    next={...prior,record:{...prior.record,revision:randomUUID(),replay}};
   }
   ensureCurrent();
   if(request){
    store.db.exec('BEGIN IMMEDIATE');
    try{
     store.putRecord(domain,id,next);
     store.deleteRecord(attemptDomain,id);
     store.db.exec('COMMIT');
    }catch(error){store.db.exec('ROLLBACK');throw error;}
   }else store.putRecord(domain,id,next);
  }catch(error){
   // A deletion during generation must never resurrect its attempt or snapshot.
   if(attempt&&store.getRecord<ReviewFailure>(attemptDomain,id)?.id===attempt.id){
    const reason=signal.aborted?'复盘中止或超时。':error instanceof Error&&'statusCode' in error&&error.statusCode===409?
     '问题单或原始资料已变更，请重新核对。':failure;
    store.putRecord(attemptDomain,id,{...attempt,reason});
   }
   if(signal.aborted)throw fail('复盘中止或超时，未替换原记录');
   if(error instanceof Error&&'statusCode' in error)throw error;
   throw fail(error instanceof Error&&error.message?error.message:'复盘未完成，请检查 MR 和模型配置',422);
  }finally{running.delete(id);busy.delete(id);}
  return read(id).data;
 }
 app.get(path,async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  const {id}=identity.parse(req.params),{seq}=selection.parse(req.query);
  return {...read(id,seq).data,reviewing:reviewing(id,seq)};
 });
 // The initial POST may still be open. Read only new metadata, without
 // transferring the MR URLs, free text and previous draft on every poll.
 app.get(path+'/progress',async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  const {id}=identity.parse(req.params);
  const {seq,id:runId,after}=progressQuery.parse(req.query);
  const job=reviewing(id,seq);
  if(!job||runId&&job.id!==runId)return {busy:busy.has(id)};
  const cursor=runId===job.id&&after<=job.events.length?after:0;
  return {busy:true,reviewing:{id:job.id,start:job.start,after:cursor,events:job.events.slice(cursor)}};
 });
 app.post(path,async req=>{
  const parsed=generate.safeParse(req.body);
  if(!parsed.success&&parsed.error.issues.some(issue=>issue.path[0]==='rootCause'))
   throw fail('问题根因可留空，填写时请使用 2 至 6000 字并移除敏感信息',400);
  if(!parsed.success)throw fail('请提供有效的修复 MR 或正确方案，移除敏感信息后重试',400);
  const body=parsed.data;
  return analyze(identity.parse(req.params).id,body.revision,body);
 });
 app.post(path+'/replay',async req=>analyze(identity.parse(req.params).id,revision.parse(req.body).revision));
 app.put(path,async req=>{
  const {id}=identity.parse(req.params);
  const body=edit.safeParse(req.body);
  if(!body.success)throw fail('请核对草稿格式，使用 2 至 420 字的单行正文，避免敏感信息',400);
  const {items,revision}=body.data,{prior}=check(id,revision);
  if(!prior||items.length!==prior.record.findings.length)throw fail('建议数量不符，请重新打开复盘');
  const record=prior.record;
  const findings=record.findings.map((f,i)=>{
   const item=items[i]!;
   if(item.take&&f.kind==='保留待核实项')
    throw fail('待核实项暂不可用于验证或录入');
   if(item.take&&!checkLesson(item.draft,f.scope,record.solution,f.evidence,record.manual,record.plan,record.rootCause))
    throw fail('请去掉个案结论、修复代码或未经核实的归因，再选择通用经验',400);
   return {...f,...item};
  });
  record.findings=findings;
  record.revision=randomUUID();
  delete record.replay;
  store.putRecord(domain,id,prior);
  return read(id).data;
 });
 // Only this explicit final step can publish a lesson. Saving, replaying or
 // regenerating a draft cannot change an already confirmed library entry.
 app.post(path+'/finish',async req=>{
  const {id}=identity.parse(req.params);
  const body=finish.parse(req.body);
  const state=check(id,body.revision,body.action==='skip'||!body.indexes.length);
  const planSeq=state.data.record?.plan?.seq;
  const seq=body.seq===undefined?(body.action==='skip'||body.indexes.length?planSeq:undefined):body.seq||undefined;
  const source=reviewSource(store,id,seq);
  if(!source)throw fail('问题单或原方案已失效，请刷新后核对');
  if(body.action==='skip'){
   store.putRecord(skippedDomain,decisionKey(id,seq),{id,seq,source});
   return {...state.data,skipped:true,decision:{id,seq,decision:'skipped'}};
  }
  const {prior,info,data}=state;
  const {indexes,manual,allModuleIndexes}=body;
  const module=body.module||data.savedScope?.module||'';
  // A historical ticket can lack a classification. Only the approved entry
  // receives the supplied scope. Keep the original ticket and review signed as-is.
  if(module==='无法确定'||data.module&&data.module!=='无法确定'&&module!==data.module||data.version&&body.version!==data.version)
   throw fail('请先核对问题单的模块和版本');
  const version=data.version||localVersion(body.version).code;
  if(!version)throw fail('请填写有效的版本代号或完整产品版本',400);
  const record=prior?.record;
  if(indexes.length&&seq!==planSeq)throw fail('所选建议与本次任务不符，请重新复盘');
  if(body.approval!==data.approval||body.approvalGuard!==data.approvalGuard)
   throw fail('问题单或已录入的经验有更新，请刷新后核对');
  const notes:LibraryNote[]=indexes.map(i=>{
   const f=record?.findings[i];
   if(!f||!record||f.kind==='保留待核实项'||!checkLesson(f.draft,f.scope,record.solution,f.evidence,record.manual,record.plan,record.rootCause))
    throw fail('仅可录入有依据的通用建议，请核对选项和草稿');
   const allModules=allModuleIndexes.includes(i),versions=body.versionScopes[i];
   return {kind:f.kind,stage:f.stage,text:f.draft,scope:scopeText(f.scope,allModules,versions),
    ...(allModules?{allModules}:{}),...(versions?{versionScope:versions}:{})};
  });
  if(manual){
   const {stage,symptom,method}=manual;
   const text=symptom+(/[。？！]$/.test(symptom)?'':'。')+method;
   const scope=scopeText(manual.scope,manual.allModules,manual.versionScope);
   if(!checkLesson(text,scope,'',''))throw fail('请删除敏感信息和个案引用，填写通用经验',400);
   notes.push({kind:'人工补充',stage,text,scope,...(manual.allModules?{allModules:true}:{}),
    ...(manual.versionScope?{versionScope:manual.versionScope}:{})});
  }
  if(!notes.length)throw fail('请勾选建议、手动补充经验，或选择暂不录入',400);
  if(indexes.length&&record?.mrs.length){
   const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(180000)]);
   busy.add(id);
   try{
    const current=await (deps.mrs??retrospectiveMrs)(record.mrs.map(m=>m.url),signal);
    // Older drafts stored the merge commit. New drafts pin the actual changes,
    // so a status change alone cannot invalidate an otherwise identical diff.
    if(current.length!==record.mrs.length||current.some((m,i)=>{
     const saved=record.mrs[i]!;
     return m.url!==saved.url||saved.headSha&&m.headSha!==saved.headSha||saved.baseSha&&m.baseSha!==saved.baseSha||
      m.sha!==saved.sha&&!(saved.merged===undefined&&m.legacyMergeSha===saved.sha);
    }))throw fail('MR 代码差异已变化，请重新生成复盘');
    signal.throwIfAborted();
   }catch(error){
    if(error instanceof Error&&'statusCode' in error)throw error;
    throw fail('无法重新核对 MR 代码差异，未录入，请检查链接及 CodeHub 权限');
   }finally{busy.delete(id);}
   const fresh=check(id,body.revision).data;
   if(fresh.approval!==body.approval||fresh.approvalGuard!==body.approvalGuard||
      fresh.module!==data.module||fresh.version!==data.version||source!==reviewSource(store,id,seq))
    throw fail('问题单或已录入的经验有更新，请刷新后核对');
  }
  const sources=[indexes.length&&record?.mrs.length?'修复 MR':'',indexes.length&&record?.manual?'人工方案':'',manual?'人工补充':''];
  const entry:LibraryEntry={id,title:info.title,module,version,source,seq,origin:sources.filter(Boolean).join(' + '),
   revision:randomUUID(),created:new Date().toISOString(),notes};
  store.db.exec('BEGIN IMMEDIATE');
  try{
   store.putRecord(libraryDomain,id,entry);
   store.deleteRecord(skippedDomain,decisionKey(id,seq));
   store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
  return {...read(id,seq??'').data,decision:{id,seq,decision:'confirmed'}};
 });
 app.get('/api/issues/experience/decisions',async(_req,reply)=>{
  reply.header('Cache-Control','no-store');
  const ids=[...running.keys()].filter(id=>reviewing(id));
  return {items:reviewDecisions(store),...(ids.length?{reviewing:ids}:{})};
 });
 const library='/api/issues/experience/retrospectives';
 const listed=({source,seq,archivedPlan,...entry}:LibraryEntry)=>({...entry,stale:!source||source!==reviewSource(store,entry.id,seq)});
 app.get(library,async(_req,reply)=>{
  reply.header('Cache-Control','no-store');
  return {items:store.records<LibraryEntry>(libraryDomain).map(listed)};
 });
 app.patch(library+'/:id',async req=>{
  const {id}=identity.parse(req.params);
  const body=update.parse(req.body);
  const entry=published(id);
  if(!entry||entry.revision!==body.revision||!entry.source||entry.source!==reviewSource(store,id,entry.seq))
   throw fail('经验或原问题已变化，请刷新列表后核对');
  if(busy.has(id)||deps.describe(id)?.working)throw fail('问题单正在识别或复盘，请稍后再试');
  const target=entry.notes[body.index];
  if(!target)throw fail('未找到对应的经验条目');
  const {text,stage,allModules}=body;
  if(body.module&&(entry.module||allModules)||!allModules&&!entry.module&&(!body.module||body.module==='无法确定'))
   throw fail('请核对经验的适用模块',400);
  const versions=body.versionScope??target.versionScope;
  const scope=scopeText(body.scope,allModules,versions);
  // A subsequent draft is independent of this published entry. Validate the
  // user's edit against the approved task, never against a replacement draft.
  const plan=entry.seq?plans(store,id).find(p=>p.seq===entry.seq):entry.archivedPlan;
  if(!checkLesson(text,scope,'','',undefined,plan))throw fail('请删除敏感信息和个案引用，填写通用经验',400);
  if(body.module)entry.module=body.module;
  entry.notes[body.index]={...target,text,stage,allModules,scope,...(versions?{versionScope:versions}:{})};
  entry.revision=randomUUID();
  store.putRecord(libraryDomain,id,entry);
  return {item:listed(entry)};
 });
 app.delete(library+'/:id',async req=>{
  const {id}=identity.parse(req.params);
  const body=revision.extend({index:z.int().nonnegative().optional()}).parse(req.body);
  const entry=published(id);
  if(!entry||entry.revision!==body.revision)throw fail('经验已变更或已删除，请刷新列表');
  if(body.index!==undefined){
   if(!entry.notes[body.index])throw fail('未找到对应的经验条目');
   entry.notes.splice(body.index,1);
  }
  if(body.index===undefined||!entry.notes.length){
   // A delayed first submission also has approval=null. Invalidate it even
   // when the draft itself has not changed or there was no draft at all.
   store.db.exec('BEGIN IMMEDIATE');
   try{
    store.deleteRecord(libraryDomain,id);
    store.putRecord(guardDomain,id,randomUUID());
    store.db.exec('COMMIT');
   }catch(error){store.db.exec('ROLLBACK');throw error;}
   return {id};
  }
  entry.revision=randomUUID();
  store.putRecord(libraryDomain,id,entry);
  return {id,revision:entry.revision};
 });
 return {remove:(id:string)=>{
  running.delete(id);
  store.deleteRecord(attemptDomain,id);
  store.deleteRecord(domain,id);
  store.deleteRecord(libraryDomain,id);
  store.deleteRecord(guardDomain,id);
  store.db.prepare('DELETE FROM domain_records WHERE domain=? AND (id=? OR id GLOB ?)').run(skippedDomain,id,id+':*');
 }};
}
