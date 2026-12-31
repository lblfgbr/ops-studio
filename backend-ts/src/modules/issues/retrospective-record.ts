import {createHash} from 'node:crypto';
import type {TaskStore} from '../../platform/store.js';
import type {ExperienceMr} from './experience-types.js';
import type {VersionScope} from './experience-versions.js';
import type {ReviewActivity} from './retrospective-activity.js';
import type {Finding,RetroContext} from './retrospective-model.js';

export const retrospectiveDomain='issue-retrospective';
export type ReviewItem=Finding&{take:boolean};
export type Review={
 activity?:ReviewActivity;previousTime?:string;sameAsPrevious?:boolean;
 revision:string;created:string;module:string;version:string;branch:string;plan?:RetroContext['plan'];
 rootCause?:string;manual?:string;mrs:(Pick<ExperienceMr,'url'|'repo'|'iid'|'sha'|'file'|'state'|'headSha'|'baseSha'>&Partial<Pick<ExperienceMr,'branch'|'merged'>>)[];
 solution:string;findings:ReviewItem[];replay?:string;
};
export type SavedReview={source:string;record:Review};
export const libraryDomain='issue-retrospective-experience';
export type LibraryNote={kind:string;stage:Finding['stage'];text:string;scope:string;allModules?:boolean;versionScope?:VersionScope};
export type LibraryEntry={
 id:string;title:string;module:string;version:string;source:string;seq:string|undefined;origin:string;
 revision:string;created:string;notes:LibraryNote[];archivedPlan?:RetroContext['plan'];
};
export const lessonText=({draft,scope}:ReviewItem)=>draft+'（适用范围：'+scope+'）';

export const skippedDomain='issue-retrospective-skipped';
export const decisionKey=(id:string,seq?:string)=>seq?id+':'+seq:id;
type Decision={id:string;seq?:string;decision:'confirmed'|'skipped'};

// A historical plan is bound to the actual input that was available on that run.
// Use the same joins for one review and the task list. Polling, publication
// status, discussion and UI state alone do not invalidate a decision.
const sourceFields=`t.payload AS ticket,r.payload AS run,p.payload AS plan,i.payload AS input`;
const sourceJoins=`JOIN domain_records t ON t.domain='issue-data' AND t.id=d.id
 LEFT JOIN domain_records r ON r.domain='issue-fix' AND r.id=d.seq
 LEFT JOIN domain_records p ON p.domain='issue-experience-plan' AND p.id=d.seq
 LEFT JOIN domain_records i ON i.domain='issue-fix-input' AND i.id=d.seq`;
function fingerprint(id:string,seq:string|undefined,row:Record<string,unknown>){
 const ticket:Record<string,unknown>=JSON.parse(String(row.ticket));
 if(ticket.ignored)return '';
 const {title,detail,feature,b,c,manual,targetBranch,localRevision,screenshotIds,imageSourceKey,ai}=ticket;
 const fields=[title,detail,feature,b,c,manual,targetBranch,localRevision,screenshotIds,imageSourceKey,ai];
 if(seq){
  if(!row.run)return '';
  const run:{id:string;seq:string;branch:string;plan?:unknown}=JSON.parse(String(row.run));
  if(run.id!==id||run.seq!==seq)return '';
  fields.push(run.branch,row.plan?JSON.parse(String(row.plan)):run.plan,row.input?JSON.parse(String(row.input)):undefined);
 }
 return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}
export function reviewSource(store:TaskStore,id:string,seq?:string){
 const row=store.db.prepare(`SELECT ${sourceFields} FROM (SELECT ? AS id,? AS seq) d ${sourceJoins}`).get(id,seq||null);
 return row?fingerprint(id,seq,row):'';
}

export function reviewDecisions(store:TaskStore){
 const result=new Map<string,Decision>();
 const rows=store.db.prepare(`SELECT d.*, ${sourceFields} FROM (
   SELECT domain,json_extract(payload,'$.id') AS id,json_extract(payload,'$.seq') AS seq,
    json_extract(payload,'$.source') AS source FROM domain_records WHERE domain IN (?,?)
  ) d ${sourceJoins}`).iterate(libraryDomain,skippedDomain);
 for(const row of rows){
  const id=String(row.id),seq=row.seq?String(row.seq):undefined;
  if(!row.source||fingerprint(id,seq,row)!==row.source)continue;
  const key=decisionKey(id,seq),decision=row.domain===libraryDomain?'confirmed':'skipped';
  // Skipping a new review preserves the existing published text. Confirming
  // again explicitly clears the skip for this task only.
  if(decision==='skipped'||!result.has(key))result.set(key,{id,...(seq?{seq}:{}),decision});
 }
 return [...result.values()];
}
