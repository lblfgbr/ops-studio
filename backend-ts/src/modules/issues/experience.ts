import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import type {client} from '../autout/dts.js';
import {experienceText} from './experience-evidence.js';
import {experiencePlanKey,summarizeExperience} from './experience-model.js';
import {experienceMrs} from './experience-source.js';
import {experienceDomain as domain,freshness} from './experience-recall.js';
import type {ExperienceInput,ExperienceMr,ExperienceNote,ExperienceSummary} from './experience-types.js';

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
 developed:boolean;advanced:boolean;seen:string[];excluded:string[];mrs:ExperienceMr[];
 key:string;summary:ExperienceSummary|null;decision:State;attempt:'running'|'failed'|'';
 approval?:string;group:State|'tracking';label:string;reason:string;checked:number;
};
const idSchema=z.string().regex(/^DTS\d{5,24}$/);
const note=z.object({kind:z.enum(['正向','负向']),stage:z.enum(['模块识别','类型判断','问题解决']),
 text:z.string().trim().max(420),source:z.string().trim().min(1).max(240),take:z.boolean()}).strict();
const review=z.object({revision:z.uuid(),action:z.enum(['confirm','skip','edit']),notes:z.array(note).max(20).optional()}).strict();
const conflict=()=>Object.assign(Error('单据、合入证据或经验草稿已变化，请刷新后核对。'),{statusCode:409});
const missing='DTS 状态或合入差异未核实，暂停生成、确认和复用。';
// A merge still belongs to the old cycle if CodeHub later fills in a missing commit SHA.
const identity=(m:ExperienceMr)=>JSON.stringify([m.repo,m.iid,m.branch]);
function phase(d:Description){
 const name=d.status.trim();
 if(['已撤销','撤销','已取消','已作废','作废'].includes(name))return 'cancel';
 if(d.code==='DTS009'||['DTS009','开发人员实施修改','开发人员修改','开发处理中','退回开发','开发修改中'].includes(name))return 'dev';
 if(d.code==='DTS001')return 'unknown';
 if(['待验证','待测试','待回归','回归验证','验证中','回归测试','验证通过','已解决','已验证','关闭','已关闭','测试人员验证','测试人员回归验证','测试人员实施验证','问题提交人验证','提交人验证','问题单验证','确认关闭','待关闭'].includes(name))return 'next';
 return 'unknown';
}
function history(e:Entry,message:string){
 e.history=[new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+' · '+message,...e.history].slice(0,40);
}
function tracking(e:Entry,label:string,reason:string){
 e.group='tracking';e.label=label;e.reason=reason;e.checked=0;
}
function retire(e:Entry){
 if(e.summary)e.previous=e.summary.notes;
 delete e.approval;e.summary=null;e.key='';e.attempt='';e.decision='draft';
}
function observe(store:TaskStore,d:Description,old?:Entry):Entry{
 const e:Entry=old??{...d,cycle:1,rev:0,revision:'',history:[],previous:[],developed:false,advanced:false,
  seen:[],excluded:[],mrs:[],key:'',summary:null,decision:'draft',attempt:'',group:'tracking',label:'',reason:'',checked:0};
 const state=phase(d),last=old&&phase(old);
 if(!old||e.status!==d.status)history(e,'DTS · '+(d.status||'状态未知'));
 if(state==='dev'&&(e.advanced||last==='cancel')){
  e.excludedPlan=experiencePlanKey(store,e.id,e.branch,e.version);
  e.cycle++;
  e.excluded=[...new Set([...e.excluded,...e.seen])];
  e.seen=[];e.mrs=[];retire(e);e.advanced=false;
  history(e,'退回开发，上一轮经验停止复用');
 }
 Object.assign(e,d);
 if(state==='cancel'){
  retire(e);e.developed=false;
  tracking(e,'已停止','单据已撤销，停止复用。');
 }else if(state==='dev'){
  e.developed=true;
  tracking(e,e.cycle>1?'已退回':'待流转',e.cycle>1?'等待本轮修复合入并再次流转。':'仍在开发修改环节，已合入也需等待 DTS 流转。');
 }else if(state!=='next'||!e.developed){
  tracking(e,'待核实','尚未核实从开发修改进入后续环节，继续按单号跟踪。');
 }else{
  e.advanced=true;
  tracking(e,'待核实',e.working?'等待识别完成。':!e.module||e.module==='无法确定'||!e.version||!e.branch?
   '请先确认业务模块、问题版本和目标分支。':'正在核对本轮合入证据。');
 }
 return e;
}
function ready(e:Entry){
 return phase(e)==='next'&&e.developed&&!e.working&&!!e.module&&e.module!=='无法确定'&&!!e.version&&!!e.branch;
}
function publish(e:Entry,checked:number){
 e.group=e.decision;e.reason='';e.checked=checked;
 e.label={draft:'待确认',ignored:'已忽略',confirmed:'已确认'}[e.decision];
}
function expired(e:Entry){return e.group!=='tracking'&&e.checked<Date.now()-freshness;}
function output(e:Entry,busy:boolean){
 const {id,title,module,type,version,branch,status,ticket,revision,rev,cycle,history,mrs,previous}=e;
 const stale=expired(e);
 return {id,title,module,type,version,branch,status,ticket,revision,rev,cycle,history,mrs,previous,busy,
  group:stale?'tracking':e.group,label:stale?'待核实':e.label,reason:stale?missing:e.reason,
  ...e.summary??{solution:'',adoption:'',compare:[],notes:[]}};
}
function evidence(store:TaskStore,e:Entry){
 const plan=experiencePlanKey(store,e.id,e.branch,e.version);
 return createHash('sha256').update(JSON.stringify([e.id,e.cycle,e.version,e.branch,e.title,e.ticket,e.solution,
  e.module,e.type,e.corrections,plan,e.mrs.map(m=>[identity(m),m.sha,m.url,m.diff]).sort()])).digest('hex');
}

