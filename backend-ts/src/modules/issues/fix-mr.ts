import {realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import type {TaskStore} from '../../platform/store.js';
import {type AutoUtTask,mrUploadCommand} from '../autout/autout.js';
import {issueTitle,mrIid,parseMr} from '../autout/mr-codehub.js';
import {type MrConfiguration,type MrRoles} from '../autout/mr-settings.js';
import {MrWorkflow,newTracking,type MrTracking} from '../autout/mr-workflow.js';
import {lookupPublish,publishProject} from './fix-publish-lookup.js';
import {metadata} from './fix-publication.js';
import {checkedUrl} from './fix-repositories.js';
import type {Execute} from './fix-code.js';
import {failureReason,FixError,MrRoleFailure,type fixLogger} from './fix-log.js';
import type {Run} from './fixes.js';

export const mrDomain='issue-fix-mr';
// Keep role names and per-MR exclusions out of the public run list and logs.
export type MrSnapshot=Pick<MrTracking,'setup'|'rejectedRoles'>&{roles:MrRoles;origin:string;iid:string;url:string;sha:string};
export type Resume={type:'retry';snapshot:MrSnapshot}|{type:'apply-settings'}|{type:'heartbeat';snapshot:MrSnapshot|undefined};
export type MrRecovery={attempts:number;paused:boolean;readOnly?:true;lastError?:string};
export const maxChecks=3;
export class PauseRecovery extends FixError {}
class ConfirmedMerge extends Error {}
type Publish={type:'upload'|'attach'}|{type:'recreate';closedIids:string[]}|Resume;

export function attached(r:Run){
 const url=URL.parse(r.url);
 return r.step===4&&/^\d{1,12}$/.test(r.iid)&&!!url&&['https:','http:'].includes(url.protocol)&&
  !url.username&&!url.password&&url.pathname.replace(/\/$/,'').endsWith('/merge_requests/'+r.iid);
}

export async function checkWorkspace(root:string,r:Run,expected:string|undefined,run:Execute){
 if(!attached(r)||!/^DTS\d{5,24}$/.test(r.id)||!/^[a-z0-9][\w.-]{0,119}$/i.test(r.repo)||
    r.dir!==resolve(root,r.id,'run-'+r.seq,r.repo)||
    await realpath(resolve(r.dir,'.git'))!==resolve(await realpath(root),r.id,'run-'+r.seq,r.repo,'.git'))
  throw new PauseRecovery('原 MR 工作目录已变化，请核对仓库');
 const git=(...args:string[])=>run(['git',...args],'Git '+args[0]);
 const origin=await git('remote','get-url','--all','origin');
 // A pre-upgrade task has no snapshot. Check the existing checkout without requiring fresh ticket analysis.
 if(expected===undefined)checkedUrl(r.repo,origin,'mapping');
 if(expected!==undefined&&origin!==expected||await git('remote','get-url','--push','--all','origin')!==origin||
    await git('branch','--show-current')!==r.source||await git('rev-parse','HEAD')!==r.sha)
  throw new PauseRecovery('原 MR 工作区、分支或提交已变化，已停止配置');
 return origin;
}
function checkView(r:Run,output:string,action:Publish){
 const view=parseMr(output);
 const urls=[view.web_url,view.mr_url].filter(url=>url!==undefined);
 const shas=[view.sha,view.diff_refs?.head_sha].filter(sha=>sha!==undefined);
 if((action.type!=='upload'||view.state==='merged')&&(!urls.length||!shas.length||!view.source_branch||!view.target_branch))
  throw new FixError('远端未返回可核对的 MR 地址、分支或提交，已停止配置');
 if(!attached(r)||mrIid(view)!==r.iid||urls.some(url=>url.replace(/\/$/,'')!==r.url.replace(/\/$/,''))||
    view.source_branch!==undefined&&view.source_branch!==r.source||view.target_branch!==undefined&&view.target_branch!==r.branch||
    shas.some(sha=>sha!==r.sha))
  throw new PauseRecovery('远端 MR 与任务记录不一致，已停止配置');
 // This can also happen between two role updates. Stop immediately, without invoking UT notifications.
 if(view.state==='merged')throw new ConfirmedMerge();
 if(view.state!=='opened')throw new PauseRecovery('远端 MR 未处于打开状态，已停止配置');
 if(action.type==='heartbeat'){
  const title=issueTitle(view,r.id);
  if(!title||view.title!==title)throw new PauseRecovery('原 MR 的关联单号或标题未确认，请手动核对');
 }
}

export async function publish(r:Run,run:Execute,origin:string,action:Publish,config:MrConfiguration,
 store:TaskStore,save:(r:Run)=>void,log:ReturnType<typeof fixLogger>){
 const project=publishProject(r.repo,origin);
 const mr=newTracking(config.snapshot(r.repo));mr.sha=r.sha;
 const automatic=action.type==='heartbeat';
 let updated=false,unverified=false,recovered=false;
 if((action.type==='retry'||automatic)&&action.snapshot){
  mr.config.roles=action.snapshot.roles;
  // The heartbeat checks current remote membership even for steps previously marked complete.
  if(!automatic)mr.setup=action.snapshot.setup;
  if(action.snapshot.rejectedRoles)mr.rejectedRoles=action.snapshot.rejectedRoles;
 }
 if(action.type!=='upload'&&action.type!=='recreate')mr.iid=r.iid;
 const task:AutoUtTask={id:r.seq,repository:r.repo,username:'',ticket:r.id,baseBranch:r.branch,repairBranch:r.source,
  reportedFailedTests:0,lineGoal:0,branchGoal:0,workspaceRoot:r.dir,executionMode:'AUTOMATIC',status:'PR_CREATING',
  nextStage:'PUBLISH',progress:80,attempts:1,message:'',pullRequestUrl:r.url,createdAt:r.created,updatedAt:r.created,
  history:[],liveEvents:[],liveSequence:0,governance:{mode:'NONE',coverageLow:false,maxClasses:0},mr};
 function remember(){
  if(!mr.writePending)unverified=false;
  r.url=task.pullRequestUrl;r.iid=mr.iid;
  if(attached(r)){
   // A failed check must not erase the checkpoints used by a later manual retry.
   const setup=action.type==='heartbeat'?{...action.snapshot?.setup,...mr.setup}:mr.setup;
   const snapshot:MrSnapshot={origin,iid:r.iid,url:r.url,sha:r.sha,roles:mr.config.roles,setup,
    ...(mr.rejectedRoles?{rejectedRoles:mr.rejectedRoles}:{})};
   store.putRecord(mrDomain,r.seq,snapshot,r.created);
   r.mrRetry=true;
  }
  save(r);
 }
 const workflow=new MrWorkflow({
  optionalPeople:{onExclude(role,excludedCount,remainingCount,reason){
   log('mr_people_excluded',{role,excludedCount,remainingCount,reason});
  }},
  run:async(_,args,label)=>{
   if(automatic&&args[2]!=='view'){
    if(args[2]!=='update'||!['--approval-reviewers','--approval-approvers','--assignees'].includes(args[4]!)||!r.mrRecovery)
     throw new PauseRecovery('自动核对仅允许补齐原 MR 的人员配置');
    if(r.mrRecovery.readOnly)throw new FixError('远端人员配置尚未生效，请手动核对');
   }
   // An MR found by branch after an upload error may belong to a
   // concurrent push. Require its full identity before any setup write.
   if(args[2]==='list')recovered=true;
   if(args[2]==='update'){updated=true;unverified=true;}
   const output=await run([...args,'-p',project,'--no-cache'],label);
   if(args[2]==='view')checkView(r,output,recovered?{type:'attach'}:action);
   return {exitCode:0,output};
  },
  save:remember,
  event:(_,message)=>{if(message.startsWith('MR 上传已返回成功'))log('upload_recovery',{reason:'上传响应缺少可确认的 MR 信息，查询远端'});},
  state:()=>{},loginWelink:async()=>false,notifySelf:async()=>{},repair:async()=>{throw new FixError('仅创建 MR');}
 });
 if(action.type==='upload'||action.type==='recreate'){
  const {title,description}=metadata(r);
  const upload=()=>run([...mrUploadCommand(task,title,description),'-p',project],'上传 CodeHub MR');
  if(action.type==='recreate'){
   // Upload can return an existing review. Never bind its response directly,
   // even on success. Only a fresh, verified and distinct MR may be updated.
   let reported:string|undefined;
   try{
    const output=await upload();
    try{reported=mrIid(parseMr(output));}
    catch{/* The CLI may omit the MR in its upload response. Verify by branch below. */}
   }catch(error){log('upload_recovery',{reason:failureReason(error)});}
   const current=await lookupPublish(r,origin,run);
   if(current.kind==='upload'||action.closedIids.includes(current.iid)||reported&&reported!==current.iid)
    throw new FixError('未确认新 MR 编号，请核对远端，不会重复上传');
   workflow.attach(task,{iid:current.iid,web_url:current.url});
  }else{
   try{await workflow.confirmUpload(task,await upload());}
   catch(error){
    log('upload_recovery',{reason:failureReason(error)});
    if(!await workflow.recoverUpload(task))throw new FixError('上传结果未确认，请核对远端，不会重复上传');
   }
  }
 }else if(!automatic)remember();
 let merged=false;
 try{
  await workflow.setup(task);
  if(mr.phase!=='PIPELINE')throw new PauseRecovery('请手动核对远端 MR 状态');
 }catch(error){
  if(!(error instanceof ConfirmedMerge)){
   // Only this pass may correct explicitly rejected lists. An accepted write followed by a
   // failed read, or any failed automatic write, must only be reconciled by reads afterwards.
   if(automatic&&updated||unverified&&!(error instanceof MrRoleFailure)){
    r.mrRecovery??={attempts:0,paused:false};
    r.mrRecovery.readOnly=true;
   }
   throw error;
  }
  merged=true;
 }
 const prefix=automatic?'第 '+r.mrRecovery?.attempts+' 次自动核对完成。':'';
 delete r.mrRetry;delete r.diagnostic;delete r.mrRecovery;
 const names={reviewers:'检视人',approvers:'审核人',assignees:'合并人'};
 const skipped=(['reviewers','approvers','assignees'] as const).flatMap(role=>{
  const count=mr.rejectedRoles?.[role]?.length;
  return count?[names[role]+' '+count+' 人']:[];
 });
 r.state=merged?'已合入':'已创建 MR';r.step=5;
 r.message=prefix+(merged?'已确认原 MR 已合入，已停止核对。':
  '已关联 DTS，等待评审'+(skipped.length?' · 已跳过未能标记的'+skipped.join('、'):''));
 save(r);
 store.deleteRecord(mrDomain,r.seq);
}
