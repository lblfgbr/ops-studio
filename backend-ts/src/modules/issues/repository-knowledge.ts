import {isUtf8} from 'node:buffer';
import {execFile} from 'node:child_process';
import {lstat,realpath} from 'node:fs/promises';
import {posix,resolve} from 'node:path';
import {promisify} from 'node:util';
import {marked} from 'marked';
import {redactDiagnostic} from '../autout/diagnostics.js';
import type {Baseline} from './fix-repositories.js';

type Reference={location:string;excerpt:string};
type Result={repository:string;revision:string;status:'ok'|'empty'|'unavailable';summary:string;refs:Reference[]};
type Target={path:string;anchor:string;depth:number;score:number};
type Match=Reference&{score:number;constraint:boolean};
type GitOperation='ls-tree'|'cat-file';
type Failure={operation:GitOperation|'workspace'|'retrieve';reason:string;exitCode?:number};
export type RepositoryCheckout={
 parent:string;bases:readonly Baseline[];
 onFailure?:(event:Failure&{repository:string;durationMs:number})=>void;
};
const entry='AGENTS.md',fileLimit=65536,maxPaths=20,maxDepth=3;
const execute=promisify(execFile);

// execFile errors include argv, stdout and stderr. Only allow controlled metadata into the task log.
class ReadFailure extends Error {
 constructor(readonly details:Failure){super(details.reason);}
}
function gitFailure(operation:GitOperation,error:unknown){
 const code=error instanceof Error&&'code' in error?error.code:undefined;
 const stderr=error instanceof Error&&'stderr' in error&&Buffer.isBuffer(error.stderr)?error.stderr.toString():'';
 const reason=code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?'GIT_OUTPUT_LIMIT':
  error instanceof Error&&'killed' in error&&error.killed?'GIT_TIMEOUT':
  code==='ENOENT'?'GIT_NOT_FOUND':code==='EACCES'||code==='EPERM'?'GIT_ACCESS_DENIED':
  /unable to access .{0,100}nul.{0,20}invalid argument|bad config line|reading the configuration files/i.test(stderr)?'GIT_CONFIG_ERROR':'GIT_FAILED';
 return new ReadFailure({operation,reason,...(typeof code==='number'?{exitCode:code}:{})});
}
function failureDetails(error:unknown,deadline:AbortSignal):Failure{
 if(deadline.aborted)return {operation:'retrieve',reason:'REPOSITORY_TIMEOUT'};
 if(error instanceof ReadFailure)return error.details;
 if(error instanceof Error&&'code' in error&&typeof error.code==='string'&&['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code))
  return {operation:'workspace',reason:error.code};
 return {operation:'retrieve',reason:'READ_FAILED'};
}

// Work only with committed objects. A path from a document is never a filesystem
// path, a revision expression, a glob or an argument to a network transport.
async function reader(parent:string,{name,sha}:Baseline,signal:AbortSignal){
 if(!/^[a-z0-9][\w.-]{0,119}$/i.test(name)||name.includes('..')||name.endsWith('.')||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha))throw new ReadFailure({operation:'workspace',reason:'INVALID_BASELINE'});
 const cwd=resolve(await realpath(parent),name),gitDir=resolve(cwd,'.git');
 if(await realpath(gitDir)!==gitDir||!(await lstat(gitDir)).isDirectory())throw new ReadFailure({operation:'workspace',reason:'INVALID_GIT_DIR'});
 const git=async(operation:GitOperation,...args:string[])=>{
  const {stdout}=await execute('git',['--git-dir=.git','--no-replace-objects','--literal-pathspecs',operation,...args],{
   cwd,signal,encoding:'buffer',maxBuffer:256*1024,timeout:3000,windowsHide:true,
   // Git for Windows recognizes /dev/null but can reject Node's Windows device path.
   env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:''}
  }).catch((error:unknown)=>{throw gitFailure(operation,error);});
  return stdout;
 };
 return {
  async read(path:string){
   const record=(await git('ls-tree','-l','-z',sha,'--',path)).toString();
   const match=/^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64}) +(\d+)\t([^\0]+)\0$/.exec(record);
   if(!match||match[3]!==path||Number(match[2])>fileLimit)return;
   const data=await git('cat-file','blob',match[1]!);
   if(data.length!==Number(match[2])||data.includes(0)||!isUtf8(data))return;
   return redactDiagnostic(data.toString()).replace(/^\uFEFF/,'');
  },
  async paths(){
   const names=await git('ls-tree','-r','-z','--name-only',sha);
   return names.toString().split('\0');
  }
 };
}

