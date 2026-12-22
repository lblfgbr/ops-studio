import {z} from 'zod';
import {mrSchema,type MrView} from '../autout/mr-codehub.js';
import type {Execute} from './fix-code.js';
import {FixError} from './fix-log.js';
import {branchName,checkedUrl,repo} from './fix-repositories.js';
import type {Run} from './fixes.js';

type Task=Pick<Run,'repo'|'branch'|'source'|'sha'>;
export type PushedBranch=Pick<Task,'branch'|'source'|'sha'>&{closedIids:string[];createAccepted?:true;reportedIid?:string};
export type PublishLookup={kind:'upload';closedIids?:string[];pushed?:true}|{kind:'opened'|'merged';iid:string;url:string};

const hash=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const columns='iid,state,source_branch,target_branch,sha,diff_refs,web_url,mr_url';
const invalid=()=>new FixError('远端 MR 信息不完整，无法确认上传结果，请人工核对');
const locked=()=>new FixError('远端 MR 已锁定，请人工核对');
const mismatch=()=>new FixError('远端 MR 与任务的仓库、分支或提交不一致，请人工核对');

function project(repoName:string,origin:string){
 if(!repoName||repo.safeParse(repoName).data!==repoName)throw new FixError('任务的仓库名称无效，无法核对远端');
 const remote=URL.parse(checkedUrl(repoName,origin,'mapping'));
 if(!remote||remote.username&&remote.username!=='git'||remote.href!==origin||
    !/^\/(?:\w[\w.-]*\/)+\w[\w.-]*\.git$/i.test(remote.pathname))
  throw new FixError('仓库地址无法用于核对远端 MR，请检查仓库配置');
 // A regional SSH endpoint (e.g. szv-y.codehub) can return the zone's web URL.
 const origins=new Set(['https://'+(remote.protocol==='ssh:'?remote.hostname:remote.host)]);
 if(remote.protocol==='http:')origins.add(remote.origin);
 const zone=/^(?:codehub-[a-z]{2,4}-([a-z])|[a-z0-9]+-([a-z])\.codehub)\.huawei\.com$/.exec(remote.hostname);
 if(zone)origins.add('https://codehub-'+(zone[1]??zone[2])+'.huawei.com');
 return {name:remote.pathname.slice(1,-4),origins};
}

export function publishProject(repoName:string,origin:string){
 return project(repoName,origin).name;
}

// A noisy, truncated, ambiguous or failed response must never look like an empty list.
const rows=z.array(mrSchema);
const list=z.union([rows,
 z.strictObject({items:rows}).transform(data=>data.items),
 z.strictObject({data:rows}).transform(data=>data.data),
 z.strictObject({merge_requests:rows}).transform(data=>data.merge_requests)
]);
function parse<T>(schema:z.ZodType<T>,output:string):T{
 try{return schema.parse(JSON.parse(output));}
 catch{throw invalid();}
}

function checkIdentity(m:MrView,r:Task,target:ReturnType<typeof project>,detail:boolean){
 const iid=m.iid;
 if(!iid||!/^[1-9]\d{0,11}$/.test(iid)||!m.state||!m.source_branch||!m.target_branch||m.error||m.errors)throw invalid();
 if(m.source_branch!==r.source||m.target_branch!==r.branch||
    m.source_project_id!==undefined&&m.target_project_id!==undefined&&m.source_project_id!==m.target_project_id)throw mismatch();
 if(m.state==='locked')throw locked();
 const urls=[m.web_url,m.mr_url].filter(v=>v!==undefined);
 const shas=[m.sha,m.diff_refs?.head_sha].filter(v=>v!==undefined);
 // Closed records are never linked or opened. Their detail still needs an
 // exact commit even if CodeHub does not supply a web URL.
 if(detail&&(!shas.length||m.state!=='closed'&&!urls.length))throw invalid();
 if(!r.sha||shas.some(sha=>sha!==r.sha))throw mismatch();
 for(const value of urls){
  const url=URL.parse(value);
  if(!url||!target.origins.has(url.origin)||
     !['/','/-/'].some(separator=>value.replace(/\/$/,'')===url.origin+'/'+target.name+separator+'merge_requests/'+iid))
   throw mismatch();
 }
 return {iid,kind:m.state};
}

