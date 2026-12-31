import type {TaskStore} from '../../platform/store.js';
import type {osmuRoutes} from '../osmu/jobs.js';
import {unpackArchive,unpackBudget} from '../osmu/unpack.js';
import {resolveSkills,skillFiles,skillIds,skillMarkdown,type SkillRef} from '../skills/skills.js';
import {evidenceText} from './agent-input.js';
import {experienceText} from './experience-evidence.js';
import type {Run} from './fixes.js';
import type {RetroContext} from './retrospective-model.js';

type Input=Pick<RetroContext,'id'|'module'|'plan'>;
export type RetrospectiveMaterialOptions={
 osmu?:Pick<ReturnType<typeof osmuRoutes>,'evidenceArchives'>|undefined;
 currentScope?:((id:string)=>{environmentId?:number|undefined;occurredAt?:string|undefined})|undefined;
 clues?:readonly string[];
};
type Skill={id:string;title:string;version:string;origin:string;body:string;references:{name:string;body:string}[]};
type LogLine={service:string;file:string;line:number;text:string};
type LogFile={service:string;file:string;body:string};
type Materials={
 skills:Skill[];logs:LogLine[];notes:string[];check:()=>void;search?:(keyword:string)=>string;
 defaultSkills?:boolean;
 logScope?:{product:string;files:number;services:number;partial:boolean;exhausted:()=>boolean};
};
const clean=(value:string,limit:number)=>evidenceText(experienceText(value,value.length)).slice(0,limit).trim();
const changed=()=>Error('本次复盘使用的任务资料已变更，请重新复盘');

function selectedSkills(store:TaskStore,refs:SkillRef[],notes:string[],fallback:boolean){
 const skills:Skill[]=[];
 let omitted=false;
 // Explicit [] means the analyst opted out, including for module defaults.
 const limit=Math.floor(9998/Math.max(1,Math.min(12,refs.length)))-1;
 for(const ref of refs.slice(0,12)){
  if(!skillIds.safeParse([ref.id]).success||!/^1\.\d{1,12}$/.test(ref.version)){omitted=true;continue;}
  try{
   const files=skillFiles(store,ref);
   const text=skillMarkdown(store,ref);
   const body=clean(text,Math.min(5500,Math.floor(limit*(files.length?0.55:0.8))));
   const skill:Skill={id:ref.id,title:clean(ref.title,100),version:ref.version,origin:clean(ref.origin,20),body,references:[]};
   if(!body||JSON.stringify(skill).length>limit){omitted=true;continue;}
   if(body.length<text.trim().length)omitted=true;
   for(const f of files){
    // A Skill package may also contain scripts and binary assets. Review
    // only the instructions and text references, never run packaged code.
    if(f.encoding||!/[.](?:md|txt|rst|markdown)$/i.test(f.name)){omitted=true;continue;}
    const space=limit-JSON.stringify(skill).length;
    if(space<100){omitted=true;break;}
    const file={name:clean(f.name,240),body:clean(f.body,Math.min(1600,space-64))};
    if(file.name!==f.name||!file.body||JSON.stringify(file).length+1>space){omitted=true;continue;}
    if(file.body.length<f.body.trim().length)omitted=true;
    skill.references.push(file);
   }
   skills.push(skill);
  }catch{omitted=true;} // A removed snapshot is never replaced by a newer version.
 }
 if(skills.length)notes.push(fallback?'无原任务 Skill 记录，本次使用当前问题单默认 Skill '+skills.length+' 个':
  '按原任务版本加载 Skill '+skills.length+' 个');
 if(omitted||refs.length>12)notes.push('部分 Skill 或参考资料不可用或仅提供摘录');
 return skills;
}

