import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import type {client} from '../autout/dts.js';
import {evidenceText} from './agent-input.js';
import {isDtsCancelled,isDtsClosed} from './dts-status.js';
import {dtsId as idSchema} from './issue-id.js';
import {experiencePlan,experienceText} from './experience-evidence.js';
import {experiencePlanKey,experienceProse,summarizeExperience} from './experience-model.js';
import {experienceMrs} from './experience-source.js';
import {experienceDomain as domain,freshness} from './experience-recall.js';
import type {ExperienceInput,ExperienceMr,ExperienceNote,ExperienceSummary} from './experience-types.js';
import {versionScope} from './experience-versions.js';
import type {Run} from './fixes.js';

type Call=Awaited<ReturnType<typeof client>>;
type Raw=Record<string,unknown>;
export type Description=Omit<ExperienceInput,'mrs'>&{code:string;working:boolean};
type Dependencies={
 connect:()=>Promise<Call>;details:(call:Call,ids:string[])=>Promise<Map<string,Raw>>;
 describe:(id:string,row?:Raw,archived?:Description)=>Description|undefined;changed:()=>void;
 mrs?:typeof experienceMrs;summarize?:typeof summarizeExperience;
};
type State='draft'|'ignored'|'confirmed';
type Entry=Description&{
 cycle:number;rev:number;revision:string;history:string[];previous:ExperienceNote[];
 closureSeen?:boolean;seen:string[];excluded:string[];mrs:ExperienceMr[];
 key:string;summary:ExperienceSummary|null;decision:State;attempt:'running'|'failed'|'';
 approval?:string;group:State|'tracking';label:string;reason:string;checked:number;
 archivedPlan?:string;archivedUrls?:string[];
};
const note=z.object({kind:z.enum(['正向','负向']),stage:z.enum(['模块识别','类型判断','问题解决']),
 text:z.string().trim().max(420),source:z.string().trim().min(1).max(240),take:z.boolean(),
 allModules:z.boolean().optional(),versionScope:versionScope.optional()}).strict();
const review=z.object({revision:z.uuid(),action:z.enum(['confirm','skip','edit']),notes:z.array(note).max(20).optional()}).strict();
const removal=review.pick({revision:true}).extend({index:z.int().nonnegative().optional()});
const update=note.pick({kind:true,stage:true,versionScope:true}).extend({revision:z.uuid(),index:z.int().nonnegative(),
 text:experienceProse(420).refine(value=>evidenceText(value)===value),allModules:z.boolean()});
