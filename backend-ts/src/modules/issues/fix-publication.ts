import {codeDirectory} from './fix-workspace.js';
import {realpath} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import type {TaskStore} from '../../platform/store.js';
import {captureJsInitialization,filterJsInitialization,type JsInitialization} from '../autout/js-initialization.js';
import type {Run} from './fixes.js';
import type {Execute} from './fix-code.js';
import {FixError} from './fix-log.js';
import {branchName,inspectSources,repo,type Baseline,type Source} from './fix-repositories.js';
import {remoteBases} from './fix-remote.js';
import {lookupPublish,type PublishLookup,type PushedBranch} from './fix-publish-lookup.js';
import {issueId} from './issue-id.js';

export const publicationDomain='issue-fix-publication';
export type Checkpoint={origin:string;base:string;tree:string;subject:string;bases:Baseline[];sources?:Source[];generated?:JsInitialization;pushed?:PushedBranch};
export type Publication={checkpoint:Checkpoint;remote:PublishLookup};
const hash=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const singleLine=(s:string)=>s.replace(/[\x00-\x1f\x7f]+/g,' ').trim();

export function metadata(r:Pick<Run,'title'|'id'|'files'>){
 const title=singleLine(r.title);
 if(!title)throw new FixError('缺少问题单标题，无法创建 MR');
 // CodeHub forwards upload metadata to the SSH service. Do not forward the
 // analysis, test output or full plan as command-line arguments.
 return {title,description:'修复'+r.id+'，涉及'+r.files.length+'个文件，服务编译通过。'};
}

export function commitSubject(r:Run,solution:string){
 const prefix='['+r.id+'][fix]';
 const summary=singleLine(solution);
 if(!summary)throw new FixError('缺少有效的修改内容，无法提交');
 const subject=[summary.split(/[。；]/)[0],singleLine(r.title)].find(s=>s&&Buffer.byteLength(prefix+s)<=180);
 return prefix+(subject||'修复问题单所述异常');
}

export function canPublish(r:Run,store:TaskStore){
 if(r.superseded||r.url||r.iid||!r.source||!r.repo)return false;
 if(r.step===4&&r.state==='待核对')return hash.test(r.sha);
 if(![2,3].includes(r.step)||!['失败','已中断'].includes(r.state))return false;
 return !!(r.sha?hash.test(r.sha):store.getRecord(publicationDomain,r.seq));
}

const changed=()=>new FixError('工作区、修复分支或提交与验证记录不一致，已停止重试');
// Maven may create a package manifest during website initialization. Pin
// only these known outputs and never trust a new, untracked build entry.
const manifests=['website/package.json','website/package-lock.json'];
export async function websiteOutputs(dir:string,run:Execute){
 const files=await run(['git','ls-files','--others','-z','--',...manifests],'Git ls-files',dir);
 const paths=files.split('\0').filter(Boolean);
 if(paths.some(path=>!manifests.includes(path)))throw changed();
 return captureJsInitialization(dir,paths.map(path=>'?? '+path).join('\n'));
}

export async function checkPublication(r:Run,root:string,origin:string,run:Execute,saved?:Checkpoint):Promise<Publication>{
 if(!issueId.safeParse(r.id).success||!/^[a-f0-9]{12}$/.test(r.seq)||!repo.safeParse(r.repo).success||
    !branchName.safeParse(r.branch).success||!r.source.startsWith(r.branch+'_')||
    r.dir!==resolve(codeDirectory(root,r),r.repo)||r.sha&&!hash.test(r.sha)||!r.sha&&!saved||
    await realpath(resolve(r.dir,'.git'))!==resolve(codeDirectory(await realpath(root),r),r.repo,'.git'))throw changed();
 const git=(...args:string[])=>run(['git',...args],'Git '+args[0]);
 if(await git('remote','get-url','--all','origin')!==origin||await git('remote','get-url','--push','--all','origin')!==origin||
    await git('branch','--show-current')!==r.source||await git('rev-parse','HEAD')!==(r.sha||saved?.base))
  throw changed();
 // On pre-upgrade tasks the recorded immutable commit is the only trusted
 // source of the tree and parent. Never infer a checkpoint from a dirty index.
 const base=r.sha?await git('rev-parse','HEAD^'):saved!.base;
 const tree=r.sha?await git('rev-parse','HEAD^{tree}'):saved!.tree;
 const checkpoint:Checkpoint=saved??{base,tree,origin,subject:'',bases:[{name:r.repo,sha:base}]};
 if(!hash.test(base)||!hash.test(tree)||checkpoint.base!==base||checkpoint.tree!==tree||checkpoint.origin!==origin||
    await git('diff','--cached','--name-only',tree)||await git('diff','--name-only'))throw changed();
 const remote=await lookupPublish(r,origin,run,checkpoint.pushed);
 if(remote.kind==='upload'){
  // A previous create was accepted. Never create a second review while
  // that review is missing from the project's branch index.
  if(checkpoint.pushed?.createAccepted)throw new FixError('创建 MR 已返回成功，远端列表尚未确认，请稍后重新核对');
  if(checkpoint.sources&&checkpoint.sources.length>1)
   await inspectSources(dirname(r.dir),checkpoint.sources,r.branch,run,{name:r.repo,branch:r.source});
  const others=await git('ls-files','--others','--exclude-standard','-z',
   ...['target','node_modules','dist','build','coverage'].map(dir=>'--exclude='+dir+'/'));
  if(others.split('\0').some(path=>path&&!Object.hasOwn(checkpoint.generated??{},path)))throw changed();
  if(await git('ls-files','--others','-z','--','pom.xml','.ci/settings.xml','package.json','website/pom.xml'))throw changed();
  const outputs=await websiteOutputs(r.dir,run);
  if(Object.keys(outputs).some(path=>!Object.hasOwn(checkpoint.generated??{},path)))throw changed();
  if(checkpoint.generated)await filterJsInitialization(r.dir,'',checkpoint.generated).catch(()=>{throw changed();});
  await remoteBases(dirname(r.dir),checkpoint.bases,r.branch,run);
  // Network queries take time. Check local identity again before allowing a write.
  if(await git('branch','--show-current')!==r.source||await git('rev-parse','HEAD')!==(r.sha||base)||
     await git('diff','--cached','--name-only',tree)||await git('diff','--name-only')||
     await git('remote','get-url','--all','origin')!==origin||await git('remote','get-url','--push','--all','origin')!==origin)
   throw changed();
 }
 return {checkpoint,remote};
}

export async function commitVerified(r:Run,checkpoint:Checkpoint,run:Execute){
 const {subject,tree,base}=checkpoint;
 const git=(...args:string[])=>run(['git',...args],'Git '+args[0]);
 await git('commit','-m',subject);
 if(await git('rev-parse','HEAD^{tree}')!==tree||await git('rev-parse','HEAD^')!==base)throw new FixError('提交与验证快照不一致');
 if(await git('show','-s','--format=%s','HEAD')!==subject)throw new FixError('提交信息与修复内容不一致，已停止上传');
 const sha=await git('rev-parse','HEAD');
 if(!hash.test(sha))throw changed();
 r.sha=sha;
}