export function experienceRoutes(app:FastifyInstance,store:TaskStore,deps:Dependencies){
 const get=(id:string)=>store.getRecord<Entry>(domain,id);
 const lifetime=new AbortController(),{signal}=lifetime;
 const pending=new Map<string,boolean>(),running=new Set<string>();
 let worker:Promise<void>|undefined;
 const busy=(id:string)=>pending.has(id)||running.has(id);
 function save(e:Entry){
  if(signal.aborted)return;
  const before=get(e.id);
  if(before&&JSON.stringify({...before,checked:0})===JSON.stringify({...e,checked:0})){
   if(before.checked!==e.checked)store.putRecord(domain,e.id,e);
   return;
  }
  e.revision=randomUUID();
  store.putRecord(domain,e.id,e);deps.changed();
 }
 function local(id:string){
  const d=deps.describe(id);
  if(!d)return;
  const before=get(id);
  const e=observe(store,d,before);
  save(e);
  if(ready(e))enqueue([id]);
 }
 function failure(id:string,revision:string,e=get(id)){
  if(!e||get(id)?.revision!==revision||signal.aborted)return;
  if(!e.history[0]?.endsWith('回查失败，暂停使用'))history(e,'回查失败，暂停使用');
  tracking(e,'待核实',missing);save(e);
 }
 async function check(id:string,revision:string,call:Call,row:Raw,checked:number,retry:boolean,confirm=false){
  const previous=get(id);
  if(!previous||previous.revision!==revision||signal.aborted)return;
  const d=deps.describe(id,row,previous);
  if(!d)throw Error();
  const e=observe(store,d,previous);
  if(!ready(e)){save(e);return;}
  const urls=store.db.prepare(`SELECT json_extract(payload,'$.url') AS url FROM domain_records
   WHERE domain='issue-fix' AND json_extract(payload,'$.id')=? AND json_extract(payload,'$.branch')=?`)
   .all(id,e.branch).map(r=>String(r.url||'')).filter(Boolean);
  let list:ExperienceMr[];
  try{list=await (deps.mrs??experienceMrs)(call,{id,branch:e.branch,known:urls},signal);}
  catch{failure(id,revision,e);return;}
  if(signal.aborted||get(id)?.revision!==revision)return;
  e.mrs=list.filter(m=>m.branch===e.branch&&!e.excluded.includes(identity(m)));
  e.seen=[...new Set([...e.seen,...e.mrs.filter(m=>m.merged).map(identity)])];
  if(!e.mrs.length||e.mrs.some(m=>!m.merged)){
   tracking(e,'待合入','等待当前版本的修复 MR 全部合入。提交或关闭 MR 不代表已合入。');save(e);return;
  }
  if(e.mrs.some(m=>!m.sha||!m.diff.trim())){failure(id,revision,e);return;}
  const key=evidence(store,e);
  if(key===e.key&&e.summary){publish(e,checked);save(e);return;}
  if(e.key!==key){
   if(e.summary)history(e,'合入证据或单据内容变化，旧版经验暂停使用');
   retire(e);e.key=key;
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
   e.attempt='';e.summary=summary;e.rev++;publish(e,checked);history(e,'已按本轮合入差异生成草稿 V'+e.rev+'，等待用户确认');
  }catch{
   if(signal.aborted||get(id)?.revision!==e.revision)return;
   e.attempt='failed';tracking(e,'待核实','总结失败，请单独回查本单后重新生成。');history(e,'生成失败，等待人工处理');
  }
  save(e);
 }
 async function batch(ids:string[],retry:Set<string>,confirm=false){
  const revisions=new Map(ids.map(id=>[id,get(id)?.revision??'']));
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
 function pump(){
  if(worker||signal.aborted||![...pending.keys()].some(id=>!running.has(id)))return;
  worker=Promise.resolve().then(drain).catch(()=>app.log.error('问题单经验回查失败')).finally(()=>{worker=undefined;pump();});
 }
 function enqueue(ids:string[],retry=false){
  for(const id of ids)pending.set(id,retry||!!pending.get(id));
  pump();
 }
 function refresh(exclude=new Set<string>()){
  const ids=store.db.prepare("SELECT id FROM domain_records WHERE domain=? AND json_extract(payload,'$.label')<>'已停止'").all(domain);
  enqueue(ids.map(r=>String(r.id)).filter(id=>!busy(id)&&!exclude.has(id)));
 }
 function remove(id:string){
  // The Knowledge Center owns drafts and user decisions independently of the local inbox.
  if(get(id)?.rev)return;
  pending.delete(id);store.deleteRecord(domain,id);
 }
 function brief(){
  const rows=store.db.prepare(`SELECT id,json_extract(payload,'$.label') AS label,json_extract(payload,'$.group') AS state,json_extract(payload,'$.checked') AS checked
   FROM domain_records WHERE domain=?`).all(domain);
  return rows.map(r=>{
   const stale=!!r.checked&&Number(r.checked)<Date.now()-freshness;
   return {id:String(r.id),label:stale?'待核实':String(r.label),group:stale?'tracking':String(r.state)};
  });
 }
 for(const e of store.records<Entry>(domain)){
  if(e.attempt==='running'){
   e.attempt='failed';tracking(e,'待核实','上次总结已中断，请单独回查本单后重新生成。');save(e);
  }
 }
 for(const row of store.db.prepare("SELECT id FROM domain_records WHERE domain='issue-data'").all()){
  const id=String(row.id);
  if(idSchema.safeParse(id).success&&!get(id))local(id);
 }
 const timer=setInterval(refresh,5*60_000);
 timer.unref();
 app.addHook('onClose',async()=>{clearInterval(timer);lifetime.abort();pending.clear();await worker;});
 const path='/api/issues/experience';
 const items=()=>({items:store.records<Entry>(domain).map(e=>output(e,busy(e.id)))});
 app.get(path,async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  return z.object({brief:z.literal('1').optional()}).parse(req.query).brief?{items:brief()}:items();
 });
 app.post(path+'/refresh',async req=>{
  const {id}=z.object({id:idSchema.optional()}).strict().parse(req.body);
  if(id){
   if(!get(id)||busy(id))throw conflict();
   enqueue([id],true);
  }else refresh();
  return items();
 });
 app.post(path+'/:id/review',async req=>{
  const {id}=z.object({id:idSchema}).parse(req.params);
  const {action,notes,revision}=review.parse(req.body);
  const initial=get(id);
  if(!initial||initial.revision!==revision||busy(id)||!initial.summary||initial.group==='tracking'||
    (action==='edit')===(initial.group==='draft'))throw conflict();
  if(action==='confirm'){
   if(!notes?.some(n=>n.take)||notes.some((n,i)=>n.take&&!n.text||n.source!==(initial.summary?.notes[i]?.source??'用户补充')||
    experienceText(n.text,420)!==n.text))throw Object.assign(Error('请检查经验内容、来源和勾选状态。'),{statusCode:400});
   running.add(id);
   try{await batch([id],new Set(),true);}finally{running.delete(id);pump();}
  }
  const e=get(id);
  if(!e||!e.summary||e.revision!==revision||e.group==='tracking'||action==='confirm'&&(expired(e)||busy(id)))throw conflict();
  if(action==='confirm'&&notes){e.summary.notes=notes;e.approval=randomUUID();}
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
