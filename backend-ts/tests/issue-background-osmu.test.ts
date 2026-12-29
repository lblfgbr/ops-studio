import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {zipSync} from 'fflate';
import {ZodError} from 'zod';
import {FileLogs} from '../src/infrastructure/file-logs.js';
import {SshOperations} from '../src/infrastructure/ssh.js';
import {EnvironmentService,environmentInput} from '../src/modules/environment/environment.js';
import {fixRoutes,type Run} from '../src/modules/issues/fixes.js';
import {issueRefresh} from '../src/modules/issues/issues.js';
import {osmuRoutes} from '../src/modules/osmu/jobs.js';
import {TaskStore} from '../src/platform/store.js';

const base='/api/issues/runs',manual='/api/issues/analysis/osmu';
const first='DTS10001',second='DTS10002',third='DTS10003',fourth='DTS10004';
const repositories=['ApiService','Client'];
const remote=(name:string)=>'https://szv.codehub.huawei.com/o/'+name+'.git';
const dependencies=repositories.map(name=>({name,url:remote(name),role:'',shared:false}));
const selection={environmentId:1,start:'2026-04-01 11:00:00',end:'2026-04-01 12:00:00'};
const target={id:first,repositories,branch:'main'};
const manualTarget={...target,repositoryScope:'all',materials:{services:[]}};
const item=(id=first,osmu:object={selection,autoCollect:true})=>({...target,id,materials:{services:[],osmu}});
const archive=zipSync({'app.log':Buffer.from('ERROR private-line\n')});
const path='src/main/java/ApiService.java';
const secrets=/private-line|test-password|test-account|osmu\.example\.test/;
type Progress=NonNullable<Run['osmu']>&{pending:boolean};
type Listed=Omit<Run,'osmu'>&{osmu?:Progress;discussion?:{turn:number;canStop:boolean;canSend:boolean}};
type Call={services:string[];file:string;finish:(failure?:boolean)=>void};
type Product={name:string;files:(Uint8Array|undefined)[]};
const multi:Product[]=[
 {name:'MAE-1',files:[archive,archive]},
 {name:'MAE-2',files:[undefined,zipSync({'app.log':Buffer.from('timeout private-line\ntimeout private-line\n')})]}
];

async function until(check:()=>boolean){
 for(let n=0;n<500;n++){
  if(check())return;
  await delay(10);
 }
 assert.fail('后台任务未到达预期阶段');
}