const removedDomain='issue-experience-deleted';
const conflict=()=>Object.assign(Error('单据、合入证据或经验草稿已变化，请刷新后核对。'),{statusCode:409});
const missing='DTS 状态或合入差异未核实，暂停生成、确认和复用。';
// A merge still belongs to the old cycle if CodeHub later fills in a missing commit SHA.
const identity=(m:ExperienceMr)=>JSON.stringify([m.repo,m.iid,m.branch]);
const closed=(d:Description)=>isDtsClosed(d.status,d.code);
function history(e:Entry,message:string){
 e.history=[new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+' · '+message,...e.history].slice(0,40);
}
function tracking(e:Entry,label:string,reason:string){
 e.group='tracking';e.label=label;e.reason=reason;e.checked=0;
}
function retire(e:Entry){
 if(e.summary)e.previous=e.summary.notes;
 delete e.approval;delete e.archivedPlan;e.summary=null;e.key='';e.attempt='';e.decision='draft';
}
function observe(store:TaskStore,d:Description,old?:Entry):Entry{
 const e:Entry=old??{...d,cycle:1,rev:0,revision:'',history:[],previous:[],
  seen:[],excluded:[],mrs:[],key:'',summary:null,decision:'draft',attempt:'',group:'tracking',label:'',reason:'',checked:0};
 if(!old||e.status!==d.status)history(e,'DTS · '+(d.status||'状态未知'));
 const wasClosed=e.closureSeen??closed(e);
 const unknown=(!d.status.trim()||/^DTS\d+$/.test(d.status))&&!['DTS001','DTS009'].includes(d.code);
 if(wasClosed&&!closed(d)&&!unknown){
  e.excludedPlan=experiencePlanKey(store,e.id,e.branch,e.version);
  e.cycle++;
  e.excluded=[...new Set([...e.excluded,...e.seen])];
  e.seen=[];e.mrs=[];delete e.archivedUrls;retire(e);
  history(e,'单据已重新打开，上一轮经验停止复用');
 }
 e.closureSeen=closed(d)||wasClosed&&unknown;
 if(e.version!==d.version||e.branch!==d.branch){delete e.archivedUrls;delete e.archivedPlan;}
 Object.assign(e,d);
 if(!closed(d)){
  tracking(e,isDtsCancelled(d.status)?'已停止':'待核实','尚未核实 DTS 关闭，暂停生成、确认和复用。');
 }else{
  tracking(e,'待核实',e.working?'等待识别完成。':!e.module||e.module==='无法确定'||!e.version||!e.branch?
   '请先确认业务模块、问题版本和目标分支。':'正在核对本轮合入证据。');
 }
 return e;
}
function ready(e:Entry){
 return closed(e)&&!e.working&&!!e.module&&e.module!=='无法确定'&&!!e.version&&!!e.branch;
}
function publish(e:Entry,checked:number){
 e.group=e.decision;e.reason='';e.checked=checked;
 e.label={draft:'待确认',ignored:'已忽略',confirmed:'已确认'}[e.decision];
}
function expired(e:Entry){return e.group!=='tracking'&&(e.checked??0)<Date.now()-freshness;}
function output(e:Entry,busy:boolean){
 const {id,title,module,type,version,branch,status,ticket,revision,rev,cycle,history,mrs,previous}=e;
 const stale=expired(e);
 return {id,title,module,type,version,branch,status,ticket,revision,rev,cycle,history,mrs,previous,busy,
  group:stale?'tracking':e.group,label:stale?'待核实':e.label,reason:stale?missing:e.reason,
  ...e.summary??{solution:'',adoption:'',compare:[],notes:[]}};
}
function published(row:ReturnType<typeof output>){
 return {...row,previous:[],notes:row.notes.filter(n=>n.take)};
}
function evidence(store:TaskStore,e:Entry){
 const plan=experiencePlanKey(store,e.id,e.branch,e.version,e.archivedPlan);
 return createHash('sha256').update(JSON.stringify([e.id,e.cycle,e.version,e.branch,e.title,e.ticket,e.solution,
  e.module,e.type,e.corrections,plan,e.mrs.map(m=>[identity(m),m.sha,m.url,m.diff]).sort()])).digest('hex');
}

// Called before the run and its proposal are removed in the same transaction.
// Keep only its fingerprint and verified MR link. Every refresh still checks DTS and CodeHub.
export function preserveTrackedExperience(store:TaskStore,run:Pick<Run,'id'|'seq'|'branch'|'url'>){
 const e=store.getRecord<Entry>(domain,run.id);
 if(!e||e.id!==run.id||e.branch!==run.branch||e.decision!=='confirmed'||!e.summary||!ready(e)||
    !e.mrs.length||e.mrs.some(m=>m.branch!==e.branch||!m.merged||!m.sha||!m.diff.trim())||e.key!==evidence(store,e))return;
 const plan=experiencePlan(store,e.id,e.branch,e.version);
 const url=run.url?.replace(/^http:/,'https:').replace('/-/merge_requests/','/merge_requests/').replace(/\/$/,'');
 const linked=url&&e.mrs.some(m=>m.url===url);
 if(plan?.seq!==run.seq&&!linked)return;
 if(plan?.seq===run.seq)e.archivedPlan=experiencePlanKey(store,e.id,e.branch,e.version);
 if(linked)e.archivedUrls=[...new Set([...(e.archivedUrls??[]),url])];
 // Invalidate any outstanding read without changing the approved lesson or its freshness.
 e.approval??=e.revision;
 e.revision=randomUUID();
 store.putRecord(domain,e.id,e);
}