const logName=/(?:\.(?:log|txt|out|trace|jsonl)|^(?:messages|syslog|stdout|stderr))(?:[._-][\d._-]+)?$/i;
function decode(bytes:Buffer,clipped:boolean){
 const bom=bytes.length>=2?bytes.readUInt16BE(0):0;
 for(const encoding of bom===0xfffe?['utf-16le']:bom===0xfeff?['utf-16be']:['utf-8','gb18030']){
  try{
   let text=new TextDecoder(encoding,{fatal:true}).decode(bytes,{stream:clipped});
   if(/[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(text))return '';
   if(clipped)text=text.slice(0,text.lastIndexOf('\n')+1);
   // Redact a whole PEM block before extracting individual lines. Keep numbering intact.
   return text.replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gi,
    block=>block.replace(/[^\n]/g,' '));
  }catch{/* Try the legacy log encoding. */}
 }
 return '';
}

// Files and search terms are data only. No path or expression from a model
// is passed to a filesystem API, a shell, or a regular expression engine.
function matching(files:LogFile[],keys:string[],limit:number){
 const lines:LogLine[]=[];
 let remaining=limit-2,candidates=0;
 for(const {service,file,body} of files){
  for(let start=0,line=1;start<body.length;line++){
   const end=body.indexOf('\n',start);
   const raw=body.slice(start,end===-1?body.length:end).trim();
   start=end===-1?body.length:end+1;
   if(!raw||raw.length>4096)continue;
   const lower=raw.toLowerCase();
   if(!keys.some(k=>lower.includes(k)))continue;
   if(++candidates>200)return lines;
   // Remove addresses and discard credential lines before taking excerpts.
   // Require a second match so a hidden value cannot be queried as a hit.
   const safe=clean(raw,raw.length),folded=safe.toLowerCase();
   const index=Math.min(...keys.map(k=>folded.indexOf(k)).filter(i=>i>=0));
   if(!Number.isFinite(index))continue;
   const from=Math.max(0,index-100);
   const text=(from?'…':'')+safe.slice(from,from+320)+(safe.length>from+320?'…':'');
   const row={service,file,line,text},size=JSON.stringify(row).length+1;
   if(size>remaining||lines.length>=18)return lines;
   lines.push(row);remaining-=size;
  }
 }
 return lines;
}

