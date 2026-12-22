import {randomUUID} from 'node:crypto';
import type {TaskStore} from '../../platform/store.js';
import type {ReviewCandidate} from './fix-code.js';
import type {Run} from './fixes.js';
import {publicSummary} from './fix-events.js';
import {evidenceText} from './agent-input.js';

type Turn={
 id:number;version:number;message:string;startedAt:string;start:number;endedAt?:string;end?:number;
 status:'running'|'continued'|'stopped'|'interrupted'|'answered'|'planned'|'failed';
 reply?:string;plan?:NonNullable<Run['plan']>&{repo:string};
};
type History={
 turns:Turn[];held?:boolean;
 // Local only. Never return the unvalidated replacements with public turns.
 recovery?:{candidate:ReviewCandidate;instruction:string;retryable:boolean};
 // Pin the scope before a draft exists. These fields stay local to the scheduler.
 binding?:string;scope?:{services:string[];logId?:string;fingerprint:string};
};
const domain='issue-fix-discussion';
const resume=/^(继续|继续分析|重新分析|接着分析)[。！!]*$/;

// Use the same public boundary as progress replay, including for legacy
// plans. Their signed proposal and approval binding remain untouched.
export function publicPlan(plan:NonNullable<Run['plan']>){
 return {version:plan.version,baseSha:plan.baseSha,...plan.hasDesign?{hasDesign:true as const}:{},...publicAnalysis(plan)};
}
export function publicAnalysis(plan:Omit<NonNullable<Run['plan']>,'version'|'baseSha'>){
 const safe=(value:string)=>publicSummary(evidenceText(value));
 return {cause:safe(plan.cause),solution:safe(plan.solution),
  risks:safe(plan.risks),validation:safe(plan.validation),evidence:plan.evidence.map(safe),files:plan.files.map(safe)};
}
export function discussionHistory(store:TaskStore,latest:(seq:string)=>number){
 const read=(seq:string)=>store.getRecord<History>(domain,seq)??{turns:[]};
 const write=(seq:string,data:History)=>store.putRecord(domain,seq,data);
 function discard(seq:string){
  const data=read(seq);
  if(!data.recovery)return;
  delete data.recovery;
  write(seq,data);
 }
 function start(run:Run,message:string,held:boolean){
  const data=read(run.seq);
  const id=(run.discussionTurn??0)+1;
  data.turns.push({id,version:run.plan?.version??0,message:evidenceText(message),status:'running',
   start:latest(run.seq)+1,startedAt:new Date().toISOString()});
  data.held=held;
  run.discussionTurn=id;
  write(run.seq,data);
 }
 function finish(run:Run,status:Turn['status'],reply?:string,recovery?:History['recovery']){
  const data=read(run.seq),turn=data.turns.at(-1);
  if(!turn||turn.status!=='running'||turn.id!==run.discussionTurn)return;
  turn.end=latest(run.seq);
  turn.endedAt=new Date().toISOString();
  turn.status=status;
  if(status==='planned'&&run.plan){
   turn.plan={...publicPlan(run.plan),repo:run.repo};
   delete data.binding;delete data.scope;delete data.recovery;
  }
  if(recovery)data.recovery=recovery;
  if(reply)turn.reply=evidenceText(reply);
  write(run.seq,data);
 }
 // A continued segment belongs to the same request. Keep all its messages
 // together, including when explicitly resuming a manually stopped request.
 function context(seq:string){
  const turns=read(seq).turns;
  let index=turns.length;
  function takeGroup(){
   const end=index;
   do{index--;}while(index>0&&turns[index-1]?.status==='continued');
   return turns.slice(index,end).map(t=>t.message).filter(Boolean).join('\n');
  }
  const message=takeGroup(),start=index,prior=turns.slice(Math.max(0,index-12),index).reverse();
  let continuation:string|undefined;
  if(resume.test(turns[index]?.message??'')){
   continuation='';
   while(index>0){
    const {status}=turns[index-1]!;
    if(status==='planned')break;
    const request=takeGroup();
    if((status==='stopped'||status==='interrupted')&&!resume.test(request)){
     continuation=request;break;
    }
   }
  }
  let budget=24000;
  const history=[];
  for(const t of prior){
   const row={轮次:t.id,状态:t.status,消息:t.message,答复:t.reply,版本:t.plan?.version,
    仓库:t.plan?.repo,方案:t.plan?evidenceText(t.plan.solution).slice(0,1200):undefined};
   budget-=JSON.stringify(row).length;
   if(budget<0)break;
   history.unshift(row);
  }
  if(continuation!==undefined&&turns.length-start>1){
   // A user may add more details immediately after clicking send on “继续”.
   const extra=turns.slice(start+1).map(t=>t.message).join('\n');
   continuation=[continuation,extra].filter(Boolean).join('\n');
  }
  return {本轮消息:message,接续要求:continuation,历史对话:history};
 }
 return {read,write,start,finish,context,discard,remove:(seq:string)=>store.deleteRecord(domain,seq)};
}

// Each Pi invocation has its own inbox. A write to the local socket is not
// delivery. Only Pi's matching user message event acknowledges a supplement.
export function discussionInbox(){
 const pending=new Set<string>();
 let received=false;
 let publish:((message:string)=>void)|undefined;
 function subscribe(send:(message:string)=>void){
  publish=send;
  for(const message of pending)send(message);
  return ()=>{if(publish===send)publish=undefined;};
 }
 function append(text:string){
  const message='开发人员在当前分析中发来补充，请沿用已核实的进度，按先后顺序合并要求，冲突以最新消息为准。保持原有只读范围和单仓限制。'+
   '继续生成方案时请将追问的答复纳入依据，若明确要求只解释则仅返回 {"answer":"中文答复"}。\n'+
   JSON.stringify({消息编号:randomUUID(),本轮补充:text});
  pending.add(message);
  publish?.(message);
 }
 function acknowledge(message:string){
  if(pending.delete(message))received=true;
 }
 return {subscribe,append,acknowledge,received:()=>received,pending:()=>pending.size>0};
}
