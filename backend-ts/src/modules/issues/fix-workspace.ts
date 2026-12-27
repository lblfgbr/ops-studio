import {randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,readdirSync,realpathSync,renameSync,rmdirSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {FixError} from './fix-log.js';
import {issueId} from './issue-id.js';

const domain='issue-fix-workspace',uuid=z.uuidv4();
type Target={id:string;seq:string;workspaceVersion?:number};
type Owner={root:string;path:string;dev:string;ino:string;birth:string};
export type RunRemoval={run:Target;owner:Owner|undefined;exists:boolean;staged?:string;jobs?:ReadonlySet<string>};

const changed=()=>Object.assign(new FixError('任务工作目录归属或实际路径已变化，请核对目录和权限'),{statusCode:409});
const stat=(path:string)=>lstatSync(path,{bigint:true,throwIfNoEntry:false});

export function issueWorkspace(store:TaskStore){
 const config=store.getRecord<{config?:{workspaceRoot?:string}}>('auto-ut-report-config','main')?.config;
 return resolve(process.env.OPS_ISSUE_WORKSPACE||config?.workspaceRoot||'data/platform','issues');
}
function runPath(root:string,r:Target){
 if(!issueId.safeParse(r.id).success||!/^[a-f0-9]{12}$/.test(r.seq))throw changed();
 return resolve(root,r.id,'run-'+r.seq);
}
export function codeDirectory(root:string,r:Target){
 const path=runPath(root,r);
 return r.workspaceVersion===2?join(path,'code'):path;
}

function directory(path:string,create=false){
 let info=stat(path);
 if(!info&&create){
  mkdirSync(path,{mode:0o700});
  info=stat(path);
 }
 if(info&&(!info.isDirectory()||info.isSymbolicLink()||realpathSync(path)!==path))throw changed();
 return info;
}
function identity(root:string,path:string):Owner{
 const info=directory(path);
 if(!info)throw changed();
 return {root,path,dev:String(info.dev),ino:String(info.ino),birth:String(info.birthtimeNs)};
}
function sameDirectory(owner:Owner,path:string){
 const info=identity(owner.root,path);
 if(owner.dev!==info.dev||owner.ino!==info.ino||owner.birth!==info.birth)throw changed();
}

// Never infer ownership from a matching name. An older checkout may predate
// the ownership record and can contain files that the user maintained by hand.
export function checkedRunDirectory(store:TaskStore,r:Target):string|undefined{
 if(r.workspaceVersion!==2)return;
 const root=issueWorkspace(store),path=runPath(root,r);
 const owner=store.getRecord<Owner>(domain,r.seq);
 if(owner&&(owner.root!==root||owner.path!==path))throw changed();
 if(!directory(root)||!directory(join(root,r.id))||!directory(path))return;
 if(!owner)throw changed();
 sameDirectory(owner,path);
 return path;
}

export function createRunDirectory(store:TaskStore,r:Target){
 if(r.workspaceVersion!==2)throw changed();
 const root=issueWorkspace(store),path=runPath(root,r);
 if(store.getRecord<Owner>(domain,r.seq)){
  const current=checkedRunDirectory(store,r);
  if(!current)throw changed();
  return current;
 }
 // Check each managed ancestor before creating anything inside it.
 const base=resolve(root,'..');
 mkdirSync(base,{recursive:true,mode:0o700});
 directory(base);
 directory(root,true);
 directory(join(root,r.id),true);
 if(stat(path))throw changed();
 mkdirSync(path,{mode:0o700});
 try{store.putRecord(domain,r.seq,identity(root,path));}
 catch(error){try{rmdirSync(path);}catch{/* Never recurse into an unrecorded directory. */}throw error;}
 return path;
}

function checkContents(path:string,jobs?:ReadonlySet<string>){
 for(const name of readdirSync(path)){
  const child=join(path,name);
  if(!directory(child))throw changed();
  if(name==='code'||name.startsWith('code.partial-')&&uuid.safeParse(name.slice('code.partial-'.length)).success)continue;
  if(name!=='logs')throw changed();
  for(const job of readdirSync(child)){
   const folder=join(child,job);
   if(!uuid.safeParse(job).success||jobs&&!jobs.has(job)||!directory(folder))throw changed();
   for(const file of readdirSync(folder)){
    const info=stat(join(folder,file));
    if(!/^(?:0|[1-9]|[1-7]\d)\.zip$/.test(file)||!info?.isFile()||info.nlink!==1n)throw changed();
   }
  }
 }
}

export function prepareRunRemoval(store:TaskStore,r:Target):RunRemoval|undefined{
 if(r.workspaceVersion!==2)return;
 const path=checkedRunDirectory(store,r);
 if(path)checkContents(path);
 return {run:{id:r.id,seq:r.seq,workspaceVersion:2},owner:store.getRecord<Owner>(domain,r.seq),exists:!!path};
}

// The caller checks the entire batch first. Move only verified directories
// aside in the transaction, keeping rollback possible until SQLite commits.
export function stageRunRemoval(store:TaskStore,plan:RunRemoval|undefined,jobs:readonly string[]=[]){
 if(!plan)return;
 const {run,owner}=plan,path=checkedRunDirectory(store,run);
 if(plan.staged||plan.exists!==!!path)throw changed();
 if(path){
  if(!owner||owner.path!==path)throw changed();
  sameDirectory(owner,path);
  plan.jobs=new Set(jobs);
  checkContents(path,plan.jobs);
  const staged=path+'.removing-'+randomUUID();
  if(stat(staged))throw changed();
  renameSync(path,staged);
  plan.staged=staged;
  sameDirectory(owner,staged);
 }
 store.deleteRecord(domain,run.seq);
}

export function restoreRunRemoval(plan:RunRemoval|undefined){
 if(!plan?.staged||!plan.owner)return;
 const {owner,staged}=plan;
 sameDirectory(owner,staged);
 if(stat(owner.path))throw changed();
 renameSync(staged,owner.path);
 delete plan.staged;
}

export async function removeRunDirectory(plan:RunRemoval|undefined){
 if(!plan?.staged||!plan.owner)return;
 const {owner,staged}=plan;
 sameDirectory(owner,staged);
 checkContents(staged,plan.jobs);
 await rm(staged,{recursive:true});
 delete plan.staged;
}
