import {isUtf8} from 'node:buffer';
import {execFile} from 'node:child_process';
import {lstat,mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {runProcess} from '../../infrastructure/process.js';
import type {TaskStore} from '../../platform/store.js';
import {reviewFileText} from '../automation/group-mr-workbench.js';
import {evidenceText} from './agent-input.js';
import type {Materials} from './analysis.js';
import {experienceText} from './experience-evidence.js';
import type {ExperienceMr} from './experience-types.js';
import {checkedUrl,repo} from './fix-repositories.js';
import {checkedRunDirectory} from './fix-workspace.js';
import type {Run} from './fixes.js';

export type CodeView={
 id:string;label:string;mr?:string;side:'before'|'after'|'task';
 source?:{name:string;sha:string;limited:boolean;exhausted:()=>boolean};
 search:(text:string)=>Promise<string>;read:(path:string,start:number)=>Promise<string>;
};
type Project={cwd:string;bare:boolean};
type Budget=<T>(operation:(timeout:number)=>Promise<T>)=>Promise<T|undefined>;
const execute=promisify(execFile);
const hash=(value?:string):value is string=>!!value&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)&&!/^0+$/.test(value);
const fileLimit=512*1024;
const privateName=/(?:password|passwd|credential|private[ _-]?key|secret|api[ _-]?key|access[ _-]?key|token|cookie|authorization|密钥|私钥|凭据|密码|口令|令牌)/i;
const clean=(s:string)=>experienceText(s,s.length)===s&&evidenceText(s)===s;
// Keep the whole-path checks (including configured secrets). Only for a
// structured path, treat separators as boundaries in the opaque-token check.
function cleanPath(path:string){
 const parts=path.replaceAll('/',' ');
 return experienceText(path,path.length)===path&&evidenceText(parts)===parts;
}
export function reviewPath(path:string){
 return path.length<=400&&
  path.split('/').every(part=>/^[-_\p{L}\p{N}][._ $\p{L}\p{N}-]*$/u.test(part)&&part.trim()===part&&!part.endsWith('.'))&&
  !path.includes('..')&&!privateName.test(path)&&cleanPath(path);
}
export function reviewSourcePath(path:string){
 return /\.(?:java|kt|kts|scala|groovy|jsp|vue|svelte|[cm]?[jt]sx?|py|go|rs|c|cc|cpp|cs|h|hpp|rb|php|swift|dart|sql|proto|gradle|xml)$/i.test(path)&&reviewPath(path);
}

// Only an existing CodeHub mapping may supply a Git transport. Never construct
// a clone URL from free text, the model, or the host component of an MR link.
function project(name:string,url:string){
 try{
  const path=new URL(checkedUrl(name,url,'card')).pathname.slice(1,-4);
  if(path.split('/').every(part=>repo.safeParse(part).success)&&cleanPath(path))return path;
 }catch{/* Unrecognised transport. */}
}
const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,GIT_CONFIG_NOSYSTEM:'1',
 GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',GIT_OPTIONAL_LOCKS:'0'};

async function fetchObjects(cwd:string,url:string,commits:string[],signal:AbortSignal){
 const options={cwd,signal,timeout:12000,maxBuffer:65536,windowsHide:true,
  env:{...env,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,SSH_AUTH_SOCK:process.env.SSH_AUTH_SOCK,
   GIT_ALLOW_PROTOCOL:'https:ssh',GIT_SSH_COMMAND:'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=5'}};
 await execute('git',['init','--bare','--template=','--quiet','.'],options);
 await execute('git',['--git-dir=.','-c','core.hooksPath=/dev/null','-c','http.followRedirects=false','fetch',
  '--quiet','--depth=1','--no-tags','--no-recurse-submodules','--no-write-fetch-head','--',url,...commits],options);
}