export function experienceRoutes(app:FastifyInstance,store:TaskStore,deps:Dependencies){
 const get=(id:string)=>store.getRecord<Entry>(domain,id);
 // Deleting experience is independent of deleting a ticket. Remember only the
 // DTS number so a refresh, a late worker or a restart cannot recreate it.
 const removed=new Set(store.records<{id:string}>(removedDomain).map(row=>row.id));
 const lifetime=new AbortController(),{signal}=lifetime;
 // Until DTS closes a ticket, issue-data is its only persistent home. Keep a
 // generation token to discard stale batch responses after edits or deletion.
 const open=new Map<string,string>();
 const current=(id:string)=>open.get(id)??get(id)?.revision;
 const pending=new Map<string,boolean>(),running=new Set<string>();
 let worker:Promise<void>|undefined;
 const busy=(id:string)=>pending.has(id)||running.has(id);
 function watch(id:string,status:string){
  if(isDtsCancelled(status))open.delete(id);
  else open.set(id,randomUUID());
 }
 function save(e:Entry){
  if(signal.aborted||removed.has(e.id))return;
  const before=get(e.id);
  if(!closed(e)&&!e.closureSeen&&!e.rev&&e.cycle===1&&!e.attempt){
   if(before)store.deleteRecord(domain,e.id);
   watch(e.id,e.status);
   return;
  }
  open.delete(e.id);
  if(before&&JSON.stringify({...before,checked:0})===JSON.stringify({...e,checked:0})){
   if(before.checked!==e.checked)store.putRecord(domain,e.id,e);
   return;
  }
  e.revision=randomUUID();
  store.putRecord(domain,e.id,e);deps.changed();
 }
 function local(id:string){
  if(!idSchema.safeParse(id).success||removed.has(id))return;
  const d=deps.describe(id);
  if(!d)return;
  const before=get(id);
  const e=observe(store,d,before);
  save(e);
  if(ready(e))enqueue([id]);
 }
 function failure(id:string,revision:string,e=get(id)){
  if(!e||current(id)!==revision||signal.aborted)return;
  if(!e.history[0]?.endsWith('回查失败，暂停使用'))history(e,'回查失败，暂停使用');
  tracking(e,'待核实',missing);save(e);
 }
 async function check(id:string,revision:string,call:Call,row:Raw,checked:number,retry:boolean,confirm=false){
  const previous=get(id);
  if(current(id)!==revision||signal.aborted)return;
  const d=deps.describe(id,row,previous);
  if(!d)throw Error();
  if(current(id)!==revision)return;
  const e=observe(store,d,previous);
  if(!ready(e)){save(e);return;}
  if(!previous){
   save(e);
   revision=e.revision;
  }
  const urls=store.db.prepare(`SELECT json_extract(payload,'$.url') AS url FROM domain_records
   WHERE domain='issue-fix' AND json_extract(payload,'$.id')=? AND json_extract(payload,'$.branch')=?`)
   .all(id,e.branch).map(r=>String(r.url||'')).filter(Boolean);
  let list:ExperienceMr[];
  const known=[...new Set([...urls,...e.archivedUrls??[]])];
  try{list=await (deps.mrs??experienceMrs)(call,{id,branch:e.branch,known},signal);}
  catch{failure(id,revision,e);return;}
  if(signal.aborted||current(id)!==revision)return;
  e.mrs=list.filter(m=>m.branch===e.branch&&!e.excluded.includes(identity(m)));
  e.seen=[...new Set([...e.seen,...e.mrs.filter(m=>m.merged).map(identity)])];
  if(!e.mrs.length||e.mrs.some(m=>!m.merged)){
   tracking(e,'待合入','等待当前版本的修复 MR 全部合入。提交或关闭 MR 不代表已合入。');save(e);return;
  }
  if(e.mrs.some(m=>!m.sha||!m.diff.trim())){failure(id,revision,e);return;}
  let key=evidence(store,e);
  if(key===e.key&&e.summary){publish(e,checked);save(e);return;}
  if(e.key!==key){
   if(e.summary)history(e,'合入证据或单据内容变化，旧版经验暂停使用');
   const archived=e.archivedPlan;
   retire(e);
   if(archived)key=evidence(store,e);
   e.key=key;
  }
  if(confirm){save(e);enqueue([id]);return;}
  if(e.attempt&&!retry){
   tracking(e,'待核实','上次总结失败或中断，请单独回查本单后重新生成。');save(e);return;
  }
  e.attempt='running';tracking(e,'生成中','正在根据问题单和实际合入差异生成草稿。');save(e);
  const {title,ticket,module,type,version,branch,status,solution,corrections,mrs}=e;
  try{
   const summary=await (deps.summarize??summarizeExperience)(store,{id,title,ticket,module,type,version,branch,status,solution,corrections,mrs,excludedPlan:e.excludedPlan??''},signal);
   if(signal.aborted||get(id)?.revision!==e.revision)return;
   if(evidence(store,e)!==key){enqueue([id]);return;}
   // Only a reviewer can widen applicability. A fresh generation never
   // inherits a previous approval or an applicability hint from the model.
   e.summary={...summary,notes:summary.notes.map(({versionScope:_,allModules:__,...draft})=>draft)};
   e.attempt='';e.rev++;publish(e,checked);history(e,'已按本轮合入差异生成草稿 V'+e.rev+'，等待用户确认');
  }catch{
   if(signal.aborted||get(id)?.revision!==e.revision)return;
   e.attempt='failed';tracking(e,'待核实','总结失败，请单独回查本单后重新生成。');history(e,'生成失败，等待人工处理');
  }
  save(e);
 }
 async function batch(ids:string[],retry:Set<string>,confirm=false){
  const revisions=new Map(ids.map(id=>[id,current(id)??'']));
  try{
   const call=await deps.connect();
   let checked=Date.now();
   let details=await deps.details(call,ids);
   for(const [id,revision] of revisions){
    if(signal.aborted)return;
    // Reading MR diffs and generating a summary for an earlier ticket may take minutes.
    if(Date.now()-checked>60_000){
     checked=Date.now();
     details=await deps.details(call,ids.slice(ids.indexOf(id)));
    }
    const row=details.get(id);
    if(!row){failure(id,revision);continue;}
    try{await check(id,revision,call,row,checked,retry.has(id),confirm);}
    catch{failure(id,revision);}
   }
  }catch{for(const [id,revision] of revisions)failure(id,revision);}
 }
 async function drain(){
  while(pending.size&&!signal.aborted){
   const ids=[...pending.keys()].filter(id=>!running.has(id)).slice(0,20);
   if(!ids.length)return;
   const retry=new Set(ids.filter(id=>pending.get(id)));
   for(const id of ids){pending.delete(id);running.add(id);}
   try{await batch(ids,retry);}finally{for(const id of ids)running.delete(id);}
  }
 }
 async function verify(id:string){
  running.add(id);
  try{await batch([id],new Set(),true);}finally{running.delete(id);pump();}
 }
 function pump(){
  if(worker||signal.aborted||![...pending.keys()].some(id=>!running.has(id)))return;
  worker=Promise.resolve().then(drain).catch(()=>app.log.error('问题单经验回查失败')).finally(()=>{worker=undefined;pump();});
 }
 function enqueue(ids:string[],retry=false){
  for(const id of ids)if(idSchema.safeParse(id).success&&!removed.has(id))pending.set(id,retry||!!pending.get(id));
  pump();
 }
 function refresh(exclude=new Set<string>()){
  const ids=store.db.prepare("SELECT id FROM domain_records WHERE domain=? AND json_extract(payload,'$.label')<>'已停止'").all(domain);
  enqueue([...open.keys(),...ids.map(r=>String(r.id))].filter(id=>!busy(id)&&!exclude.has(id)));
 }
 function remove(id:string){
  // The Knowledge Center owns drafts and user decisions independently of the local inbox.
  if(get(id)?.rev)return;
  open.delete(id);pending.delete(id);store.deleteRecord(domain,id);
 }
 function brief(){
  const rows=store.db.prepare(`SELECT id,json_extract(payload,'$.status') AS status,json_extract(payload,'$.code') AS code,
   json_extract(payload,'$.label') AS label,json_extract(payload,'$.group') AS state,json_extract(payload,'$.checked') AS checked
   FROM domain_records WHERE domain=?`).all(domain);
  return rows.filter(r=>isDtsClosed(String(r.status??''),String(r.code??''))).map(r=>{
   const stale=r.state!=='tracking'&&Number(r.checked??0)<Date.now()-freshness;
   return {id:String(r.id),label:stale?'待核实':String(r.label),group:stale?'tracking':String(r.state)};
  });
 }
 for(const e of store.records<Entry>(domain)){
  // Pre-upgrade entries could be approved during testing. Preserve user notes
  // for reference, but require a fresh draft and approval after actual closure.
  if(!closed(e)&&!e.closureSeen){
   if(e.summary){
    retire(e);history(e,'旧版经验尚未核实关闭，关闭后重新总结');
   }
   tracking(e,isDtsCancelled(e.status)?'已停止':'待核实',missing);save(e);
  }
  if(e.attempt==='running'){
   e.attempt='failed';tracking(e,'待核实','上次总结已中断，请单独回查本单后重新生成。');save(e);
  }
 }
 // Restore open IDs using DTS fields alone. Rebuilding every recognition
 // context at startup would compile the same module rules once per ticket.
 const inbox=store.db.prepare(`SELECT id,json_extract(payload,'$.status') AS status,
  json_extract(payload,'$.statusCode') AS code FROM domain_records WHERE domain='issue-data'`).all();
 open.clear();
 for(const row of inbox){
  const id=String(row.id);
  if(!idSchema.safeParse(id).success||removed.has(id))continue;
  const status=String(row.status??''),code=String(row.code??''),previous=get(id);
  if(previous){
   if(previous.status!==status||previous.code!==code)local(id);
  }else if(isDtsClosed(status,code))local(id);
  else watch(id,status);
 }
 const timer=setInterval(refresh,5*60_000);
 timer.unref();
 app.addHook('onClose',async()=>{clearInterval(timer);lifetime.abort();pending.clear();await worker;});
 const path='/api/issues/experience';
 const items=()=>store.records<Entry>(domain).filter(closed).map(e=>output(e,busy(e.id)));
 app.get(path,async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  const query=z.object({brief:z.literal('1').optional(),confirmed:z.literal('1').optional()}).parse(req.query);
  if(query.brief)return {items:brief().filter(row=>!query.confirmed||row.group==='confirmed')};
  const rows=items();
  return {items:query.confirmed?rows.filter(row=>row.group==='confirmed').map(published):rows};
 });
 app.patch(path+'/:id',async req=>{
  const params=z.object({id:idSchema}).safeParse(req.params),input=update.safeParse(req.body);
  if(!params.success||!input.success)throw Object.assign(Error('请核对经验内容、阶段、适用业务和版本，移除敏感信息。'),{statusCode:400});
  const {id}=params.data,{revision,index,...fields}=input.data;
  function currentNote(){
   const entry=get(id);
   if(!entry||entry.revision!==revision||busy(id)||entry.group!=='confirmed'||!closed(entry)||expired(entry))throw conflict();
   const target=entry.summary?.notes.filter(n=>n.take)[index];
   if(!target)throw conflict();
   return {entry,target};
  }
  currentNote();
  await verify(id);
  const {entry,target}=currentNote();
  Object.assign(target,fields);
  entry.approval=randomUUID();
  history(entry,'用户编辑了一条经验，适用业务：'+(fields.allModules?'全部业务':entry.module));
  save(entry);
  return {item:published(output(entry,false))};
 });
 app.delete(path+'/:id',async req=>{
  const params=z.object({id:idSchema}).safeParse(req.params),input=removal.safeParse(req.body);
  if(!params.success||!input.success)throw Object.assign(Error('请核对问题单号和经验版本。'),{statusCode:400});
  const {id}=params.data,{index,revision}=input.data;
  const entry=get(id);
  if(!entry||entry.revision!==revision)throw conflict();
  if(index!==undefined){
   if(!entry.summary||!closed(entry)||entry.group!=='confirmed'||expired(entry))throw conflict();
   // The UI indexes the published notes only. Preserve any unselected notes
   // in the review, but retire the approval used by old analysis snapshots.
   const selected=entry.summary.notes.filter(n=>n.take);
   const target=selected[index];
   if(!target)throw conflict();
   if(selected.length>1){
    entry.summary.notes=entry.summary.notes.filter(n=>n!==target);
    entry.approval=randomUUID();
    history(entry,'用户删除一条经验，保留 '+(selected.length-1)+' 条已确认经验');
    save(entry);
    return {id,item:published(output(entry,busy(id)))};
   }
  }
  store.db.exec('BEGIN IMMEDIATE');
  try{
   store.putRecord(removedDomain,id,{id});
   store.deleteRecord(domain,id);
   store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
  removed.add(id);open.delete(id);pending.delete(id);
  deps.changed();
  return {id};
 });
 app.post(path+'/refresh',async req=>{
  const {id}=z.object({id:idSchema.optional()}).strict().parse(req.body);
  if(id){
   if(!current(id)||busy(id))throw conflict();
   enqueue([id],true);
  }else refresh();
  return {items:items()};
 });
 app.post(path+'/:id/review',async req=>{
  const {id}=z.object({id:idSchema}).parse(req.params);
  const input=review.safeParse(req.body);
  if(!input.success)throw Object.assign(Error('请核对经验内容、适用业务和版本。'),{statusCode:400});
  const {action,notes,revision}=input.data;
  const initial=get(id);
  if(!initial||!closed(initial)||initial.revision!==revision||busy(id)||!initial.summary||initial.group==='tracking'||
    (action==='edit')===(initial.group==='draft'))throw conflict();
  if(action==='confirm'){
   if(!notes?.some(n=>n.take)||notes.some((n,i)=>n.take&&!n.text||n.source!==(initial.summary?.notes[i]?.source??'用户补充')||
    experienceText(n.text,420)!==n.text))throw Object.assign(Error('请检查经验内容、来源和勾选状态。'),{statusCode:400});
   await verify(id);
  }
  const e=get(id);
  if(!e||!closed(e)||!e.summary||e.revision!==revision||e.group==='tracking'||action==='confirm'&&(expired(e)||busy(id)))throw conflict();
  if(action==='confirm'&&notes){
   // Older clients send the complete list but omit versionScope. The
   // revision and source checks above bind each index to the original note.
   const previous=e.summary.notes;
   e.summary.notes=notes.map((n,i)=>{
    const prior=previous[i]?.versionScope;
    return n.versionScope===undefined&&prior!==undefined?{...n,versionScope:prior}:n;
   });
   e.approval=randomUUID();
  }
  else delete e.approval;
  e.decision=action==='confirm'?'confirmed':action==='skip'?'ignored':'draft';
  publish(e,e.checked);
  history(e,action==='confirm'?'用户确认 V'+e.rev+'，收录 '+notes?.filter(n=>n.take).length+' 条经验':
   action==='skip'?'用户忽略本单，不参与复用':'恢复草稿，重新确认前暂停使用');
  save(e);
  return {item:output(e,false)};
 });
 return {local,refresh,remove,labels:()=>new Map(brief().map(r=>[r.id,r.label]))};
}
