import {randomUUID} from 'node:crypto';
import {lstat,mkdir,open,realpath,rm} from 'node:fs/promises';
import {join,relative,resolve,sep} from 'node:path';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import type {RunOwner} from '../osmu/jobs.js';
import {unpackArchive,unpackBudget} from '../osmu/unpack.js';
import {checkedRunDirectory} from './fix-workspace.js';

type Archive={service:string;read:(signal:AbortSignal)=>Promise<Buffer>};
const invalid=()=>Error('日志解压目录无效');
function safePart(part:string){
 return !!part&&part.length<=255&&!/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(part)&&
  !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part);
}

const domain='issue-log-workspace';
type Folder={id:string;owner:RunOwner;identity:string};
async function identity(root:string){
 const info=await lstat(root,{bigint:true});
 if(!info.isDirectory()||await realpath(root)!==root)throw invalid();
 return [info.dev,info.ino,info.birthtimeNs].join(':');
}
async function checked(store:TaskStore,folder:Folder){
 const run=checkedRunDirectory(store,folder.owner);
 if(!run||!z.uuidv4().safeParse(folder.id).success)throw invalid();
 const root=join(run,'log-input-'+folder.id);
 if(await identity(root)!==folder.identity)throw invalid();
 return root;
}
async function removeFolder(store:TaskStore,folder:Folder){
 const root=await checked(store,folder);
 await rm(root,{recursive:true});
 store.deleteRecord(domain,folder.id);
}

// On restart remove only directories explicitly registered by this process.
// An unrecognized or replaced directory must be left for manual inspection.
export async function cleanupLogInputs(store:TaskStore){
 let failed=0;
 for(const folder of store.records<Folder>(domain)){
  try{await removeFolder(store,folder);}
  catch(error){
   if(error instanceof Error&&'code' in error&&error.code==='ENOENT')store.deleteRecord(domain,folder.id);
   else failed++;
  }
 }
 return failed;
}

// Separate from both the Git checkouts and the immutable downloads. Each
// discussion gets a fresh directory, never the previous agent's working copy.
export async function expandLogs(store:TaskStore,owner:RunOwner,archives:Archive[],signal:AbortSignal,missing=0){
 signal.throwIfAborted();
 const run=checkedRunDirectory(store,owner);
 if(!run)throw invalid();
 const id=randomUUID(),root=join(run,'log-input-'+id);
 await mkdir(root,{mode:0o700});
 const folder={id,owner,identity:await identity(root)};
 const remove=()=>removeFolder(store,folder);
 const budget=unpackBudget(),services:{service:string;files:number}[]=[];
 budget.skipped=missing;
 try{
  store.putRecord(domain,id,folder);
  for(const archive of archives){
   signal.throwIfAborted();
   let data:Buffer;
   try{data=await archive.read(signal);}
   catch{signal.throwIfAborted();budget.skipped++;continue;}
   const before=budget.files;
   await checked(store,folder);
   await unpackArchive(data,signal,async(path,body)=>{
    signal.throwIfAborted();
    const parts=[archive.service,...path.split('/')];
    if(parts.some(part=>!safePart(part)))throw invalid();
    const name=parts.pop()!;
    let directory=root;
    for(const part of parts){
     directory=join(directory,part);
     try{await mkdir(directory,{mode:0o700});}
     catch(error){if(!(error instanceof Error&&'code' in error&&error.code==='EEXIST'))throw error;}
     if(!(await lstat(directory)).isDirectory()||await realpath(directory)!==directory)throw invalid();
    }
    // Never follow a link or overwrite another service, an earlier entry or
    // a file left by another process. Archive modes are intentionally ignored.
    const handle=await open(join(directory,name),'wx',0o400);
    try{await handle.writeFile(body,{signal});}finally{await handle.close();}
   },budget);
   if(budget.files>before)services.push({service:archive.service,files:budget.files-before});
  }
  signal.throwIfAborted();
  await checked(store,folder);
  return {services,files:budget.files,skipped:budget.skipped,remove,path:()=>checked(store,folder),
   contains:(cwd:string,path:unknown)=>{
    if(typeof path!=='string')return false;
    const absolute=resolve(cwd,path.replaceAll('\\','/'));
    return absolute===root||absolute.startsWith(root+sep);
   },
   input:(cwd:string)=>({目录:relative(cwd,root).split(sep).join('/'),服务:services,文件数:budget.files,跳过数:budget.skipped})};
 }catch(error){
  await remove();
  throw error;
 }
}
