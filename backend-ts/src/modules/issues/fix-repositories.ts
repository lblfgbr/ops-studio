import {readdir,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {repositoryUrl} from '../autout/autout.js';
import type {Execute} from './fix-code.js';
import {FixError} from './fix-log.js';
import type {Dependency} from './rules.js';

export const repo=z.string().trim().regex(/^[A-Za-z0-9][\w.-]{0,119}$/).refine(v=>!v.includes('..')&&!v.endsWith('.'));
export const branchName=z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/)
 .refine(v=>!v.includes('..')&&!v.endsWith('.')&&!v.split('/').some(part=>!part||part.startsWith('.')||part.endsWith('.lock')));
export type Source={name:string;url:string};
export type Baseline={name:string;sha:string};
const conflict=(message:string)=>Object.assign(new FixError(message),{statusCode:409});

// The browser sends names only. A document may point at another CodeHub project,
// but cannot supply credentials, arbitrary network endpoints or Git options.
export function checkedUrl(name:string,url:string,source:'card'|'mapping'|'manual'){
 const remote=URL.parse(url);
 if(!remote||remote.password||remote.search||remote.hash||/[\s\\]/.test(url))
  throw conflict(name+' 的 CodeHub 仓库地址无效，请检查仓库配置');
 const ssh=remote.protocol==='ssh:';
 const regional=ssh&&remote.username==='git'&&remote.port==='2222'&&/^codehub-[a-z]{2,4}-[a-z]\.huawei\.com$/.test(remote.hostname);
 const host=remote.hostname.endsWith('.codehub.huawei.com')||regional;
 const transport=ssh||(!remote.username&&['https:','http:'].includes(remote.protocol));
 const cardTransport=ssh?['','git'].includes(remote.username)&&['','22','2222'].includes(remote.port):
  remote.protocol==='https:'&&!remote.port;
 const cardPath=/^\/(?:[\w.-]+\/)*[\w.-]+\.git$/i.test(remote.pathname)&&remote.pathname.endsWith('/'+name+'.git');
 if(!host||!transport||source==='card'&&(!cardTransport||!cardPath))
  throw conflict(name+' 的地址不符合 CodeHub 连接规则，请检查仓库配置');
 if(source==='mapping'&&!remote.pathname.toLowerCase().endsWith('/'+name.toLowerCase()+'.git'))
  throw conflict(name+' 的自定义地址与模块仓库名不一致，请核对仓库配置');
 return url;
}

export function resolveSources(store:TaskStore,dependencies:Dependency[]=[],
 target:{repo:string;repositories?:string[]} | {repositories:string[]}):Source[]{
 const auto=target.repositories;
 const names=auto?dependencies.map(d=>d.name):['repo' in target?target.repo:''];
 if(auto){
  const requested=new Set(auto);
  if(!names.length||requested.size!==auto.length||names.length!==requested.size||!names.every(name=>requested.has(name)))
   throw conflict('模块关联仓库已变化，请刷新后核对全部仓库');
  if(new Set(names.map(n=>n.toLowerCase())).size!==names.length)
   throw conflict('模块中存在同名或路径冲突的仓库，请核对仓库配置');
 }
 return names.map(name=>{
  if(!/^[a-z0-9][\w.-]{0,119}$/i.test(name)||name.includes('..')||name.endsWith('.')||/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name))
   throw conflict('模块中的仓库名无法用作工作目录，请核对仓库配置');
  const custom=store.getRecord<{url:string}>('auto-ut-repository',name.toLowerCase());
  const matches=dependencies.filter(d=>d.name.toLowerCase()===name.toLowerCase());
  if(!custom&&matches.length>1)throw conflict('同名仓库对应多个地址，请先核对仓库配置');
  const card=matches[0];
  if(custom)return {name,url:checkedUrl(name,custom.url,auto?'mapping':'manual')};
  if(card)return {name,url:checkedUrl(card.name,card.url,'card')};
  return {name,url:checkedUrl(name,repositoryUrl(store,name),'manual')};
 });
}

// Recheck every read-only input, not just the repository selected by the model.
export async function inspectSources(parent:string,sources:Source[],branch:string,run:Execute,checkRemote:boolean){
 const bases:Baseline[]=[];
 const root=await realpath(parent);
 if(sources.length>1){
  const entries=await readdir(parent,{withFileTypes:true});
  const names=new Set(sources.map(s=>s.name));
  if(entries.length!==names.size||entries.some(entry=>!entry.isDirectory()||!names.has(entry.name)))
   throw new FixError('分析目录中的仓库范围已变化，请重新发起分析');
 }
 for(const {name,url} of sources){
  const dir=resolve(parent,name);
  if(await realpath(resolve(dir,'.git'))!==resolve(root,name,'.git'))
   throw new FixError(name+' 的工作目录已变化，请重新发起分析');
  const git=(...args:string[])=>run(['git',...args],'Git '+args[0]+' · '+name,dir);
  if(await git('branch','--show-current')!==branch)throw new FixError(name+' 未检出目标分支');
  const sha=await git('rev-parse','HEAD');
  if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha)||await git('remote','get-url','--all','origin')!==url||
     await git('remote','get-url','--push','--all','origin')!==url)throw new FixError(name+' 的仓库地址或提交无效，请重新分析');
  if(await git('status','--porcelain','--untracked-files=all','--ignored'))throw new FixError(name+' 工作区有其他改动，请重新发起分析');
  if(checkRemote){
   const remote=await git('ls-remote','--exit-code','--refs','origin','refs/heads/'+branch);
   if(!remote.split(/\r?\n/).includes(sha+'\trefs/heads/'+branch))throw new FixError(name+' 远端目标分支已变化，请重新发起分析');
  }
  bases.push({name,sha});
 }
 return bases;
}
