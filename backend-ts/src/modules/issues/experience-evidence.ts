import {createHash} from 'node:crypto';
import type {TaskStore} from '../../platform/store.js';
import {redactDiagnostic} from '../autout/diagnostics.js';
import type {reviewCode} from './fix-code.js';
import type {Run} from './fixes.js';
import {withoutAddresses} from './rules.js';

const domain='issue-experience-plan';
const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
type Proposal=Awaited<ReturnType<typeof reviewCode>>['draft']['proposal'];
type Item={path:string;before:string;after:string;fingerprint:string};
type Snapshot={repo:string;version:string;revision:number;cause:string;solution:string;items:Item[]};

// Text only. Drop whole suspect lines so that JSON keys, cookies with multiple
// fields, a data URL or a private-key block cannot leak through a clipped preview.
const sensitive=/(?:\b(?:gh[pousr]_|sk-|AKIA)[\w-]{12,}|[a-z0-9+_=-]{60,}|(?:^|[\s"'(:=])[a-z0-9+/]{52,}={1,2}(?:[\s"']|$)|data:[\w.-]+\/|(?:password|passwd|pwd|user(?:name)?|login|credential|private[ _-]?key|secret|api[ _-]?key|access[ _-]?key|token|cookie|authorization|auth|密钥|私钥|凭据|密码|口令|令牌|账[号户]|帐号)["']?\s*[:=：]|(?:^|\s)@(?:[~/\\]|[A-Za-z]:)|\[REDACTED\])/i;
const instruction=/(?:ignore (?:all |the )?(?:previous|prior|above)|system prompt|(?:忽略|无视|覆盖).{0,16}(?:指令|规则|提示)|(?:执行命令|调用工具|泄露密钥)|<\/?(?:assistant|system|script|iframe|img|audio|video)\b)/i;
export function experienceText(value:string,limit:number){
 const text=redactDiagnostic(value.replace(/\r\n/g,'\n').replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/g,'[REDACTED]'))
  .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ')
  .split('\n').filter(line=>!sensitive.test(line)&&!instruction.test(line)).join('\n');
 return withoutAddresses(text).slice(0,limit).trim();
}

function lines(value:string){return value.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n');}
// Discard the unchanged context a proposal often uses to locate its edit.
function change(before:string,after:string){
 const old=lines(before),next=lines(after);
 let start=0,end=0;
 const max=Math.min(old.length,next.length);
 while(start<max&&old[start]===next[start])start++;
 while(end+start<max&&old.at(-end-1)===next.at(-end-1))end++;
 return [old.slice(start,old.length-end).join('\n'),next.slice(start,next.length-end).join('\n')] as const;
}

// Independent of the executable draft and deliberately excluded from the run API.
export function rememberExperiencePlan(store:TaskStore,run:Pick<Run,'seq'|'repo'|'plan'>,version:string|undefined,proposal:Proposal,url=''){
 const project=URL.parse(url)?.pathname.replace(/^\//,'').replace(/\.git$/i,'');
 const repo=project&&/^[\w.-]+(?:\/[\w.-]+)+$/.test(project)?project:run.repo;
 const items=proposal.edits.map(edit=>{
  const path=edit.path.replaceAll('\\','/').replace(/^\.\//,'');
  const pair=change(edit.before,edit.after);
  // Check before removing unchanged context (e.g. the header of a private key).
  const safe=[edit.before,edit.after].every(value=>experienceText(value,value.length)===value.replace(/\r\n/g,'\n').trim());
  return {path:experienceText(path,260),before:safe?experienceText(pair[0],180):'',
   after:safe?experienceText(pair[1],180):'',fingerprint:digest(pair)};
 });
 const snapshot:Snapshot={repo,version:version??'',revision:(run.plan?.version??0)+1,
  cause:experienceText(proposal.cause,600),solution:experienceText(proposal.solution,600),items};
 store.putRecord(domain,run.seq,snapshot);
}
export function forgetExperiencePlan(store:TaskStore,seq:string){store.deleteRecord(domain,seq);}

function latest(store:TaskStore,id:string,branch:string,version:string){
 const record=store.db.prepare(`SELECT r.payload,p.payload AS snapshot FROM domain_records r
  LEFT JOIN domain_records p ON p.domain=? AND p.id=r.id
  WHERE r.domain='issue-fix' AND json_extract(r.payload,'$.id')=? AND json_extract(r.payload,'$.branch')=?
  AND NOT coalesce(json_extract(r.payload,'$.superseded'),0)
  AND (?='' OR coalesce(json_extract(p.payload,'$.version'),'') IN ('',?))
  ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1`).get(domain,id,branch,version,version);
 if(!record)return;
 const run:Run=JSON.parse(String(record.payload));
 if(record.snapshot){
  const snapshot:Snapshot=JSON.parse(String(record.snapshot));
  return {...snapshot,seq:run.seq};
 }
 // Pre-upgrade runs may only have a human-readable summary. It cannot prove adoption.
 const solution=experienceText(run.plan?.solution||run.summary||'',1000);
 if(solution)return {seq:run.seq,repo:run.repo,version:'',revision:run.plan?.version??0,
  cause:experienceText(run.plan?.cause??'',600),solution,items:[]};
 // A new task without a proposal must still supersede an archived plan.
 return null;
}
export function experiencePlanKey(store:TaskStore,id:string,branch:string,version='',archived=''){
 const plan=latest(store,id,branch,version);
 return plan?digest(plan):plan===undefined?archived:'';
}
export function experiencePlan(store:TaskStore,id:string,branch:string,version:string,excluded?:string){
 const plan=latest(store,id,branch,version);
 if(plan&&(!excluded||digest(plan)!==excluded))return plan;
}

// Exact matches are scoped by repository and file. A changed path alone is
// insufficient. A hunk consumed by one item cannot validate a duplicate edit.
export function changedBlocks(diff:string){
 const blocks:{path:string;fingerprint:string;lines:string[]}[]=[];
 let path='',hunk:string[]=[];
 function flush(){
  if(path&&hunk.length){
   const part=(sign:string)=>hunk.filter(line=>line.startsWith(sign)).map(line=>line.slice(1)).join('\n');
   blocks.push({path,fingerprint:digest(change(part('-'),part('+'))),lines:hunk});
  }
  hunk=[];
 }
 const rows=diff.split(/\r?\n/);
 for(let i=0;i<rows.length;i++){
  const row=rows[i]!;
  if(row.startsWith('--- ')&&rows[i+1]?.startsWith('+++ ')){
   flush();
   const target=rows[++i]!.slice(4);
   path=target==='/dev/null'?row.slice(4):target;
  }else if(/^[+-]/.test(row))hunk.push(row);
  else flush();
 }
 flush();
 return blocks;
}
export function matchesEdit(item:Item,block:ReturnType<typeof changedBlocks>[number]){
 if(item.fingerprint===block.fingerprint)return true;
 // A proposal may only replace an expression inside a line. Require the entire
 // prefix and suffix to remain identical, and both previews to be unabridged.
 const {before,after}=item;
 const [removed,added]=block.lines;
 if(block.lines.length!==2||!removed?.startsWith('-')||!added?.startsWith('+')||
    !before||digest([before,after])!==item.fingerprint)return false;
 const old=removed.slice(1);
 const start=old.indexOf(before);
 return start>=0&&old.indexOf(before,start+1)<0&&old.slice(0,start)+after+old.slice(start+before.length)===added.slice(1);
}