async function fixture(t:TestContext,available?:Product[]){
 const root=await realpath(await mkdtemp(join(tmpdir(),'issue-background-')));
 const previous=process.env.OPS_ISSUE_WORKSPACE;
 process.env.OPS_ISSUE_WORKSPACE=root;
 const logs=new FileLogs(join(root,'diagnostics'));
 const app=Fastify(),store=new TaskStore(':memory:'),environments=new EnvironmentService(store,new SshOperations());
 const calls:Call[]=[],clones:string[]=[],prompts:string[]=[];
 const linked=new Map<string,number>();
 t.after(async()=>{
  try{await app.close();store.close();}
  finally{
   if(previous===undefined)delete process.env.OPS_ISSUE_WORKSPACE;
   else process.env.OPS_ISSUE_WORKSPACE=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 app.setErrorHandler((error,_req,reply)=>error instanceof ZodError?reply.code(400).send({message:'输入无效'}):reply.send(error));
 store.putRecord('auto-ut-report-config','main',{config:{workspaceRoot:root,username:'w00000001'}});
 store.putRecord('issue-analysis','settings',{repository:false,knowledge:false,logs:true});
 for(const id of [first,second,third,fourth])store.putRecord('issue-data',id,{id});
 for(const name of ['容器一','容器二'])environments.create(environmentInput.parse({
  releaseVersionId:1,type:'CONTAINER',name,host:'host.test',sshPort:22,password:'fixture',rootPassword:'fixture',
  managementPlaneUrl:'https://osmu.example.test',managementPlaneUser:'test-account',managementPlanePassword:'test-password'
 }));
 const osmu=osmuRoutes(app,store,environments,join(root,'data'),async({services,update,path,signal,products})=>{
  if(available)assert.deepEqual(products!(available.map(p=>p.name)),available.map(p=>p.name));
  update(0,'running','正在采集');
  const failure=await new Promise<boolean>(resolve=>{
   calls.push({services,file:path(0),finish:(failed=false)=>resolve(failed)});
   signal.addEventListener('abort',()=>resolve(true),{once:true});
  });
  if(signal.aborted)return;
  const files=available?available.flatMap(p=>p.files):[archive,undefined];
  for(const [index,file] of files.entries()){
   if(!file)update(index,'skipped','没有日志');
   else if(failure)update(index,'failed','采集失败');
   else{
    await writeFile(path(index),file);
    update(index,'downloaded','已采集');
   }
  }
 },logs);
 app.decorate('osmu',osmu);
 const refresh=issueRefresh(osmu);
 fixRoutes(app,store,id=>{
  if(refresh.busy)throw Error('正在抓取问题单，请稍后操作');
  return {
   title:'初值异常',context:'{}',moduleName:'示例模块',versionCode:'27B',dependencies,occurredAt:'2026-04-01 11:30:00',
   environmentLink:{state:'matched',match:'手动关联',type:'CONTAINER',name:'容器',id:linked.get(id)??1}
  };
 },async(args,cwd,_timeout,_file,_line,input)=>{
  const ok=(output:string)=>({exitCode:0,output});
  if(args[0]==='pi'){
   prompts.push(input??'');
   return ok(JSON.stringify({repository:'ApiService',cause:'初值错误',solution:'使用正确初值',
    edits:[{path,before:'value=1',after:'value=2'}]}));
  }
  assert.equal(args[0],'git');
  switch(args[1]){
   case 'clone':{
    const name=args.at(-1)!;
    clones.push(join(cwd,name));
    await mkdir(join(cwd,name,'.git'),{recursive:true});
    await mkdir(join(cwd,name,'src/main/java'),{recursive:true});
    await writeFile(join(cwd,name,path),'class ApiService {int value=1;}');
    return ok('');
   }
   case 'branch':return ok('main');
   case 'remote':return ok(remote(basename(cwd)));
   case 'rev-parse':return ok('b'.repeat(40));
   case 'status':return ok('');
   default:assert.fail('不得执行其它外部命令');
  }
 },logs,undefined,undefined,undefined,refresh.wait);
 const post=(url:string,payload:object={})=>app.inject({method:'POST',url,payload});
 const submit=(...items:object[])=>post(base,{items,review:true});
 async function launch(...items:object[]){
  const response=await Promise.race([submit(...items),delay(5000,null,{ref:false})]);
  assert.ok(response,'启动接口不应等待采集完成');
  assert.equal(response.statusCode,200,response.body);
  const {ids}=response.json<{ids:[string,...string[]]}>();
  assert.equal(ids.length,items.length);
  return ids;
 }
 async function current(seq:string){
  const response=await app.inject(base);
  assert.equal(response.statusCode,200,response.body);
  assert.doesNotMatch(response.body,secrets);
  const run=response.json<{runs:Listed[]}>().runs.find(row=>row.seq===seq);
  assert.ok(run);
  return run;
 }
 async function done(seq:string,expected='待确认'){
  await until(()=>!['排队中','分析中','执行中'].includes(store.getRecord<Run>('issue-fix',seq)?.state??''));
  const run=await current(seq);
  assert.equal(run.state,expected,run.message);
  return run;
 }
 async function waiting(seq:string){
  await until(()=>!!store.getRecord<Run>('issue-fix',seq)?.osmu?.jobId);
  const run=await current(seq);
  assert.equal(run.osmu?.pending,true);
  assert.deepEqual(run.osmu.products,['MAE-1','MAE-2']);
  assert.equal(run.osmu.product,undefined);
  assert.equal(run.discussion?.canSend,false);
  assert.equal(run.discussion?.canStop,true);
  return '/api/osmu/jobs/'+run.osmu.jobId+'/product';
 }
 const runDir=(seq:string,id=first)=>join(root,'issues',id,'run-'+seq);
 const diagnostic=(id:string)=>join(logs.root,'osmu',id+'.jsonl');
 return {app,store,osmu,refresh,post,launch,submit,current,done,waiting,calls,clones,prompts,linked,runDir,diagnostic};
}

test('生成方案立即返回任务，采集中可查进度，结束后自动拉取代码并只使用脱敏摘要',async t=>{
 const f=await fixture(t);
 const [seq]=await f.launch(item());
 await until(()=>f.calls.length===1);
 const active=await f.current(seq),id=active.osmu?.jobId;
 assert.ok(id);
 assert.equal(active.osmu?.pending,true);
 assert.deepEqual(active.osmu?.items,[{service:'apiservice',state:'running'},{service:'client',state:'queued'}]);
 assert.equal(active.discussion?.canSend,false);
 assert.equal(active.discussion?.canStop,false);
 assert.deepEqual(f.calls[0]!.services,['apiservice','client']);
 assert.equal((await f.submit(item())).statusCode,409);
 assert.equal((await f.post(base+'/remove',{seqs:[seq]})).statusCode,409);
 assert.equal((await f.post(base+'/'+seq+'/finish')).statusCode,409);
 assert.equal(f.calls.length,1);
 assert.equal(f.clones.length,0);
 assert.equal(f.prompts.length,0);
 const dir=f.runDir(seq),file=join(dir,'logs',id,'0.zip');
 assert.equal(f.calls[0]!.file,file);
 f.calls[0]!.finish();
 const run=await f.done(seq);
 assert.equal(run.plan?.version,1);
 assert.equal(run.osmu?.pending,false);
 assert.deepEqual(run.osmu?.items.map(i=>i.state),['downloaded','skipped']);
 assert.deepEqual(f.clones,repositories.map(name=>join(dir,'code',name)));
 const input=await f.app.inject(base+'/'+seq+'/input');
 const {collection,materials}=input.json().input;
 assert.deepEqual(collection,{source:'osmu',included:true,items:[
  {service:'apiservice',state:'downloaded',included:true},{service:'client',state:'skipped',included:false}
 ]});
 assert.equal(materials.log.source,'osmu');
 assert.equal(materials.log.service,'apiservice');
 assert.match(materials.log.summary,/ERROR 1 行/);
 assert.equal(f.prompts.length,1);
 assert.ok(f.prompts[0]?.includes(materials.log.summary));
 assert.doesNotMatch(input.body+f.prompts.join(''),secrets);
 assert.deepEqual(await readFile(file),Buffer.from(archive));
 const url='/api/osmu/jobs/'+id+'/files/0';
 assert.deepEqual((await f.app.inject(url)).rawPayload,Buffer.from(archive));
 assert.ok(f.store.getRecord('issue-analysis-log',id));
 assert.ok(existsSync(f.diagnostic(id)));
 for(const materials of [{osmu:{jobId:id}},{logId:id}]){
  const replacement=await f.post(base+'/'+seq+'/reanalyze',{version:1,item:{...target,materials},note:''});
  assert.equal(replacement.statusCode,409,replacement.body);
  assert.equal((await f.current(seq)).state,'待确认');
  assert.equal(f.calls.length,1);
 }
 const ended=await f.post(base+'/'+seq+'/finish');
 assert.equal(ended.statusCode,200,ended.body);
 assert.equal(f.store.getRecord<{handled:boolean}>('issue-data',first)?.handled,true);
 assert.equal(f.store.getRecord('issue-fix',seq),undefined);
 assert.equal(f.store.getRecord('issue-analysis-log',id),undefined);
 assert.equal((await f.app.inject(url)).statusCode,404);
 assert.equal(existsSync(dir),false);
 assert.equal(existsSync(f.diagnostic(id)),false);
});

for(const inFlight of [true,false]){
 test('提前采集只使用原作业，跨单与环境变更拒绝关联 · '+(inFlight?'仍在采集':'已有摘要'),async t=>{
  const f=await fixture(t);
  const response=await f.post(manual,{...manualTarget,selection});
  assert.equal(response.statusCode,202,response.body);
  const jobId=response.json<{job:{id:string}}>().job.id;
  await until(()=>f.calls.length===1);
  const original=f.calls[0]!.file;
  assert.equal((await f.submit(item(second,{jobId}))).statusCode,404);
  f.linked.set(first,2);
  assert.equal((await f.submit(item(first,{jobId}))).statusCode,404);
  f.linked.set(first,1);
  const launch=item(first,{jobId});
  if(!inFlight){
   f.calls[0]!.finish();
   await f.osmu.wait(jobId,new AbortController().signal);
   const receipt=await f.post(manual+'/summary',{...manualTarget,jobId});
   assert.equal(receipt.statusCode,200,receipt.body);
   assert.equal(receipt.json().logId,jobId);
  }
  const [seq]=await f.launch(inFlight?launch:{...target,materials:{services:[],logId:jobId}});
  if(inFlight){
   assert.equal((await f.current(seq)).osmu?.jobId,jobId);
   assert.equal(f.clones.length,0);
   f.calls[0]!.finish();
  }
  assert.equal((await f.done(seq)).osmu?.jobId,jobId);
  assert.equal(f.calls.length,1);
  assert.equal(existsSync(original),false);
  assert.ok(existsSync(join(f.runDir(seq),'logs',jobId,'0.zip')));
  assert.match((await f.app.inject(base+'/'+seq+'/input')).json().input.materials.log.summary,/ERROR 1 行/);
  assert.equal((await f.post(base+'/remove',{seqs:[seq]})).statusCode,200);
  assert.equal(existsSync(f.runDir(seq)),false);
  assert.equal(existsSync(f.diagnostic(jobId)),false);
 });
}

test('问题单共用双任务采集队列，等待时不占用分析名额，无摘要时继续生成方案',async t=>{
 const f=await fixture(t);
 const [a,b,c,d]=await f.launch(item(),item(second),item(third),{...target,id:fourth});
 assert.ok(b&&c&&d);
 await until(()=>f.calls.length===2);
 const waiting=(await f.current(c)).osmu;
 assert.equal(waiting?.pending,true);
 assert.equal(waiting?.queued,true);
 assert.deepEqual(waiting?.items.map(i=>i.state),['queued','queued']);
 await f.done(d);
 assert.equal(f.calls.length,2);
 assert.deepEqual(f.clones,repositories.map(name=>join(f.runDir(d,fourth),'code',name)));
 f.calls[0]!.finish(true);
 await until(()=>f.calls.length===3);
 await f.done(a);
 const firstInput=(await f.app.inject(base+'/'+a+'/input')).json().input;
 assert.equal(firstInput.materials.log,undefined);
 assert.equal(firstInput.collection.included,false);
 assert.deepEqual((await f.current(a)).osmu?.items.map(i=>i.state),['failed','skipped']);
 assert.equal((await f.current(c)).osmu?.jobId,waiting?.jobId);
 assert.equal((await f.current(c)).osmu?.queued,undefined);
 f.calls[1]!.finish();
 f.calls[2]!.finish();
 await Promise.all([f.done(b),f.done(c)]);
 assert.equal(f.calls.length,3);
 assert.equal(f.prompts.length,4);
});

test('采集中途开始同步时，已完成的任务等同步结束再核对，仅范围未变的任务继续分析',async t=>{
 const f=await fixture(t);
 const [a,b]=await f.launch(item(),item(second));
 assert.ok(b);
 await until(()=>f.calls.length===2);
 const ids=await Promise.all([a,b].map(async seq=>(await f.current(seq)).osmu!.jobId!));
 f.refresh.setFetching(true);
 try{
  for(const call of f.calls)call.finish();
  await Promise.all(ids.map(id=>f.osmu.wait(id,new AbortController().signal)));
  await delay(0);
  for(const seq of [a,b]){
   const run=await f.current(seq);
   assert.equal(run.osmu?.pending,true);
   assert.equal(run.state,'排队中');
  }
  assert.equal(f.clones.length,0);
  f.linked.set(second,2);
 }finally{f.refresh.setFetching(false);}
 const continued=await f.done(a);
 assert.equal(continued.osmu?.jobId,ids[0]);
 assert.match((await f.done(b,'失败')).message,/已变化/);
 assert.deepEqual(f.clones,repositories.map(name=>join(f.runDir(a),'code',name)));
 assert.equal(f.calls.length,2);
});

test('非法范围整批拒绝，轮到下一单时再次核对关联环境，变更后不登录或拉取代码',async t=>{
 const f=await fixture(t);
 assert.equal((await f.submit(item(),item(second,{selection:{...selection,environmentId:2},autoCollect:true}))).statusCode,409);
 assert.equal((await f.submit(item(first,{selection:{...selection,end:selection.start}}))).statusCode,409);
 assert.equal((await f.submit(item(first,{selection:{...selection,services:['other']}}))).statusCode,400);
 assert.equal(f.store.records('issue-fix').length,0);
 assert.equal(f.calls.length,0);
 const [a,b,c]=await f.launch(item(),item(second),item(third));
 assert.ok(b&&c);
 await until(()=>f.calls.length===2);
 f.linked.set(third,2);
 f.calls[0]!.finish();
 await f.done(a);
 const rejected=await f.done(c,'失败');
 assert.match(rejected.message,/已变化/);
 assert.equal(f.calls.length,2);
 assert.deepEqual(f.clones,repositories.map(name=>join(f.runDir(a),'code',name)));
 f.calls[1]!.finish();
 await f.done(b);
});

test('生成方案先采完全部产品，待选时不可分析或获取摘要，选择后仅使用目标产品的服务和统计',async t=>{
 const f=await fixture(t,multi);
 assert.equal((await f.post(manual,{...manualTarget,selection:{...selection,product:'MAE-2'}})).statusCode,400);
 assert.equal((await f.submit(item(first,{selection:{...selection,product:'MAE-2'}}))).statusCode,400);
 const [seq]=await f.launch(item());
 await until(()=>f.calls.length===1);
 const active=await f.current(seq),jobId=active.osmu!.jobId;
 assert.equal(active.osmu?.products,undefined);
 const choice={seq,product:'MAE-2'};
 const url='/api/osmu/jobs/'+jobId;
 assert.equal((await f.post(url+'/product',choice)).statusCode,409);
 f.calls[0]!.finish();
 const choose=await f.waiting(seq);
 const progress=await f.app.inject(base+'/'+seq+'/progress');
 assert.match(progress.body,/等待选择日志产品/);
 assert.doesNotMatch(progress.body,/MAE-|private-line|ERROR \d/);
 assert.equal(progress.json().ended,false);
 const before=await f.app.inject(url);
 assert.doesNotMatch(before.body,/summary|private-line/);
 assert.equal((await f.post(manual+'/summary',{...manualTarget,jobId})).statusCode,409);
 assert.equal(f.store.getRecord('issue-analysis-log',jobId),undefined);
 assert.equal((await f.post(choose,{...choice,product:'../'})).statusCode,400);
 assert.equal((await f.post(choose,{...choice,product:'mae-2'})).statusCode,409);
 assert.equal((await f.post(choose,{...choice,seq:'000000000000'})).statusCode,409);
 assert.equal((await f.app.inject({method:'DELETE',url})).statusCode,409);
 assert.equal(f.clones.length,0);
 assert.equal(f.prompts.length,0);
 assert.equal((await f.post(choose,choice)).statusCode,200);
 assert.equal((await f.post(choose,{seq,product:'MAE-1'})).statusCode,409);
 const completed=await f.done(seq);
 assert.equal(completed.osmu?.pending,false);
 assert.equal(completed.osmu?.product,'MAE-2');
 assert.equal(completed.osmu?.products,undefined);
 assert.deepEqual(completed.osmu?.items.map(i=>i.state),['skipped','downloaded']);
 const input=await f.app.inject(base+'/'+seq+'/input');
 const {materials,collection}=input.json().input;
 assert.equal(collection.product,'MAE-2');
 assert.deepEqual(collection.items.map((i:{included:boolean})=>i.included),[false,true]);
 assert.equal(materials.log.product,'MAE-2');
 assert.equal(materials.log.service,'client');
 assert.match(materials.log.summary,/超时 2 行/);
 assert.equal(f.calls.length,1);
 assert.equal(f.prompts.length,1);
 assert.ok(f.prompts[0]?.includes(materials.log.summary));
 assert.doesNotMatch(input.body+f.prompts[0],/MAE-1|private-line|ERROR 1 行/);
 assert.deepEqual((await f.post(manual+'/summary',{...manualTarget,jobId})).json().log,materials.log);
});

test('提前采集完成后提交任务，原包归档后才能选，不再登录或采集',async t=>{
 const f=await fixture(t,multi);
 const response=await f.post(manual,{...manualTarget,selection});
 assert.equal(response.statusCode,202,response.body);
 const jobId:string=response.json().job.id;
 await until(()=>f.calls.length===1);
 f.calls[0]!.finish();
 await f.osmu.wait(jobId,new AbortController().signal);
 assert.equal((await f.post(manual+'/summary',{...manualTarget,jobId})).statusCode,409);
 const [seq]=await f.launch({...target,materials:{services:[],osmuJobId:jobId}});
 const choose=await f.waiting(seq);
 assert.equal(existsSync(f.calls[0]!.file),false);
 assert.ok(existsSync(join(f.runDir(seq),'logs',jobId,'3.zip')));
 assert.equal((await f.post(choose,{seq,product:'MAE-1'})).statusCode,200);
 assert.equal((await f.done(seq)).osmu?.product,'MAE-1');
 assert.equal(f.calls.length,1);
 assert.match(f.prompts[0]!,/ERROR 1 行/);
 assert.doesNotMatch(f.prompts[0]!,/超时 2 行/);
});

test('只有一个产品成功时自动使用其摘要，不要求选择',async t=>{
 const f=await fixture(t,[{name:'MAE-1',files:[undefined,undefined]},multi[1]!]);
 const [seq]=await f.launch(item());
 await until(()=>f.calls.length===1);
 f.calls[0]!.finish();
 const run=await f.done(seq);
 assert.equal(run.osmu?.products,undefined);
 assert.equal(run.osmu?.product,'MAE-2');
 assert.match(f.prompts[0]!,/超时 2 行/);
});

test('选中产品只有原包时不能改用其他产品的摘要',async t=>{
 const raw=zipSync({'opaque.bin':Buffer.from('private-line')});
 const f=await fixture(t,[multi[0]!,{name:'MAE-2',files:[raw,undefined]}]);
 const [seq]=await f.launch(item());
 await until(()=>f.calls.length===1);
 f.calls[0]!.finish();
 const choose=await f.waiting(seq);
 assert.equal((await f.post(choose,{seq,product:'MAE-2'})).statusCode,200);
 const completed=await f.done(seq);
 const {materials,collection}=(await f.app.inject(base+'/'+seq+'/input')).json().input;
 assert.equal(collection.product,'MAE-2');
 assert.equal(collection.included,false);
 assert.equal(materials.log,undefined);
 assert.equal(f.store.getRecord('issue-analysis-log',completed.osmu!.jobId),undefined);
 assert.doesNotMatch(f.prompts.join(''),/private-line|ERROR 1 行/);
});

test('等待选择期间关联环境变更，确认后重新核对并停止，不生成日志凭据',async t=>{
 const f=await fixture(t,multi);
 const [seq]=await f.launch(item());
 await until(()=>f.calls.length===1);
 f.calls[0]!.finish();
 const choose=await f.waiting(seq);
 f.linked.set(first,2);
 assert.equal((await f.post(choose,{seq,product:'MAE-1'})).statusCode,200);
 const stopped=await f.done(seq,'失败');
 assert.match(stopped.message,/已变化/);
 assert.equal(stopped.osmu?.product,'MAE-1');
 assert.equal(f.store.records('issue-analysis-log').length,0);
 assert.equal(f.clones.length,0);
 assert.equal(f.prompts.length,0);
});

test('等待产品选择期间可取消，任务中断后不能以补充消息或迟到的产品选择继续',async t=>{
 const f=await fixture(t,multi);
 const [seq]=await f.launch(item());
 await until(()=>f.calls.length===1);
 f.calls[0]!.finish();
 const choose=await f.waiting(seq),run=await f.current(seq);
 const round={turn:run.discussion!.turn,version:0};
 const discuss=()=>f.post(base+'/'+seq+'/discussion',{...round,message:'继续'});
 assert.equal((await discuss()).statusCode,409);
 assert.equal((await f.post(base+'/'+seq+'/stop',round)).statusCode,200);
 const stopped=await f.done(seq,'已中断');
 assert.equal(stopped.osmu?.pending,false);
 assert.equal(stopped.osmu?.products,undefined);
 assert.equal((await f.post(choose,{seq,product:'MAE-1'})).statusCode,409);
 assert.equal((await discuss()).statusCode,409);
 assert.equal(f.clones.length,0);
 assert.equal(f.prompts.length,0);
});

test('等待选择不占采集或分析名额，关闭服务时不自动选择或重放',async t=>{
 const f=await fixture(t,multi);
 const [a,b,c,d]=await f.launch(item(),item(second),item(third),{...target,id:fourth});
 assert.ok(b&&c&&d);
 await until(()=>f.calls.length===2);
 f.calls[0]!.finish();
 f.calls[1]!.finish();
 await Promise.all([f.waiting(a),f.waiting(b)]);
 await until(()=>f.calls.length===3);
 f.calls[2]!.finish();
 await f.waiting(c);
 await f.done(d);
 assert.equal(f.prompts.length,1);
 await f.app.close();
 for(const seq of [a,b,c]){
  const run=f.store.getRecord<Run>('issue-fix',seq);
  assert.equal(run?.state,'已中断');
  assert.equal(run.osmu?.products,undefined);
 }
 assert.equal(f.prompts.length,1);
});