// As for repository knowledge, read only pinned objects. Never evaluate a Git
// revision supplied by the model, run textconv, or read a working-tree file.
function reader({cwd,bare}:Project,signal:AbortSignal,budget:Budget){
 const dir=bare?'.':'.git';
 const git=(op:'ls-tree'|'cat-file'|'grep'|'config',...args:string[])=>budget(async timeout=>{
  const root=bare?cwd:join(cwd,dir);
  if(await realpath(join(root,'objects'))!==join(root,'objects'))return;
  const {stdout}=await execute('git',['--git-dir='+dir,'--no-replace-objects','--literal-pathspecs',op,...args],{
   cwd,signal,encoding:'buffer',maxBuffer:fileLimit,timeout:Math.min(timeout,4000),windowsHide:true,env
  });
  return stdout;
 });
 return {
  async origin(){return (await git('config','--local','--get-all','remote.origin.url'))?.toString().trim();},
  async has(sha:string){return (await git('cat-file','-t',sha))?.toString().trim()==='commit';},
  async read(sha:string,path:string){
   const row=await git('ls-tree','-l','-z',sha,'--',path);
   const blob=row&&/^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64}) +(\d+)\t([^\0]+)\0$/.exec(row.toString());
   if(!blob||blob[3]!==path||Number(blob[2])>fileLimit)return;
   const data=await git('cat-file','blob',blob[1]!);
   if(data&&data.length===Number(blob[2])&&!data.includes(0)&&isUtf8(data))return data.toString();
  },
  async paths(sha:string,term:string){
   const output=await git('grep','-l','-z','-I','--no-color','--no-textconv','--threads=1','-F','-e',term,sha,'--');
   return (output?.toString().split('\0')??[]).filter(p=>p.startsWith(sha+':')).map(p=>p.slice(sha.length+1)).filter(reviewSourcePath).slice(0,8);
  }
 };
}

type Local={git:ReturnType<typeof reader>;sha:string};
type Hints={local:Local|undefined;changed:string[]};
function tools(git:ReturnType<typeof reader>|undefined,sha:string,project:string,signal:AbortSignal,budget:Budget,run:typeof runProcess,hints?:Hints){
 const opened=new Set<string>();
 async function file(path:string){
  if(!reviewSourcePath(path))return [];
  const text=git?await git.read(sha,path):await budget(async timeout=>{
   const result=await run(['codehub-cli','repo','file','get','-p',project,'--file-path='+path,'--ref',sha,'--no-cache','--format','json'],
    process.cwd(),Math.min(timeout,7000),undefined,undefined,undefined,signal,800000);
   if(result.exitCode||result.outputTruncated)return;
   return reviewFileText(result.output,path);
  });
  if(!text||text.length>fileLimit||/-----BEGIN [^\n]*PRIVATE KEY-----/i.test(text))return [];
  opened.add(path);
  return text.split(/\r?\n/);
 }
 // Filter entire lines before clipping. Paths and original line numbers remain
 // verifiable even when neighbouring credentials were removed.
 async function lines(path:string,start:number,term?:string){
  const rows=await file(path),out:string[]=[];
  const end=term?rows.length:Math.min(rows.length,start+79);
  for(let index=start-1;index<end;index++){
   const row=rows[index]!;
   if(term&&!row.includes(term))continue;
   const value=row.trim();
   if(!value||value.length>1200||privateName.test(value)||!clean(value))continue;
   out.push((term?path+':':'')+(index+1)+': '+value);
   if(term&&out.length>=4)break;
  }
  return out.join('\n').slice(0,4000);
 }
 return {
  async read(path:string,start:number){
   if(!Number.isSafeInteger(start)||start<1||start>fileLimit)return '';
   return lines(path,start);
  },
  async search(text:string){
   if(!/^[\p{L}\p{N}_$][\p{L}\p{N}_$. /():-]{1,95}$/u.test(text)||privateName.test(text)||!clean(text))return '';
   // A task checkout or an MR patch can only supply candidate filenames
   // for a newer commit. Always verify the line against the requested SHA.
   const local=hints?.local;
   const paths=git?await git.paths(sha,text):[...new Set([
    ...(local?await local.git.paths(local.sha,text):[]),...opened,...hints?.changed??[]
   ])].slice(0,4);
   const results:string[]=[];
   for(const path of paths){
    const matches=await lines(path,1,text);
    if(matches)results.push(matches);
    if(results.join('\n').length>=4000)break;
   }
   return results.join('\n').slice(0,4000);
  }
 };
}

