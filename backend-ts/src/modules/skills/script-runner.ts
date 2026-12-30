import childProcess from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {lstat,mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,extname,isAbsolute,join,resolve} from 'node:path';
import {z} from 'zod';
import {checkPath} from './documents.js';

const argumentsSchema=z.array(z.string().max(1024).regex(/^[^\x00-\x1f\x7f]*$/)).max(32).refine(a=>a.join('').length<=8192);
const input=z.object({root:z.string(),logs:z.string().optional(),name:z.string(),args:argumentsSchema}).strict();
type Result={ok:boolean;output:string;truncated?:boolean;message?:string};
const fail=(message:string):Result=>({ok:false,output:'',message});
const unavailable='脚本运行环境不可用，请检查 Docker 和本地运行镜像。';
const limit=32*1024;
const docker=process.platform==='win32'?'docker.exe':'docker';
const imageName=/^(?:[a-z0-9][a-z0-9.-]*:[0-9]{1,5}\/)?[a-z0-9][a-z0-9_.-]*(?:\/[a-z0-9][a-z0-9_.-]*)*(?::\w[\w.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/;

function interpreter(name:string){
 if(!name.startsWith('scripts/'))throw Error();
 checkPath(name);
 switch(extname(name).toLowerCase()){
  case '.py':return ['/usr/bin/python3','-B','-E','-s'];
  case '.sh':return ['/bin/bash','--noprofile','--norc'];
  case '.js':case '.cjs':case '.mjs':return ['/usr/local/bin/node'];
  default:throw Error();
 }
}

export function isRunnableScript(name:string):boolean{
 try{interpreter(name);return true;}catch{return false;}
}

export function validScriptArgs(args:string[]):boolean{
 return argumentsSchema.safeParse(args).success;
}

async function mount(path:string,target:string){
 // --mount is CSV. Never allow a path to add fields or trigger a UNC lookup.
 if(!isAbsolute(path)||resolve(path)!==path||dirname(path)===path||/^[\\/]{2}|[",\x00-\x1f\x7f]/.test(path)||
   await realpath(path)!==path||!(await lstat(path)).isDirectory())throw Error();
 return ['--mount','type=bind,src='+path+',dst='+target+',readonly,bind-recursive=disabled'];
}

async function command({root,logs,name,args}:z.infer<typeof input>,image:string,id:string){
 const program=interpreter(name);
 const mounts=await mount(root,'/skill');
 if(logs!==undefined)mounts.push(...await mount(logs,'/logs'));
 const file=join(root,name),stat=await lstat(file);
 if(!stat.isFile()||stat.nlink!==1||await realpath(file)!==file)throw Error();
 // Match the owner of private (0700/0400) issue inputs on Linux. Docker
 // Desktop uses Linux users inside its VM even when the host has no uid.
 const user=(process.getuid?.()||65532)+':'+(process.getgid?.()||65532);
 return ['create','--rm','--name',id,'--pull=never','--network','none','--ipc','none','--log-driver','none',
  '--read-only','--user',user,'--cap-drop','ALL','--security-opt','no-new-privileges=true',
  '--memory','256m','--memory-swap','256m','--cpus','1','--pids-limit','64','--ulimit','nofile=256:256','--ulimit','core=0:0',
  '--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777',...mounts,'--workdir','/skill',
  '--entrypoint','/usr/bin/env',image,'-i','PATH=/usr/local/bin:/usr/bin:/bin','HOME=/tmp','LANG=C.UTF-8',
  '/usr/bin/timeout','--kill-after=1s','15s',...program,'--','/skill/'+name,...args];
}

function control(args:string[],env:NodeJS.ProcessEnv,timeout:number){
 return new Promise<number|null>(done=>{
  const child=childProcess.spawn(docker,args,{env,windowsHide:true,shell:false,stdio:'ignore',timeout,killSignal:'SIGKILL'});
  child.once('error',()=>done(null));
  child.once('close',done);
 });
}

// A slow docker run may still be creating the container when its CLI is killed.
// Wait for creation separately, so cancellation before start cannot launch a
// script or race an early removal. The interpreter keeps its own 15s timeout.
async function execute(args:string[],env:NodeJS.ProcessEnv,id:string,signal:AbortSignal):Promise<Result>{
 if(signal.aborted)return fail('脚本执行已取消。');
 const created=await control(args,env,45000);
 if(created!==0&&created!==null)return fail(unavailable);
 let result:Result|undefined;
 try{
  if(signal.aborted)return fail('脚本执行已取消。');
  if(created!==0)return fail(unavailable);
  result=await attached(env,id,signal);
  return result;
 }finally{
  // A killed or disconnected CLI need not have stopped its container.
  if(!result?.ok)await control(['rm','--force','--volumes',id],env,10000);
 }
}

async function attached(env:NodeJS.ProcessEnv,id:string,signal:AbortSignal):Promise<Result>{
 const child=childProcess.spawn(docker,['start','--attach',id],{env,windowsHide:true,shell:false,stdio:['ignore','pipe','ignore']});
 const chunks:Buffer[]=[];
 let bytes=0,truncated=false,elapsed=false;
 const stop=()=>child.kill('SIGKILL');
 const timer=setTimeout(()=>{elapsed=true;stop();},25000);
 signal.addEventListener('abort',stop,{once:true});
 child.stdout.on('data',(chunk:Buffer)=>{
  if(truncated)return;
  const part=chunk.subarray(0,limit-bytes);
  chunks.push(part);bytes+=part.length;
  if(part.length<chunk.length){truncated=true;stop();}
 });
 const code=await new Promise<number|null>(done=>{
  child.once('error',()=>done(null));
  child.once('close',done);
 });
 clearTimeout(timer);
 signal.removeEventListener('abort',stop);
 if(signal.aborted)return fail('脚本执行已取消。');
 if(elapsed||code===124)return fail('脚本执行超时。');
 if(!truncated&&code!==0)return fail(code===null||code>=125&&code<=127?unavailable:'脚本执行失败。');
 // On truncation drop a partial final code point, keeping the UTF-8 budget.
 let output:string;
 try{output=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,bytes),{stream:truncated});}
 catch{return fail('脚本输出不是有效的 UTF-8 文本。');}
 if(truncated)return {ok:false,output,truncated:true,message:'脚本输出超过 32 KiB，已终止。'};
 return {ok:true,output};
}

export async function runSkillScript(request:z.infer<typeof input>,signal:AbortSignal):Promise<Result>{
 const image=process.env.OPS_SKILL_RUNTIME_IMAGE??'ops-studio-skill-runtime:1';
 if(image.length>512||!imageName.test(image))return fail('脚本运行镜像配置无效。');
 if(signal.aborted)return fail('脚本执行已取消。');
 const id='ops-skill-'+randomUUID();
 let args:string[];
 try{args=await command(input.parse(request),image,id);}
 catch{return fail('脚本路径、参数或输入目录无效。');}
 try{
  // A fresh config prevents Docker CLI from forwarding configured proxies
  // (including credentials) or selecting a remote daemon from a user context.
  const config=await mkdtemp(join(tmpdir(),'ops-skill-docker-'));
  const env:NodeJS.ProcessEnv={PATH:process.env.PATH,DOCKER_CONFIG:config};
  if(process.platform==='win32')env.SystemRoot=process.env.SystemRoot;
  try{return await execute(args,env,id,signal);}
  finally{await rm(config,{force:true,recursive:true});}
 }catch{return fail(unavailable);}
}
