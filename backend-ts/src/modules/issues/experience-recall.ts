import type {TaskStore} from '../../platform/store.js';
import {isDtsClosed} from './dts-status.js';
import type {ExperienceNote} from './experience-types.js';

export const experienceDomain='issue-experience';
export const freshness=20*60_000;
type Scope={id:string;modules:string[];version:string;stage:ExperienceNote['stage']};
type Lesson={id:string;module:string;revision:string;title:string;notes:ExperienceNote[]};
export function confirmedLessons(store:TaskStore,scope:Scope){
 if(!scope.version||!scope.modules.length)return [];
 // Select only the approved text. Neither code changes nor the ticket body leave governance.
 const rows=store.db.prepare(`SELECT id,json_extract(payload,'$.module') AS module,
  json_extract(payload,'$.status') AS status,json_extract(payload,'$.code') AS code,
  coalesce(json_extract(payload,'$.approval'),json_extract(payload,'$.revision')) AS revision,json_extract(payload,'$.title') AS title,
  json_extract(payload,'$.summary.notes') AS notes FROM domain_records
  WHERE domain=? AND id<>? AND json_extract(payload,'$.group')='confirmed'
   AND json_extract(payload,'$.checked')>=? AND json_extract(payload,'$.version')=?
   AND json_extract(payload,'$.module') IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC`)
  .all(experienceDomain,scope.id,Date.now()-freshness,scope.version,JSON.stringify(scope.modules));
 const lessons:Lesson[]=[];
 for(const row of rows){
  if(!isDtsClosed(String(row.status??''),String(row.code??'')))continue;
  const notes:ExperienceNote[]=JSON.parse(String(row.notes));
  const selected=notes.filter(n=>n.take&&n.stage===scope.stage);
  if(selected.length)lessons.push({id:String(row.id),module:String(row.module),title:String(row.title),revision:String(row.revision),notes:selected});
 }
 return lessons;
}
function tokens(text:string){
 const words=new Set<string>();
 for(const [s] of text.toLowerCase().matchAll(/[a-z0-9_]{2,}|[\p{Script=Han}]{2,}/gu)){
  if(/^[a-z0-9_]/.test(s)){words.add(s);continue;}
  for(let i=1;i<s.length;i++)words.add(s.slice(i-1,i+1));
 }
 for(const word of ['问题','异常','处理','出现','需要','请求','情况','无法','进行','系统'])words.delete(word);
 return words;
}
export function rankLessons(pool:Lesson[],query:string){
 const keys=tokens(query);
 return pool.flatMap(({id,title,module,revision,notes})=>notes.flatMap(({kind,text,stage})=>{
  const terms=tokens(title+' '+text);
  let score=0;
  for(const key of keys)if(terms.has(key))score+=key.length>2?4:1;
  if(!score)return [];
  return [{score,documentId:id,name:id+' · '+kind,service:module,location:stage,excerpt:text,updatedAt:revision}];
 })).sort((a,b)=>b.score-a.score).map(({score:_,...ref})=>ref);
}