export async function openReviewCode(store:TaskStore,id:string,seq:string|undefined,mrs:ExperienceMr[],signal:AbortSignal,
 run=runProcess,fetch=fetchObjects){
 const views:CodeView[]=[],notes:string[]=[],temporary:string[]=[];
 const stop=new AbortController(),active=AbortSignal.any([signal,stop.signal]);
 const local=new Map<string,Local>();
 // Charge I/O only. A model call between two reads may itself take minutes.
 let remaining=45000,operations=0;
 const exhausted=()=>stop.signal.aborted||remaining<=0||operations>=160;
 const budget:Budget=async work=>{
  signal.throwIfAborted();
  if(exhausted())return;
  operations++;
  const start=performance.now();
  try{return await work(Math.max(1,Math.floor(remaining)));}
  catch{signal.throwIfAborted();return;}
  finally{remaining-=performance.now()-start;}
 };
 async function close(){
  stop.abort();
  for(const path of temporary.splice(0))await rm(path,{recursive:true,force:true});
 }
 function add(label:string,side:CodeView['side'],name:string,sha:string,git?:ReturnType<typeof reader>,mr?:string,hints?:Hints){
  views.push({id:'R'+(views.length+1),side,...(mr?{mr}:{}),
   source:{name,sha:sha.slice(0,12),limited:!git,exhausted},
   label:label+' · '+name+' · '+sha.slice(0,12)+(git?'':' · 按路径读取，搜索限已知文件'),
   ...tools(git,sha,name,active,budget,run,hints)});
 }
 async function taskRepositories(seq:string){
  const task=store.getRecord<Run>('issue-fix',seq);
  if(!task||task.id!==id||task.seq!==seq||!repo.safeParse(task.repo).success)return;
  const base=checkedRunDirectory(store,task);
  if(!base||task.dir!==join(base,'code',task.repo))return;
  const snapshot=store.getRecord<{materials?:Materials}>('issue-fix-input',seq);
  const archived=store.getRecord<{repo:string}>('issue-experience-plan',seq)?.repo;
  const names=new Set([task.repo,...(task.repositories??[])]);
  for(const name of [...names].slice(0,10)){
   if(repo.safeParse(name).data!==name||!clean(name))continue;
   const revision=snapshot?.materials?.repositories?.find(r=>r.repository===name)?.revision;
   const pinned=name===task.repo?task.plan?.baseSha:undefined;
   if(pinned&&revision&&pinned!==revision||pinned&&task.plan?.repo&&task.plan.repo!==name)continue;
   const sha=pinned??revision;
   if(!hash(sha))continue;
   const cwd=join(base,'code',name),root=join(cwd,'.git');
   if(!await budget(async()=>await realpath(root)===root&&(await lstat(root)).isDirectory()))continue;
   const git=reader({cwd,bare:false},active,budget),origin=await git.origin();
   const path=origin&&project(name,origin);
   if(!path||name===task.repo&&archived?.includes('/')&&archived!==path||!await git.has(sha))continue;
   local.set(path,{git,sha});
   add('原任务','task',path,sha,git);
  }
 }
 try{
  signal.throwIfAborted();
  if(seq){
   try{await taskRepositories(seq);}catch{signal.throwIfAborted();}
   if(!views.length)notes.push('原任务未保留可核实的代码仓基线。');
  }
  for(const [index,item] of mrs.slice(0,5).entries()){
   const mr='M'+(index+1),name=item.repo.split('/').at(-1)!;
   const refs=[['before',item.baseSha],['after',item.headSha]] as const;
   if(!hash(item.baseSha)||!hash(item.headSha))notes.push(mr+' 缺少部分或全部提交编号，仅按已知版本查阅。');
   if(!item.repo.includes('/')||item.repo.length>512||!item.repo.split('/').every(s=>repo.safeParse(s).data===s)||!cleanPath(item.repo))continue;
   const baseline=local.get(item.repo),git=baseline?.git;
   const missing:string[]=[];
   for(const [,sha] of refs)if(hash(sha)&&!await git?.has(sha))missing.push(sha);
   const url=store.getRecord<{url:string}>('auto-ut-repository',name.toLowerCase())?.url;
   let bare:ReturnType<typeof reader>|undefined;
   if(missing.length&&url&&project(name,url)===item.repo){
    bare=await budget(async timeout=>{
     const cwd=await mkdtemp(join(await realpath(tmpdir()),'ops-review-'));
     temporary.push(cwd);
     await fetch(cwd,url,missing,AbortSignal.any([active,AbortSignal.timeout(Math.min(12000,timeout))]));
     return reader({cwd,bare:true},active,budget);
    });
   }
   for(const [side,sha] of refs){
    if(!hash(sha))continue;
    const chosen=!missing.includes(sha)?git:await bare?.has(sha)?bare:undefined;
    const marker=side==='before'?'--- ':'+++ ';
    const changed=item.diff.split('\n').filter(s=>s.startsWith(marker)).map(s=>s.slice(4)).filter(reviewSourcePath);
    add(mr+(side==='before'?' 修复前':' 修复后'),side,item.repo,sha,chosen,mr,{local:baseline,changed});
   }
  }
  signal.throwIfAborted();
  return {views,notes,close};
 }catch(error){await close();throw error;}
}
