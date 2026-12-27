import type {runProcess} from '../../infrastructure/process.js';
import {mrSchema,safeMrUrl} from '../autout/mr-codehub.js';
import {isDtsClosed,isDtsDeveloperFix} from './dts-status.js';
import type {Run} from './fixes.js';

type Node={status?:string;statusCode?:string};
const later=new Set([
 '待验证','等待验证','验证中','测试人员验证','测试人员回归测试','回归测试','回归验证',
 '提交人验证','解决方案验证','验收中','验证通过','已解决','已验证','待关闭','确认关闭'
]);

// A change of assignee, suspension or an unrecognised status is not evidence
// of completion. Different DTS installations use different codes for review.
export function leftDevelopment(before:Node,after:Node):boolean{
 if(!isDtsDeveloperFix(before.status,before.statusCode))return false;
 const name=after.status?.trim()??'',code=after.statusCode?.trim()??'';
 if(/^DTS00[1-9]$/.test(code))return false;
 return isDtsClosed(name,code)||later.has(name);
}

const columns='iid,state,source_branch,target_branch,sha,diff_refs,web_url,mr_url,source_project_id,target_project_id';
const link=/^https?:\/\/(?:codehub(?:-[a-z]+){0,2}|[a-z0-9-]+\.codehub)\.huawei\.com\/([a-z0-9][\w.-]*(?:\/[a-z0-9][\w.-]*)+)(?:\/-)?\/merge_requests\/([1-9]\d{0,11})\/?$/i;

// Only a single, complete read of the recorded MR can authorise cleanup.
// A merge commit can have a different SHA. Verify the source head instead.
export async function confirmedMerge(r:Run,execute:typeof runProcess,signal:AbortSignal):Promise<boolean>{
 try{
  const url=safeMrUrl(r.url),matched=link.exec(url),project=matched?.[1];
  if(!project||project.length>512||project.includes('..')||project.split('/').at(-1)!==r.repo||matched[2]!==r.iid||
     !r.source?.trim()||!r.branch?.trim()||r.source===r.branch||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(r.sha))return false;
  signal.throwIfAborted();
  const result=await execute(['codehub-cli','mr','view',url,'--format','json','--columns',columns,'--no-cache'],
   process.cwd(),30000,undefined,undefined,undefined,signal,120000,true);
  if(signal.aborted||result.exitCode!==0||result.outputTruncated||result.terminationReason==='timeout')return false;
  // Do not extract a success object out of mixed diagnostics or a list.
  const view=mrSchema.parse(JSON.parse(result.output));
  if(view.error||view.errors||view.state!=='merged'||view.iid!==r.iid||
     view.source_branch!==r.source||view.target_branch!==r.branch||
     view.source_project_id!==undefined&&view.target_project_id!==undefined&&view.source_project_id!==view.target_project_id)return false;
  const urls=[view.web_url,view.mr_url].filter(v=>v!==undefined);
  const heads=[view.sha,view.diff_refs?.head_sha].filter(v=>v!==undefined);
  return urls.length>0&&urls.every(v=>v.replace(/\/$/,'')===url.replace(/\/$/,''))&&
   heads.length>0&&heads.every(v=>v===r.sha);
 }catch{return false;}
}