const sensitive=/(?:password|passwd|credential|private[ _-]?key|secret|api[ _-]?key|access[ _-]?key|token|cookie|authorization|bearer |\[REDACTED\]|密钥|私钥|凭据|密码|口令|令牌)/i;
const unsafe=/(?:\b(?:user(?:name)?|login|pwd|auth)\s*["']?\s*[:=]|账[号户]|帐号|\b(?:gh[pousr]_|sk-|AKIA)[\w-]{12,}|\b[A-Za-z0-9_+/-]{48,}|:\/\/|[<>]|[\x00-\x08\x0b-\x1f])/i;
function target(source:Target,href:string):Target|undefined{
 if(source.depth>=maxDepth||href.length>512)return;
 let decoded:string;
 try{decoded=decodeURIComponent(href);}catch{return;}
 const [raw,anchor='']=decoded.split('#');
 if(!raw||/[^\p{L}\p{N} _./()+-]/u.test(raw)||raw.startsWith('/')||sensitive.test(raw))return;
 const path=posix.join(posix.dirname(source.path),raw.endsWith('/')?raw+entry:raw);
 if(path.length>240||path.split('/').some(part=>part.startsWith('.')||part.trim()!==part)||
    !/\.(?:md|markdown|txt)$/i.test(path))return;
 return {path,anchor,depth:source.depth+1,score:0};
}

// Preserve identifiers and error codes. Overlapping pairs match Chinese symptoms
// even when the report and the heading use different word boundaries.
function scorer(query:string){
 const words=new Set<string>();
 for(const [token] of query.slice(0,4096).toLowerCase().matchAll(/[a-z0-9_]{2,}|[\p{Script=Han}]{2,}/gu)){
  if(/^[a-z0-9_]/.test(token)){
   if(!/^(?:md|txt|agents|readme|docs|src|java|ts|http|https|the|and|for)$/.test(token))words.add(token);
  }else for(let i=1;i<token.length&&words.size<96;i++){
   const word=token.slice(i-1,i+1);
   if(!/^(?:问题|出现|当前|需要|无法|错误|异常|进行|用户|模块|版本)$/.test(word))words.add(word);
  }
  if(words.size>=96)break;
 }
 return (text:string)=>{
  const value=text.toLowerCase();
  let points=0;
  for(const term of words)if(value.includes(term))points+=Math.min(8,term.length);
  return points;
 };
}

function scan(source:Target,doc:string,score:(value:string)=>number,matches:Match[],links:Target[]){
 const root=source.path===entry;
 const previous=matches.length;
 let introduction:Match|undefined;
 let heading='',blocked=0,fence='',key=false;
 let paragraph='',start=0;
 function flush(){
  if(!paragraph)return;
  const constraint=root&&/(?:约束|规范|禁止|必须|不得|不要|仅限|\b(?:never|must|required)\b)/i.test(heading+' '+paragraph);
  const anchor=source.anchor&&heading.toLowerCase().replaceAll(' ','-')===source.anchor.toLowerCase();
  const points=score(heading)*2+score(paragraph)+(anchor?20:0);
  const excerpt=(heading?heading.slice(0,80)+' · ':'')+paragraph;
  const match={location:source.path+'#L'+start,excerpt:excerpt.slice(0,480),score:points,constraint};
  if(constraint||points)matches.push(match);
  else if(source.score&&!introduction)introduction=match;
  paragraph='';
 }
 const lines=doc.split(/\r?\n/);
 for(const [index,raw] of lines.entries()){
  const line=raw.trim();
  if(/-----BEGIN .*PRIVATE KEY-----/.test(line))key=true;
  if(key){if(/-----END .*PRIVATE KEY-----/.test(line))key=false;flush();continue;}
  const delimiter=/^(`{3,}|~{3,})/.exec(line)?.[1];
  if(delimiter){if(!fence)fence=delimiter;else if(delimiter.startsWith(fence))fence='';flush();continue;}
  if(fence||!line||line.length>2048){flush();continue;}
  const title=/^(#{1,6})\s+(.+)$/.exec(line);
  if(title){
   flush();
   const level=title[1]!.length;
   if(blocked&&level<=blocked)blocked=0;
   if(!blocked&&(sensitive.test(line)||unsafe.test(line)))blocked=level;
   heading=title[2]!;
  }
  if(blocked||sensitive.test(line)||unsafe.test(line)){flush();continue;}
  if(/\.(?:md|markdown|txt)\b|\]\(/i.test(line)){
   const candidates:{href:string;label:string}[]=[];
   let nearby=line;
   marked.walkTokens(marked.Lexer.lexInline(line),token=>{
    if(token.type==='link'){
     candidates.push({href:token.href,label:token.text});
     nearby=nearby.replace(token.raw,'');
    }
   });
   for(const m of nearby.matchAll(/(?:^|[\s`(（：:])([\p{L}\p{N}_./-]+\.(?:md|markdown|txt))\b/giu))
    candidates.push({href:m[1]!,label:''});
   for(const {href,label} of candidates){
    const next=target(source,href);
    if(!next)continue;
    next.score=score(label+' '+href)*3+score(nearby)+score(heading);
    links.push(next);
   }
   if(candidates.length){flush();continue;}
  }
  if(title)continue;
  if(paragraph.length+line.length>390)flush();
  if(!paragraph)start=index+1;
  // Focus a long line on its best matching passage, while retaining its line number.
  const passage=line.length<=390?line:line.match(/.{1,390}/gu)!.sort((a,b)=>score(b)-score(a))[0]!;
  paragraph+=(paragraph?' ':'')+passage;
 }
 flush();
 if(matches.length===previous&&introduction)matches.push(introduction);
}