export async function remoteRepairBranch(r:Pick<Task,'source'|'sha'>,run:Execute){
 const ref='refs/heads/'+r.source;
 const remote=(await run(['git','ls-remote','--heads','origin',ref],'核对远端修复分支')).replace(/\r?\n$/,'');
 if(remote&&(!r.sha||remote!==r.sha+'\t'+ref))throw new FixError('远端修复分支与本地提交不一致，请人工核对');
 return !!remote;
}

// Read-only. The caller checks the local workspace and origin before calling this
// and repeats the lookup after compilation, immediately before a confirmed upload.
export async function lookupPublish(r:Task,origin:string,run:Execute,pushed?:PushedBranch):Promise<PublishLookup>{
 const {source,branch,sha}=r;
 if(!branch||branchName.safeParse(branch).data!==branch||
    !source?.startsWith(branch+'_')||!/^[a-zA-Z0-9_]+$/.test(source.slice(branch.length+1))||sha!==''&&!hash.test(sha))
  throw new FixError('任务的分支或提交无效，无法核对远端');
 const target=project(r.repo,origin);
 if(pushed&&(!sha||pushed.sha!==sha||pushed.source!==source||pushed.branch!==branch||!Array.isArray(pushed.closedIids)))
  throw mismatch();
 async function read(args:string[],label:string){
  try{return await run(args,label);}
  catch(error){
   if(error instanceof FixError||error instanceof Error&&error.name==='AbortError')throw error;
   throw new FixError(label+'失败，请检查连接和访问权限');
  }
 }
 const remote=await remoteRepairBranch(r,read);
 const query=(args:string[],label:string)=>read(['codehub-cli','mr',...args,'-p',target.name,'--no-cache','--format','json','--columns',columns],label);
 // The CLI has no "all" state. Include other targets and require all three queries to succeed.
 let match:MrView|undefined;
 const closed:MrView[]=[],seen=new Set<string>();
 for(const state of ['opened','merged','closed']){
  const items=parse(list,await query(['list','--state',state,'--source-branch',source,'--limit','100'],'核对已有MR'));
  // A full page cannot prove that the confirmation covers the entire history.
  if(items.length>=100)throw invalid();
  for(const item of items){
   if(item.state==='locked')throw locked();
   if(item.state!==state||!item.iid)throw invalid();
   if(seen.has(item.iid)||state!=='closed'&&match)
    throw new FixError('修复分支匹配到多个 MR，请人工核对');
   seen.add(item.iid);
   if(state==='closed')closed.push(item);
   else match=item;
  }
 }
 async function detail(item:MrView){
  const candidate=checkIdentity(item,r,target,false);
  const view=parse(mrSchema,await query(['view',candidate.iid],'核对远端 MR 详情'));
  const found=checkIdentity(view,r,target,true);
  if(found.iid!==candidate.iid||found.kind!==candidate.kind)throw mismatch();
  return {...found,url:view.web_url??view.mr_url};
 }
 // A distinct, previously closed MR is not a second open or merged MR.
 if(match){
  const found=await detail(match);
  if(found.kind==='closed'||!found.url)throw mismatch();
  if(pushed?.closedIids.includes(found.iid))throw new FixError('核对到原已关闭的 MR 编号，已停止关联，请人工核对');
  if(pushed?.reportedIid&&pushed.reportedIid!==found.iid)throw new FixError('新建和查询返回的 MR 编号不一致，请人工核对');
  return {kind:found.kind,iid:found.iid,url:found.url};
 }
 if(remote&&!pushed)throw new FixError('远端已有修复分支，未查到对应 MR，请人工核对');
 // Recreate only on the exact original commit. Bind the complete, stable set
 // of old numbers to the confirmation and recheck it after compilation.
 const closedIids:string[]=[];
 for(const item of closed){
  const found=await detail(item);
  if(found.kind!=='closed')throw mismatch();
  closedIids.push(found.iid);
 }
 closedIids.sort((a,b)=>Number(a)-Number(b));
 if(pushed&&JSON.stringify(closedIids)!==JSON.stringify(pushed.closedIids))
  throw new FixError('推送后已关闭的 MR 记录发生变化，请人工核对');
 return {kind:'upload',...closedIids.length?{closedIids}:{},...remote?{pushed:true}:{}};
}
