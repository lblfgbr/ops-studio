import {setTimeout as delay} from 'node:timers/promises';
import {mrIid,parseMr} from '../autout/mr-codehub.js';
import type {Execute} from './fix-code.js';
import {failureReason,FixError,type fixLogger} from './fix-log.js';
import {metadata} from './fix-publication.js';
import {lookupPublish,publishProject,remoteRepairBranch,type PushedBranch} from './fix-publish-lookup.js';
import type {Run} from './fixes.js';
import {isLocalIssue} from './issue-id.js';

// Only an absent destination satisfies the empty lease. Even a concurrent
// fast-forward must be rejected. Git also exits 0 for an existing identical
// ref, so only the new-ref porcelain record is proof that this task pushed.
export async function pushRepairBranch(r:Pick<Run,'sha'|'source'>,run:Execute){
 const ref='refs/heads/'+r.source;
 const spec=r.sha+':'+ref;
 const output=await run(['git','push','--porcelain','--no-follow-tags','--recurse-submodules=no',
  '--force-with-lease='+ref+':','origin',spec],'推送修复分支');
 const rows=output.split(/\r?\n/).filter(line=>line.includes('\t'));
 if(rows.length!==1||!rows[0]!.startsWith('*\t'+spec+'\t'))
  throw new FixError('未确认本任务新建了远端修复分支，已停止创建 MR，请重新核对');
}

// One user confirmation permits one create, even if the CLI reports failure.
// Only the read-only lookup may repeat while CodeHub indexes the new review.
export async function createRepairMr(r:Run,origin:string,pushed:PushedBranch,run:Execute,
 save:()=>void,log:ReturnType<typeof fixLogger>){
 const {title,description}=metadata(r);
 const link=isLocalIssue(r.id)?[]:['--e2e-issues',r.id];
 const project=publishProject(r.repo,origin);
 // The create command takes a branch name, not a commit. Check the tip again
 // after the slower repository, history and baseline lookups.
 if(!await remoteRepairBranch(r,run))throw new FixError('远端修复分支已不存在，请重新核对');
 let errorReason='',output='';
 try{
  output=await run(['codehub-cli','mr','create','--source-branch',r.source,'--target-branch',r.branch,
   '--title',title,'--description',description,...link,'-p',project,'--no-cache','--format','json'],'创建 CodeHub MR');
 }catch(error){
  errorReason=failureReason(error);
  log('upload_recovery',{reason:errorReason});
 }
 let reported:string|undefined;
 if(output){
  try{reported=mrIid(parseMr(output));}catch{/* Some versions only return a summary. */}
 }
 if(!errorReason){
  // An exit status of zero can come with an empty or non-JSON summary.
  // Never issue another create just because the index was slow to refresh.
  pushed.createAccepted=true;
  if(reported&&/^[1-9]\d{0,11}$/.test(reported))pushed.reportedIid=reported;
  save();
 }
 for(let attempt=0;attempt<3;attempt++){
  if(attempt)await delay(1500);
  const current=await lookupPublish(r,origin,run,pushed);
  if(current.kind!=='upload')return current;
 }
 const reason=errorReason||'尚未查到新 MR';
 throw new FixError('修复分支已推送，'+reason+'。请核对并重试，不会自动重复创建 MR');
}