async function retrieve(parent:string,base:Baseline,score:(value:string)=>number,signal:AbortSignal){
 const repo=await reader(parent,base,signal);
 const root:Target={path:entry,depth:0,anchor:'',score:0};
 const visited=new Set<string>(),matches:Match[]=[],queue=new Map([[entry,root]]);
 function offer(next:Target){
  if(!visited.has(next.path)&&next.score>(queue.get(next.path)?.score??-1))queue.set(next.path,next);
 }
 let hasEntry=false,fallback=false;
 while(visited.size<maxPaths){
  signal.throwIfAborted();
  if(!queue.size){
   if(fallback||matches.some(m=>!m.constraint))break;
   fallback=true;
   offer({...root,path:'README.md'});
   // Limit the directory listing as well. Large trees can still use README
   // and all explicit links, without copying a repository into memory.
   for(const path of await repo.paths().catch(()=>[])){
    const next=target(root,path);
    if(!next||path===entry||path==='README.md')continue;
    next.score=score(path);
    if(next.score||posix.basename(path)===entry)offer(next);
   }
   if(!queue.size)break;
  }
  const current=[...queue.values()].sort((a,b)=>b.score-a.score)[0]!;
  queue.delete(current.path);
  visited.add(current.path);
  const doc=current===root?await repo.read(current.path):await repo.read(current.path).catch(()=>undefined);
  if(!doc)continue;
  if(current===root)hasEntry=true;
  const links:Target[]=[];
  scan(current,doc,score,matches,links);
  const relevant=links.filter(link=>link.score&&!visited.has(link.path));
  // An unlabeled index can point to the relevant service. Follow a small
  // selection of generic links only when their labels do not distinguish them.
  if(relevant.length)relevant.forEach(offer);
  else{
   links.filter(link=>posix.basename(link.path)===entry).forEach(offer);
   if(!matches.some(m=>!m.constraint))links.slice(0,3).forEach(offer);
  }
 }
 const ordered=matches.sort((a,b)=>b.score-a.score);
 const constraint=ordered.find(m=>m.constraint);
 const selected=[...(constraint?[constraint]:[]),...ordered.filter(m=>!m.constraint)].slice(0,4);
 return {hasEntry,refs:selected.map(({location,excerpt})=>({location,excerpt}))};
}

export async function repositoryKnowledge(context:RepositoryCheckout&{query:string;signal:AbortSignal}):Promise<Result[]>{
 const {parent,bases,query,signal}=context;
 const results:Result[]=[],score=scorer(query);
 let remaining=24;
 for(const [i,base] of bases.entries()){
  signal.throwIfAborted();
  const started=Date.now(),deadline=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
  const identity={repository:base.name,revision:base.sha};
  try{
   deadline.throwIfAborted();
   const {hasEntry,refs}=await retrieve(parent,base,score,deadline);
   deadline.throwIfAborted();
   const selected=refs.slice(0,Math.ceil(remaining/(bases.length-i)));
   remaining-=selected.length;
   const label=hasEntry?'已读 AGENTS.md':'无可用 AGENTS.md，已补查仓内文档';
   results.push({...identity,status:selected.length?'ok':'empty',summary:label+'，'+
    (selected.length?'引用 '+selected.length+' 条':refs.length?'已达引用上限':'未命中相关片段'),refs:selected});
  }catch(error){
   signal.throwIfAborted();
   const failure=failureDetails(error,deadline);
   context.onFailure?.({...failure,repository:failure.reason==='INVALID_BASELINE'?'':base.name,durationMs:Date.now()-started});
   results.push({...identity,status:'unavailable',summary:'仓内知识读取失败，继续依据代码分析',refs:[]});
  }
 }
 return results;
}
