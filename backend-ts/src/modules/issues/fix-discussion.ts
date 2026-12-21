import type {TaskStore} from '../../platform/store.js';
import type {Run} from './fixes.js';
import {publicSummary} from './fix-events.js';
import {evidenceText} from './agent-input.js';

type Turn={
 id:number;version:number;message:string;startedAt:string;start:number;endedAt?:string;end?:number;
 status:'running'|'stopped'|'interrupted'|'answered'|'planned'|'failed';
 reply?:string;plan?:NonNullable<Run['plan']>&{repo:string};
};
type History={
 turns:Turn[];held?:boolean;
 // Pin the scope before a draft exists. These fields stay local to the scheduler.
 binding?:string;scope?:{services:string[];logId?:string;fingerprint:string};
};
const domain='issue-fix-discussion';
const resume=/^(继续|继续分析|重新分析|接着分析)[。！!]*$/;

// Use the same public boundary as progress replay, including for legacy
// plans. Their signed proposal and approval binding remain untouched.
export function publicPlan(plan:NonNullable<Run['plan']>){
 const safe=(value:string)=>publicSummary(evidenceText(value));
 return {version:plan.version,baseSha:plan.baseSha,cause:safe(plan.cause),solution:safe(plan.solution),
  risks:safe(plan.risks),validation:safe(plan.validation),evidence:plan.evidence.map(safe),files:plan.files.map(safe)};
}
export function discussionHistory(store:TaskStore,latest:(seq:string)=>number){
 const read=(seq:string)=>store.getRecord<History>(domain,seq)??{turns:[]};
 const write=(seq:string,data:History)=>store.putRecord(domain,seq,data);
 function start(run:Run,message:string,held:boolean){
  const data=read(run.seq);
  const id=(run.discussionTurn??0)+1;
  data.turns.push({id,version:run.plan?.version??0,message:evidenceText(message),status:'running',
   start:latest(run.seq)+1,startedAt:new Date().toISOString()});
  data.held=held;
  run.discussionTurn=id;
  write(run.seq,data);
 }
 function finish(run:Run,status:Turn['status'],reply?:string){
  const data=read(run.seq),turn=data.turns.at(-1);
  if(!turn||turn.status!=='running'||turn.id!==run.discussionTurn)return;
  turn.end=latest(run.seq);
  turn.endedAt=new Date().toISOString();
  turn.status=status;
  if(status==='planned'&&run.plan){
   turn.plan={...publicPlan(run.plan),repo:run.repo};
   delete data.binding;delete data.scope;
  }
  if(reply)turn.reply=evidenceText(reply);
  write(run.seq,data);
 }
 // Only completed public turns go back to the model. Never include event
 // payloads, edit proposals, credentials or a duplicate of the current message.
 function context(seq:string,message:string){
  const prior=read(seq).turns.slice(-13,-1).reverse();
  // Explicit continuation can pick up the last unfinished request for this
  // version. Never revive a request already superseded by a newer plan.
  let continuation:string|undefined;
  if(resume.test(message)){
   continuation='';
   for(const t of prior){
    if(t.status==='planned')break;
    if((t.status==='stopped'||t.status==='interrupted')&&!resume.test(t.message)){
     continuation=t.message;break;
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
  return {本轮消息:message,接续要求:continuation,历史对话:history};
 }
 return {read,write,start,finish,context,remove:(seq:string)=>store.deleteRecord(domain,seq)};
}
