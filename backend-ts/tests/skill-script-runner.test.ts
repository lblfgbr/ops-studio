import assert from 'node:assert/strict';
import childProcess,{type SpawnOptions} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {lstat,mkdir,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {test,type TestContext} from 'node:test';
import {isRunnableScript,runSkillScript,validScriptArgs} from '../src/modules/skills/script-runner.js';

class Docker extends EventEmitter {
 pid:number|undefined=1;
 stdout=new PassThrough();
 killedWith='';
 kill(signal:string){
  this.killedWith=signal;
  queueMicrotask(()=>this.emit('close',null));
  return true;
 }
}

async function fixture(t:TestContext){
 const dir=await realpath(await mkdtemp(join(tmpdir(),'skill runner-')));
 const root=join(dir,'package'),logs=join(dir,'logs'),name='scripts/检查 日志.py';
 const image=process.env.OPS_SKILL_RUNTIME_IMAGE;
 delete process.env.OPS_SKILL_RUNTIME_IMAGE;
 t.after(async()=>{
  if(image===undefined)delete process.env.OPS_SKILL_RUNTIME_IMAGE;
  else process.env.OPS_SKILL_RUNTIME_IMAGE=image;
  await rm(dir,{recursive:true,force:true});
 });
 await mkdir(join(root,'scripts'),{recursive:true,mode:0o700});
 await mkdir(logs,{mode:0o700});
 await writeFile(join(root,name),'fixture',{mode:0o400});
 const calls:{program:string;args:string[];options:SpawnOptions;child:Docker}[]=[];
 const mock={
  create(child:Docker){child.emit('close',0);},
  run(child:Docker){child.stdout.end('结果');child.emit('close',0);},
  removed:false
 };
 t.mock.method(childProcess,'spawn',(program:string,args:string[],options:SpawnOptions)=>{
  const child=new Docker();
  calls.push({program,args,options,child});
  if(args[0]==='rm')setImmediate(()=>{mock.removed=true;child.emit('close',0);});
  else if(args[0]==='create')queueMicrotask(()=>mock.create(child));
  else queueMicrotask(()=>mock.run(child));
  return child;
 });
 return {request:{root,name,args:[]},logs,calls,mock};
}

const signal=new AbortController().signal;
const option=(args:string[],flag:string)=>args.at(args.indexOf(flag)+1);

test('固定解释器、干净环境和限额，只挂载本包与本轮日志，参数原样传递',async t=>{
 const {request,logs,calls}=await fixture(t);
 const args=['--privileged','$(echo test)','-c','包含 空格'];
 assert.deepEqual(await runSkillScript({...request,logs,args},signal),{ok:true,output:'结果'});
 assert.equal(calls.length,2);
 const {program,args:cli,options}=calls[0]!;
 assert.equal(program,process.platform==='win32'?'docker.exe':'docker');
 assert.equal(options.shell,false);
 assert.equal(options.stdio,'ignore');
 assert.deepEqual(calls[1]!.args,['start','--attach',option(cli,'--name')]);
 assert.deepEqual(calls[1]!.options.stdio,['ignore','pipe','ignore']);
 assert.deepEqual(Object.keys(options.env!).sort(),process.platform==='win32'?['DOCKER_CONFIG','PATH','SystemRoot']:['DOCKER_CONFIG','PATH']);
 await assert.rejects(lstat(options.env!.DOCKER_CONFIG!),{code:'ENOENT'});
 assert.equal(cli[0],'create');
 for(const flag of ['--rm','--pull=never','--read-only'])assert.ok(cli.includes(flag));
 for(const [flag,value] of Object.entries({'--network':'none','--ipc':'none','--log-driver':'none','--cap-drop':'ALL',
  '--security-opt':'no-new-privileges=true','--workdir':'/skill','--memory':'256m','--memory-swap':'256m',
  '--cpus':'1','--pids-limit':'64','--entrypoint':'/usr/bin/env'}))assert.equal(option(cli,flag),value);
 assert.equal(option(cli,'--user'),(process.getuid?.()||65532)+':'+(process.getgid?.()||65532));
 assert.match(option(cli,'--tmpfs')!,/^\/tmp:rw,nosuid,nodev,noexec,size=64m/);
 assert.deepEqual(cli.filter((_,i)=>cli[i-1]==='--mount'),[
  'type=bind,src='+request.root+',dst=/skill,readonly,bind-recursive=disabled',
  'type=bind,src='+logs+',dst=/logs,readonly,bind-recursive=disabled'
 ]);
 assert.deepEqual(cli.slice(cli.indexOf('ops-studio-skill-runtime:1')+1),['-i','PATH=/usr/local/bin:/usr/bin:/bin',
  'HOME=/tmp','LANG=C.UTF-8','/usr/bin/timeout','--kill-after=1s','15s','/usr/bin/python3','-B','-E','-s','--','/skill/'+request.name,...args]);
});

test('没有日志时仅挂载本包，Shell 和 JS 只调用对应解释器，本地镜像可指定',async t=>{
 const {request,calls}=await fixture(t);
 process.env.OPS_SKILL_RUNTIME_IMAGE='local:5000/ops/runtime:2';
 for(const ext of ['sh','js','mjs','cjs']){
  const name='scripts/-file.'+ext;
  await writeFile(join(request.root,name),'fixture');
  assert.ok(isRunnableScript(name));
  assert.ok((await runSkillScript({...request,name},signal)).ok);
  const cli=calls.at(-2)!.args;
  assert.ok(cli.includes('local:5000/ops/runtime:2'));
  assert.equal(cli.filter(s=>s==='--mount').length,1);
  assert.deepEqual(cli.slice(cli.indexOf('15s')+1),[
   ...ext==='sh'?['/bin/bash','--noprofile','--norc']:['/usr/local/bin/node'],'--','/skill/'+name
  ]);
 }
});

test('拒绝越界路径、链接、命令行注入、无效参数和启动前取消，均不启动 Docker',async t=>{
 const {request,logs,calls}=await fixture(t);
 for(const name of ['main.py','/scripts/a.py','scripts/../a.py','scripts//a.py','scripts/a\\b.py','scripts/a.py:stream','scripts/a.exe']){
  assert.equal(isRunnableScript(name),false);
  assert.equal((await runSkillScript({...request,name},signal)).ok,false);
 }
 for(const args of [['\0'],['x\n'],['x'.repeat(1025)],Array<string>(33).fill(''),Array<string>(9).fill('x'.repeat(1024))]){
  assert.equal(validScriptArgs(args),false);
  assert.equal((await runSkillScript({...request,args},signal)).ok,false);
 }
 if(process.platform!=='win32'){
  const linked=join(request.root,'scripts','link.py');
  await symlink(join(request.root,request.name),linked);
  assert.equal((await runSkillScript({...request,name:'scripts/link.py'},signal)).ok,false);
  await symlink(logs,logs+'-link');
  assert.equal((await runSkillScript({...request,logs:logs+'-link'},signal)).ok,false);
 }
 const injected=logs+',rw';
 await mkdir(injected);
 assert.equal((await runSkillScript({...request,logs:injected},signal)).ok,false);
 assert.equal((await runSkillScript(request,AbortSignal.abort())).ok,false);
 for(const image of ['--privileged','runtime:1 --network host','image\n','x@user:pass']){
  process.env.OPS_SKILL_RUNTIME_IMAGE=image;
  assert.equal((await runSkillScript(request,signal)).ok,false);
 }
 assert.equal(calls.length,0);
});

test('启动失败、Docker 和脚本异常不暴露主机路径、凭据或错误输出',async t=>{
 const {request,mock,calls}=await fixture(t);
 const privateError=request.root+' TOKEN=private';
 mock.run=child=>{child.pid=undefined;child.emit('error',Error(privateError));};
 for(const code of [null,125,1,124]){
  mock.removed=false;
  if(code!==null)mock.run=child=>{child.stdout.write(privateError);child.emit('close',code);};
  const result=await runSkillScript(request,signal);
  assert.equal(result.ok,false);
  assert.equal(result.output,'');
  assert.doesNotMatch(JSON.stringify(result),/TOKEN|private|skill runner/);
  assert.equal(mock.removed,true);
  assert.equal(calls.length,3);
  calls.length=0;
  if(code===124)assert.match(result.message!,/超时/);
 }
});

test('取消、超时和输出超限均终止 CLI，等待按本次随机名称单独强制清理',async t=>{
 const {request,calls,mock}=await fixture(t);
 t.mock.timers.enable({apis:['setTimeout']});
 const ids=new Set<string>();
 for(const reason of ['cancel','timeout','output']){
  mock.removed=false;
  const controller=new AbortController();
  mock.run=child=>{
   if(reason==='cancel')controller.abort();
   else if(reason==='timeout')t.mock.timers.tick(25000);
   else{child.stdout.write('x'.repeat(32*1024-1));child.stdout.write('超出');}
  };
  const result=await runSkillScript(request,controller.signal);
  assert.equal(result.ok,false);
  assert.equal(result.output,reason==='output'?'x'.repeat(32*1024-1):'');
  if(reason==='output')assert.ok(result.truncated);
  assert.match(result.message!,reason==='output'?/输出/:reason==='timeout'?/超时/:/取消/);
  assert.equal(calls.length,3);
  const run=calls[1]!,cleanup=calls[2]!,id=option(calls[0]!.args,'--name')!;
  assert.match(id,/^ops-skill-[0-9a-f-]{36}$/);ids.add(id);
  assert.equal(run.child.killedWith,'SIGKILL');
  assert.deepEqual(cleanup.args,['rm','--force','--volumes',id]);
  assert.equal(cleanup.options.timeout,10000);
  assert.ok(mock.removed);
  calls.length=0;
 }
 assert.equal(ids.size,3);
});

test('创建容器期间取消时等待创建结束，直接清理，不启动脚本',async t=>{
 const {request,calls,mock}=await fixture(t);
 const controller=new AbortController();
 mock.create=child=>{
  controller.abort();
  assert.equal(calls.length,1);
  setImmediate(()=>child.emit('close',0));
 };
 const result=await runSkillScript(request,controller.signal);
 assert.match(result.message!,/取消/);
 assert.deepEqual(calls.map(c=>c.args[0]),['create','rm']);
 assert.equal(calls[0]!.options.timeout,45000);
 assert.equal(calls[1]!.args.at(-1),option(calls[0]!.args,'--name'));
 assert.equal(mock.removed,true);
});
