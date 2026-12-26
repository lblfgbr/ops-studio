import {createHash} from 'node:crypto';
import {z} from 'zod';
import {runProcess} from '../../infrastructure/process.js';
import {reviewFiles,reviewSha} from '../automation/group-mr-workbench.js';
import type {client} from '../autout/dts.js';
import {mrIid,parseMr,type MrView} from '../autout/mr-codehub.js';
import {experienceText} from './experience-evidence.js';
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

function evidence(output:string,remote:MrView,mr:Link){
 let commit=remote.merge_commit_sha;
 const files=reviewFiles(output,(meta,size)=>{
  // Some CLI versions include the MR alongside changes. Reject a different revision or a partial list.
  if(meta.iid!=null&&String(meta.iid)!==String(mr.iid)||meta.state!=null&&meta.state!=='merged'||
    meta.target_branch!=null&&meta.target_branch!==remote.target_branch||
    meta.sha!=null&&remote.sha&&meta.sha!==remote.sha||
    [meta.changes_count,meta.total].some(v=>v!=null&&count.parse(v)!==size)||
    [meta.web_url,meta.mr_url].some(url=>url!=null&&link(z.string().parse(url)).url!==mr.url))throw Error();
  if(commit&&meta.merge_commit_sha&&meta.merge_commit_sha!==commit)throw Error();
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
 // sha and diff_refs.head_sha describe the source, not necessarily the actual merge commit.
 const sha=commit?reviewSha.parse(commit):'sha256:'+createHash('sha256').update(JSON.stringify(files)).digest('hex');
 return {sha,file:names.length>350?names.slice(0,330)+'… 等 '+files.length+' 个文件':names,diff:diff.trimEnd()};
}

async function inspect(mr:Link,signal:AbortSignal,run:typeof runProcess){
 const code=async(action:'view'|'changes')=>{
  signal.throwIfAborted();
  const result=await run(['codehub-cli','mr',action,String(mr.iid),'-p',mr.repo,'--no-cache','--format','json'],
   process.cwd(),120000,undefined,undefined,undefined,signal,4*1024*1024);
  signal.throwIfAborted();
  if(result.exitCode!==0||result.outputTruncated)throw Error();
  return result.output;
 };
 const remote=parseMr(await code('view'));
 const urls=[remote.mr_url,remote.web_url].filter(s=>s!==undefined);
 if(mrIid(remote)!==String(mr.iid)||!urls.length||urls.some(url=>link(url).url!==mr.url))throw Error();
 const tickets=remote.e2e_issues?.flatMap(i=>[i.id,i.issue_id,i.issue_num,i.number].map(String).filter(n=>/^DTS\d+$/i.test(n)));
 return {remote,tickets,changes:async()=>evidence(await code('changes'),remote,mr)};
}

// A manual pairing never modifies the DTS relationship list or the closed-ticket workflow.
export async function retrospectiveMrs(id:string,branch:string,urls:string[],signal:AbortSignal,run=runProcess):Promise<ExperienceMr[]>{
 let step='请提供 1 至 5 个不同的 CodeHub MR 链接';
 try{
  const links=urls.map(link);
  if(!links.length||links.length>5||new Set(links.map(m=>m.url)).size!==links.length)throw Error();
  const result:ExperienceMr[]=[];
  for(const mr of links){
   step='无法核实 CodeHub MR 身份，请检查链接和读取权限';
   const {remote,tickets,changes}=await inspect(mr,signal,run);
   step='请使用已合入目标分支、与本问题单相符的 MR';
   branch||=remote.target_branch??'';
   if(remote.state!=='merged'||!branchName.safeParse(branch).success||remote.target_branch!==branch||
      id.startsWith('DTS')&&tickets?.length&&!tickets.some(n=>n.toUpperCase()===id))throw Error();
   step='无法读取 MR 的有效代码差异，请检查变更和 CodeHub 访问权限';
   result.push({...mr,branch,merged:true,...await changes()});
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
   const {remote,changes,tickets}=await inspect(mr,signal,run);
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