export async function retrospectiveMaterials(store:TaskStore,input:Input,signal:AbortSignal,
 options:RetrospectiveMaterialOptions={}):Promise<Materials>{
 signal.throwIfAborted();
 const {id,module,plan}=input,{osmu,currentScope}=options;
 const readRun=()=>{
  if(!plan)return;
  const run=store.getRecord<Run>('issue-fix',plan.seq);
  if(!run||run.id!==id||run.seq!==plan.seq)throw changed();
  return run;
 };
 const run=readRun(),notes:string[]=[];
 // The catalogue lazily seeds its built-in MR Skill. An old task without
 // any Skill catalogue should not need a bundled file or mutate the store.
 const selected=()=>store.db.prepare("SELECT 1 FROM domain_records WHERE domain='skill-library' LIMIT 1").get()?
  resolveSkills(store,'issue',module):[];
 const refs=run?.skills??selected();
 const skills=selectedSkills(store,refs,notes,run?.skills===undefined);
 const check=()=>{
  signal.throwIfAborted();
  if(JSON.stringify(readRun()?.skills??selected())!==JSON.stringify(refs))throw changed();
 };
 const result:Materials={skills,notes,logs:[],check,defaultSkills:run?.skills===undefined};
 const job=run?.osmu,scope=job?.archives;
 // Only archives explicitly bound as evidence are eligible. Standalone jobs,
 // manual uploads and the aggregate gateway cannot supply historical originals.
 if(!plan||run?.workspaceVersion!==2||!job||!scope?.services.length||!osmu?.evidenceArchives||!currentScope){
  notes.push('未读取原始日志。仅可使用当时保留且仍可用的摘要');
  return result;
 }
 const owner={id,seq:plan.seq,workspaceVersion:2} as const;
 const allowed=()=>{
  const current=readRun(),settings=store.getRecord<{logs:boolean}>('issue-analysis','settings');
  const actual=currentScope(id);
  if(settings&&!settings.logs||actual.environmentId!==scope.environmentId||actual.occurredAt!==scope.occurredAt||
     current?.workspaceVersion!==2||JSON.stringify(current.osmu)!==JSON.stringify(job))throw changed();
  return osmu.evidenceArchives(job.jobId,owner,job.product,scope.services);
 };
 const files:LogFile[]=[];
 const budget=unpackBudget(),capacity=16*1024*1024;
 let space=capacity,lines=200000,partial=false;
 try{
  const archives=allowed();
  const services=archives.map(a=>a.service);
  if(!services.length||services.some(s=>!scope.services.includes(s)))throw changed();
  partial=services.length<scope.services.length;
  const validate=()=>{
   check();
   if(JSON.stringify(allowed().map(a=>a.service))!==JSON.stringify(services))throw changed();
  };
  const cap=Math.ceil(capacity/services.length);
  for(const archive of archives){
   signal.throwIfAborted();
   if(!space||!lines||files.length>=512){partial=true;break;}
   const service=clean(archive.service,128);
   if(!service||service!==archive.service){partial=true;continue;}
   let data:Buffer;
   try{data=await archive.read(signal);}
   catch{signal.throwIfAborted();partial=true;continue;}
   let left=cap;
   await unpackArchive(data,signal,async(path,bytes)=>{
    const file=path.split('/').at(-1)!;
    if(!logName.test(file)||!left||!space||!lines||files.length>=512||file.length>128||
       clean(file,128)!==file||/(?:password|passwd|credential|secret|private[-_ ]?key|token|cookie)/i.test(path)){partial=true;return;}
    const size=Math.min(left,space,bytes.length);
    let body=decode(bytes.subarray(0,size),size<bytes.length);
    left-=size;space-=size;
    if(!body){partial=true;return;}
    if(size<bytes.length)partial=true;
    // Bound repeated literal searches even for many short lines.
    let end=-1;
    while(lines&&(end=body.indexOf('\n',end+1))>=0)lines--;
    if(!lines&&end+1<body.length){body=body.slice(0,end+1);partial=true;}
    if(lines&&!body.endsWith('\n'))lines--;
    files.push({service,file,body});
   },budget);
  }
  validate();
  if(!files.length)throw changed();
  result.check=validate;
 }catch{
  check();
  notes.push('原始日志不可用或采集范围已变化，本次未使用原文');
  return result;
 }
 const keys=(options.clues??[]).slice(0,24).flatMap(s=>s.slice(0,1000).match(/[a-z][a-z0-9_]{3,63}|[\u3400-\u9fff]{2,12}/gi)??[])
  .map(s=>s.toLowerCase()).slice(0,24);
 result.logs=keys.length?matching(files,keys,4000):[];
 if(!result.logs.length)result.logs=matching(files,['error','exception','timeout','超时','异常','失败'],4000);
 notes.push('已检索原任务所选产品的 '+files.length+' 份日志，模型仅接收脱敏摘录');
 if(partial||budget.skipped)notes.push('部分日志内容超限、缺失或格式不支持，未纳入检索');
 let queries=0;
 const exhausted=()=>queries>=8;
 result.logScope={product:job.product??'',files:files.length,services:new Set(files.map(f=>f.service)).size,
  partial:partial||!!budget.skipped,exhausted};
 result.search=(keyword:string)=>{
  result.check();
  const key=keyword.trim();
  if(key.length<2||key.length>96||/[\x00-\x1f\x7f]/.test(key)||clean(key,key.length)!==key)
   return '';
  if(exhausted())return '';
  queries++;
  const matches=matching(files,[key.toLowerCase()],3000);
  return matches.length?JSON.stringify(matches):'';
 };
 return result;
}
