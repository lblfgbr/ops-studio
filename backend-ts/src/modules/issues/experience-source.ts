import {createHash} from 'node:crypto';
import {z} from 'zod';
import {runProcess} from '../../infrastructure/process.js';
import {reviewFiles,reviewSha} from '../automation/group-mr-workbench.js';
import type {client} from '../autout/dts.js';
import {jsonValues,mrIid,mrSchema,parseMr,type MrView} from '../autout/mr-codehub.js';
import {experienceText} from './experience-evidence.js';
import {evidenceText} from './agent-input.js';
import type {ExperienceMr} from './experience-types.js';
import {branchName} from './fix-repositories.js';
import {read} from './issue-dts.js';

type Call=Awaited<ReturnType<typeof client>>;
type Link=Pick<ExperienceMr,'repo'|'iid'|'url'>;
type Request={id:string;branch:string;known:string[]};
const count=z.union([z.string().regex(/^\d+$/),z.number()]).transform(Number).pipe(z.number().int().nonnegative());
const pageSchema=z.object({
 status:z.literal('success').optional(),totalRows:count,totalPages:count.optional(),
 result:z.array(z.object({mrUrl:z.string().trim().min(1).max(2048)})).max(50)
});

// Never pass a URL from DTS to the CLI. Only a validated project path and IID become arguments.
function link(value:string):Link{
 const m=/^https?:\/\/((?:codehub(?:-[a-z]+){0,2}|[a-z0-9-]+\.codehub)\.huawei\.com)\/([a-z0-9][\w.-]*(?:\/[a-z0-9][\w.-]*)+)(?:\/-)?\/merge_requests\/([1-9]\d{0,11})(?:\/diffs)?\/?(?:[?#][^\s]*)?$/i.exec(value);
 if(!m||m[2]!.includes('..')||m[2]!.length>512)throw Error();
 const repo=m[2]!,iid=Number(m[3]);
 return {repo,iid,url:'https://'+m[1]!.toLowerCase()+'/'+repo+'/merge_requests/'+iid};
}

async function relations(call:Call,{id,known}:Request,signal:AbortSignal){
 const links=new Map<string,Link>();
 let total:number|undefined,pages:number|undefined;
 for(let page=1;page<=10;page++){
  signal.throwIfAborted();
  const data=pageSchema.parse(await read(call,'getDtsRelMrList',{arg0:id,arg1:50,arg2:page}));
  signal.throwIfAborted();
  total??=data.totalRows;
  pages??=Math.max(1,data.totalPages??Math.ceil(total/50));
  if(total!==data.totalRows||pages>10||total>pages*50||total>0&&data.totalPages===0||
     data.totalPages!==undefined&&Math.max(1,data.totalPages)!==pages)throw Error();
  for(const row of data.result){
   const mr=link(row.mrUrl);
   links.set(mr.url,mr);
  }
  if(page===pages)break;
  if(!data.result.length||links.size>=total)throw Error();
 }
 // A known automation URL cannot make an incomplete DTS list safe: a developer may have opened another MR.
 if(links.size!==total)throw Error();
 const local=known.map(link).filter(mr=>!links.has(mr.url));
 for(const mr of local)links.set(mr.url,mr);
 return {links:[...links.values()].sort((a,b)=>a.url.localeCompare(b.url)),local:new Set(local.map(mr=>mr.url))};
}

function checkedPath(path:string){
 if(!path||path.length>2048||/[\\:\x00-\x1f]/.test(path)||path.split('/').some(p=>!p||p==='.'||p==='..')||
    experienceText(path,path.length)!==path)throw Error();
 return path;
}

// An incomplete or redacted hunk must never become a smaller, apparent exact match for a proposed edit.
function hunks(diff:string){
 const start=diff.search(/^@@ /m);
 if(start<0)throw Error();
 const chunks=diff.slice(start).replace(/\r\n/g,'\n').replace(/\n$/,'').split(/\n(?=@@ )/);
 for(const chunk of chunks){
  const [header,...rows]=chunk.split('\n');
  const range=/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(header!);
  if(!range||!/^[-+]/m.test(chunk)||/^--- .*\n\+\+\+ /m.test(chunk))throw Error();
  let before=0,after=0;
  for(const row of rows){
   if(row.startsWith('\\ '))continue;
   if(!/^[ +\-]/.test(row))throw Error();
   if(row[0]!=='+')before++;
   if(row[0]!=='-')after++;
  }
  if(before!==Number(range[1]??1)||after!==Number(range[2]??1))throw Error();
 }
 return chunks;
}

type Source='tracking'|'retrospective';
const diffRefs=mrSchema.shape.diff_refs.catch(undefined);
function revisions(remote:MrView){
 const refs:{headSha?:string;baseSha?:string}={};
 function add(key:keyof typeof refs,value:unknown){
  const parsed=reviewSha.safeParse(value);
  if(!parsed.success||/^0+$/.test(parsed.data))return;
  const sha=parsed.data.toLowerCase();
  if(refs[key]&&refs[key]!==sha)throw Error();
  refs[key]=sha;
 }
 function observe(meta:Record<string,unknown>){
  const diff=diffRefs.parse(meta.diff_refs);
  add('headSha',meta.sha);
  add('headSha',diff?.head_sha);
  add('baseSha',diff?.base_sha);
 }
 observe(remote);
 return {refs,observe};
}
function evidence(output:string,remote:MrView,mr:Link,source:Source){
 const manual=source==='retrospective';
 const git=manual?revisions(remote):undefined;
 let commit=remote.merge_commit_sha,conflictingCommit=false;
 const files=reviewFiles(output,(meta,size)=>{
  git?.observe(meta);
  // Some CLI versions include the MR alongside changes. Reject a different revision or a partial list.
  if(!manual&&(meta.state!=null&&meta.state!=='merged'||meta.target_branch!=null&&meta.target_branch!==remote.target_branch))throw Error();
  if(meta.iid!=null&&String(meta.iid)!==String(mr.iid)||
    meta.sha!=null&&remote.sha&&meta.sha!==remote.sha||
    [meta.changes_count,meta.total].some(v=>v!=null&&count.parse(v)!==size)||
    [meta.web_url,meta.mr_url].some(url=>url!=null&&link(z.string().parse(url)).url!==mr.url))throw Error();
  if(commit&&meta.merge_commit_sha&&meta.merge_commit_sha!==commit){
   if(!manual)throw Error();
   conflictingCommit=true;
  }
  commit||=meta.merge_commit_sha;
 }).sort((a,b)=>a.path.localeCompare(b.path));
 if(!files.length||remote.changes_count!=null&&count.parse(remote.changes_count)!==files.length)throw Error();
 const paths=new Set<string>();
 let diff='',redacted=false,truncated=false;
 for(const file of files){
  const path=file.status==='deleted'&&file.oldPath?file.oldPath:file.path;
  if(file.unavailable||paths.has(path)||file.status==='renamed'&&!file.oldPath)throw Error();
  paths.add(checkedPath(path));
  const before=file.status==='added'?'/dev/null':checkedPath(file.oldPath||file.path);
  const after=file.status==='deleted'?'/dev/null':file.path;
  let header='--- '+before+'\n+++ '+after+'\n';
  for(const hunk of hunks(file.diff)){
   if(diff.length+header.length+hunk.length>11950){truncated=true;continue;}
   if(experienceText(hunk,hunk.length)!==hunk.trim()){redacted=true;continue;}
   diff+=header+hunk+'\n';header='';
  }
 }
 if(!diff)throw Error();
 if(redacted)diff+='[差异已脱敏]\n';
 if(truncated)diff+='[差异已截断]\n';
 const names=[...paths].join(', ');
 // Pin manual reviews to the full diff, even if an open MR is merged before confirmation.
 // Older drafts used the merge commit when available. Keep it only for comparing those drafts.
 const sha=!manual&&commit?reviewSha.parse(commit):'sha256:'+createHash('sha256').update(JSON.stringify(files)).digest('hex');
 const legacy=manual&&!conflictingCommit&&remote.state==='merged'?reviewSha.safeParse(commit):undefined;
 return {sha,...git?.refs,...(legacy?.success?{legacyMergeSha:legacy.data}:{}),
  file:names.length>350?names.slice(0,330)+'… 等 '+files.length+' 个文件':names,diff:diff.trimEnd()};
}

// The user selected the MR. Unrelated DTS, reviewer and workflow fields are not required.
const manualView=mrSchema.pick({id:true,iid:true,mr_url:true,web_url:true,sha:true}).extend({
 diff_refs:diffRefs,title:z.string().optional().catch(undefined),description:z.string().optional().catch(undefined),
 state:mrSchema.shape.state.catch(undefined),target_branch:mrSchema.shape.target_branch.catch(undefined),
 merge_commit_sha:z.unknown().optional(),changes_count:z.unknown().optional()
}).strip();
function parseManualMr(output:string):MrView{
 const candidates=jsonValues(output).flat().filter(v=>v&&typeof v==='object'&&('iid' in v||'mr_url' in v||'web_url' in v));
 if(candidates.length!==1)throw Error();
 return manualView.parse(candidates[0]);
}

async function inspect(mr:Link,signal:AbortSignal,run:typeof runProcess,source:Source){
 const code=async(action:'view'|'changes')=>{
  signal.throwIfAborted();
  const result=await run(['codehub-cli','mr',action,String(mr.iid),'-p',mr.repo,'--no-cache','--format','json'],
   process.cwd(),120000,undefined,undefined,undefined,signal,4*1024*1024);
  signal.throwIfAborted();
  if(result.exitCode!==0||result.outputTruncated)throw Error();
  return result.output;
 };
 const view=await code('view');
 const remote=source==='retrospective'?parseManualMr(view):parseMr(view);
 const urls=[remote.mr_url,remote.web_url].filter(s=>s!==undefined);
 if(mrIid(remote)!==String(mr.iid)||!urls.length||urls.some(url=>link(url).url!==mr.url))throw Error();
 return {remote,changes:async()=>evidence(await code('changes'),remote,mr,source)};
}

export function retrospectiveLinks(urls:string[]){
 const requirement='请提供 1 至 5 个不同的 CodeHub MR 链接';
 if(!urls.length||urls.length>5)throw Error(requirement);
 const seen=new Set<string>();
 return urls.map((url,i)=>{
  let mr:Link;
  try{mr=link(url.trim());}catch{throw Error('第 '+(i+1)+' 个 MR 链接无效，'+requirement);}
  if(seen.has(mr.url))throw Error('第 '+(i+1)+' 个 MR 链接重复，'+requirement);
  seen.add(mr.url);
  return mr;
 });
}

// A manual pairing never modifies the DTS relationship list or the closed-ticket workflow.
export async function retrospectiveMrs(urls:string[],signal:AbortSignal,run=runProcess,
 onRead?:(mr:ExperienceMr)=>void):Promise<ExperienceMr[]>{
 signal.throwIfAborted();
 const links=retrospectiveLinks(urls);
 let step='';
 try{
  const result:ExperienceMr[]=[];
  for(const [i,mr] of links.entries()){
   const name='第 '+(i+1)+' 个 MR（!'+mr.iid+'）';
   step='无法核实 CodeHub 中'+name+'的身份，请检查链接和读取权限。';
   const {remote,changes}=await inspect(mr,signal,run,'retrospective');
   const state=remote.state??'unknown',branch=experienceText(remote.target_branch??'',200);
   step=name+'无法读取有效代码差异，请检查变更和 CodeHub 访问权限。';
   const summary=(text:unknown,limit:number)=>typeof text==='string'&&text.length<=64000?
    evidenceText(experienceText(text,text.length)).slice(0,limit).trim():'';
   const title=summary(remote.title,180),description=summary(remote.description,1200);
   const item:ExperienceMr={...mr,branch,state,merged:state==='merged',...(title?{title}:{}),...(description?{description}:{}),...await changes()};
   result.push(item);
   onRead?.(item);
  }
  return result;
 }catch{
  signal.throwIfAborted();
  throw Error(step);
 }
}

export async function experienceMrs(call:Call,request:Request,signal:AbortSignal,run:typeof runProcess=runProcess):Promise<ExperienceMr[]>{
 const {id,branch}=request;
 if(!/^DTS\d{5,24}$/.test(id)||!branchName.safeParse(branch).success||branch.trim()!==branch)throw Error('请先核对问题单号和目标分支');
 let step='DTS 关联 MR 列表不完整，请核对关联关系和访问权限';
 try{
  const mrs:ExperienceMr[]=[];
  const {links,local}=await relations(call,request,signal);
  for(const mr of links){
   step='无法核实 CodeHub MR 的身份、分支或状态，请检查关联关系和读取权限';
   const {remote,changes}=await inspect(mr,signal,run,'tracking');
   const tickets=remote.e2e_issues?.flatMap(i=>[i.id,i.issue_id,i.issue_num,i.number].map(String).filter(n=>/^DTS\d+$/i.test(n)));
   if(remote.state!=='merged'&&(remote.merged_at||remote.merge_commit_sha))throw Error();
   if(remote.state==='closed')continue;
   if(!remote.target_branch?.trim())throw Error();
   if(remote.target_branch!==branch)continue;
   if(tickets?.length&&!tickets.some(n=>n.toUpperCase()===id))continue;
   if(local.has(mr.url)&&!tickets?.length)throw Error();
   if(remote.state!=='merged'&&remote.state!=='opened')throw Error();
   const merged=remote.state==='merged';
   step='无法读取已合入 MR 的完整代码差异，请核对变更和 CodeHub 访问权限';
   const change=merged?await changes():{sha:'',file:'',diff:''};
   mrs.push({...mr,branch,merged,...change});
  }
  return mrs;
 }catch{
  signal.throwIfAborted();
  throw Error(step);
 }
}
