import {isAbsolute,posix,relative,resolve,sep} from 'node:path';
import type {Materials} from './analysis.js';
import type {Execute} from './fix-code.js';
import {FixError} from './fix-log.js';
import type {Baseline} from './fix-repositories.js';

type Git=(...args:string[])=>Promise<string>;
export type ReviewScope={name:string;files:string[]}[];
const limit=120;
const hash='(?:[0-9a-f]{40}|[0-9a-f]{64})';
const entry=new RegExp('^100(?:644|755) blob '+hash+'\\t(.+)$');
const modified=new RegExp('^:100644 100644 '+hash+' '+hash+' M$');
const drift=(name:string)=>new FixError(name+' 远端目标分支已变化，请重新发起分析');

function safePath(path:string){
 return path.length<=260&&/^[\p{L}\p{M}\p{N}_@.$/ +()-]+$/u.test(path)&&
  path.split('/').every(part=>part&&part.trim()===part&&!part.endsWith('.')&&!/^\.git$/i.test(part));
}

// Keep the read set private to the signed draft. Display events omit the path
// and are bounded, so neither replay nor free-form citations can reconstruct it.
export function reviewReads(){
 const paths=new Set<string>();
 let unknown=false;
 function observe(cwd:string,value:unknown){
  if(typeof value!=='string'||!value||value.length>1024||paths.size>=limit){unknown=true;return;}
  const local=relative(cwd,resolve(cwd,value.replaceAll('\\','/')));
  const path=local.split(sep).join('/');
  if(isAbsolute(local)||!safePath(path)){unknown=true;return;}
  paths.add(path);
 }
 function scope(bases:Baseline[],basis:string[]|undefined,materials?:Materials,previous?:ReviewScope):ReviewScope{
  if(!basis?.length||unknown)return [];
  const grouped=new Map(bases.map(b=>[b.name,new Set<string>()]));
  function add(input:string){
   const path=input.replaceAll('\\','/').replace(/^\.\//,'');
   const slash=path.indexOf('/');
   const name=bases.length===1?bases[0]!.name:path.slice(0,slash);
   const file=bases.length===1?path:path.slice(slash+1);
   const group=grouped.get(name);
   if(!group||!safePath(file)||bases.length>1&&slash<1)return false;
   group.add(file);
   return true;
  }
  // A tool read alone cannot establish that the full basis was identified.
  if(!basis.every(add))return [];
  const covered=[...grouped].filter(([,files])=>files.size>0);
  for(const path of paths)if(!add(path))return [];
  const result:ReviewScope=[];
  for(const [name,files] of covered){
   const knowledge=materials?.repositories.find(item=>item.repository===name);
   for(const ref of knowledge?.refs??[])files.add(ref.location.replace(/#L\d+$/,''));
   for(const file of previous?.find(item=>item.name===name)?.files??[])files.add(file);
   if(files.size<=limit&&[...files].every(safePath))result.push({name,files:[...files].sort()});
  }
  return result;
 }
 return {observe,scope};
}

async function tracked(git:Git,sha:string,files:string[]){
 // Literal pathspecs, split to stay below the Windows command line limit.
 for(let i=0;i<files.length;i+=24){
  const batch=files.slice(i,i+24),expected=new Set(batch);
  const output=await git('ls-tree','-z',sha,'--',...batch.map(path=>':(literal)'+path));
  if(!output.endsWith('\0'))return false;
  for(const row of output.slice(0,-1).split('\0')){
   const match=entry.exec(row);
   if(!match||!expected.delete(match[1]!))return false;
  }
  if(expected.size)return false;
 }
 return true;
}

// Distinct folders within the same component (e.g. views and services)
// are not necessarily independent. Require separate source roots or
// explicit feature boundaries for executable code.
function area(path:string){
 const feature=/^((?:.*\/)?(?:features|modules|pages|views|domains|packages|apps)\/)([^/]+)\//.exec(path);
 const root=/^(?:(.+)\/)?src\//.exec(path)?.[1]??'';
 return {root,group:feature?.[1],feature:feature?.[2]};
}
function overlaps(path:string,protectedPaths:string[]){
 const name=posix.basename(path),dir=posix.dirname(path);
 const document=/\.(?:md|markdown|txt)$/.test(name);
 // Allow only ordinary text in a separate area. Treat manifests, build
 // scripts, shared code and repository instructions as cross-cutting.
 if(!/\.(?:md|markdown|txt|java|kt|vue|svelte|[cm]?[jt]sx?|css|scss|less)$/.test(name)||
    /^(?:agents|claude|instructions|copilot-instructions)\./.test(name)||
    /(?:^|\/)(?:\.|(?:common|shared|config|scripts|build|gradle|global|infra|router|routes|store|plugins|utils|security|auth|core)\/)/.test(path)||
    /(?:^|[.-])(?:config|setup|bootstrap|main|index|app|router|routes|global|application)\./.test(name)||
    dir==='.'&&!document)return true;
 const changed=area(path);
 if(!document&&(!changed.root&&!changed.group||protectedPaths.every(file=>/\.(?:md|markdown|txt)$/.test(file))))return true;
 return protectedPaths.some(file=>{
  const other=posix.dirname(file);
  if(name===posix.basename(file)||dir===other||path.startsWith(other+'/')||file.startsWith(dir+'/'))return true;
  if(document||other==='.'||/\.(?:md|markdown|txt)$/.test(file))return false;
  const reference=area(file);
  if(changed.root!==reference.root)return false;
  return !changed.group||changed.group!==reference.group||changed.feature===reference.feature;
 });
}

export function independentChanges(output:string,files:string[],citations=''){
 // Combined --raw --numstat -z has a header/path pair for each change,
 // followed by the matching text counts. Renames, type/mode changes,
 // binary records and incomplete responses cannot prove independence.
 if(!output.endsWith('\0')||!files.length)return false;
 const parts=output.slice(0,-1).split('\0'),count=parts.length/3;
 if(!Number.isInteger(count)||count>200)return false;
 const normalize=(path:string)=>path.normalize('NFC').toLowerCase();
 const protectedPaths=files.map(normalize);
 const text=normalize(citations);
 for(let i=0;i<count;i++){
  const path=parts[2*i+1]!,stats=parts[count*2+i]!;
  if(!modified.test(parts[2*i]!)||!safePath(path)||/^\d+\t\d+\t(.+)$/.exec(stats)?.[1]!==path||
     text.includes(normalize(posix.basename(path)))||overlaps(normalize(path),protectedPaths))return false;
 }
 return true;
}

async function independent(git:Git,branch:string,old:string,next:string,files:string[],edits:string[],citations:string){
 if(!files.length||files.length>limit||!files.every(safePath)||!await tracked(git,old,files))return false;
 // Fetch objects only. Do not change either worktree, the approved local
 // branch or the configured remote-tracking refs during the comparison.
 await git('fetch','--no-tags','--no-recurse-submodules','--refmap=','origin','refs/heads/'+branch);
 if(await git('rev-parse','--verify','FETCH_HEAD')!==next||await git('merge-base',old,next)!==old)return false;
 const delta=await git('diff','--raw','--numstat','--no-abbrev','--no-renames','--no-ext-diff','--no-textconv',
  '--ignore-submodules=none','-z',old,next,'--');
 return independentChanges(delta,[...files,...edits],citations);
}

type Approval={scope:ReviewScope;repo:string;edits:string[];citations:string};
export async function remoteBases(parent:string,bases:Baseline[],branch:string,run:Execute,approval?:Approval){
 const accepted:Baseline[]=[];
 for(const {name,sha} of bases){
  const git:Git=(...args)=>run(['git',...args],'Git '+args[0]+' · '+name,resolve(parent,name));
  const ref='refs/heads/'+branch;
  const remote=await git('ls-remote','--exit-code','--refs','origin',ref);
  const next=remote.split('\t')[0]!;
  if(!/^[0-9a-f]+$/.test(next)||next.length!==sha.length||remote!==next+'\t'+ref)throw drift(name);
  if(next!==sha){
   const files=approval?.scope.find(item=>item.name===name)?.files;
   if(!approval||!files)throw drift(name);
   const edits=approval.repo===name?approval.edits:[];
   const safe=await independent(git,branch,sha,next,files,edits,approval.citations).catch(error=>{
    // Git exits nonzero for unrelated histories. Preserve command failure
    // metadata in the runner, but never put command output in the reason.
    if(error instanceof FixError)return false;
    throw error;
   });
   if(!safe)throw drift(name);
  }
  accepted.push({name,sha:next});
 }
 return accepted;
}
