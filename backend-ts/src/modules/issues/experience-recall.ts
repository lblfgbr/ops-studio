import type {TaskStore} from '../../platform/store.js';
import {isDtsClosed} from './dts-status.js';
import {libraryDomain,reviewSource,type LibraryEntry} from './retrospective-record.js';
import type {ExperienceNote} from './experience-types.js';

export const experienceDomain='issue-experience';
export const freshness=20*60_000;
type Scope={id:string;modules:string[];version:string;stage:ExperienceNote['stage']};
type LessonNote=Pick<ExperienceNote,'text'|'stage'|'allModules'|'versionScope'>&{kind:string};
type Lesson={id:string;module:string;sourceVersion:string;revision:string;title:string;notes:LessonNote[]};
export const lessonId=(id:string)=>id.startsWith('DTS')||id.startsWith('RETRO-');
export function confirmedLessons(store:TaskStore,scope:Scope){
 if(!scope.version?.trim())return [];
 // The stage, module and version must all match the same note. Sharing
 // across modules never implies sharing across releases, or vice versa.
 const modules=new Set(scope.modules.filter(Boolean));
 function eligible(note:LessonNote,module:string,sourceVersion:string){
  if(note.stage!==scope.stage||note.allModules!==true&&!modules.has(module)||!sourceVersion)return false;
  return note.versionScope==='all'||sourceVersion===scope.version;
 }
 // Select only the approved text. Neither code changes nor the ticket body leave governance.
 const rows=store.db.prepare(`SELECT id,json_extract(payload,'$.module') AS module,json_extract(payload,'$.version') AS version,
  json_extract(payload,'$.status') AS status,json_extract(payload,'$.code') AS code,
  coalesce(json_extract(payload,'$.approval'),json_extract(payload,'$.revision')) AS revision,json_extract(payload,'$.title') AS title,
  json_extract(payload,'$.summary.notes') AS notes FROM domain_records
  WHERE domain=? AND id<>? AND json_extract(payload,'$.group')='confirmed'
   AND json_extract(payload,'$.checked')>=?
   AND (json_extract(payload,'$.version')=?
    OR EXISTS (SELECT 1 FROM json_each(payload,'$.summary.notes') n WHERE json_extract(n.value,'$.versionScope')='all'))
   AND (json_extract(payload,'$.module') IN (SELECT value FROM json_each(?))
    OR EXISTS (SELECT 1 FROM json_each(payload,'$.summary.notes') n WHERE json_extract(n.value,'$.allModules')=1))
   ORDER BY updated_at DESC`)
  .all(experienceDomain,scope.id,Date.now()-freshness,scope.version,JSON.stringify(scope.modules));
 const lessons:Lesson[]=[];
 for(const row of rows){
  if(!isDtsClosed(String(row.status??''),String(row.code??'')))continue;
  const notes:ExperienceNote[]=JSON.parse(String(row.notes));
  const module=String(row.module??''),sourceVersion=String(row.version??'');
  const selected=notes.filter(n=>n.take&&eligible(n,module,sourceVersion));
  if(selected.length)lessons.push({id:String(row.id),module,sourceVersion,title:String(row.title),revision:String(row.revision),notes:selected});
 }
 // Explicit manual reviews have a separate identity and lifecycle. They never
 // grant approval to a DTS draft, even if the source issue is the same.
 const entries=store.db.prepare(`SELECT id,payload FROM domain_records
  WHERE domain=? AND id<>?
   AND (json_extract(payload,'$.version')=?
    OR EXISTS (SELECT 1 FROM json_each(payload,'$.notes') n WHERE json_extract(n.value,'$.versionScope')='all'))
   AND (json_extract(payload,'$.module') IN (SELECT value FROM json_each(?))
    OR EXISTS (SELECT 1 FROM json_each(payload,'$.notes') n WHERE json_extract(n.value,'$.allModules')=1))
   ORDER BY updated_at DESC`)
  .all(libraryDomain,scope.id,scope.version,JSON.stringify(scope.modules));
 for(const row of entries){
  const entry:LibraryEntry=JSON.parse(String(row.payload));
  const notes=entry.notes.filter(n=>eligible(n,entry.module,entry.version))
   .map(n=>({kind:n.kind,stage:n.stage,text:n.text+'（适用范围：'+n.scope+'）',...(n.allModules?{allModules:true}:{})}));
  if(notes.length&&entry.source&&reviewSource(store,entry.id,entry.seq)===entry.source)
   lessons.push({id:'RETRO-'+entry.id,module:entry.module,sourceVersion:entry.version,revision:entry.revision,title:entry.title,notes});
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
 return pool.flatMap(({id,title,module,sourceVersion,revision,notes})=>notes.flatMap(({kind,text,stage,allModules})=>{
  const terms=tokens(title+' '+text);
  let score=0;
  for(const key of keys)if(terms.has(key))score+=key.length>2?4:1;
  if(!score)return [];
  return [{score,documentId:id,name:id+' · '+kind+' · 来源版本 '+sourceVersion,sourceVersion,
   service:allModules?'全部业务':module,location:stage,excerpt:text,updatedAt:revision}];
 })).sort((a,b)=>b.score-a.score).map(({score:_,...ref})=>ref);
}
