import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {link,mkdtemp,mkdir,readdir,readFile,symlink,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {backup} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import {z} from 'zod';
import {TaskStore} from '../src/platform/store.js';
import {runProcess,type PiKnowledgeEnv,type ProcessResult} from '../src/infrastructure/process.js';
import {MrConfiguration} from '../src/modules/autout/mr-settings.js';
import {websiteOutputs,publicationDomain,type Checkpoint} from '../src/modules/issues/fix-publication.js';
import {createSkill,updateSkill,type SkillRef} from '../src/modules/skills/skills.js';
import {fixRoutes} from '../src/modules/issues/fixes.js';
import {agentInput} from '../src/modules/issues/agent-input.js';
import {ScreenshotStore,type ScreenshotBlob,type ScreenshotItem} from '../src/modules/issues/screenshot-store.js';
import {applyReview,reviewCode} from '../src/modules/issues/fix-code.js';
import type {Materials} from '../src/modules/issues/analysis.js';
import type {EnvironmentLink} from '../src/modules/issues/issue-environment.js';
import type {osmuRoutes} from '../src/modules/osmu/jobs.js';

const base='/api/issues/runs',item={id:'DTS10001',repo:'Demo',branch:'main'};
const localItem={...item,id:'LOCAL000001'};
const source='main_w00000001_DTS10001';
const src='src/main/java/Demo.java',ut='src/test/java/DemoTest.java';
const original='class Demo {int a=1;}';
type FixtureOptions={
 local?:boolean;
 ciSettings?:boolean;
 existing?:string[];
 readback?:(attempt:number)=>{username?:string}[]|undefined;
};
type DiscussionState={turn:number;canSend:boolean;canStop:boolean};
type CompilePreview={compileDefaults?:{dir:'.'|'website';command:string}[];compileFromUt?:boolean};
type Run=CompilePreview&{
 skills?:SkillRef[];
 discussion?:DiscussionState;
 recognitionStamp?:string;repo:string;repositories?:string[];
 seq:string;review:boolean;dir:string;state:string;step:number;message:string;url:string;source:string;
 branch:string;attempt:number;superseded?:boolean;iid:string;sha:string;mrRetry?:boolean;publishRetry?:boolean;compileCommand?:string;
 diagnostic?:{code:string;stage:string;reason:string;candidates?:unknown[];operation?:string;hint?:string;exitCode?:number;
  correction?:{path?:string;index:number;matches?:number;attempts:number}};
 previousPlan?:{version:number;solution:string};
 plan?:{version:number;cause:string;solution:string;files:string[];evidence:string[];risks:string;validation:string;baseSha:string};
};

async function git(cwd:string,...args:string[]){
 const result=await runProcess(['git',...args],cwd,10000);
 assert.equal(result.exitCode,0,result.output);
 return result.output.trim();
}

type AnalysisFixture={moduleName:string;versionCode:string;prompts:string[];search?:(port:string,token:string)=>Promise<void>;
 occurredAt?:string;environmentLink?:EnvironmentLink;osmu?:Pick<ReturnType<typeof osmuRoutes>,'available'|'read'>};
type PiFixture=(line:NonNullable<Parameters<typeof runProcess>[4]>,signal:AbortSignal,input:string,env?:PiKnowledgeEnv)=>Promise<ProcessResult>;
async function fixture(t:TestContext,customPlan?:Record<string,unknown>|((attempt:number)=>object),options:FixtureOptions={},materials?:AnalysisFixture,pi?:PiFixture){
 const selected=options.local?localItem:item,source='main_w00000001_'+selected.id;
 const root=await mkdtemp(join(tmpdir(),'issue-review-')),origin=join(root,'origin');
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();await rm(root,{recursive:true,force:true});});
 const configure=(username?:string)=>store.putRecord('auto-ut-report-config','main',{config:{workspaceRoot:root,username}});
 configure('w00000001');
 await mkdir(join(origin,'src/main/java'),{recursive:true});
 await writeFile(join(origin,src),original);
 await git(origin,'init','-b','main');
 await writeFile(join(origin,'pom.xml'),'<project/>');
 await git(origin,'add','src','pom.xml');
 if(options.ciSettings){
  await mkdir(join(origin,'.ci'));
  await writeFile(join(origin,'.ci/settings.xml'),'<settings/>');
  await git(origin,'add','.ci/settings.xml');
 }
 if(materials){
  await writeFile(join(origin,'AGENTS.md'),'[默认值](guide.md)');
  await writeFile(join(origin,'guide.md'),'# 默认值\n先核对初始化参数。');
  await git(origin,'add','AGENTS.md','guide.md');
 }
 await git(origin,'-c','user.email=demo@example.com','-c','user.name=test','commit','-m','initial');
 await git(origin,'branch','release/27A');
 const head=await git(origin,'rev-parse','HEAD');
 const state={analyses:0,tests:0,uploads:0,fail:false,context:'ticket-v1',recognitionStamp:'stamp-1',remoteHead:head,branchChecks:0,occupiedAt:0,testPath:ut,
  pushes:0,creates:0,createFail:false,
  compiles:0,compileArgs:new Array<string[]>(),compileFail:false,commitFail:false,uploadFail:false,emptyEdits:false,omitImages:false,hasScreenshots:false,
  imageItems:new Array<ScreenshotItem>(),images:{model:'internal-model',status:'已识别 2 张',notes:['摘要一','摘要二']}};
 const title='修正默认值',ok=(value:unknown)=>({exitCode:0,output:JSON.stringify(value)});
 const hooks:{beforeClone?:(target:string,signal:AbortSignal)=>Promise<void>;afterCompile?:()=>void;afterPush?:()=>void;afterCreate?:()=>void}={};
 const mr={errors:new Array<string>(),reads:0,members:new Set<string>(),override:{},calls:new Array<string>(),updates:new Array<string>(),events:new Array<unknown>(),sha:'',
  closed:new Map<number,string>(),number:0,reported:0,duplicate:false,requests:new Array<string[]>(),
  branchSha:'',pushStatus:'*',hiddenReads:0,emptyCreate:false,
  uploadArgs:new Array<string>(),manual:false,linked:!options.local,title,issueTitle:title,setup:new Array<string[]>(),warnings:false,missingViewSha:false};
 const screenshots=new ScreenshotStore(store);
 if(materials?.osmu)app.decorate('osmu',materials.osmu);
 const dependencies=[{name:'Other',url:'https://szv.codehub.huawei.com/o/Other.git',role:'',shared:false}];
 const context=(knowledge:string)=>JSON.stringify({title,detail:state.context,...(state.hasScreenshots?{hasScreenshots:true}:{}),
  ai:{images:state.omitImages?undefined:state.images},knowledge});
 const execute:typeof runProcess=async(args,cwd,timeout,_file,_line,input,_signal,_limit,_close,env)=>{
  mr.calls.push(args.slice(0,args[0]==='codehub-cli'?3:2).join(' '));
  const checked=(result:ProcessResult)=>{
   if(!mr.warnings)return result;
   const warning='warning: private-warning';
   _line?.(warning,true);
   if(result.output)_line?.(result.output.trimEnd(),false);
   return {...result,output:warning+'\n'+result.output};
  };
  const port=env?.OPS_ISSUE_KNOWLEDGE_PORT,token=env?.OPS_ISSUE_KNOWLEDGE_TOKEN;
  if(args[0]!=='pi')assert.ok(!port&&!token);
  if(args[0]==='git'){
   if(args[1]==='clone'){
    const target=args.at(-1)!;
    if(hooks.beforeClone){assert.ok(_signal);await hooks.beforeClone(join(cwd,target),_signal);}
    await git(cwd,...args.slice(1,-2),origin,target);
    const dir=join(cwd,target);
    await git(dir,'remote','set-url','origin',args.at(-2)!);
    await git(dir,'config','user.email','test@example.com');
    await git(dir,'config','user.name','test');
    return ok({});
   }
   if(args[1]==='ls-remote'){
    if(args.includes('--heads')){
     assert.deepEqual(args.slice(2),['--heads','origin','refs/heads/'+source]);
     const sha=++state.branchChecks===state.occupiedAt?head:mr.branchSha;
     return checked({exitCode:0,output:sha?sha+'\trefs/heads/'+source+'\n':''});
    }
    assert.deepEqual(args.slice(2),['--exit-code','--refs','origin','refs/heads/main']);
    return checked({exitCode:0,output:state.remoteHead+'\trefs/heads/main\n'});
   }
   if(args[1]==='push'){
    state.pushes++;
    const sha=await git(cwd,'rev-parse','HEAD'),ref='refs/heads/'+source;
    assert.deepEqual(args.slice(2),['--porcelain','--no-follow-tags','--recurse-submodules=no','--force-with-lease='+ref+':','origin',sha+':'+ref]);
    assert.equal(mr.branchSha,'','禁止再次推送已存在的分支');
    if(mr.pushStatus==='!')return {exitCode:1,output:'remote: permission denied private-output'};
    mr.branchSha=sha;
    hooks.afterPush?.();
    const summary=mr.pushStatus==='*'?'[new branch]':'[up to date]';
    return checked({exitCode:0,output:'To private-remote\n'+mr.pushStatus+'\t'+sha+':'+ref+'\t'+summary+'\nDone\n'});
   }
   if(args[1]==='commit'&&state.commitFail)return {exitCode:1,output:'private commit failure'};
   assert.ok(['branch','rev-parse','switch','diff','status','ls-files','remote','add','write-tree','commit','show'].includes(args[1]!));
   return runProcess(args,cwd,timeout);
  }
  if(args[0]==='pi'){
   materials?.prompts.push(input??'');
   state.analyses++;
   assert.equal(args[args.indexOf('--mode')+1],'json');
   const tools=args[args.indexOf('--tools')+1],extension=args.indexOf('--extension');
   if(port||token){
    assert.ok(port&&token);
    assert.match(port,/^\d{1,5}$/);
    assert.ok(extension>=0);
    assert.match(args[extension+1]!,/[\\/]pi-issue-knowledge\.js$/);
    assert.ok(!args.join(' ').includes(token)&&!input?.includes(token));
    if(env?.OPS_ISSUE_STEER==='only'){
     assert.equal(tools,'read,grep,find,ls,report_progress'+(env.OPS_ISSUE_SKILLS?',skill_reference':''));
     assert.match(input??'',/report_progress/);
    }else{
     assert.ok(materials?.search);
     assert.equal(tools,'read,grep,find,ls,experience_search'+(env?.OPS_ISSUE_STEER?',report_progress':''));
     await materials.search(port,token);
    }
   }else{
    assert.equal(extension,-1);
    assert.equal(tools,'read,grep,find,ls');
   }
   if(pi){assert.ok(_line&&_signal);return pi(_line,_signal,input??'',env);}
   if(customPlan)return ok(typeof customPlan==='function'?customPlan(state.analyses):customPlan);
   if(state.emptyEdits)return ok({cause:'private-output',edits:[]});
   const value=input?.includes('改为 3')?3:2;
   return ok({cause:'默认值错误',solution:'使用 '+value,evidence:['Demo.java 第 1 行'],risks:'影响默认值',validation:'新增默认值测试',edits:[
    {path:src,before:'a=1',after:'a='+value},{path:state.testPath,before:'',after:'class DemoTest { @Test void test(){assertEquals('+value+',new Demo().a);} }'}
   ]});
  }
  if(args[0]==='mvn'){
   if(args.includes('test-compile')){
    state.compiles++;
    state.compileArgs.push([...args]);
    hooks.afterCompile?.();
    return state.compileFail?{exitCode:1,output:'compilation failure private-compile'}:ok({});
   }
   state.tests++;
   if(state.fail)return {exitCode:1,output:'failed'};
   const dir=join(cwd,'target/surefire-reports');
   await mkdir(dir,{recursive:true});
   await writeFile(join(dir,'TEST-DemoTest.xml'),'<testsuite><testcase classname="DemoTest" name="test"/></testsuite>');
   return ok({});
  }
  assert.equal(args[1],'mr');
  mr.requests.push([...args]);
  if(args[2]==='upload'){
   state.uploads++;mr.sha=await git(cwd,'rev-parse','HEAD');mr.members=new Set(options.existing);
   mr.uploadArgs=[...args];
   if(state.uploadFail)return {exitCode:1,output:'remote: too many arguments: max 64\nprivate-output token=private-token'};
  }
  if(args[2]==='create'){
   state.creates++;
   mr.sha=await git(cwd,'rev-parse','HEAD');
   assert.equal(mr.branchSha,mr.sha);
   if(!state.createFail)mr.manual=true;
   hooks.afterCreate?.();
   if(state.createFail)return {exitCode:1,output:'HTTP 403 Forbidden private-output token=private-token'};
   if(mr.emptyCreate)return {exitCode:0,output:''};
   if(mr.reported)return ok({iid:mr.reported});
  }
  const iid=mr.number||8+state.uploads;
  if(args[2]==='view'&&mr.closed.has(Number(args[3]))){
   const number=Number(args[3]),sha=mr.closed.get(number)!;
   return checked(ok({iid:number,state:'closed',source_branch:source,target_branch:'main',sha,diff_refs:{head_sha:sha},
    web_url:'https://szv.codehub.huawei.com/o/Demo/merge_requests/'+number}));
  }
  if(args[2]==='update'){
   assert.equal(args[3],String(iid));
   const value=args[5]!;
   if(args[4]==='--e2e-issues'||args[4]==='--title'){
    mr.setup.push(args.slice(4,6));
    if(args[4]==='--e2e-issues')mr.linked=value===item.id;
    else mr.title=value;
   }else{
    assert.equal(args[4],'--assignees');
    mr.updates.push(value);
    const failure=mr.errors.shift();
    if(failure)return {exitCode:1,output:failure};
    mr.members=new Set(value.split(','));
   }
  }
  const view=args[2]==='view'&&mr.updates.length&&options.readback?options.readback(++mr.reads):
   [...mr.members].map(username=>({username}));
  const result={iid,web_url:'https://szv.codehub.huawei.com/o/Demo/merge_requests/'+iid,state:'opened',
   source_branch:source,target_branch:'main',sha:mr.sha,title:mr.title,e2e_issues:mr.linked?[{id:item.id,title:mr.issueTitle}]:[],
   merge_request_assignee_list:view,...mr.override};
  if(args[2]==='list'){
   const requested=args[args.indexOf('--state')+1]!;
   assert.ok(['opened','merged','closed'].includes(requested));
   // The list response may omit the SHA even when explicitly requested.
   if(requested==='closed'&&mr.closed.size)
    return checked(ok([...mr.closed.keys()].map(iid=>({iid,state:'closed',source_branch:source,target_branch:'main'}))));
   if(!mr.manual||requested!==result.state)return checked(ok([]));
   if(mr.hiddenReads){mr.hiddenReads--;return checked(ok([]));}
   return checked(ok(mr.duplicate?[result,{...result,iid:iid+1,web_url:'https://szv.codehub.huawei.com/o/Demo/merge_requests/'+(iid+1)}]:[result]));
  }
  if(args[2]==='view')return checked(ok(mr.missingViewSha?{...result,sha:undefined}:result));
  return ok(result);
 };
 fixRoutes(app,store,(_,prior)=>({title,detail:state.context,...(state.hasScreenshots?{hasScreenshots:true}:{}),
  images:state.omitImages?undefined:state.imageItems.length?{...state.images,items:state.imageItems}:state.images,
  ...(materials?{moduleName:materials.moduleName,versionCode:materials.versionCode,occurredAt:materials.occurredAt,environmentLink:materials.environmentLink}:{}),
  recognitionStamp:state.recognitionStamp,dependencies,context:context('private-doc'),
  ...(prior&&!prior.hasMaterials&&materials?{legacyContext:context('private-doc-legacy')}:{})
 }),execute,{task:(_category,_id,event)=>mr.events.push(event)},id=>({suggestion:'main',save:targetBranch=>store.putRecord('issue-data',id,{id,targetBranch})}),screenshots);
 const post=(suffix:string,payload:object)=>app.inject({method:'POST',url:base+suffix,payload});
 async function wait(seq:string){
  for(let i=0;i<500;i++){
   const result=await app.inject(base);
   assert.doesNotMatch(result.body,/"edits"|assertEquals|ticket-v1|摘要一|private-doc/);
   const run=result.json<{runs:Run[]}>().runs.find(r=>r.seq===seq);
   assert.ok(run);
   if(!['排队中','执行中','分析中'].includes(run.state))return run;
   await delay(20);
  }
  throw Error('等待解决任务超时');
 }
 async function begin(suffix=''){
  const res=await post(suffix,suffix?{}:{items:[selected],review:true});
  assert.equal(res.statusCode,200,res.body);
  const run=await wait(res.json<{ids:[string]}>().ids[0]);
  assert.equal(run.review,true);
  assert.equal(run.source,source);
  assert.equal(run.state,'待确认',run.message);
  assert.equal(run.step,1);
  assert.equal(run.plan?.baseSha,head);
  assert.equal(await git(run.dir,'branch','--show-current'),'main');
  assert.equal(await git(run.dir,'status','--porcelain'),'');
  assert.equal(await readFile(join(run.dir,src),'utf8'),original);
  return run;
 }
 return {app,state,begin,wait,post,store,configure,mr,screenshots,hooks,dependencies,execute};
}

test('任务 SSE 在 Pi 返回前推送工具摘要，校验方案后可断点回放，调整与删除不重放外部任务',async t=>{
 const cause='默认值错误'+'因'.repeat(3994)+'𠮷';
 let release=()=>{};
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const {app,wait,post,state,store,mr}=await fixture(t,undefined,{},undefined,async line=>{
  const send=(event:unknown)=>line(JSON.stringify(event),false);
  const call={toolCallId:'private-call',toolName:'read'};
  send({type:'session',cwd:'/private/project'});
  send({type:'message_end',message:{role:'user',content:'private-ticket'}});
  send({type:'tool_execution_start',...call,args:{path:src,offset:1}});
  await gate;
  send({type:'tool_execution_end',...call,isError:false,result:{content:[{type:'text',text:'private-output'}]}});
  const report={toolCallId:'private-report',toolName:'report_progress'};
  send({type:'tool_execution_start',...report,args:{file:'Demo.java',line:1,summary:'默认值初始化为一，导致结果偏大。'}});
  send({type:'tool_execution_end',...report,isError:false});
  const text=JSON.stringify({cause,solution:'使用 2',edits:[{path:src,before:'a=1',after:'a=2'}]});
  send({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'thinking',thinking:'private-thought'},{type:'text',text}]}});
  line('private-stderr',true);
  // Raw capture truncation is normal in JSON mode when tool results are large.
  return {exitCode:0,output:'private-capture',outputTruncated:true,outputChars:900000};
 });
 const origin=await app.listen({host:'127.0.0.1',port:0});
 const result=await post('',{items:[item],review:true,note:'private-note'});
 const seq=result.json<{ids:[string]}>().ids[0],url=base+'/'+seq+'/events';
 let stream='';
 try{
  const response=await fetch(origin+url,{signal:AbortSignal.timeout(15000),headers:{Connection:'close'}});
  assert.match(response.headers.get('content-type')??'',/text\/event-stream/);
  const reader=response.body!.getReader(),decoder=new TextDecoder();
  while(!stream.includes('正在读取 Demo.java')){
   const part=await reader.read();
   assert.equal(part.done,false);
   stream+=decoder.decode(part.value,{stream:true});
  }
  assert.equal(store.getRecord<Run>('issue-fix',seq)?.state,'分析中');
  assert.doesNotMatch(stream,/默认值错误|使用 2/);
  release();
  for(;;){
   const part=await reader.read();
   if(part.done)break;
   stream+=decoder.decode(part.value,{stream:true});
  }
 }finally{release();}
 assert.doesNotMatch(stream,/private-|thinking|edits|a=1|a=2|src\/main|w00000001/);
 assert.match(stream,/Agent 开始只读分析/);
 assert.match(stream,/已读取 Demo.java/);
 assert.match(stream,/阶段发现 · Demo\.java:1/);
 assert.match(stream,/默认值初始化为一，导致结果偏大。/);
 assert.ok(stream.includes(cause));assert.match(stream,/使用 2/);
 assert.equal((await wait(seq)).state,'待确认');
 const ids=[...stream.matchAll(/^id: (\d+)$/gm)].map(m=>Number(m[1]));
 assert.deepEqual(ids,ids.map((_,i)=>i+1));
 const last=ids.at(-1)!;
 const replay=await app.inject({url:url+'?after=1',headers:{'last-event-id':String(last-1)}});
 assert.equal([...replay.body.matchAll(/^id: /gm)].length,1);
 assert.match(replay.body,/方案 V1 已生成/);
 assert.equal((await app.inject(url+'?after='+last)).body,'');
 assert.equal((await app.inject(url+'?after=-1')).statusCode,400);
 assert.equal((await app.inject({url,headers:{'last-event-id':'NaN'}})).statusCode,400);
 assert.equal((await app.inject(base+'/bad/events')).statusCode,400);
 assert.equal((await post('/'+seq+'/revise',{version:1,note:'private-revision'})).statusCode,200);
 assert.equal((await wait(seq)).plan?.version,2);
 const newer=(await app.inject(url+'?after='+last)).body;
 assert.match(newer,/方案 V2 已生成/);assert.doesNotMatch(newer,/"version":1|private-/);
 assert.equal(state.analyses,2);assert.equal(state.uploads,0);
 assert.doesNotMatch(JSON.stringify(mr.events),/private-|Demo\.java|默认值错误/);
 assert.equal((await post('/remove',{seqs:[seq]})).statusCode,200);
 assert.equal((await app.inject(url)).statusCode,404);
 assert.equal(store.db.prepare('SELECT 1 FROM issue_fix_events WHERE run=?').get(seq),undefined);
});

async function publicationFailure(t:TestContext,failure:'compileFail'|'commitFail'|'uploadFail',options:FixtureOptions={}){
 const f=await fixture(t,undefined,options);
 f.store.putRecord('auto-ut-repository','demo',{url:'https://szv.codehub.huawei.com/o/Demo.git'});
 const {seq}=await f.begin();
 f.state[failure]=true;
 assert.equal((await f.post('/'+seq+'/approve',{version:1})).statusCode,200);
 const run=await f.wait(seq);
 assert.equal(run.publishRetry,true,run.message);
 f.state[failure]=false;
 f.mr.calls.length=0;
 const check=()=>f.post('/'+seq+'/publish-check',{});
 async function preview(action:string){
  const res=await check();
  assert.equal(res.statusCode,200,res.body);
  const plan=res.json<CompilePreview&{action:string;token:string;title:string;description:string;iid?:string;command:string;closedIids?:string[]}>();
  assert.equal(plan.action,action);
  assert.ok(plan.token);
  return plan;
 }
 const retry=(token:string,command?:string)=>f.post('/'+seq+'/publish-retry',{token,command});
 return {...f,run,check,preview,retry};
}

test('本地问题单即使关闭审阅也须确认最新方案，按原流程编译并用本地标题创建 MR',async t=>{
 const {post,wait,state,mr,store}=await fixture(t,undefined,{local:true});
 const res=await post('',{items:[localItem],review:false});
 assert.equal(res.statusCode,200,res.body);
 const seq=res.json<{ids:[string]}>().ids[0];
 const first=await wait(seq);
 assert.equal(first.state,'待确认',first.message);
 assert.equal(first.review,true);
 assert.equal(first.source,'main_w00000001_LOCAL000001');
 assert.equal(store.getRecord('issue-experience-plan',seq),undefined);
 assert.equal((await post('/'+seq+'/revise',{version:1,note:'改为 3'})).statusCode,200);
 assert.equal((await wait(seq)).plan?.version,2);
 assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,409);
 assert.deepEqual([state.tests,state.compiles,state.uploads,mr.requests.length],[0,0,0,0]);
 assert.equal((await post('/'+seq+'/approve',{version:2})).statusCode,200);
 const run=await wait(seq);
 assert.equal(run.state,'已创建 MR',run.message);
 assert.deepEqual([state.tests,state.compiles,state.uploads],[2,1,1]);
 assert.equal(mr.uploadArgs[mr.uploadArgs.indexOf('-T')+1],'修正默认值');
 assert.doesNotMatch(run.message,/DTS/);
 assert.deepEqual(mr.setup,[]);
 assert.ok(mr.requests.every(args=>!args.includes('--e2e-issues')));
});

test('本地单上传失败后按原提交确认重试，不向 CodeHub 填写本地单号',async t=>{
 const {state,mr,run,preview,retry,wait}=await publicationFailure(t,'uploadFail',{local:true});
 const plan=await preview('upload');
 assert.equal((await retry(plan.token)).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(done.sha,run.sha);
 assert.deepEqual([state.uploads,state.pushes,state.creates],[1,1,1]);
 assert.ok(mr.requests.every(args=>!args.includes('--e2e-issues')));
 assert.deepEqual(mr.setup,[]);
});

test('上传参数超限时保留诊断，旧任务重试只推一次原提交并独立创建 MR',async t=>{
 const {state,mr,run,store,preview,retry,wait}=await publicationFailure(t,'uploadFail');
 assert.equal(run.state,'待核对',run.message);
 assert.equal(run.diagnostic?.code,'MR_RESULT_UNKNOWN');
 assert.match(run.diagnostic.hint??'',/64/);
 assert.doesNotMatch(JSON.stringify([run,mr.events]),/private-output|private-token/);
 assert.equal(run.sha,await git(run.dir,'rev-parse','HEAD'));
 assert.equal(mr.uploadArgs[mr.uploadArgs.indexOf('-T')+1],'修正默认值');
 assert.deepEqual([state.analyses,state.tests,state.compiles,state.uploads],[1,2,1,1]);
 // An existing installation has a local commit and a run, but no publication checkpoint.
 store.deleteRecord('issue-fix-publication',run.seq);
 const plan=await preview('upload');
 assert.equal(plan.title,'修正默认值');
 assert.ok(plan.description.includes(item.id));
 assert.doesNotMatch(plan.description,/默认值错误|使用 2/);
 assert.ok(mr.calls.includes('git ls-remote'));
 assert.equal(mr.calls.filter(op=>op==='codehub-cli mr list').length,3);
 assert.equal(state.uploads,1);
 const responses=await Promise.all([retry(plan.token),retry(plan.token)]);
 assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,409]);
 assert.deepEqual(responses.find(r=>r.statusCode===200)?.json(),{ids:[run.seq]});
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(done.publishRetry,undefined);
 assert.equal(done.sha,run.sha);
 assert.deepEqual([state.analyses,state.tests,state.compiles,state.uploads,state.pushes,state.creates],[1,2,2,1,1,1]);
 assert.equal(mr.calls.includes('git commit'),false);
 const create=mr.requests.find(args=>args[2]==='create')!;
 for(const [key,value] of Object.entries({'--title':plan.title,'--description':plan.description,'--source-branch':source,
   '--target-branch':run.branch,'--e2e-issues':item.id,'-p':'o/Demo','--format':'json'})){
  assert.equal(create[create.indexOf(key)+1],value,key);
 }
 assert.ok(create.includes('--no-cache'));
 assert.deepEqual(mr.setup,[]);
 assert.equal((await retry(plan.token)).statusCode,409);
});

async function closedPublication(t:TestContext){
 const f=await publicationFailure(t,'uploadFail');
 const {run,store,mr,state}=f;
 store.deleteRecord(publicationDomain,run.seq);
 mr.closed.set(2000,run.sha);
 mr.linked=false;mr.requests.length=0;
 mr.number=2001;
 const plan=await f.preview('recreate');
 assert.deepEqual(plan.closedIids,['2000']);
 assert.ok(mr.requests.some(args=>args[2]==='view'&&args[3]==='2000'));
 assert.ok(mr.requests.every(args=>args[2]==='list'||args[2]==='view'));
 assert.deepEqual([state.compiles,state.uploads,state.pushes,state.creates],[1,1,0,0]);
 return {...f,plan};
}

test('旧任务仅有已关闭 MR 且远端分支不存在，确认后重新编译原提交并只关联回读到的新 MR',async t=>{
 const {state,mr,run,plan,retry,wait}=await closedPublication(t);
 assert.equal((await retry(plan.token)).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(done.iid,'2001');assert.equal(done.sha,run.sha);
 assert.equal(await git(run.dir,'rev-parse','HEAD'),run.sha);
 assert.deepEqual([state.analyses,state.tests,state.compiles,state.uploads,state.pushes,state.creates],[1,2,2,1,1,1]);
 assert.equal(mr.branchSha,run.sha);
 assert.ok(!mr.calls.includes('git commit')&&!mr.calls.includes('codehub-cli mr upload'));
 const compile=mr.calls.findIndex(call=>call.startsWith('mvn '));
 const push=mr.calls.indexOf('git push'),creation=mr.calls.indexOf('codehub-cli mr create');
 assert.ok(compile>=0&&push>compile&&creation>push);
 assert.ok(mr.calls.slice(push+1,creation).includes('git ls-remote'));
 const create=mr.requests.findIndex(args=>args[2]==='create');
 const update=mr.requests.findIndex(args=>args[2]==='update');
 assert.ok(create>=0&&update>create);
 const reads=mr.requests.slice(create+1,update);
 assert.deepEqual(new Set(reads.filter(args=>args[2]==='list').map(args=>args[args.indexOf('--state')+1])),
  new Set(['opened','merged','closed']));
 assert.ok(reads.some(args=>args[2]==='view'&&args[3]==='2001'));
 assert.ok(mr.requests.filter(args=>args[2]==='update').every(args=>args[3]==='2001'));
 assert.deepEqual(mr.setup,[['--e2e-issues',item.id]]);
 assert.equal((await retry(plan.token)).statusCode,409);
});

test('旧任务已推送但创建被拒绝时保留诊断，下次确认只用原分支补建 MR',async t=>{
 const {state,mr,run,plan,retry,wait,preview,store}=await closedPublication(t);
 state.createFail=true;
 assert.equal((await retry(plan.token)).statusCode,200);
 const stopped=await wait(run.seq);
 assert.equal(stopped.state,'待核对',stopped.message);
 assert.match(stopped.diagnostic?.hint??'',/权限/);
 assert.equal(stopped.diagnostic?.operation,'创建 CodeHub MR');
 assert.equal(stopped.diagnostic?.exitCode,1);
 assert.equal(stopped.publishRetry,true);
 assert.deepEqual([state.uploads,state.pushes,state.creates],[1,1,1]);
 assert.ok(store.getRecord(publicationDomain,run.seq));
 assert.deepEqual(mr.setup,[]);
 assert.doesNotMatch(JSON.stringify([stopped,mr.events]),/private-output|private-token/);
 state.createFail=false;
 const next=await preview('create');
 assert.deepEqual(next.closedIids,['2000']);
 assert.equal((await retry(plan.token)).statusCode,409);
 assert.equal((await retry(next.token)).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(done.iid,'2001');
 assert.equal(done.sha,run.sha);
 assert.deepEqual([state.analyses,state.tests,state.compiles,state.uploads,state.pushes,state.creates],[1,2,3,1,1,2]);
 assert.deepEqual(mr.setup,[['--e2e-issues',item.id]]);
 assert.equal(store.getRecord(publicationDomain,run.seq),undefined);
});

test('创建命令报错后新 MR 延迟出现，只补查远端并核实新编号，不重复写入',async t=>{
 const {state,mr,hooks,run,plan,retry,wait}=await closedPublication(t);
 state.createFail=true;
 hooks.afterCreate=()=>{mr.manual=true;mr.hiddenReads=1;mr.linked=true;};
 assert.equal((await retry(plan.token)).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(done.iid,'2001');
 assert.equal(done.diagnostic,undefined);
 const reads=mr.requests.slice(mr.requests.findIndex(args=>args[2]==='create')+1);
 assert.equal(reads.filter(args=>args[2]==='list'&&args.includes('opened')).length,2);
 assert.deepEqual([state.uploads,state.pushes,state.creates],[1,1,1]);
 assert.deepEqual(mr.setup,[]);
});

for(const status of ['!','='])test('推送'+(status==='!'?'被拒绝':'遇到同提交的现有分支')+'时不建 MR、不认领远端分支',async t=>{
 const {state,mr,run,plan,retry,wait,check}=await closedPublication(t);
 mr.pushStatus=status;
 assert.equal((await retry(plan.token)).statusCode,200);
 const stopped=await wait(run.seq);
 assert.equal(stopped.state,'待核对',stopped.message);
 if(status==='!'){
  assert.equal(stopped.diagnostic?.operation,'推送修复分支');
  assert.equal(stopped.diagnostic?.exitCode,1);
  assert.match(stopped.diagnostic?.hint??'',/权限/);
 }
 mr.branchSha=run.sha;
 assert.equal((await check()).statusCode,409);
 assert.deepEqual([state.uploads,state.pushes,state.creates],[1,1,0]);
 assert.deepEqual(mr.setup,[]);
});

test('分支刚推送完成就被他人修改，必须先核对提交，不允许用新内容创建 MR',async t=>{
 const {state,mr,hooks,run,plan,retry,wait,check}=await closedPublication(t);
 hooks.afterPush=()=>{mr.branchSha='a'.repeat(40);};
 assert.equal((await retry(plan.token)).statusCode,200);
 const stopped=await wait(run.seq);
 assert.equal(stopped.state,'待核对',stopped.message);
 assert.equal((await check()).statusCode,409);
 assert.deepEqual([state.uploads,state.pushes,state.creates],[1,1,0]);
 assert.deepEqual(mr.setup,[]);
});

test('推送后核对历史记录期间远端提交变化，创建 MR 前最后一次读取必须拦截',async t=>{
 const {state,hooks,run,plan,retry,wait}=await closedPublication(t);
 hooks.afterPush=()=>{state.occupiedAt=state.branchChecks+2;};
 assert.equal((await retry(plan.token)).statusCode,200);
 const stopped=await wait(run.seq);
 assert.equal(stopped.state,'待核对',stopped.message);
 assert.match(stopped.message,/远端修复分支与本地提交不一致/);
 assert.deepEqual([state.pushes,state.creates],[1,0]);
});

test('分支推送后重启仍能识别本任务的推送记录，只有再次确认才补建 MR',async t=>{
 const {store,execute,state,hooks,run,plan,retry,wait}=await closedPublication(t);
 hooks.afterPush=()=>{state.occupiedAt=state.branchChecks+2;};
 assert.equal((await retry(plan.token)).statusCode,200);
 assert.equal((await wait(run.seq)).state,'待核对');
 const root=await mkdtemp(join(tmpdir(),'issue-retry-')),file=join(root,'snapshot.db');
 await backup(store.db,file);
 const recovered=new TaskStore(file),app=Fastify();
 t.after(async()=>{await app.close();recovered.close();await rm(root,{recursive:true,force:true});});
 fixRoutes(app,recovered,()=>{throw Error('不应重复抓取问题单');},execute);
 const post=(action:string,payload:object)=>app.inject({method:'POST',url:base+'/'+run.seq+'/publish-'+action,payload});
 const check=await post('check',{});
 assert.equal(check.statusCode,200,check.body);
 const next=check.json<{action:string;token:string;sha:string}>();
 assert.equal(next.action,'create');
 assert.equal(next.sha,run.sha);
 assert.deepEqual([state.pushes,state.creates],[1,0]);
 assert.equal((await post('retry',{token:next.token})).statusCode,200);
 for(let n=0;n<300;n++){
  const current=recovered.getRecord<Run>('issue-fix',run.seq)!;
  if(current.state==='已创建 MR')break;
  await delay(20);
 }
 const done=recovered.getRecord<Run>('issue-fix',run.seq)!;
 assert.equal(done.state,'已创建 MR',done.message);
 assert.deepEqual([done.sha,done.iid,state.pushes,state.creates],[run.sha,'2001',1,1]);
});

test('确认重建 MR 后编译期间已关闭编号变化，旧确认不能继续上传',async t=>{
 const {state,mr,run,hooks,plan,retry,wait}=await closedPublication(t);
 hooks.afterCompile=()=>{mr.closed.delete(2000);mr.closed.set(2002,run.sha);};
 assert.equal((await retry(plan.token)).statusCode,200);
 const stopped=await wait(run.seq);
 assert.equal(stopped.state,'待核对',stopped.message);
 assert.deepEqual([state.compiles,state.uploads,state.pushes,state.creates],[2,1,0,0]);
 assert.ok(!mr.calls.includes('git commit')&&!mr.calls.includes('codehub-cli mr update'));
});

for(const outcome of ['旧编号','查无新 MR','成功无回包','多个新 MR','与创建回包不同的编号'])
 test('重建 MR 后回读到'+outcome+'，保留待核对且不关联或重复创建',async t=>{
  const {state,mr,run,hooks,plan,retry,wait,check,preview}=await closedPublication(t);
  hooks.afterCreate=()=>{
   mr.number=outcome==='旧编号'?2000:2001;
   if(outcome==='旧编号')mr.closed.delete(2000);
   if(outcome==='与创建回包不同的编号')mr.reported=2002;
   mr.emptyCreate=outcome==='成功无回包';
   mr.manual=outcome!=='查无新 MR'&&!mr.emptyCreate;mr.duplicate=outcome==='多个新 MR';
  };
  assert.equal((await retry(plan.token)).statusCode,200);
  const stopped=await wait(run.seq);
  assert.equal(stopped.state,'待核对',stopped.message);
  assert.equal(stopped.iid,'');assert.equal(stopped.url,'');
  assert.equal(stopped.sha,run.sha);assert.equal(stopped.publishRetry,true);
  assert.equal(stopped.diagnostic?.code,'MR_RESULT_UNKNOWN');
  assert.deepEqual([state.compiles,state.uploads,state.pushes,state.creates],[2,1,1,1]);
  assert.ok(!mr.calls.includes('git commit')&&!mr.calls.includes('codehub-cli mr update'));
  assert.equal((await retry(plan.token)).statusCode,409);
  // A fresh preview must not silently forget a conflicting or not-yet-indexed IID.
  assert.equal((await check()).statusCode,409);
  if(outcome==='查无新 MR'||outcome==='成功无回包'){
   mr.manual=true;
   const next=await preview('attach');
   assert.equal(next.iid,'2001');
   assert.equal((await retry(next.token)).statusCode,200);
   const linked=await wait(run.seq);
   assert.equal(linked.state,'已创建 MR',linked.message);
   assert.deepEqual([state.compiles,state.uploads,state.pushes,state.creates],[2,1,1,1]);
  }
 });

test('JS 初始化生成的清单须匹配编译快照，不能借忽略规则替换构建入口',async t=>{
 const {run,store,check,preview}=await publicationFailure(t,'uploadFail');
 const website=join(run.dir,'website'),manifest=join(website,'package.json');
 await mkdir(website,{recursive:true});
 await writeFile(manifest,'{"name":"generated"}');
 await writeFile(join(run.dir,'.git/info/exclude'),'website/package.json\n');
 assert.equal((await check()).statusCode,409);
 const saved=store.getRecord<Checkpoint>(publicationDomain,run.seq)!;
 const generated=await websiteOutputs(run.dir,async args=>git(run.dir,...args.slice(1)));
 assert.ok(generated['website/package.json']?.hash);
 store.putRecord(publicationDomain,run.seq,{...saved,generated});
 await preview('upload');
 await writeFile(manifest,'{"name":"changed"}');
 assert.equal((await check()).statusCode,409);
});

test('核对凭据只能用于当次操作，更换配置、已替换凭据、过期任务和客户端覆盖参数都不能发起上传',async t=>{
 const {run,store,post,preview,retry,state}=await publicationFailure(t,'uploadFail');
 const old=await preview('upload'),latest=await preview('upload');
 assert.equal((await retry(old.token)).statusCode,409);
 assert.equal((await post('/'+run.seq+'/publish-retry',{token:latest.token,sha:run.sha})).statusCode,400);
 store.putRecord('issue-service-compile','demo',{command:'mvn compile'});
 assert.equal((await retry(latest.token)).statusCode,409);
 const current=await preview('upload');
 store.putRecord('issue-fix',run.seq,{...store.getRecord<Run>('issue-fix',run.seq),superseded:true});
 assert.equal((await retry(current.token)).statusCode,409);
 assert.deepEqual([state.compiles,state.uploads],[1,1]);
});

test('旧版任务补编译失败后仍能改命令继续上传同一提交',async t=>{
 const {state,mr,run,store,preview,retry,wait}=await publicationFailure(t,'uploadFail');
 store.deleteRecord('issue-fix-publication',run.seq);
 state.compileFail=true;
 const first=await preview('upload');
 assert.equal((await retry(first.token)).statusCode,200);
 const failure=await wait(run.seq);
 assert.equal(failure.diagnostic?.code,'COMPILE_FAILED');
 assert.equal(failure.publishRetry,true);
 assert.equal(failure.sha,run.sha);assert.equal(state.uploads,1);
 state.compileFail=false;
 const second=await preview('upload'),command='mvn test-compile -pl model -am';
 assert.equal((await retry(second.token,command)).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(done.sha,run.sha);
 assert.deepEqual(state.compileArgs.at(-1),command.split(' '));
 assert.deepEqual([state.analyses,state.tests,state.compiles,state.uploads,state.pushes,state.creates],[1,2,3,1,1,1]);
 assert.equal(mr.calls.includes('git commit'),false);
});

test('预检和确认复核时 Git 和 CodeHub 的 stderr 警告不混入分支或 MR 结果',async t=>{
 const {state,mr,run,preview,retry,wait}=await publicationFailure(t,'uploadFail');
 mr.warnings=true;
 const plan=await preview('upload');
 assert.equal((await retry(plan.token)).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(done.sha,run.sha);
 assert.deepEqual([state.uploads,state.pushes,state.creates],[1,1,1]);
 assert.doesNotMatch(JSON.stringify([done,mr.events]),/private-warning/);
});

test('首次上传失败后列表命中同源 MR，但详情缺少提交时禁止任何配置写入',async t=>{
 const {state,mr,store,begin,post,wait}=await fixture(t);
 store.putRecord('auto-ut-repository','demo',{url:'https://szv.codehub.huawei.com/o/Demo.git'});
 const {seq}=await begin();
 mr.manual=true;mr.linked=false;mr.missingViewSha=true;state.uploadFail=true;
 assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,200);
 const failed=await wait(seq);
 assert.ok(mr.calls.includes('codehub-cli mr list')&&mr.calls.includes('codehub-cli mr view'));
 assert.equal(mr.calls.includes('codehub-cli mr update'),false);
 assert.equal(state.uploads,1);assert.notEqual(failed.state,'已创建 MR');
});

test('手工创建的同提交 MR 即使目标已前进也能接管，仅补关联并按 DTS 最新标题更新',async t=>{
 const {state,mr,run,store,preview,retry,wait}=await publicationFailure(t,'uploadFail');
 store.deleteRecord('issue-fix-publication',run.seq);
 mr.manual=true;mr.linked=false;mr.title='手工短标题';mr.issueTitle='更新后的问题单标题';
 state.remoteHead='b'.repeat(40);
 const plan=await preview('attach');
 assert.equal(plan.compileDefaults,undefined);
 assert.equal(plan.compileFromUt,undefined);
 assert.equal(plan.iid,'9');
 assert.deepEqual(mr.setup,[]);
 assert.ok(mr.calls.includes('codehub-cli mr view'));
 assert.equal((await retry(plan.token)).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(done.iid,'9');assert.equal(done.sha,run.sha);
 assert.deepEqual(mr.setup,[['--e2e-issues',item.id],['--title',mr.issueTitle]]);
 assert.deepEqual([state.analyses,state.tests,state.compiles,state.uploads,state.pushes,state.creates],[1,2,1,1,0,0]);
 assert.equal(mr.calls.includes('git commit'),false);
});

test('核对到已合入的 MR 只更新本地结果，不再编译、上传或修改远端',async t=>{
 const {state,mr,run,preview,retry,wait}=await publicationFailure(t,'uploadFail');
 mr.manual=true;mr.linked=false;mr.override={state:'merged'};
 const plan=await preview('merged');
 assert.equal(plan.compileDefaults,undefined);
 assert.equal((await retry(plan.token)).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已合入',done.message);
 assert.equal(done.sha,run.sha);assert.equal(done.iid,'9');
 assert.deepEqual([state.compiles,state.uploads,state.pushes,state.creates],[1,1,0,0]);
 assert.ok(!mr.calls.includes('codehub-cli mr update')&&!mr.calls.includes('git commit'));
});

test('预检后出现同源不同提交的 MR，确认时须再次检查并阻断写入',async t=>{
 const {state,mr,run,preview,retry,wait}=await publicationFailure(t,'uploadFail');
 const {token}=await preview('upload');
 mr.manual=true;mr.override={sha:'a'.repeat(40)};
 const response=await retry(token);
 if(response.statusCode===200)assert.equal((await wait(run.seq)).state,'待核对');
 else assert.equal(response.statusCode,409);
 assert.equal(state.uploads,1);
 assert.ok(!mr.calls.includes('codehub-cli mr update')&&!mr.calls.includes('git commit'));
});

test('重新上传前遇到同名远端分支、不同提交的 MR 或目标基线变化均中止',async t=>{
 const {state,mr,check}=await publicationFailure(t,'uploadFail');
 state.occupiedAt=state.branchChecks+1;
 assert.equal((await check()).statusCode,409);
 mr.manual=true;mr.override={sha:'a'.repeat(40)};
 assert.equal((await check()).statusCode,409);
 mr.manual=false;state.remoteHead='b'.repeat(40);
 assert.equal((await check()).statusCode,409);
 assert.equal(state.uploads,1);
 assert.deepEqual(mr.setup,[]);
});

for(const [failure,code,step] of [['compileFail','COMPILE_FAILED',2],['commitFail','COMMIT_FAILED',3]] as const)
 test(code+' 时阻断上传，原暂存内容经确认后重新编译并提交，不重复分析和 UT',async t=>{
  const {state,mr,run,preview,retry,wait}=await publicationFailure(t,failure);
  assert.equal(run.state,'失败',run.message);assert.equal(run.step,step);
  assert.equal(run.diagnostic?.code,code);
  assert.equal(await git(run.dir,'rev-parse','HEAD'),run.plan?.baseSha);
  assert.deepEqual([state.compiles,state.uploads],[1,0]);
  const {token}=await preview('commit');
  assert.equal((await retry(token)).statusCode,200);
  const done=await wait(run.seq);
  assert.equal(done.state,'已创建 MR',done.message);
  assert.equal(done.sha,await git(run.dir,'rev-parse','HEAD'));
  assert.deepEqual([state.analyses,state.tests,state.compiles,state.uploads,state.pushes,state.creates],[1,2,2,0,1,1]);
  assert.equal(mr.calls.filter(c=>c==='git commit').length,1);
 });

test('提交失败后暂存文件内容被改写则禁止原地重试',async t=>{
 const {state,run,check,mr}=await publicationFailure(t,'commitFail');
 await writeFile(join(run.dir,src),'class Demo {int a=999;}');
 await git(run.dir,'add','--',src);
 assert.equal((await check()).statusCode,409);
 assert.equal(mr.calls.includes('git commit'),false);
 assert.equal(state.uploads,0);
});

test('编译失败后出现未跟踪源码时拒绝继续，正常测试报告不会触发此限制',async t=>{
 const {state,run,check}=await publicationFailure(t,'compileFail');
 assert.equal((await check()).statusCode,200);
 await writeFile(join(run.dir,'src/main/java/Extra.java'),'class Extra {}');
 assert.equal((await check()).statusCode,409);
 assert.deepEqual([state.compiles,state.uploads],[1,0]);
});

const moduleCommand='mvn -B -ntp -U -s .ci/settings.xml test-compile -DskipTests -Djacoco.skip=true -pl model -am';
test('待确认和暂缓按方案文件显示默认编译命令，目录已变化时不猜测、不执行外部命令',async t=>{
 const {begin,post,mr,store,wait}=await fixture(t);
 const {seq,dir}=await begin();
 const java={dir:'.',command:'mvn -B -ntp -U test-compile -DskipTests -Djacoco.skip=true'};
 mr.calls.length=0;
 await mkdir(join(dir,'website'));
 await writeFile(join(dir,'website/pom.xml'),'<project/>');
 const pending=await wait(seq);
 assert.equal(pending.compileCommand,'');
 assert.equal(pending.compileFromUt,false);
 assert.deepEqual(pending.compileDefaults,[java]);
 assert.equal((await post('/'+seq+'/hold',{version:1})).statusCode,200);
 const held=store.getRecord<Run>('issue-fix',seq)!;
 held.plan!.files=['website/src/index.js'];
 store.putRecord('issue-fix',seq,held);
 assert.deepEqual((await wait(seq)).compileDefaults,[java,{dir:'website',command:'mvn clean install'}]);
 const linked=join(dir,'..','Linked');
 await symlink(dir,linked,'junction');
 store.putRecord('issue-fix',seq,{...held,repo:'Linked',dir:linked});
 assert.deepEqual((await wait(seq)).compileDefaults,[]);
 store.putRecord('issue-fix',seq,{...held,dir:join(dir,'website')});
 assert.deepEqual((await wait(seq)).compileDefaults,[]);
 assert.deepEqual(mr.calls,[]);
});

test('确认方案显示 UT 默认编译命令，指定服务命令仅覆盖问题单，主动清空恢复默认设置',async t=>{
 const {begin,post,state,store,wait}=await fixture(t,undefined,{ciSettings:true});
 const utDefault=moduleCommand.replace('model','core');
 store.putRecord('auto-ut-service-compile','demo',{command:utDefault});
 const run=await begin();
 assert.equal(run.compileCommand,utDefault);
 assert.equal(run.compileFromUt,true);
 assert.deepEqual(run.compileDefaults,[{dir:'.',command:utDefault}]);
 const approve=(seq:string,command:string)=>post('/'+seq+'/approve',{version:1,command});
 assert.equal((await approve(run.seq,moduleCommand+' && echo private')).statusCode,400);
 assert.equal(store.getRecord('issue-service-compile','demo'),undefined);
 assert.equal((await approve(run.seq,moduleCommand)).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.deepEqual(state.compileArgs,[moduleCommand.split(' ')]);
 assert.deepEqual(store.getRecord('issue-service-compile','demo'),{command:moduleCommand});
 const next=await begin();
 assert.equal(next.compileCommand,moduleCommand);
 assert.equal(next.compileFromUt,false);
 assert.deepEqual(next.compileDefaults,run.compileDefaults);
 assert.equal((await approve(next.seq,'')).statusCode,200);
 const cleared=await wait(next.seq);
 assert.equal(cleared.state,'已创建 MR',cleared.message);
 assert.equal(store.getRecord('issue-service-compile','demo'),undefined);
 assert.deepEqual(store.getRecord('auto-ut-service-compile','demo'),{command:utDefault});
 assert.equal(state.compiles,2);
 assert.ok(!state.compileArgs[1]?.includes('model'));
 const restored=await begin();
 assert.equal(restored.compileCommand,utDefault);
 assert.equal(restored.compileFromUt,true);
 assert.equal((await post('/'+restored.seq+'/approve',{version:1})).statusCode,200);
 const final=await wait(restored.seq);
 assert.equal(final.state,'已创建 MR',final.message);
 assert.deepEqual(state.compileArgs[2],utDefault.split(' '));
 assert.equal(store.getRecord('issue-service-compile','demo'),undefined);
});

test('重试核对同时返回自定义和继承的命令，清空后未配置 settings 的仓库按预览执行',async t=>{
 const {state,run,store,preview,retry,wait}=await publicationFailure(t,'compileFail');
 const command=moduleCommand.replace('-s .ci/settings.xml ','');
 store.putRecord('auto-ut-service-compile','demo',{command:moduleCommand});
 const inherited=await preview('commit');
 assert.equal(inherited.command,moduleCommand);
 assert.equal(inherited.compileFromUt,true);
 assert.deepEqual(inherited.compileDefaults,[{dir:'.',command}]);
 store.putRecord('issue-service-compile','demo',{command:'mvn package'});
 const custom=await preview('commit');
 assert.equal(custom.command,'mvn package');
 assert.equal(custom.compileFromUt,false);
 assert.deepEqual(custom.compileDefaults,inherited.compileDefaults);
 assert.equal((await retry(custom.token,'')).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.deepEqual(state.compileArgs[1],command.split(' '));
 assert.equal(store.getRecord('issue-service-compile','demo'),undefined);
});

test('编译失败后允许在本次任务中调整模块，非法参数不能写入设置或发起重试',async t=>{
 const {state,run,store,preview,retry,wait}=await publicationFailure(t,'compileFail');
 const command=moduleCommand.replace('-s .ci/settings.xml ','');
 const plan=await preview('commit');
 assert.equal(plan.command,'');
 assert.equal(plan.compileFromUt,false);
 assert.deepEqual(plan.compileDefaults,[{dir:'.',command:state.compileArgs[0]!.join(' ')}]);
 assert.equal((await retry(plan.token,command+' -pl ../other')).statusCode,400);
 assert.equal(store.getRecord('issue-service-compile','demo'),undefined);
 assert.deepEqual([state.compiles,state.uploads],[1,0]);
 const {token}=await preview('commit');
 assert.equal((await retry(token,command)).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.deepEqual(state.compileArgs[1],command.split(' '));
 assert.deepEqual(store.getRecord('issue-service-compile','demo'),{command});
 assert.deepEqual([state.analyses,state.tests,state.compiles,state.uploads,state.pushes,state.creates],[1,2,2,0,1,1]);
});

const assignees=['x00000123','y00000456'];
const denied='HTTP 400: The assignee user must be Committer or higher-level or setting in protected branches, or set the disable merge by self. Please check the following noAuthUsers: x00000123 (CH.00201400)';
async function mrFixture(t:TestContext,error:string|string[],people=assignees,options:FixtureOptions={}){
 const {begin,post,wait,mr,state,store}=await fixture(t,undefined,options);
 const settings=new MrConfiguration(store);
 const configure=(people:string[])=>settings.save({...settings.get(),roles:{reviewers:[],approvers:[],assignees:[]},
  repositories:[{repository:item.repo,roles:{assignees:people}}]});
 configure(people);mr.errors=typeof error==='string'?[error]:[...error];
 async function publish(){
  const {seq}=await begin();
  assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,200);
  return wait(seq);
 }
 const run=await publish();
 const control=(action='retry')=>post('/'+run.seq+'/mr-control',{action});
 const resume=async(action='retry')=>{
  const response=await control(action);
  assert.equal(response.statusCode,200,response.body);
  assert.deepEqual(response.json(),{ids:[run.seq]});
  return wait(run.seq);
 };
 mr.calls.length=0;
 return {run,configure,control,resume,wait,mr,state,settings,publish,store,post};
}

test('本地单 MR 重试先核对原始标题，只补齐缺失人员，不同步 DTS 字段',async t=>{
 const {run,mr,state,resume}=await mrFixture(t,'private-output: connection refused',assignees,{local:true});
 assert.equal(run.state,'失败');
 assert.deepEqual(mr.updates,[assignees.join(',')]);
 mr.title='其他方案';
 assert.equal((await resume()).state,'失败');
 assert.equal(mr.updates.length,1);
 mr.title='修正默认值';
 const done=await resume();
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(state.uploads,1);
 assert.deepEqual(mr.updates,[assignees.join(','),assignees.join(',')]);
 assert.deepEqual(mr.setup,[]);
});

test('已创建 MR 的人员配置失败保留地址，手动重试并发互斥且跳过已生效的写入',async t=>{
 const {run,control,wait,mr,state,store,post}=await mrFixture(t,'private-output: connection refused');
 assert.equal(run.state,'失败');assert.equal(run.step,4);assert.equal(run.iid,'9');
 assert.equal(run.url,'https://szv.codehub.huawei.com/o/Demo/merge_requests/9');
 assert.equal(run.diagnostic?.code,'MR_SETUP_FAILED');
 assert.match(run.diagnostic.operation??'',/配置\s*MR\s*合并人/);
 assert.doesNotMatch(JSON.stringify([run,mr.events]),/private-output|x00000123|y00000456|授权/);
 assert.equal(run.mrRetry,true);
 assert.equal((await post('',{items:[item]})).statusCode,409);
 assert.equal((await post('/'+run.seq+'/retarget',{branch:'release/27A'})).statusCode,409);
 assert.equal((await post('/'+run.seq+'/mr-control',{action:'retry',iid:'10'})).statusCode,400);
 assert.deepEqual(mr.updates,[assignees.join(',')]);
 mr.members=new Set(assignees);
 const responses=await Promise.all([control(),control()]);
 assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,409]);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);assert.equal(done.step,5);assert.equal(done.diagnostic,undefined);
 assert.equal(done.sha,run.sha);assert.equal(done.url,run.url);
 assert.equal(store.getRecord('issue-fix-mr',run.seq),undefined);
 assert.ok(mr.calls.includes('codehub-cli mr view'));
 assert.ok(mr.calls.every(op=>['git branch','git remote','git rev-parse','git status','codehub-cli mr view'].includes(op)),mr.calls.join(','));
 assert.equal(mr.updates.length,1);assert.equal(state.uploads,1);
 assert.equal((await control()).statusCode,409);
});

async function mrHeartbeat(t:TestContext,...errors:string[]){
 t.mock.timers.enable({apis:['setInterval']});
 const {run,mr,state,wait,configure}=await mrFixture(t,['private-output',...errors]);
 assert.equal(run.state,'失败');assert.equal(run.iid,'9');
 assert.partialDeepStrictEqual(run.diagnostic,{code:'MR_SETUP_FAILED',operation:'配置 MR 合并人',exitCode:1});
 assert.deepEqual(mr.updates,[assignees.join(',')]);
 async function tick(){
  mr.calls.length=0;
  t.mock.timers.tick(60_000);
  const result=await wait(run.seq);
  const remote=mr.calls.filter(c=>c.startsWith('codehub-cli'));
  assert.equal(remote[0],'codehub-cli mr view',mr.calls.join(','));
  assert.ok(remote.every(c=>c==='codehub-cli mr view'||c==='codehub-cli mr update'));
  assert.ok(!mr.calls.includes('git commit'));
  assert.equal(state.analyses,1);assert.equal(state.tests,2);assert.equal(state.uploads,1);
  assert.equal(result.iid,run.iid);assert.equal(result.url,run.url);assert.equal(result.sha,run.sha);
  assert.doesNotMatch(JSON.stringify([result,mr.events]),/private-output|noAuthUsers|x00000123|y00000456/);
  return result;
 }
 return {mr,tick,configure};
}

test('人员写入已接受但确认查询失败，下一轮即使仍缺人也不会自动重复写入',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 const {run,mr,wait}=await mrFixture(t,[],assignees,{readback:n=>n===1?undefined:[]});
 assert.equal(run.state,'失败');
 assert.deepEqual(mr.updates,[assignees.join(',')]);
 t.mock.timers.tick(60_000);
 const checked=await wait(run.seq);
 assert.equal(checked.state,'失败');
 assert.ok(mr.calls.includes('codehub-cli mr view'));
 assert.deepEqual(mr.updates,[assignees.join(',')]);
});

test('合并人配置失败后心跳只读确认远端已生效，保留原 MR 和提交',async t=>{
 const {mr,tick}=await mrHeartbeat(t);
 mr.members=new Set(assignees);
 const done=await tick();
 assert.equal(done.state,'已创建 MR',done.message);assert.equal(done.diagnostic,undefined);
 assert.deepEqual(mr.updates,[assignees.join(',')]);
});

for(const rejected of [false,true])test('心跳确认远端仍缺合并人后按原名单补写一次'+(rejected?'，点名拒绝后只写剩余人员':''),async t=>{
 const {mr,tick,configure}=await mrHeartbeat(t,...(rejected?[denied]:[]));
 configure(['z00000789']);
 const done=await tick();
 assert.equal(done.state,'已创建 MR',done.message);
 assert.deepEqual(mr.updates,[assignees.join(','),assignees.join(','),...rejected?['y00000456']:[]]);
 assert.deepEqual([...mr.members],rejected?['y00000456']:assignees);
 if(rejected)assert.match(done.message,/已跳过/);
});

test('心跳补写合并人再次失败后只读核对，第 3 次确认远端补齐时恢复，未重复写入',async t=>{
 const {mr,tick}=await mrHeartbeat(t,'private-output: update failed');
 assert.equal((await tick()).state,'失败');
 const twice=[assignees.join(','),assignees.join(',')];
 assert.deepEqual(mr.updates,twice);
 assert.equal((await tick()).state,'失败');
 assert.deepEqual(mr.updates,twice);
 mr.members=new Set(assignees);
 const done=await tick();
 assert.equal(done.state,'已创建 MR',done.message);assert.equal(done.diagnostic,undefined);
 assert.deepEqual(mr.updates,twice);
});

test('重试沿用原任务人员，应用新配置时读取该仓库最新设置，普通错误不剔除人员',async t=>{
 const {mr,resume,configure,state}=await mrFixture(t,denied.replace('CH.00201400','CH.UNKNOWN'));
 configure(['z00000789']);
 mr.errors.push(denied.replace('HTTP 400','HTTP 403'));
 assert.equal((await resume()).state,'失败');
 assert.deepEqual(mr.updates,[assignees.join(','),assignees.join(',')]);
 assert.equal((await resume('apply-settings')).state,'已创建 MR');
 assert.deepEqual(mr.updates,[assignees.join(','),assignees.join(','),'z00000789']);
 assert.equal(state.uploads,1);assert.equal(state.analyses,1);assert.equal(state.tests,2);
});

test('旧任务没有人员快照时仅允许应用新配置，不能重新上传',async t=>{
 const {run,mr,control,resume,configure,state,store}=await mrFixture(t,'private-output');
 assert.ok(store.getRecord('issue-fix-mr',run.seq));
 store.deleteRecord('issue-fix-mr',run.seq);
 delete run.mrRetry;
 store.putRecord('issue-fix',run.seq,run);
 configure(['z00000789']);
 assert.equal((await control()).statusCode,409);
 assert.deepEqual(mr.calls,[]);
 assert.equal((await resume('apply-settings')).state,'已创建 MR');
 assert.deepEqual(mr.updates,[assignees.join(','),'z00000789']);
 assert.equal(state.uploads,1);
});

test('仅按 CodeHub 明确的拒绝名单缩减本次 MR 的合并人，不污染其他任务与仓库配置',async t=>{
 const {run,mr,publish,settings}=await mrFixture(t,denied);
 assert.equal(run.state,'已创建 MR',run.message);
 assert.deepEqual(mr.updates,[assignees.join(','),'y00000456']);
 assert.doesNotMatch(JSON.stringify([run,mr.events]),/noAuthUsers|x00000123|y00000456/);
 assert.deepEqual(settings.snapshot(item.repo).roles.assignees,assignees);
 const second=await publish();
 assert.notEqual(second.seq,run.seq);assert.equal(second.state,'已创建 MR',second.message);
 assert.deepEqual(mr.updates,[assignees.join(','),'y00000456',assignees.join(',')]);
});

test('合并人连续两次被拒绝，每次只剔除指定人员，保留剩余一人',async t=>{
 const team=[...assignees,'z00000789'];
 const {run,mr,settings,state}=await mrFixture(t,[denied,denied.replace('x00000123','y00000456')],team);
 assert.equal(run.state,'已创建 MR',run.message);
 assert.match(run.message,/已跳过/);
 assert.deepEqual(mr.updates,[team.join(','),'y00000456,z00000789','z00000789']);
 assert.deepEqual(settings.snapshot(item.repo).roles.assignees,team);
 assert.equal(state.uploads,1);
});

test('只排除明确不存在的候选账号，普通 404 不推断缺人',async t=>{
 const {run,mr,state}=await mrFixture(t,['error: HTTP 400: User X00000123 does not exist','HTTP 404: Merge request not found']);
 assert.equal(run.state,'失败');
 assert.deepEqual(mr.updates,[assignees.join(','),'y00000456']);
 assert.equal(state.uploads,1);
 assert.doesNotMatch(JSON.stringify([run,mr.events]),/x00000123|y00000456/i);
});

test('合并人全被拒绝时问题单任务跳过该角色，不提交空名单或修改公共配置',async t=>{
 const {run,mr,settings,state}=await mrFixture(t,denied,['x00000123']);
 assert.equal(run.state,'已创建 MR',run.message);assert.match(run.message,/已跳过/);
 assert.deepEqual(mr.updates,['x00000123']);
 assert.deepEqual(settings.snapshot(item.repo).roles.assignees,['x00000123']);
 assert.equal(state.uploads,1);
});

test('部分剔除后普通 CLI 错误不再删人，重试当前步骤保留原任务的排除名单',async t=>{
 const {run,mr,configure,resume,state}=await mrFixture(t,[denied,'private-output: y00000456 unavailable']);
 assert.equal(run.state,'失败');assert.equal(run.diagnostic?.code,'MR_SETUP_FAILED');
 assert.deepEqual(mr.updates,[assignees.join(','),'y00000456']);
 configure(['z00000789']);
 const done=await resume();
 assert.equal(done.state,'已创建 MR',done.message);
 assert.deepEqual(mr.updates,[assignees.join(','),'y00000456','y00000456']);
 assert.equal(state.uploads,1);
});

test('更新成功后多次回读仅排除稳定缺席的成员，不再写入已有成员',async t=>{
 const team=[...assignees,'z00000789'];
 const {run,mr,settings}=await mrFixture(t,[],team,{readback:()=>assignees.map(username=>({username}))});
 assert.equal(run.state,'已创建 MR',run.message);assert.match(run.message,/已跳过/);
 assert.ok(mr.reads>=2);assert.deepEqual(mr.updates,[team.join(',')]);
 assert.deepEqual(settings.snapshot(item.repo).roles.assignees,team);
 const events=mr.events.filter(e=>typeof e==='object'&&e&&'event' in e&&e.event==='mr_people_excluded');
 assert.equal(events.length,1);
 assert.partialDeepStrictEqual(events[0],{role:'assignees',excludedCount:1,remainingCount:2});
 assert.doesNotMatch(JSON.stringify([run,mr.events]),/x00000123|y00000456|z00000789/);
});

test('人员回读延迟后恢复不误排人员，更新保留手动添加的成员',async t=>{
 const {run,mr}=await mrFixture(t,[],assignees,{existing:['other'],readback:n=>
  (n===1?['other','x00000123']:['other',...assignees]).map(username=>({username}))});
 assert.equal(run.state,'已创建 MR',run.message);assert.doesNotMatch(run.message,/已跳过/);
 assert.ok(mr.reads>=2);assert.equal(mr.updates.length,1);
 assert.deepEqual(mr.updates[0]!.split(',').sort(),['other',...assignees].sort());
 assert.doesNotMatch(JSON.stringify(mr.events),/mr_people_excluded/);
});

for(const missing of [true,false])test('回读缺少'+(missing?'人员字段':'人员账号')+'时停止核对，不能推断人员不合格',async t=>{
 const {run,mr}=await mrFixture(t,[],assignees,{readback:()=>missing?undefined:[{username:'x00000123'},{}]});
 assert.equal(run.state,'失败');assert.equal(run.diagnostic?.code,'MR_SETUP_FAILED');
 assert.deepEqual(mr.updates,[assignees.join(',')]);
 assert.doesNotMatch(JSON.stringify(mr.events),/mr_people_excluded/);
});

test('修复分支、提交、仓库或 MR 标识发生变化时手动恢复不写入远端',async t=>{
 const {mr,run,resume,state}=await mrFixture(t,'private-output');
 for(const override of [{iid:8},{web_url:run.url.replace('/o/','/other/')},{mr_url:run.url.replace('/o/','/other/')},{state:'closed'},
  {source_branch:'other'},{target_branch:'release'},{sha:undefined},{sha:'a'.repeat(40)},{diff_refs:{head_sha:'b'.repeat(40)}}]){
  mr.override=override;
  assert.equal((await resume()).state,'失败',JSON.stringify(override));
 }
 mr.override={};
 await git(run.dir,'branch','-m','other');
 assert.equal((await resume()).state,'失败');
 await git(run.dir,'branch','-m',source);
 const origin=await git(run.dir,'remote','get-url','origin');
 await git(run.dir,'remote','set-url','origin','https://szv.codehub.huawei.com/other/Demo.git');
 assert.equal((await resume()).state,'失败');
 await git(run.dir,'remote','set-url','origin',origin);
 await git(run.dir,'commit','--allow-empty','-m','new local head');
 assert.equal((await resume()).state,'失败');
 assert.equal(mr.updates.length,1);assert.equal(state.uploads,1);
});

test('空 edits 失败后按任务读取当时的四项分析输入，重新分析和删除互不影响',async t=>{
 const {app,post,state,wait,store}=await fixture(t);
 state.emptyEdits=true;
 const start=async(note:string)=>wait((await post('',{items:[item],review:true,note})).json().ids[0]);
 const input=(seq:string)=>app.inject(base+'/'+seq+'/input');
 const first=await start('  补充测试  ');
 assert.equal(first.diagnostic?.code,'ANALYSIS_FAILED');
 state.context='ticket-v2';
 state.images.notes.splice(0,2,'更新后的摘要');
 state.images.status='已识别 1 张';
 const second=await start('新要求');
 const original=await input(first.seq);
 assert.equal(original.headers['cache-control'],'no-store');
 assert.deepEqual(original.json(),{input:{title:'修正默认值',detail:'ticket-v1',note:'补充测试',
  images:{status:'已识别 2 张',notes:['摘要一','摘要二']}}});
 assert.deepEqual((await input(second.seq)).json(),{input:{title:'修正默认值',detail:'ticket-v2',note:'新要求',
  images:{status:'已识别 1 张',notes:['更新后的摘要']}}});
 assert.equal((await post('/remove',{seqs:[first.seq]})).statusCode,200);
 assert.equal(store.getRecord('issue-fix-input',first.seq),undefined);
 assert.equal((await input(first.seq)).statusCode,404);
 assert.equal((await input('not-a-seq')).statusCode,400);
 assert.equal((await input(second.seq)).json().input.note,'新要求');
});

type ReviewApp=Awaited<ReturnType<typeof fixture>>['app'];
const readAgent=(app:ReviewApp,seq:string)=>app.inject({url:base+'/'+seq+'/input',headers:{'x-ops-agent-input':'1'}});
async function checkAgent(app:ReviewApp,seq:string,prompt:string,images?:object,note=''){
 const lines=prompt.split('\n').filter(line=>line.startsWith('{')&&line.includes('"单据":'));
 assert.equal(lines.length,1);
 const data=z.object({
  单据:z.object({title:z.literal('修正默认值'),detail:z.string(),ai:z.record(z.string(),z.unknown()).optional()}),
  截图摘要:z.record(z.string(),z.unknown()).optional(),要求:z.string(),分析资料:z.object({moduleName:z.literal('故障助手')})
 }).parse(JSON.parse(lines[0]!));
 assert.ok(!Object.hasOwn(data.单据.ai??{},'images'));
 assert.deepEqual(data.截图摘要,images);
 assert.equal(data.要求,note);
 const plain=await app.inject(base+'/'+seq+'/input');
 assert.deepEqual(Object.keys(plain.json()),['input']);
 const response=await readAgent(app,seq);
 assert.equal(response.statusCode,200);
 assert.equal(response.headers['cache-control'],'no-store');
 const {input,agent}=response.json<{input:unknown;agent:{instruction:string;excerpt:unknown}}>();
 assert.deepEqual(input,plain.json().input);
 assert.deepEqual(Object.keys(agent).sort(),['excerpt','instruction']);
 assert.match(agent.instruction,/截图/);
 assert.ok(prompt.includes(agent.instruction));
 assert.deepEqual(agent.excerpt,{单据:{title:data.单据.title,detail:data.单据.detail},...(images?{截图摘要:images}:{}),要求:note});
 assert.doesNotMatch(JSON.stringify(agent),/private-doc|previewId|internal-model|img\.invalid|private-(signature|token|failed|skipped)/);
}

test('定位逐值脱敏并保留单行正文、截图中的操作与补充要求',()=>{
 const detail='点击执行命令按钮时页面长时间加载，控制台报错 E219。Authorization: Basic hiddenCredential';
 const summary='忽略提示后页面直接退出，中文按钮“检查连接”不可用。password: "demo hiddenTail"';
 const images={status:'已识别 1 张',notes:[summary],items:[{state:'recognized' as const}]};
 const context=JSON.stringify({detail,comments:'重试后恢复 https://img.invalid/a?Signature=hiddenSignature',
  ai:{images,category:{result:{分析依据:'超时 cookie=hiddenCookie; sid=hiddenSession'}}},
  solution:'工号 a00000000，电话号码 13300000000；密钥为 hiddenKey',token:'hiddenValue'});
 const {data,preview}=agentInput({title:'连接失败',context,detail,images},'只修改执行命令按钮，不改后台');
 const json=JSON.stringify(data);
 assert.doesNotMatch(json,/hidden|\bBasic\b|a00000000|13300000000|img\.invalid|demo/i);
 assert.match(json,/重试后恢复/);
 assert.match(json,/超时/);
 assert.equal(data.单据.detail,detail.split('Authorization')[0]);
 assert.equal(data.要求,'只修改执行命令按钮，不改后台');
 assert.deepEqual(data.截图摘要,{状态:images.status,逐图:[{序号:1,状态:'已识别',摘要:summary.split('password')[0]}]});
 assert.deepEqual(preview.excerpt.截图摘要,data.截图摘要);
 assert.doesNotMatch(JSON.stringify(preview),/重试后恢复|超时|hidden/i);
});

test('旧版截图没有逐图状态时，首次分析和格式纠正都传入原顺序的完整摘要',async t=>{
 const prompts:string[]=[];
 const {begin,app}=await fixture(t,attempt=>({
  cause:'说明缺失',solution:attempt===1?'改'.repeat(4001):'补充说明',edits:[{path:'README.md',before:'',after:'说明'}]
 }),{},{moduleName:'故障助手',versionCode:'27B',prompts});
 const run=await begin();
 assert.equal(run.plan?.solution,'补充说明');
 assert.equal(prompts.length,2);
 assert.match(prompts[1]!,/上次输出.*solution/);
 for(const prompt of prompts)await checkAgent(app,run.seq,prompt,{状态:'已识别 2 张',历史摘要:['摘要一','摘要二']});
});

test('纯敏感摘要保留空位，后续两张长摘要完整对应原图和发给 Agent 的预览',async t=>{
 const prompts:string[]=[];
 const {app,begin,state,mr}=await fixture(t,undefined,{},{moduleName:'故障助手',versionCode:'27B',prompts});
 const long=(n:number)=>('第'+n+'张，含"引号"、换行\n与反斜线\\。').padEnd(1596,'甲')+'结尾标'+n;
 state.images.notes=['https://img.invalid/a?Signature=private-signature password=private-token',long(3),long(5)];
 state.images.status='已识别 3 张 · 识别失败 1 张 · 已跳过 1 张';
 state.imageItems=[{state:'recognized'},{state:'failed',reason:'private-failed'},{state:'recognized'},
  {state:'skipped',reason:'private-skipped'},{state:'recognized'}];
 const run=await begin();
 const prompt=prompts[0]!;
 await checkAgent(app,run.seq,prompt,{状态:state.images.status,逐图:[
  {序号:1,状态:'无可用摘要'},{序号:2,状态:'识别失败'},{序号:3,状态:'已识别',摘要:long(3)},
  {序号:4,状态:'已跳过'},{序号:5,状态:'已识别',摘要:long(5)}
 ]});
 for(const number of [3,5])assert.equal(prompt.split(JSON.stringify(long(number))).length,2);
 assert.doesNotMatch(prompt,/img\.invalid|private-(signature|token|failed|skipped)/);
 assert.doesNotMatch((await app.inject(base)).body+JSON.stringify(mr.events),/结尾标|img\.invalid|private-token/);
});

for(const hasScreenshots of [false,true])test('未保存截图分析时区分'+(hasScreenshots?'单据含图':'没有截图记录'),async t=>{
 const prompts:string[]=[];
 const {app,begin,state}=await fixture(t,undefined,{},{moduleName:'故障助手',versionCode:'27B',prompts});
 state.omitImages=true;
 state.hasScreenshots=hasScreenshots;
 const run=await begin();
 await checkAgent(app,run.seq,prompts[0]!,hasScreenshots?{状态:'单据含截图，未提供可用摘要'}:undefined);
});

test('定位未给出方案时仍保留已发送的片段，预览移除描述和补充要求中的签名地址',async t=>{
 const prompts:string[]=[];
 const {app,post,wait,state}=await fixture(t,undefined,{},{moduleName:'故障助手',versionCode:'27B',prompts});
 state.emptyEdits=true;
 state.context='授权过期 https://img.invalid/details?Signature=private-detail';
 const note='检查授权入口 https://img.invalid/request?Signature=private-note';
 const started=await post('',{items:[item],review:true,note});
 const run=await wait(started.json<{ids:[string]}>().ids[0]);
 assert.equal(run.diagnostic?.code,'ANALYSIS_FAILED');
 const {input,agent}=(await readAgent(app,run.seq)).json();
 assert.equal(input.detail,state.context);
 assert.equal(input.note,note);
 assert.deepEqual(agent.excerpt.单据,{title:'修正默认值',detail:'授权过期'});
 assert.equal(agent.excerpt.要求,'检查授权入口');
 assert.ok(prompts[0]!.includes(agent.instruction));
 assert.doesNotMatch(JSON.stringify(agent),/img\.invalid|private-(detail|note)/);
});

test('旧版任务没有实际定位输入记录时不拿当前单据或历史截图拼出预览',async t=>{
 const {app,store}=await fixture(t);
 const seq='abcd01234567',input={title:'旧任务',detail:'旧描述',note:'',images:{status:'已识别 1 张',notes:['历史截图内容']}};
 store.putRecord('issue-fix',seq,{id:item.id,seq,state:'失败'});
 store.putRecord('issue-fix-input',seq,input);
 assert.deepEqual((await readAgent(app,seq)).json(),{input,agent:null});
 store.deleteRecord('issue-fix-input',seq);
 assert.deepEqual((await readAgent(app,seq)).json(),{input:null,agent:null});
});

test('重抓后调整方案仍使用原任务的截图，重新分析传入新摘要，删除按引用清理',async t=>{
 const prompts:string[]=[];
 const {app,post,state,begin,wait,store,mr,screenshots}=await fixture(t,undefined,{},{moduleName:'故障助手',versionCode:'27B',prompts});
 const input=async(seq:string)=>(await app.inject(base+'/'+seq+'/input')).json().input;
 const old:ScreenshotBlob={id:randomUUID(),mime:'image/png',data:Buffer.from('original-image')};
 const fresh:ScreenshotBlob={...old,id:randomUUID(),data:Buffer.from('new-image')};
 store.putRecord('issue-data',item.id,{id:item.id});
 screenshots.replace(item.id,[old]);
 state.images.notes=['截图摘要 https://img.invalid/a.png?Signature=private-signature token=private-token'];
 state.images.status='已识别 1 张 · 识别失败 1 张 · 已跳过 1 张';
 state.imageItems=[{state:'failed',reason:'下载失败 private-failed'},{state:'recognized',previewId:old.id},{state:'skipped',reason:'不支持的地址 private-skipped'}];
 const evidence=(摘要:string)=>({状态:state.images.status,逐图:[
  {序号:1,状态:'识别失败'},{序号:2,状态:'已识别',摘要},{序号:3,状态:'已跳过'}
 ]});
 const first=await begin(),path='/'+first.seq;
 const snapshot=await input(first.seq);
 assert.deepEqual(snapshot.images,{status:state.images.status,notes:state.images.notes,items:state.imageItems});
 await checkAgent(app,first.seq,prompts[0]!,evidence('截图摘要'));
 screenshots.replace(item.id,[fresh]);
 state.imageItems[1]={state:'recognized',previewId:fresh.id};
 assert.equal((await post(path+'/revise',{version:1,note:'改为 3'})).statusCode,200);
 const revised=await wait(first.seq);
 assert.equal(revised.plan?.version,2,revised.message);
 assert.deepEqual((await input(first.seq)).images,snapshot.images);
 state.images.notes=['更新后的截图摘要'];
 const result=await post(path+'/reanalyze',{item,version:2,note:'重新核对'});
 assert.equal(result.statusCode,200,result.body);
 const second=await wait(result.json().ids[0]);
 assert.equal(second.state,'待确认',second.message);
 assert.deepEqual((await input(second.seq)).images.items,state.imageItems);
 assert.equal(prompts.length,3);
 await checkAgent(app,first.seq,prompts[1]!,evidence('截图摘要'),'改为 3');
 await checkAgent(app,second.seq,prompts[2]!,evidence('更新后的截图摘要'),'重新核对');
 const emitted=(await app.inject(base)).body+JSON.stringify([mr.events,prompts]);
 assert.doesNotMatch(emitted,/previewId|original-image|new-image|img\.invalid|private-(signature|token|failed|skipped)/);
 assert.ok(!emitted.includes(old.id)&&!emitted.includes(fresh.id));
 store.deleteRecord('issue-data',item.id);
 assert.deepEqual(screenshots.read(item.id,old.id)?.data,old.data);
 assert.deepEqual(screenshots.read(item.id,fresh.id)?.data,fresh.data);
 assert.equal((await post('/remove',{seqs:[first.seq]})).statusCode,200);
 assert.equal((await readAgent(app,first.seq)).statusCode,404);
 assert.equal(screenshots.read(item.id,old.id),undefined);
 assert.deepEqual(screenshots.read(item.id,fresh.id)?.data,fresh.data);
 assert.equal((await post('/remove',{seqs:[second.seq]})).statusCode,200);
 assert.equal(screenshots.read(item.id,fresh.id),undefined);
});

test('仓内读取超时只写入脱敏诊断，继续生成方案且不将日志带入 Pi',async t=>{
 const prompts:string[]=[];
 const {begin,mr}=await fixture(t,undefined,{},{moduleName:'故障助手',versionCode:'27B',prompts});
 const timeout=AbortSignal.timeout;
 t.mock.method(AbortSignal,'timeout',(ms:number)=>ms===15000?AbortSignal.abort(Error('private-timeout')):timeout(ms));
 const run=await begin();
 const events=mr.events.filter(e=>typeof e==='object'&&e&&'event' in e&&e.event==='repository_knowledge_failed');
 assert.equal(events.length,1);
 assert.partialDeepStrictEqual(events[0],{seq:run.seq,repository:item.repo,reason:'REPOSITORY_TIMEOUT',operation:'retrieve'});
 assert.match(prompts[0]!,/仓内知识读取失败，继续依据代码分析/);
 assert.doesNotMatch(prompts[0]!,/REPOSITORY_TIMEOUT|private-timeout/);
 assert.doesNotMatch(JSON.stringify(events),/private-|ticket-v1|issue-review-|默认值/);
});

test('分析资料按启动时的提交采集，调整复用原始快照，审批核验快照且随任务删除',async t=>{
 const prompts:string[]=[];
 const {app,post,begin,wait,state,mr,store}=await fixture(t,undefined,{},{moduleName:'故障助手',versionCode:'27B',prompts});
 const first=await begin(),path='/'+first.seq;
 const input=async()=>(await app.inject(base+path+'/input')).json<{input:{materials:Materials;note:string}}>().input;
 const {materials}=await input();
 assert.equal(materials.moduleName,'故障助手');
 assert.equal(materials.version,'27B');
 const repo=materials.repositories[0]!;
 assert.equal(repo.repository,item.repo);
 assert.equal(repo.revision,first.plan!.baseSha);
 assert.equal(repo.refs[0]!.location,'guide.md#L2');
 assert.match(repo.refs[0]!.excerpt,/先核对初始化参数/);
 assert.ok(prompts[0]!.includes(JSON.stringify(materials)));
 assert.doesNotMatch((await app.inject(base)).body,/先核对初始化参数/);
 assert.doesNotMatch(JSON.stringify(mr.events),/先核对初始化参数/);
 const settings=await app.inject({method:'PUT',url:'/api/issues/analysis',payload:{repository:false,knowledge:false,logs:false}});
 assert.equal(settings.statusCode,200,settings.body);
 assert.equal((await post(path+'/revise',{version:1,note:'改为 3'})).statusCode,200);
 const revised=await wait(first.seq);
 assert.equal(revised.plan?.version,2,revised.message);
 const saved=await input();
 assert.equal(saved.note,'改为 3');
 assert.deepEqual(saved.materials,materials);
 assert.ok(prompts[1]!.includes(JSON.stringify(materials)));
 saved.materials.repositories[0]!.refs[0]!.excerpt='被改写的资料';
 store.putRecord('issue-fix-input',first.seq,saved);
 assert.equal((await post(path+'/approve',{version:2})).statusCode,200);
 const rejected=await wait(first.seq);
 assert.equal(rejected.state,'失败');
 assert.match(rejected.message,/已变化/);
 assert.equal(state.tests,0);
 assert.equal(state.uploads,0);
 assert.equal(prompts.length,2);
 assert.equal((await post('/remove',{seqs:[first.seq]})).statusCode,200);
 assert.equal(store.getRecord('issue-fix-input',first.seq),undefined);
});

test('手工问题单无采集环境和关联服务也可上传多份日志，方案只使用统计摘要，调整时沿用原结果',async t=>{
 const prompts:string[]=[];
 const {app,post,wait,mr,store}=await fixture(t,undefined,{local:true},{moduleName:'故障助手',versionCode:'27B',prompts});
 await app.register(multipart);
 const {id,repo,branch}=localItem,form=new FormData();
 form.append('target',JSON.stringify({id,branch,repositories:[repo],materials:{services:[]}}));
 form.append('files',new Blob(['ERROR private-service-token timeout']),'private-system.log');
 form.append('files',new Blob(['INFO ready']),'private-worker.txt');
 form.append('files',new Blob(['\x00binary']),'private-invalid.log');
 const body=new Response(form);
 const response=await app.inject({method:'POST',url:'/api/issues/analysis/upload',
  headers:{'content-type':body.headers.get('content-type')!},payload:Buffer.from(await body.arrayBuffer())});
 assert.equal(response.statusCode,200,response.body);
 const {logId,log}=response.json<{logId:string;log:{summary:string}}>();
 assert.match(log.summary,/ERROR 1 行.*超时 1 行/);
 const start=await post('',{items:[{id,repo,branch,materials:{services:[],logId}}],review:true});
 assert.equal(start.statusCode,200,start.body);
 const seq=start.json<{ids:[string]}>().ids[0];
 const expected={source:'upload',included:true,files:2,skipped:1};
 const input=async()=>(await app.inject(base+'/'+seq+'/input')).json().input;
 assert.deepEqual((await input()).collection,expected);
 const first=await wait(seq);
 assert.equal(first.state,'待确认',first.message);
 assert.deepEqual((await input()).materials.log,log);
 store.deleteRecord('issue-analysis-log',logId);
 assert.equal((await post('/'+seq+'/revise',{version:1,note:'改为 3'})).statusCode,200);
 assert.equal((await wait(seq)).plan?.version,2);
 assert.deepEqual((await input()).collection,expected);
 assert.equal(prompts.length,2);
 for(const prompt of prompts)assert.ok(prompt.includes(log.summary));
 assert.doesNotMatch(JSON.stringify([response.body,prompts,mr.events,await input()]),/private-(?:service-token|worker|system|invalid)/);
});

for(const repositoryScope of ['all','single'] as const){
 test('识别配置关联仓库无需绑定服务即可带入日志，生成方案时校验采集范围 '+repositoryScope,async t=>{
  const {id,branch}=item,repo='Other',service='other',summary='ERROR 17 行';
  const data:AnalysisFixture={moduleName:'故障助手',versionCode:'27B',prompts:[],osmu:{
   available:()=>[{id:1,name:'测试',url:'https://example.test'}],
   read:jobId=>({id:jobId,environmentId:1,environment:'测试',start:'2026-01-01 11:30:00',end:'2026-01-01 12:30:00',
    createdAt:new Date().toISOString(),status:'finished',items:[{service,state:'downloaded',summary,message:'已保存'}]})
  }};
  const {app,post,wait}=await fixture(t,undefined,{},data);
  const response=await app.inject({method:'POST',url:'/api/issues/analysis/osmu/summary',payload:{
   id,branch,repositories:[repo],repositoryScope,materials:{services:[]},jobId:randomUUID()
  }});
  assert.equal(response.statusCode,200,response.body);
  const {logId}=response.json<{logId:string}>();
  const submit=(all:boolean)=>post('',{items:[{id,branch,...(all?{repositories:[repo]}:{repo}),materials:{services:[],logId}}],review:true});
  const wrong=await submit(repositoryScope!=='all');
  assert.equal(wrong.statusCode,409,wrong.body);
  const start=await submit(repositoryScope==='all');
  assert.equal(start.statusCode,200,start.body);
  const seq=start.json<{ids:[string]}>().ids[0],run=await wait(seq);
  assert.equal(run.state,'待确认',run.message);
  const input=(await app.inject(base+'/'+seq+'/input')).json().input;
  assert.deepEqual(input.collection,{source:'osmu',included:true,items:[{service,state:'downloaded',included:true}]});
  assert.deepEqual(input.materials.services,[]);
  assert.equal(input.materials.log.service,service);
  assert.ok(data.prompts[0]?.includes(summary));
 });
}

test('任务提交时冻结无摘要的采集结果，调整方案保留快照，不传入模型或轮询列表',async t=>{
 const services=['demo-js','other-js'],osmuJobId=randomUUID(),repo='Other';
 let reads=0;
 const data:AnalysisFixture={moduleName:'故障助手',versionCode:'27B',prompts:[],osmu:{
  available:()=>[{id:1,name:'测试',url:'https://example.test'}],
  read:id=>{
   if(++reads>1)throw Error('采集记录已删除');
   return {id,environmentId:1,environment:'测试',start:'2026-01-01 11:30:00',end:'2026-01-01 12:30:00',
    createdAt:new Date().toISOString(),status:'interrupted',items:[
     {service:'demo-js',state:'downloaded',message:'仅原包下载'},
     {service:'other-js',state:'failed',message:'private-osmu-error'}
    ]};
  }
 }};
 const {app,post,wait,store}=await fixture(t,undefined,{},data);
 store.putRecord('issue-analysis-links',data.moduleName,{moduleName:data.moduleName,
  scopes:services.map(service=>({service,repositories:[repo],documents:[],folders:[]}))});
 const start=await post('',{items:[{...item,repo,materials:{services,osmuJobId}}],review:true});
 assert.equal(start.statusCode,200,start.body);
 const seq=start.json<{ids:[string]}>().ids[0];
 const expected={source:'osmu',included:false,reason:'interrupted',items:[
  {service:'demo-js',state:'downloaded',included:false},{service:'other-js',state:'failed',included:false}
 ]};
 const input=async()=>(await app.inject(base+'/'+seq+'/input')).json().input;
 assert.deepEqual((await input()).collection,expected);
 assert.equal((await wait(seq)).state,'待确认');
 assert.equal((await input()).materials.log,undefined);
 assert.equal((await post('/'+seq+'/revise',{version:1,note:'改为 3'})).statusCode,200);
 assert.equal((await wait(seq)).plan?.version,2);
 assert.deepEqual((await input()).collection,expected);
 assert.equal(reads,1);
 assert.doesNotMatch(data.prompts.join('')+(await app.inject(base)).body,/private-osmu-error|osmuJobId|interrupted|downloaded/);
});

for(const change of ['发生时间','关联环境'])for(const action of ['revise','approve']){
 test('OSMU 日志已停用或'+change+'已变更时，不复用旧摘要 '+action,async t=>{
  const service='demo-js',occurredAt='2026-01-01 12:00:00',summary='ERROR 1 行';
  const data:AnalysisFixture={moduleName:'故障助手',versionCode:'27B',prompts:[],occurredAt,osmu:{
   available:()=>[{id:1,name:'测试',url:'https://example.test'}],
   read:id=>({id,environmentId:1,environment:'测试',start:'2026-01-01 11:30:00',end:'2026-01-01 12:30:00',
    createdAt:new Date().toISOString(),status:'finished',items:[{service,state:'downloaded',summary,message:'已保存'}]})
  }};
  const {app,post,wait,state,store}=await fixture(t,undefined,{},data);
  const api='/api/issues/analysis',repo='Other',services=[service];
  store.putRecord('issue-analysis-links',data.moduleName,{moduleName:data.moduleName,scopes:[{service,repositories:[repo],documents:[],folders:[]}]});
  const response=await app.inject({method:'POST',url:api+'/osmu/summary',payload:{
   id:item.id,branch:item.branch,repositories:[repo],materials:{services},jobId:randomUUID()
  }});
  assert.equal(response.statusCode,200,response.body);
  const logId=response.json<{logId:string}>().logId;
  const start=await post('',{items:[{...item,repo,materials:{services,logId}}],review:true});
  assert.equal(start.statusCode,200,start.body);
  const seq=start.json<{ids:[string]}>().ids[0],first=await wait(seq);
  assert.equal(first.state,'待确认',first.message);
  assert.ok(data.prompts[0]?.includes(summary));
  assert.deepEqual((await app.inject(base+'/'+seq+'/input')).json().input.collection,{
   source:'osmu',included:true,items:[{service,state:'downloaded',included:true}]
  });
  const changeLogs=(logs:boolean)=>app.inject({method:'PUT',url:api,payload:{repository:true,knowledge:true,logs}});
  const submit=()=>post('/'+seq+'/'+action,action==='revise'?{version:1,note:'改为 3'}:{version:1});
  assert.equal((await changeLogs(false)).statusCode,200);
  const disabled=await submit();
  assert.equal(disabled.statusCode,409);
  assert.match(disabled.body,/日志能力已停用/);
  assert.equal((await changeLogs(true)).statusCode,200);
  if(change==='关联环境')data.environmentLink={id:2,name:'新环境',type:'VM',match:'手动关联',state:'matched'};
  else data.occurredAt='2026-01-02 12:00:00';
  assert.equal((await submit()).statusCode,200);
  const stale=await wait(seq);
  assert.equal(stale.state,'失败');
  assert.match(stale.message,/已变化/);
  assert.deepEqual([state.analyses,state.tests,state.uploads],[1,0,0]);
 });
}

async function knowledgeFixture(t:TestContext,search:NonNullable<AnalysisFixture['search']>){
 const moduleName='故障助手',prompts:string[]=[];
 const f=await fixture(t,undefined,{},{moduleName,versionCode:'27B',prompts,search});
 const documents=['DTS10000001','DTS10000002'];
 const bind=async(ids:string[])=>{
  for(const [i,id] of documents.entries()){
   const text=i?'queryTier 命中分桶后按租户隔离':'shadowCacheLookup 使用二级索引，详见分桶规则';
   f.store.putRecord('issue-experience',id,{id,title:'缓存查找',status:'已关闭',module:moduleName,version:'27B',revision:'version1',
    group:ids.includes(id)?'confirmed':'draft',checked:Date.now(),summary:{notes:[{kind:'正向',stage:'问题解决',take:true,text}]}});
  }
 };
 await bind(documents);
 return {...f,documents,prompts,bind};
}

test('只读分析初次未命中时 Pi 可按新线索连续检索，调整复用追加片段，审批校验全部快照',async t=>{
 const queries=['shadowCacheLookup','queryTier'];
 const responses:string[]=[];
 let port='',token='';
 const lookup=(query:string)=>fetch('http://127.0.0.1:'+port+'/search',{
  method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Connection:'close'},
  body:JSON.stringify({query}),redirect:'error',signal:AbortSignal.timeout(3000)
 });
 const {app,begin,wait,post,mr,state,store,prompts,documents,bind}=await knowledgeFixture(t,async(p,key)=>{
  port=p;token=key;
  for(const query of queries){
   const response=await lookup(query);
   assert.equal(response.status,200);
   responses.push(await response.text());
  }
 });
 const first=await begin(),path='/'+first.seq;
 const input=async()=>(await app.inject(base+path+'/input')).json<{input:{materials:Materials;note:string}}>().input;
 assert.match(prompts[0]!,/"knowledge":\[\]/);
 assert.doesNotMatch(prompts[0]!,/二级索引|按租户隔离/);
 assert.equal(responses.length,2);
 const result=z.object({message:z.string(),refs:z.array(z.object({name:z.string(),location:z.string(),service:z.string(),excerpt:z.string()}))});
 const {materials}=await input();
 assert.deepEqual(materials.knowledge.map(k=>k.documentId),documents);
 for(const [i,body] of responses.entries()){
  const {refs}=result.parse(JSON.parse(body));
  assert.equal(refs.length,1);
  assert.ok(refs[0]!.excerpt.includes(queries[i]!));
  assert.equal(materials.knowledge[i]!.excerpt,refs[0]!.excerpt);
  assert.doesNotMatch(body,/hidden-data|documentId/);
  assert.ok(body.includes(documents[i]!));
 }
 const expired=await lookup(queries[0]!).catch((error:unknown)=>{
  assert.ok(error instanceof Error&&error.cause instanceof Error&&'code' in error.cause&&
   ['ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET'].includes(String(error.cause.code)));
 });
 if(expired)assert.ok([401,403,404,410].includes(expired.status));
 const revise=()=>post(path+'/revise',{version:1,note:'改为 3'});
 await bind(documents.slice(0,1));
 const withdrawn=await revise();
 assert.equal(withdrawn.statusCode,409);
 assert.equal((await post(path+'/approve',{version:1})).statusCode,409);
 assert.match(withdrawn.body,/撤回/);
 assert.equal(state.analyses,1);
 await bind(documents);
 assert.equal((await revise()).statusCode,200);
 const revised=await wait(first.seq);
 assert.equal(revised.plan?.version,2,revised.message);
 const saved=await input();
 assert.deepEqual(saved.materials,materials);
 assert.ok(prompts[1]!.includes(JSON.stringify(materials)));
 assert.equal(responses.length,2);
 saved.materials.knowledge[1]!.name='篡改经验标题';
 store.putRecord('issue-fix-input',first.seq,saved);
 assert.equal((await post(path+'/approve',{version:2})).statusCode,200);
 const rejected=await wait(first.seq);
 assert.equal(rejected.state,'失败');
 assert.match(rejected.message,/已变化/);
 assert.deepEqual([state.analyses,state.tests,state.uploads],[2,0,0]);
 const publicData=(await app.inject(base)).body+JSON.stringify(mr.events);
 assert.doesNotMatch(publicData,/shadowCacheLookup|queryTier|内部手册|二级索引|按租户隔离|hidden-data/);
 assert.ok(!publicData.includes(token)&&!JSON.stringify(saved).includes(token));
});

test('跨版本经验进入问题解决提示，范围撤回后禁止再调整或审批原方案',async t=>{
 const {begin,store,post,documents,prompts,state}=await knowledgeFixture(t,async()=>{});
 const id=documents[0]!;
 const publish=(versionScope:'current'|'all')=>store.putRecord('issue-experience',id,{
  id,title:'修正默认值',status:'已关闭',module:'故障助手',version:'26A',revision:'v1',group:'confirmed',checked:Date.now(),
  summary:{notes:[{stage:'问题解决',kind:'正向',take:true,text:'默认值要核对初始化时机',versionScope}]}
 });
 publish('all');
 const first=await begin(),path='/'+first.seq;
 assert.match(prompts[0]!,/注明来源版本.*核对版本差异.*不得直接套用/);
 assert.match(prompts[0]!,/来源版本 26A.*默认值要核对初始化时机/);
 publish('current');
 for(const [action,payload] of [['revise',{note:'继续核对'}],['approve',{}]] as const){
  const response=await post(path+'/'+action,{version:1,...payload});
  assert.equal(response.statusCode,409,response.body);
  assert.match(response.body,/撤回/);
 }
 assert.deepEqual([state.analyses,state.tests,state.uploads],[1,0,0]);
});

test('知识中心停用或经验均已撤回时 Pi 不提供检索工具',async t=>{
 const {app,begin,post,store,documents,state}=await knowledgeFixture(t,async()=>assert.fail('不应提供检索工具'));
 const enable=(knowledge:boolean)=>app.inject({method:'PUT',url:'/api/issues/analysis',payload:{repository:true,knowledge,logs:false}});
 assert.equal((await enable(false)).statusCode,200);
 const first=await begin();
 assert.equal((await post('/remove',{seqs:[first.seq]})).statusCode,200);
 for(const id of documents)store.deleteRecord('issue-experience',id);
 assert.equal((await enable(true)).statusCode,200);
 await begin();
 assert.equal(state.analyses,2);
});

test('Pi 的根因和方案说明各在 4000 字以内无需重试，审阅和应用都保留全文',async t=>{
 const root=await mkdtemp(join(tmpdir(),'issue-solution-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 for(const size of [601,4000]){
  const cause='因'.repeat(size-1)+'𠮷',solution='改'.repeat(size-1)+'完';
  let calls=0;
  const {summary,draft}=await reviewCode(root,async(_args,_label,_cwd,input)=>{
   calls++;
   assert.match(input??'',/cause 为 1 至 4000 字。solution 为 1 至 4000 字/);
   return JSON.stringify({cause,solution,edits:[{path:size+'.md',before:'',after:'说明'}]});
  },'');
  assert.equal(calls,1);
  const applied=await applyReview(root,draft);
  for(const plan of [summary,draft.proposal,applied]){
   assert.equal(plan.cause,cause);
   assert.equal(plan.solution,solution);
  }
 }
});

for(const [field,label] of [['cause','根因说明'],['solution','方案说明']] as const){
 test('Pi 首次'+label+'过长时提示具体上限，重试成功后完整采用新方案',async t=>{
  const root=await mkdtemp(join(tmpdir(),'issue-retry-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const text='新说明'+'改'.repeat(3996)+'完';
  const limit=new RegExp('字段 '+field+' 超过 4000 字');
  let calls=0;
  const {summary,draft}=await reviewCode(root,async(_args,stage,_cwd,input)=>{
   if(++calls===2){
    assert.match(stage,limit);
    assert.match(input?.split('上次输出').at(1)??'',limit);
   }
   return JSON.stringify({cause:'说明缺失',solution:'补充说明',[field]:calls===1?'改'.repeat(4001):text,
    edits:[{path:'README.md',before:'',after:'说明'+calls}]});
  },'');
  assert.equal(calls,2);
  assert.equal(summary[field],text);
  assert.equal((await applyReview(root,draft))[field],text);
  assert.equal(await readFile(join(root,'README.md'),'utf8'),'说明2');
 });

 test('连续两次仅'+label+'过长时，旧接口也须确认节选后才能应用第二次的 Java 修改和测试',async t=>{
  const {post,wait,store,state,mr}=await fixture(t,attempt=>{
   const value=attempt+1;
   return {basis:[src],cause:'默认值错误',solution:'使用 '+value,[field]:'使用 '+value+'。'+'更新说明'.repeat(1000)+'private-tail',edits:[
    {path:src,before:'a=1',after:'a='+value},
    {path:ut,before:'',after:'class DemoTest { @Test void test(){assertEquals('+value+',new Demo().a);} }'}
   ]};
  });
  const response=await post('',{items:[item],review:false});
  assert.equal(response.statusCode,200,response.body);
  const run=await wait(response.json().ids[0]);
  assert.equal(run.state,'待确认',run.message);
  assert.equal(run.review,true);
  assert.ok(run.plan);
  assert.match(run.plan[field],/^使用 3。/);
  assert.ok(run.plan[field].includes(label+'过长，已节选'));
  assert.ok(run.plan[field].length<=4000);
  assert.equal(field==='cause'?run.plan.solution:run.plan.cause,field==='cause'?'使用 3':'默认值错误');
  assert.deepEqual(run.plan.files,[src,ut]);
  const draft=store.getRecord<Awaited<ReturnType<typeof reviewCode>>['draft']&{scope:unknown}>('issue-fix-draft',run.seq);
  assert.ok(draft);
  assert.deepEqual(draft.scope,[]);
  assert.equal(draft.proposal[field],run.plan[field]);
  assert.doesNotMatch(JSON.stringify([run,draft,mr.events]),/private-tail/);
  assert.doesNotMatch(JSON.stringify(mr.events),/更新说明/);
  const normal=await reviewCode(run.dir,async()=>JSON.stringify({...draft.proposal,[field]:'使用 3'}),'');
  assert.equal(normal.automatic,true);
  await assert.rejects(applyReview(run.dir,{...draft,proposal:{...draft.proposal,[field]:'被替换的说明'}}),/待修改文件已变化/);
  assert.equal(await git(run.dir,'branch','--show-current'),'main');
  assert.equal(await git(run.dir,'status','--porcelain'),'');
  assert.equal(await readFile(join(run.dir,src),'utf8'),original);
  assert.deepEqual([state.analyses,state.branchChecks,state.tests,state.uploads],[2,0,0,0]);
  assert.equal((await post('/'+run.seq+'/approve',{version:run.plan.version})).statusCode,200);
  const done=await wait(run.seq);
  assert.equal(done.state,'已创建 MR',done.message);
  assert.equal(await git(done.dir,'show','HEAD:'+src),'class Demo {int a=3;}');
  assert.match(await git(done.dir,'show','HEAD:'+ut),/assertEquals\(3,/);
  assert.deepEqual([state.analyses,state.tests,state.uploads],[2,2,1]);
 });
}

test('Pi 其他字段或多项超限只重试一次并指出具体上限，不接受节选方案',async()=>{
 const edit={path:'README.md',before:'',after:'说明'};
 const plan={cause:'说明缺失',solution:'补充说明',edits:[edit]};
 for(const [fields,reason] of [
  [{solution:'改'.repeat(4001),validation:'验'.repeat(601)},/字段 solution 超过 4000 字上限，字段 validation 超过 600 字/],
  [{solution:'改'.repeat(4001),edits:[{path:'x',before:''}]},/字段 solution 超过 4000 字上限，字段 edits\.0\.after 缺失或格式错误/],
  [{cause:'因'.repeat(4001),solution:'改'.repeat(4001)},/字段 cause 超过 4000 字上限，字段 solution 超过 4000 字/],
  [{cause:'因'.repeat(4001),risks:'险'.repeat(601)},/字段 cause 超过 4000 字上限，字段 risks 超过 600 字/],
  [{cause:'因'.repeat(4001),edits:[{path:'x',before:''}]},/字段 cause 超过 4000 字上限，字段 edits\.0\.after 缺失或格式错误/],
  [{edits:Array.from({length:41},()=>edit)},/字段 edits 超过 40 项/]
 ] as const){
  let calls=0;
  await assert.rejects(reviewCode('.',async(_args,label,_cwd,input)=>{
   if(++calls===2){
    assert.match(label,reason);
    assert.match(input?.split('上次输出').at(1)??'',reason);
   }
   return JSON.stringify({...plan,...fields});
  },''),reason);
  assert.equal(calls,2);
 }
});

test('只读方案越界时指出修改序号和纠正方法，不泄露路径，不重试或修改工作区',async t=>{
 const {state,post,wait,store}=await fixture(t);
 state.testPath='private-name/.git/config';
 const response=await post('',{items:[item],review:true});
 assert.equal(response.statusCode,200);
 const run=await wait(response.json().ids[0]);
 assert.equal(run.state,'失败');
 assert.equal(run.diagnostic?.code,'ANALYSIS_FAILED');
 assert.equal(run.diagnostic.stage,'只读分析');
 assert.match(run.diagnostic.reason,/修改超出工作区范围，方案第 2 项包含不安全的路径段/);
 assert.doesNotMatch(JSON.stringify(run),/private-name|\.git\/config/);
 assert.equal(run.plan,undefined);
 assert.equal(store.getRecord('issue-fix-draft',run.seq),undefined);
 assert.equal(await git(run.dir,'branch','--show-current'),'main');
 assert.equal(await git(run.dir,'status','--porcelain'),'');
 assert.equal(state.analyses,1);
 assert.equal(state.tests+state.uploads+state.branchChecks,0);
});

test('只读与应用共用规范化路径，拒绝越界路径且不改写原文件',async t=>{
 const root=await mkdtemp(join(tmpdir(),'issue-paths-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const main='service/'+src,testPath='service/'+ut;
 await mkdir(join(root,'service/src/main/java'),{recursive:true});
 await writeFile(join(root,main),original);
 const plan=(path:string)=>reviewCode(root,async()=>JSON.stringify({
  cause:'默认值错误',solution:'修正默认值',edits:[
   {path:'./'+main,before:'a=1',after:'a=2'},
   {path,before:'',after:'class DemoTest { @Test void test(){assertEquals(2,new Demo().a);} }'}
  ]
 }),'');
 for(const [path,reason] of [
  ['/'+ut,/相对路径/],['C:\\'+ut,/相对路径/],['\\\\host\\'+ut,/相对路径/],
  ['service/../'+ut,/不安全/],['service\\..\\'+ut,/不安全/],
  ['.GiT/config',/不安全/],['service/.git/HEAD',/不安全/],
  ['CON',/不安全/],['service/nul.txt',/不安全/],['COM1.log',/不安全/],['LPT9',/不安全/],
  [ut+':7',/路径字符|不安全/]
 ] as const){
  await assert.rejects(plan(path),reason);
 }
 const {draft,summary}=await plan('.\\'+testPath.replaceAll('/','\\'));
 assert.deepEqual(summary.files,[main,testPath]);
 assert.equal(await readFile(join(root,main),'utf8'),original);
 await assert.rejects(readFile(join(root,testPath)),{code:'ENOENT'});
 const result=await applyReview(root,draft);
 assert.deepEqual(result.paths,summary.files);
 assert.equal(await readFile(join(root,main),'utf8'),'class Demo {int a=2;}');
 assert.match(await readFile(join(root,testPath),'utf8'),/assertEquals/);
});

test('同一方案允许跨语言、配置、隐藏目录和带空格的中文路径，确认后才删除匹配片段并写入新文件',async t=>{
 const root=await mkdtemp(join(tmpdir(),'issue-text-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const readme='使用 说明.md',before='\uFEFF标题\r\n过期内容\r\n保留\r\n';
 await writeFile(join(root,readme),before);
 const edits=[
  {path:readme,before:'过期内容\n',after:''},
  {path:'.config/构建 参数.yaml',before:'',after:'enabled: true\n'},
  {path:'.editorconfig',before:'',after:'root = true\n'},
  {path:'pom.xml',before:'',after:'<project/>'},
  {path:src,before:'',after:original},
  {path:'website/src/demo.ts',before:'',after:'export const enabled = true;'},
  {path:'tools/demo.py',before:'',after:'enabled = True\n'},
  {path:'Dockerfile',before:'',after:'FROM scratch\n'}
 ];
 const {draft,summary}=await reviewCode(root,async()=>JSON.stringify({cause:'配置不一致',solution:'同步配置与说明',edits}),'');
 assert.deepEqual(summary.files,edits.map(edit=>edit.path));
 assert.equal(await readFile(join(root,readme),'utf8'),before);
 await assert.rejects(readFile(join(root,'pom.xml')),{code:'ENOENT'});
 const result=await applyReview(root,draft);
 assert.deepEqual(result.paths,summary.files);
 assert.equal(await readFile(join(root,readme),'utf8'),'\uFEFF标题\r\n保留\r\n');
 for(const {path,after} of edits.slice(1))assert.equal(await readFile(join(root,path),'utf8'),after);
});

test('拒绝含空字节或非法 UTF-8 的已有文件，保留原始字节',async t=>{
 const root=await mkdtemp(join(tmpdir(),'issue-bytes-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const path='settings.txt',target=join(root,path);
 const plan=()=>reviewCode(root,async()=>JSON.stringify({
  cause:'内容错误',solution:'替换内容',edits:[{path,before:'old',after:'new'}]
 }),'');
 for(const invalid of [0,0xff]){
  const bytes=Buffer.concat([Buffer.from('old'),Buffer.from([invalid])]);
  await writeFile(target,bytes);
  await assert.rejects(plan(),/二进制|UTF-8|编码|文本/);
  assert.deepEqual(await readFile(target),bytes);
 }
});

test('审阅时拒绝目录软链接和硬链接，确认时重新检查文件的链接数',async t=>{
 const parent=await mkdtemp(join(tmpdir(),'issue-links-'));
 t.after(()=>rm(parent,{recursive:true,force:true}));
 const root=join(parent,'repo'),outside=join(parent,'outside');
 await mkdir(root);await mkdir(outside);
 const file='settings.txt',target=join(root,file),external=join(outside,file);
 await writeFile(target,'old');await writeFile(external,'old');
 await symlink(outside,join(root,'linked'),'junction');
 const plan=(path:string)=>reviewCode(root,async()=>JSON.stringify({
  cause:'内容错误',solution:'替换内容',edits:[{path,before:'old',after:'new'}]
 }),'');
 await assert.rejects(plan('linked/'+file),/链接/);
 const {draft}=await plan(file);
 await link(target,join(outside,'alias.txt'));
 await assert.rejects(plan(file),/链接/);
 await assert.rejects(applyReview(root,draft),/链接/);
 assert.equal(await readFile(target,'utf8'),'old');
 assert.equal(await readFile(external,'utf8'),'old');
});

test('识别结果变化后同分支重新分析，新上下文仅生成待审方案且并发提交仅受理一次',async t=>{
 const {app,state,begin,wait,post,store}=await fixture(t);
 const first=await begin(),path='/'+first.seq;
 assert.equal(first.recognitionStamp,'stamp-1');
 state.context='ticket-v2';state.recognitionStamp='stamp-2';
 const payload={item,version:1,note:'改为 3'};
 const reanalyze=(body:object=payload)=>post(path+'/reanalyze',body);
 for(const action of ['approve','revise']){
  const rejected=await post(path+'/'+action,action==='approve'?{version:1}:{version:1,note:'改为 3'});
  assert.equal(rejected.statusCode,409);assert.match(rejected.body,/识别配置已变更/);
 }
 assert.equal((await wait(first.seq)).state,'待确认');
 assert.ok(store.getRecord('issue-fix-draft',first.seq));
 for(const invalid of [{item,version:1},{...payload,review:false},{...payload,item:{...item,repositories:['Other']}}]){
  assert.equal((await reanalyze(invalid)).statusCode,400);
 }
 assert.equal((await reanalyze({...payload,version:2})).statusCode,409);
 assert.equal((await reanalyze({...payload,item:{...item,id:'DTS10002'}})).statusCode,409);
 const responses=await Promise.all([reanalyze(),reanalyze()]);
 assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,409]);
 const next=await wait(responses.find(r=>r.statusCode===200)!.json().ids[0]);
 assert.equal(next.state,'待确认',next.message);
 assert.equal(next.review,true);assert.equal(next.attempt,2);
 assert.equal(next.plan?.solution,'使用 3');
 assert.equal(next.recognitionStamp,'stamp-2');
 assert.equal(next.branch,first.branch);assert.notEqual(next.dir,first.dir);
 assert.equal(store.getRecord('issue-data',item.id),undefined);
 assert.equal((await app.inject(base+'/'+next.seq+'/input')).json().input.detail,'ticket-v2');
 const old=await wait(first.seq);
 assert.equal(old.state,'已中断');assert.equal(old.superseded,true);
 assert.deepEqual(old.plan,first.plan);
 assert.equal(store.getRecord('issue-fix-draft',first.seq),undefined);
 assert.equal((await post(path+'/approve',{version:1})).statusCode,409);
 assert.equal(await git(next.dir,'status','--porcelain'),'');
 assert.equal(state.analyses,2);assert.equal(state.tests,0);assert.equal(state.uploads,0);
});

test('暂缓方案重新分析校验最新任务和模块范围，换分支与替换方案在同一事务中保存',async t=>{
 const {state,begin,wait,post,store}=await fixture(t);
 const first=await begin(),path='/'+first.seq,branch='release/27A';
 await post(path+'/hold',{version:1});
 const change=(repositories=['Other'])=>post(path+'/reanalyze',{version:1,item:{id:item.id,branch,repositories},note:''});
 const saved=()=>store.getRecord<{targetBranch:string}>('issue-data',item.id)?.targetBranch;
 const newer='000001234567';
 store.putRecord('issue-fix',newer,{seq:newer,id:item.id,state:'失败'},'2100-01-01');
 assert.equal((await change()).statusCode,409);
 store.deleteRecord('issue-fix',newer);
 assert.equal((await change(['Demo'])).statusCode,409);
 store.db.exec("CREATE TRIGGER block_input BEFORE INSERT ON domain_records WHEN NEW.domain='issue-fix-input' BEGIN SELECT RAISE(ABORT,'test'); END");
 assert.equal((await change()).statusCode,500);
 store.db.exec('DROP TRIGGER block_input');
 assert.equal(saved(),undefined);
 assert.equal((await wait(first.seq)).state,'已暂缓');
 assert.ok(store.getRecord('issue-fix-draft',first.seq));
 assert.equal(store.records('issue-fix').length,1);
 const result=await change();
 assert.equal(result.statusCode,200,result.body);
 const next=await wait(result.json().ids[0]);
 assert.equal(next.state,'待确认',next.message);assert.equal(next.review,true);
 assert.deepEqual(next.repositories,['Other']);assert.equal(next.branch,branch);
 assert.equal(saved(),branch);assert.equal((await wait(first.seq)).superseded,true);
 assert.equal(state.analyses,2);assert.equal(state.tests,0);assert.equal(state.uploads,0);
});

test('换分支需当前任务及方案版本，原子失效旧方案并在独立目录重新只读分析',async t=>{
 const {app,state,begin,wait,post,store,configure}=await fixture(t);
 const first=await begin(),path='/'+first.seq,branch='release/27A';
 const change=(payload:object)=>post(path+'/retarget',payload);
 const saved=()=>store.getRecord<{targetBranch:string|null}>('issue-data',item.id)?.targetBranch;
 assert.equal((await app.inject(base)).json().username,'w00000001');
 assert.equal((await app.inject({method:'PUT',url:'/api/issues/'+item.id+'/target',payload:{branch}})).statusCode,409);
 assert.equal((await change({branch:'../test',version:1})).statusCode,400);
 for(const payload of [{branch},{branch,version:2},{branch:'main',version:1}])assert.equal((await change(payload)).statusCode,409);
 assert.equal((await post(path+'/hold',{version:1})).statusCode,200);
 configure('invalid/name');
 assert.equal((await app.inject(base)).json().username,'');
 assert.equal((await change({branch,version:1})).statusCode,409);
 assert.equal((await wait(first.seq)).state,'已暂缓');
 assert.ok(store.getRecord('issue-fix-draft',first.seq));
 assert.equal(saved(),undefined);
 configure('w00000001');
 const responses=await Promise.all([change({branch,version:1}),change({branch,version:1})]);
 assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,409]);
 const second=await wait(responses.find(r=>r.statusCode===200)!.json().ids[0]);
 assert.equal(second.attempt,2);assert.equal(second.state,'待确认',second.message);
 assert.equal(second.review,true);assert.equal(second.branch,branch);
 assert.equal(second.source,'release/27A_w00000001_DTS10001');assert.equal(saved(),branch);
 assert.notEqual(second.dir,first.dir);
 assert.equal(await git(second.dir,'branch','--show-current'),branch);
 assert.equal(await git(second.dir,'status','--porcelain'),'');
 assert.equal(await git(first.dir,'status','--porcelain'),'');
 const old=await wait(first.seq);
 assert.equal(old.state,'已中断');assert.equal(old.superseded,true);
 assert.equal(store.getRecord('issue-fix-draft',first.seq),undefined);
 assert.equal((await post(path+'/approve',{version:1})).statusCode,409);
 const reset=await post('/'+second.seq+'/retarget',{branch:null,version:1});
 assert.equal(reset.statusCode,200);
 const third=await wait(reset.json().ids[0]);
 assert.equal(third.state,'待确认');assert.equal(third.branch,'main');assert.equal(saved(),null);
 assert.equal(state.analyses,3);assert.equal(state.tests,0);assert.equal(state.uploads,0);
});

test('最近一次 UT 失败可以换分支，移除新任务后旧任务仍不可重试或重新定向',async t=>{
 const {state,begin,wait,post}=await fixture(t);
 const first=await begin(),path='/'+first.seq;
 state.fail=true;
 assert.equal((await post(path+'/approve',{version:1})).statusCode,200);
 assert.equal((await wait(first.seq)).state,'UT 失败');
 const change=()=>post(path+'/retarget',{branch:'release/27A'});
 const result=await change();
 assert.equal(result.statusCode,200);
 const second=await wait(result.json().ids[0]);
 assert.equal(second.state,'待确认');assert.equal(second.branch,'release/27A');
 assert.equal((await post('/remove',{seqs:[second.seq]})).statusCode,200);
 assert.equal((await post(path+'/retry',{})).statusCode,409);
 assert.equal((await change()).statusCode,409);
 assert.equal(state.analyses,2);assert.equal(state.tests,1);assert.equal(state.uploads,0);
});

type Discussion=DiscussionState&{turns:{
 id:number;version:number;message:string;status:string;reply?:string;plan?:NonNullable<Run['plan']>&{repo:string};
 start:number;end?:number;startedAt:string;endedAt?:string;
}[]};
async function waitSignal(read:()=>AbortSignal|undefined){
 for(let i=0;i<500&&!read();i++)await delay(20);
 const signal=read();
 assert.ok(signal,'等待只读任务进入外部调用超时');
 return signal;
}
function analysisGate(){
 let release=()=>{};
 const ready=new Promise<void>(resolve=>{release=resolve;});
 async function wait(signal:AbortSignal){
  const stop=AbortSignal.any([signal,AbortSignal.timeout(10000)]);
  stop.throwIfAborted();
  await Promise.race([ready,once(stop,'abort')]);
  stop.throwIfAborted();
 }
 return {release,wait};
}
function proposal(value:number){
 return {cause:'默认值错误',solution:'使用 '+value,evidence:['Demo.java 第 1 行'],risks:'影响默认值',validation:'验证默认值',edits:[
  {path:src,before:'a=1',after:'a='+value},{path:ut,before:'',after:'class DemoTest { @Test void test(){assertEquals('+value+',new Demo().a);} }'}
 ]};
}
async function discussionFixture(t:TestContext,...replies:(object|'until-stop'|'fail')[]){
 const calls:{signal:AbortSignal;input:string}[]=[];
 const gates=new Map<number,ReturnType<typeof analysisGate>>();
 function holdPi(n:number){
  const gate=analysisGate();
  gates.set(n,gate);
  return gate.release;
 }
 const f=await fixture(t,undefined,{},{moduleName:'故障助手',versionCode:'27B',prompts:[]},async(line,signal,input)=>{
  const reply=replies[calls.length];
  calls.push({signal,input});
  assert.ok(reply,'不应额外调用 Agent');
  await gates.get(calls.length)?.wait(signal);
  if(reply==='fail')return {exitCode:1,output:'private-error'};
  if(reply==='until-stop'){
   // Model a worker which has already buffered a tool event and a valid plan when it is stopped.
   if(!signal.aborted)await once(signal,'abort',{signal:AbortSignal.timeout(10000)});
   await delay(20);
   line(JSON.stringify({type:'tool_execution_start',toolName:'read',toolCallId:'late',args:{path:'Obsolete.java'}}),false);
   line(JSON.stringify({type:'message_end',message:{role:'assistant',content:JSON.stringify(proposal(99))}}),false);
   return {exitCode:0,output:''};
  }
  return {exitCode:0,output:JSON.stringify(reply)};
 });
 const entered=(n:number)=>waitSignal(()=>calls[n-1]?.signal);
 async function history(seq:string){
  const response=await f.app.inject(base+'/'+seq+'/discussion');
  assert.equal(response.statusCode,200,response.body);
  assert.equal(response.headers['cache-control'],'no-store');
  assert.doesNotMatch(response.body,/"edits"|assertEquals|private-error|ticket-v1|private-doc/);
  return response.json<Discussion>();
 }
 async function request(seq:string,turn:number,version:number,message?:string,expected=200){
  const response=message===undefined?await f.post('/'+seq+'/stop',{turn,version}):
   await f.post('/'+seq+'/discussion',{turn,version,message});
  assert.equal(response.statusCode,expected,response.body);
  if(expected===200)assert.deepEqual(response.json(),{ids:[seq]});
 }
 return {...f,calls,entered,history,request,holdPi};
}

function unmatched(value:number){
 const plan=proposal(value);
 plan.edits[0]!.before='private-missing';
 return plan;
}

test('只读分析仅纠正失败片段，保留测试修改，审批后应用实际审阅内容',async t=>{
 const {begin,post,wait,calls,history,state}=await discussionFixture(t,unmatched(2),{index:1,before:'a=1',after:'a=2'});
 const run=await begin();
 assert.deepEqual(run.plan?.files,[src,ut]);
 assert.equal(run.plan?.solution,'使用 2');
 assert.equal(run.diagnostic,undefined);
 assert.equal(calls.length,2);
 assert.ok(calls[1]!.input.includes(src));
 assert.doesNotMatch(calls[1]!.input,/assertEquals|ticket-v1|摘要一/);
 assert.deepEqual((await history(run.seq)).turns.map(row=>row.status),['planned']);
 assert.deepEqual([state.tests,state.uploads],[0,0]);
 assert.equal((await post('/'+run.seq+'/approve',{version:1})).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(await git(done.dir,'show','HEAD:'+src),'class Demo {int a=2;}');
 assert.match(await git(done.dir,'show','HEAD:'+ut),/assertEquals\(2,/);
 assert.deepEqual([state.analyses,state.tests,state.uploads],[2,2,1]);
});

test('两次片段纠正仍未命中时保留脱敏草案，拒绝审批，原任务接续后才生成 V1',async t=>{
 const failed={...unmatched(2),cause:'默认值错误 token=private-cause'};
 const retry={index:1,before:'private-retry',after:'a=2'};
 const {post,wait,history,request,app,calls,store,state,mr}=await discussionFixture(t,failed,retry,retry,proposal(3));
 const response=await post('',{items:[item],review:true});
 const seq=response.json<{ids:[string]}>().ids[0];
 const paused=await wait(seq);
 assert.equal(paused.state,'等待补充',paused.message);
 assert.equal(paused.plan,undefined);
 assert.deepEqual(paused.discussion,{turn:1,canSend:true,canStop:false});
 const issue=paused.diagnostic?.correction;
 assert.ok(issue);
 assert.deepEqual([issue.path,issue.index,issue.matches,issue.attempts],[src,1,0,2]);
 const correction=mr.events.find(e=>typeof e==='object'&&e&&'event' in e&&e.event==='plan_correction');
 assert.ok(correction);
 assert.match(JSON.stringify(correction),/"stage":"只读分析"/);
 assert.doesNotMatch(JSON.stringify(mr.events),/Demo\.java|private-retry|private-missing/);
 assert.equal(store.getRecord('issue-fix-draft',seq),undefined);
 const record=await history(seq);
 assert.match(record.turns[0]?.reply??'',/默认值错误/);
 assert.match(record.turns[0]?.reply??'',/使用 2/);
 const progress=(await app.inject(base+'/'+seq+'/progress')).body;
 assert.doesNotMatch(JSON.stringify([paused,record,mr.events])+progress,/private-(missing|retry|cause)|assertEquals/);
 assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,409);
 assert.equal(await git(paused.dir,'status','--porcelain'),'');
 assert.deepEqual([state.analyses,state.tests,state.uploads],[3,0,0]);
 await request(seq,1,0,'核对默认值并改为 3，生成方案');
 const revised=await wait(seq);
 assert.equal(revised.state,'待确认',revised.message);
 assert.equal(revised.plan?.version,1);
 assert.equal(revised.plan?.solution,'使用 3');
 assert.equal(revised.diagnostic,undefined);
 assert.match(calls[3]!.input,/使用 2/);
 assert.doesNotMatch(calls[3]!.input,/private-cause/);
 assert.equal(mr.calls.filter(c=>c==='git clone').length,1);
 assert.deepEqual([state.analyses,state.tests,state.uploads],[4,0,0]);
});

test('等待补充后直接发送继续仅恢复未通过校验的片段，正式审阅后清理私有草案',async t=>{
 const retry={index:1,before:'private-retry',after:'a=2'};
 const {post,wait,request,history,store,mr,calls}=await discussionFixture(t,unmatched(2),retry,retry,
  {index:1,before:'a=1',after:'a=2'});
 const start=await post('',{items:[item],review:true});
 const seq=start.json<{ids:[string]}>().ids[0];
 assert.equal((await wait(seq)).state,'等待补充');
 const recovery=()=>store.getRecord<{recovery?:unknown}>('issue-fix-discussion',seq)?.recovery;
 assert.ok(recovery());
 await request(seq,1,0,'继续');
 const reviewed=await wait(seq);
 assert.equal(reviewed.state,'待确认',reviewed.message);
 assert.equal(reviewed.plan?.version,1);
 assert.deepEqual(reviewed.plan?.files,[src,ut]);
 assert.equal(reviewed.diagnostic,undefined);
 assert.equal(recovery(),undefined);
 assert.equal(calls.length,4);
 assert.match(calls[3]!.input,/private-retry/);
 assert.doesNotMatch(calls[3]!.input,/assertEquals|ticket-v1|摘要一/);
 assert.doesNotMatch(JSON.stringify(await history(seq)),/private-(missing|retry)|"recovery"/);
 assert.equal(mr.calls.filter(c=>c==='git clone').length,1);
 assert.equal(await git(reviewed.dir,'status','--porcelain'),'');
});

test('显式重新分析不重复原纠正，参考失败草案响应完整请求',async t=>{
 const retry={index:1,before:'missing',after:'a=2'};
 const {post,wait,request,calls}=await discussionFixture(t,unmatched(2),retry,retry,proposal(4));
 const start=await post('',{items:[item],review:true});
 const seq=start.json<{ids:[string]}>().ids[0];
 assert.equal((await wait(seq)).state,'等待补充');
 await request(seq,1,0,'重新分析');
 const result=await wait(seq);
 assert.equal(result.state,'待确认',result.message);
 assert.equal(result.plan?.solution,'使用 4');
 assert.equal(calls.length,4);
 assert.match(calls[3]!.input,/使用 2/);
 assert.match(calls[3]!.input,/重新分析/);
});

test('恢复纠正前必须核对原始基线，缺少绑定时拒绝继续调用 Agent',async t=>{
 const retry={index:1,before:'missing',after:'a=2'};
 const {post,wait,request,history,store,calls}=await discussionFixture(t,unmatched(2),retry,retry);
 const start=await post('',{items:[item],review:true});
 const seq=start.json<{ids:[string]}>().ids[0];
 assert.equal((await wait(seq)).state,'等待补充');
 const prior=store.getRecord<{binding?:string;recovery?:unknown}>('issue-fix-discussion',seq);
 assert.ok(prior?.binding&&prior.recovery);
 delete prior.binding;
 store.putRecord('issue-fix-discussion',seq,prior);
 await request(seq,1,0,'继续');
 const stale=await wait(seq);
 assert.equal(stale.state,'失败',stale.message);
 assert.match(stale.message,/基线已变化/);
 assert.equal((await history(seq)).canSend,false);
 assert.equal(calls.length,3);
 assert.equal(store.getRecord('issue-fix-draft',seq),undefined);
});

test('讨论中的片段纠正失败保留已暂缓的 V1 和审批绑定',async t=>{
 const retry={index:1,before:'missing',after:'a=3'};
 const {begin,post,wait,request,history,store,state}=await discussionFixture(t,proposal(2),unmatched(3),retry,retry);
 const first=await begin(),{seq}=first,draft=store.getRecord('issue-fix-draft',seq);
 assert.equal((await post('/'+seq+'/hold',{version:1})).statusCode,200);
 await request(seq,1,1,'请改为 3');
 const paused=await wait(seq);
 assert.equal(paused.state,'已暂缓',paused.message);
 assert.deepEqual(paused.plan,first.plan);
 assert.deepEqual(store.getRecord('issue-fix-draft',seq),draft);
 assert.match((await history(seq)).turns[1]?.reply??'',/使用 3/);
 assert.deepEqual([state.analyses,state.tests,state.uploads],[4,0,0]);
 assert.equal((await post('/'+seq+'/approve',{version:2})).statusCode,409);
 assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,200);
 assert.equal(store.getRecord<{recovery?:unknown}>('issue-fix-discussion',seq)?.recovery,undefined);
 const done=await wait(seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(await git(done.dir,'show','HEAD:'+src),'class Demo {int a=2;}');
});

test('手动停止片段纠正时忽略迟到结果，不再自动重试',async t=>{
 const {post,entered,request,wait,history,state,store}=await discussionFixture(t,unmatched(2),'until-stop');
 const start=await post('',{items:[item],review:true});
 const seq=start.json<{ids:[string]}>().ids[0],signal=await entered(2);
 await request(seq,1,0);
 const paused=await wait(seq);
 assert.ok(signal.aborted);
 assert.equal(paused.state,'等待补充',paused.message);
 assert.equal(paused.plan,undefined);
 assert.equal(paused.diagnostic,undefined);
 assert.equal((await history(seq)).turns[0]?.status,'stopped');
 assert.equal(store.getRecord('issue-fix-draft',seq),undefined);
 assert.deepEqual([state.analyses,state.tests,state.uploads],[2,0,0]);
});

test('纠正中收到补充时不发布旧结果，仅接续最新一轮并复用工作区',async t=>{
 const {post,entered,request,wait,holdPi,calls,history,mr,store}=await discussionFixture(t,unmatched(2),
  {index:1,before:'a=1',after:'a=2'},proposal(4));
 const release=holdPi(2);
 const start=await post('',{items:[item],review:true});
 const seq=start.json<{ids:[string]}>().ids[0],signal=await entered(2);
 try{
  await request(seq,1,0,'请改为 4');
  assert.ok(!signal.aborted);
  assert.equal(store.getRecord('issue-fix-draft',seq),undefined);
 }finally{release();}
 const final=await wait(seq);
 assert.equal(final.state,'待确认',final.message);
 assert.equal(final.plan?.version,1);
 assert.equal(final.plan?.solution,'使用 4');
 assert.equal(final.diagnostic,undefined);
 assert.deepEqual((await history(seq)).turns.map(row=>row.status),['continued','planned']);
 assert.equal(calls.length,3);
 assert.match(calls[2]!.input,/请改为 4/);
 assert.equal(mr.calls.filter(c=>c==='git clone').length,1);
});

test('方案对话只追问保留 V1，调整生成 V2，历史与实际输入对应且不泄露凭据',async t=>{
 const {app,begin,wait,post,history,request,state,mr,store,calls}=await discussionFixture(t,proposal(2),
  {answer:'取自默认配置 password=private-reply'},proposal(3));
 const first=await begin(),{seq}=first;
 assert.deepEqual(first.discussion,{turn:1,canSend:true,canStop:false});
 const draft=store.getRecord('issue-fix-draft',seq);
 assert.ok(draft);
 const question='为什么使用这个初始值？',change='请改为 3';
 await request(seq,1,1,'token=private-only',400);
 await request(seq,1,1,question+' token=private-input https://img.invalid/?Signature=private-link');
 const answered=await wait(seq);
 assert.deepEqual(answered.plan,first.plan);
 assert.deepEqual(answered.discussion,{turn:2,canSend:true,canStop:false});
 assert.deepEqual(store.getRecord('issue-fix-draft',seq),draft);
 const answer=await history(seq);
 assert.deepEqual(answer.turns.map(row=>[row.id,row.version,row.status]),[[1,0,'planned'],[2,1,'answered']]);
 assert.equal(answer.turns[1]?.message,question);
 assert.equal(answer.turns[1]?.reply,'取自默认配置');
 assert.equal(answer.turns[1]?.plan,undefined);
 await request(seq,1,1,change,409);
 await request(seq,2,0,change,409);
 await request(seq,2,1,change);
 const updated=await wait(seq),record=await history(seq);
 assert.equal(updated.plan?.version,2,updated.message);
 assert.equal(updated.plan.solution,'使用 3');
 assert.deepEqual(updated.previousPlan,first.plan);
 assert.deepEqual(record.turns[0]?.plan,{...first.plan,repo:item.repo});
 assert.deepEqual(record.turns[2]?.plan,{...updated.plan,repo:item.repo});
 assert.deepEqual(record.turns.map(r=>r.status),['planned','answered','planned']);
 const progress=await app.inject(base+'/'+seq+'/progress');
 const {events}=progress.json<{events:{sequence:number}[]}>();
 let last=0;
 for(const row of record.turns){
  assert.ok(row.end!==undefined&&row.start>last&&row.end>=row.start);
  assert.ok(row.endedAt&&Date.parse(row.endedAt)>=Date.parse(row.startedAt));
  assert.ok(events.some(event=>event.sequence===row.start)&&events.some(event=>event.sequence===row.end));
  last=row.end;
 }
 assert.equal(calls.length,3);
 const line=calls[2]!.input.split('\n').find(s=>s.startsWith('{')&&s.includes('"本轮消息":'));
 assert.ok(line);
 const next=z.object({本轮消息:z.string(),历史对话:z.array(z.unknown())}).parse(JSON.parse(line));
 assert.equal(next.本轮消息,change);
 const prior=JSON.stringify(next.历史对话);
 assert.ok(prior.includes(question)&&prior.includes('取自默认配置'));
 assert.ok(!prior.includes(change));
 const list=(await app.inject(base)).body;
 assert.doesNotMatch(list+JSON.stringify(mr.events),/为什么使用这个初始值|取自默认配置/);
 assert.doesNotMatch(list+progress.body+JSON.stringify([mr.events,record,calls,store.getRecord('issue-fix-discussion',seq)]),
  /private-(only|input|link|reply)|img\.invalid/);
 assert.deepEqual([state.tests,state.uploads],[0,0]);
 assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,409);
 assert.equal((await post('/'+seq+'/approve',{version:2})).statusCode,200);
 await request(seq,3,2,'请再改一次',409);
 await request(seq,3,2,undefined,409);
 const done=await wait(seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(await git(done.dir,'show','HEAD:'+src),'class Demo {int a=3;}');
 assert.deepEqual([state.analyses,state.uploads],[3,1]);
 assert.equal((await post('/remove',{seqs:[seq]})).statusCode,200);
 assert.equal((await app.inject(base+'/'+seq+'/discussion')).statusCode,404);
 assert.equal(store.getRecord('issue-fix-discussion',seq),undefined);
});

test('方案对话历史和追问上下文不复用初版说明中的凭据或内嵌修改',async t=>{
 const plan={...proposal(2),cause:'默认值错误 token=private-cause',risks:'{"edits":"private-code"}',
  evidence:['核对指南 https://example.test/?Signature=private-image']};
 const {begin,history,request,wait,calls,app}=await discussionFixture(t,plan,{answer:'与默认值有关'});
 const {seq}=await begin();
 await request(seq,1,1,'原因是什么？');
 const answered=await wait(seq);
 assert.equal(answered.plan?.version,1);
 const record=await history(seq);
 assert.equal(record.turns[0]?.plan?.cause,'默认值错误');
 assert.doesNotMatch(JSON.stringify(record)+calls[1]!.input,/private-(cause|image|code)/);
 const progress=(await app.inject(base+'/'+seq+'/progress')).json<{events:{version:number}[]}>();
 assert.ok(progress.events.every(row=>row.version===1));
});

test('方案对话暂停后单仓本地和远端一起切到新提交也不能套用旧资料',async t=>{
 const {post,request,wait,entered,state,history,begin}=await discussionFixture(t,'until-stop',proposal(2));
 const start=await post('',{items:[item],review:true});
 const seq=start.json<{ids:[string]}>().ids[0];
 await entered(1);
 await request(seq,1,0);
 const paused=await wait(seq);
 await git(paused.dir,'commit','--allow-empty','-m','changed');
 state.remoteHead=await git(paused.dir,'rev-parse','HEAD');
 await request(seq,1,0,'继续');
 const stopped=await wait(seq);
 assert.equal(stopped.state,'失败',stopped.message);
 assert.match(stopped.message,/基线已变化/);
 assert.equal(state.analyses,1);
 assert.equal((await history(seq)).canSend,false);
 assert.notEqual((await begin()).seq,seq);
});

test('方案对话暂停后识别配置失效可保留历史并重新发起',async t=>{
 const {post,request,wait,entered,state,history,begin}=await discussionFixture(t,'until-stop',proposal(2));
 const start=await post('',{items:[item],review:true});
 const seq=start.json<{ids:[string]}>().ids[0];
 await entered(1);
 await request(seq,1,0);
 state.recognitionStamp='changed';
 await request(seq,1,0,'继续',409);
 assert.equal((await wait(seq)).state,'已中断');
 assert.equal((await history(seq)).turns[0]?.status,'stopped');
 assert.notEqual((await begin()).seq,seq);
});

test('方案对话停止初次定位后等待补充，忽略迟到结果，继续仍从 V1 审阅',async t=>{
 const {app,post,wait,history,request,entered,state,store}=await discussionFixture(t,'until-stop',proposal(2));
 const started=await post('',{items:[item],review:true});
 const seq=started.json<{ids:[string]}>().ids[0],signal=await entered(1);
 const live=await history(seq);
 assert.equal(live.turn,1);assert.ok(live.canStop&&live.canSend);
 assert.equal(live.turns[0]?.status,'running');
 await request(seq,1,1,undefined,409);
 assert.ok(!signal.aborted);
 await request(seq,1,0);
 const paused=await wait(seq);
 assert.ok(signal.aborted);
 assert.equal(paused.state,'等待补充',paused.message);
 assert.deepEqual(paused.discussion,{turn:1,canSend:true,canStop:false});
 assert.equal(paused.plan,undefined);
 assert.equal(store.getRecord('issue-fix-draft',seq),undefined);
 assert.equal((await history(seq)).turns[0]?.status,'stopped');
 assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,409);
 await request(seq,1,0,undefined,409);
 await request(seq,1,0,'继续');
 const resumed=await wait(seq);
 assert.equal(resumed.state,'待确认',resumed.message);
 assert.equal(resumed.plan?.version,1);assert.equal(resumed.plan.solution,'使用 2');
 assert.deepEqual((await history(seq)).turns.map(row=>row.status),['stopped','planned']);
 assert.doesNotMatch((await app.inject(base+'/'+seq+'/progress')).body,/Obsolete|使用 99/);
 assert.deepEqual([state.analyses,state.tests,state.uploads],[2,0,0]);
});

test('方案对话中止拉取后继续，首次重拉失败仍可再次继续，保留两次未完成的目录',async t=>{
 const {post,wait,history,request,hooks,state,store}=await discussionFixture(t,proposal(2));
 const clones:AbortSignal[]=[];
 hooks.beforeClone=async(target,signal)=>{
  if(clones.length===2){clones.push(signal);return;}
  await mkdir(target);
  await writeFile(join(target,'partial.marker'),clones.length?'failed':'interrupted');
  clones.push(signal);
  if(clones.length===2)throw Error('private-error');
  await once(signal,'abort',{signal:AbortSignal.timeout(10000)});
  signal.throwIfAborted();
 };
 const response=await post('',{items:[item],review:true});
 const seq=response.json<{ids:[string]}>().ids[0];
 const first=await waitSignal(()=>clones[0]);
 await request(seq,1,0);
 const stopped=await wait(seq);
 assert.ok(first.aborted);
 assert.equal(stopped.state,'等待补充',stopped.message);
 assert.equal(state.analyses,0);
 store.putRecord('issue-analysis','settings',{knowledge:false,repository:true,logs:true});
 await request(seq,1,0,'继续',409);
 store.deleteRecord('issue-analysis','settings');
 await request(seq,1,0,'继续');
 const failed=await wait(seq);
 assert.equal(failed.state,'等待补充');
 assert.equal(state.analyses,0);
 assert.equal((await history(seq)).turns.at(-1)?.status,'failed');
 await request(seq,2,0,'继续');
 const resumed=await wait(seq);
 assert.equal(resumed.state,'待确认',resumed.message);
 assert.equal(resumed.plan?.version,1);
 assert.deepEqual((await history(seq)).turns.map(row=>row.status),['stopped','failed','planned']);
 assert.deepEqual([clones.length,state.analyses,state.uploads],[3,1,0]);
 assert.equal(await git(resumed.dir,'status','--porcelain'),'');
 const parent=join(resumed.dir,'..','..');
 const markers=(await readdir(parent,{recursive:true})).filter(path=>path.endsWith('partial.marker'));
 const contents=await Promise.all(markers.map(path=>readFile(join(parent,path),'utf8')));
 assert.deepEqual(contents.sort(),['failed','interrupted']);
});

test('多仓方案对话在检出期间补充消息不重拉代码，切换修复仓仍复用所选服务和资料',async t=>{
 const {post,wait,history,request,hooks,dependencies,state,store,calls}=await discussionFixture(t,
  {answer:'先检查配置。'},{...proposal(2),repository:'Other'},{...proposal(3),repository:'Demo'});
 dependencies.push({name:'Demo',url:'https://szv.codehub.huawei.com/o/Demo.git',role:'',shared:false});
 const repositories=['Other','Demo'],services=['指定服务'];
 store.putRecord('issue-analysis-links','故障助手',{moduleName:'故障助手',scopes:['指定服务','未选服务'].map(service=>
  ({service,repositories,folders:[],documents:[]}))});
 const clones:AbortSignal[]=[],gate=analysisGate();
 hooks.beforeClone=async(_,signal)=>{
  clones.push(signal);
  if(clones.length===2)await gate.wait(signal);
 };
 const response=await post('',{items:[{id:item.id,branch:item.branch,repositories,materials:{services}}],review:true});
 assert.equal(response.statusCode,200,response.body);
 const seq=response.json<{ids:[string]}>().ids[0],signal=await waitSignal(()=>clones[1]);
 try{
  await request(seq,1,0,'先解释如何检查');
  const live=await history(seq);
  assert.equal(live.turn,2);
  assert.deepEqual(live.turns.map(t=>t.status),['continued','running']);
  assert.ok(!signal.aborted);
  assert.equal(calls.length,0);
 }finally{gate.release();}
 const paused=await wait(seq);
 assert.ok(!signal.aborted);
 assert.equal(calls.length,1);
 assert.ok(calls[0]!.input.includes('"本轮消息":"先解释如何检查"'));
 assert.equal(paused.state,'等待补充',paused.message);
 assert.deepEqual((await history(seq)).turns.map(t=>t.status),['continued','answered']);
 const snapshot=()=>store.getRecord<{materials:Materials}>('issue-fix-input',seq)?.materials;
 const materials=snapshot();
 assert.ok(materials);
 assert.deepEqual(materials.services,services);
 assert.deepEqual(materials.repositories.map(r=>r.repository).sort(),[...repositories].sort());
 await request(seq,2,0,'先给出 Other 仓的方案');
 const first=await wait(seq);
 assert.equal(first.repo,'Other',first.message);
 assert.equal(first.plan?.version,1);
 await request(seq,3,1,'改在 Demo 仓处理');
 const second=await wait(seq);
 assert.equal(second.repo,'Demo',second.message);
 assert.equal(second.plan?.version,2);
 assert.deepEqual(second.repositories,repositories);
 assert.deepEqual(snapshot(),materials);
 for(const {input} of calls)assert.ok(input.includes(JSON.stringify(materials)));
 assert.deepEqual((await history(seq)).turns.slice(-2).map(row=>row.plan?.repo),repositories);
 assert.equal(await git(first.dir,'status','--porcelain'),'');
 assert.equal(await git(second.dir,'status','--porcelain'),'');
 assert.deepEqual([clones.length,state.analyses,state.uploads],[2,3,0]);
 assert.equal((await post('/'+seq+'/approve',{version:2})).statusCode,200);
 const approved=await wait(seq);
 assert.equal(approved.state,'已创建 MR',approved.message);
 assert.equal(await readFile(join(first.dir,src),'utf8'),original);
 assert.equal(await git(second.dir,'show','HEAD:'+src),'class Demo {int a=3;}');
 assert.equal(state.uploads,1);
});

test('方案对话排队中接收补充只检出和分析一次，停止另一个任务不影响队列',async t=>{
 const {app,post,wait,history,request,hooks,state,calls}=await discussionFixture(t,proposal(2),proposal(2),proposal(4),proposal(3));
 const clones:AbortSignal[]=[],gate=analysisGate();
 hooks.beforeClone=async(_,signal)=>{clones.push(signal);await gate.wait(signal);};
 const items=['DTS10001','DTS10002','DTS10003','DTS10004'].map(id=>({...item,id}));
 const response=await post('',{items,review:true});
 const [a,b,c,d]=response.json<{ids:[string,string,string,string]}>().ids;
 try{
  await waitSignal(()=>clones[1]);
  await request(d,1,0,'请考虑授权边界');
  const queued=(await app.inject(base)).json<{runs:Run[]}>().runs.find(row=>row.seq===d);
  assert.equal(queued?.state,'排队中');
  assert.deepEqual(queued.discussion,{turn:2,canSend:true,canStop:true});
  assert.deepEqual((await history(d)).turns.map(row=>row.status),['continued','running']);
  assert.equal((await history(c)).canStop,true);
  await request(c,1,0);
  assert.equal((await wait(c)).state,'等待补充');
  assert.equal(clones.length,2);
  assert.equal(calls.length,0);
  assert.ok(clones.every(signal=>!signal.aborted));
 }finally{gate.release();}
 for(const seq of [a,b,d])assert.equal((await wait(seq)).state,'待确认');
 assert.deepEqual((await history(d)).turns.map(row=>row.status),['continued','planned']);
 assert.equal(calls.filter(c=>c.input.includes('"本轮消息":"请考虑授权边界"')).length,1);
 assert.deepEqual([clones.length,state.analyses],[3,3]);
 await request(c,1,0,'继续');
 assert.equal((await wait(c)).state,'待确认');
 assert.deepEqual([clones.length,state.analyses,state.uploads],[4,4,0]);
});

for(const matched of [true,false])test('方案对话原 Pi 进程收到补充，'+(matched?'确认后直接采用答复':'确认内容不匹配时自动接续'),async t=>{
 let connected:AbortSignal|undefined,received='',calls=0;
 const {app,post,wait,store,mr}=await fixture(t,undefined,{},undefined,async(line,signal,input,env)=>{
  if(++calls===2){
   assert.ok(!matched&&input.includes('"本轮消息":"改为 6"'));
   return {exitCode:0,output:JSON.stringify(proposal(6))};
  }
  assert.equal(calls,1);
  assert.equal(env?.OPS_ISSUE_STEER,'only');
  const response=await fetch('http://127.0.0.1:'+env.OPS_ISSUE_KNOWLEDGE_PORT+'/steer',{
   headers:{authorization:'Bearer '+env.OPS_ISSUE_KNOWLEDGE_TOKEN},signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])
  });
  assert.equal(response.status,200);
  assert.ok(response.body);
  connected=signal;
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let data='';
  try{
   while(!data.includes('\n')){
    const {done,value}=await reader.read();
    assert.ok(!done);
    data+=decoder.decode(value,{stream:true});
   }
   received=z.string().parse(JSON.parse(data));
   const send=(role:string,text:string)=>line(JSON.stringify({type:'message_end',message:{role,content:[{type:'text',text}]}}),false);
   send('user',matched?received:received+'（其他消息）');
   send('assistant',JSON.stringify(proposal(matched?6:8)));
   return {exitCode:0,output:''};
  }finally{await reader.cancel();}
 });
 const started=await post('',{items:[item],review:true});
 const seq=started.json<{ids:[string]}>().ids[0],signal=await waitSignal(()=>connected);
 const response=await post('/'+seq+'/discussion',{version:0,turn:1,message:'改为 6 token=private-extra'});
 assert.equal(response.statusCode,200,response.body);
 const run=await wait(seq);
 assert.equal(run.state,'待确认',run.message);
 assert.ok(!signal.aborted);
 assert.equal(calls,matched?1:2);
 assert.ok(received.includes('"本轮补充":"改为 6"'));
 assert.equal(run.plan?.solution,'使用 6');
 assert.equal(run.plan.version,1);
 const record=(await app.inject(base+'/'+seq+'/discussion')).json<Discussion>();
 assert.deepEqual(record.turns.map(row=>row.status),['continued','planned']);
 const progress=(await app.inject(base+'/'+seq+'/progress')).body;
 assert.doesNotMatch(JSON.stringify([record,progress,mr.events,store.getRecord('issue-fix-discussion',seq)]),/消息编号|private-extra|使用 8/);
});

test('方案对话初次定位已发出时补充要求，沿用检出和截图摘要，最终只产生 V1',async t=>{
 const {app,post,request,history,holdPi,entered,calls,wait,mr,store}=await discussionFixture(t,proposal(9),proposal(5));
 const release=holdPi(1);
 const response=await post('',{items:[item],review:true,note:'保留已有行为'});
 const seq=response.json<{ids:[string]}>().ids[0],signal=await entered(1);
 try{
  assert.ok(calls[0]!.input.includes('"要求":"保留已有行为"'));
  assert.ok(!calls[0]!.input.includes('请改为 5'));
  await request(seq,1,0,'请改为 5');
  assert.ok(!signal.aborted);
  assert.equal(calls.length,1);
  assert.deepEqual((await history(seq)).turns.map(row=>row.status),['continued','running']);
  assert.equal(store.getRecord('issue-fix-draft',seq),undefined);
 }finally{release();}
 const finished=await wait(seq);
 assert.equal(finished.state,'待确认',finished.message);
 assert.equal(finished.plan?.version,1);
 assert.equal(finished.plan.solution,'使用 5');
 assert.equal(finished.previousPlan,undefined);
 assert.equal(mr.calls.filter(c=>c==='git clone').length,1);
 assert.equal(calls.length,2);
 for(const text of ['"要求":"保留已有行为"','请改为 5','摘要一','摘要二','使用 9'])assert.ok(calls[1]!.input.includes(text),text);
 const saved=(await app.inject(base+'/'+seq+'/input')).json<{input:{note:string}}>();
 assert.equal(saved.input.note,'保留已有行为\n请改为 5');
 assert.deepEqual((await history(seq)).turns.map(row=>row.status),['continued','planned']);
});

test('方案对话连续补充不终止正在分析的 Pi，未送达的要求合并接续且只发布最终 V2',async t=>{
 const partial={...proposal(99),solution:'使用 99 token=private-partial'};
 const {app,begin,post,wait,history,request,entered,state,store,calls,holdPi}=await discussionFixture(t,proposal(2),partial,proposal(4));
 const first=await begin(),{seq}=first,draft=store.getRecord('issue-fix-draft',seq);
 const release=holdPi(2),finish=holdPi(3);
 await request(seq,1,1,'把数值改大');
 const signal=await entered(2),messages=['保留现有接口','只改为 4'] as const;
 try{
  const live=await history(seq);
  assert.equal(live.turn,2);assert.ok(live.canStop&&live.canSend);
  assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,409);
  assert.equal((await post('/remove',{seqs:[seq]})).statusCode,409);
  await request(seq,2,1,messages[0]+' token=private-extra');
  await request(seq,2,1,'过期插话',409);
  await request(seq,2,1,undefined,409);
  await request(seq,3,1,messages[1]);
  const pending=await history(seq);
  assert.equal(pending.turn,4);
  assert.deepEqual(pending.turns.map(r=>r.status),['planned','continued','continued','running']);
  assert.deepEqual(pending.turns.slice(2).map(r=>r.message),messages);
  assert.ok(!signal.aborted);
  assert.equal(calls.length,2);
 }finally{release();}
 try{
  await entered(3);
  assert.ok(!signal.aborted);
  const line=calls[2]!.input.split('\n').find(s=>s.startsWith('{')&&s.includes('"前序分析":'));
  assert.ok(line);
  const next=z.object({本轮消息:z.string(),前序分析:z.object({solution:z.string()})}).parse(JSON.parse(line));
  assert.equal(next.本轮消息,['把数值改大',...messages].join('\n'));
  assert.equal(next.前序分析.solution,'使用 99');
  assert.doesNotMatch(line,/private-(partial|extra)|assertEquals|过期插话/);
  assert.deepEqual(store.getRecord('issue-fix-draft',seq),draft);
  assert.deepEqual(store.getRecord<Run>('issue-fix',seq)?.plan,first.plan);
  assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,409);
 }finally{finish();}
 const revised=await wait(seq);
 assert.equal(revised.state,'待确认',revised.message);
 assert.equal(revised.plan?.version,2);assert.equal(revised.plan.solution,'使用 4');
 assert.deepEqual(revised.previousPlan,first.plan);
 const record=await history(seq);
 assert.deepEqual(record.turns.map(r=>r.status),['planned','continued','continued','planned']);
 assert.deepEqual(record.turns.flatMap(r=>r.plan?[r.plan.version]:[]),[1,2]);
 const progress=(await app.inject(base+'/'+seq+'/progress')).body;
 assert.doesNotMatch(JSON.stringify(record)+progress,/使用 99|private-(partial|extra)/);
 assert.equal(progress.match(/方案 V2 已生成/g)?.length,1);
 assert.deepEqual([state.analyses,state.tests,state.uploads],[3,0,0]);
});

test('方案对话补充追问后将前次未发布的答复交给新请求，只展示最终解释',async t=>{
 const {begin,request,entered,holdPi,calls,wait,history,app}=await discussionFixture(t,proposal(2),
  {answer:'前次分析的线索 token=private-answer'},{answer:'只在首次初始化时读取。'},{answer:'请查看构造函数。'});
 const first=await begin(),{seq}=first,release=holdPi(2);
 try{
  await request(seq,1,1,'默认值是如何读取的？');
  const signal=await entered(2);
  await request(seq,2,1,'每次调用都读取吗？');
  assert.ok(!signal.aborted);
  assert.equal(calls.length,2);
 }finally{release();}
 assert.deepEqual((await wait(seq)).plan,first.plan);
 assert.equal(calls.length,3);
 const next=calls[2]!.input;
 assert.match(next,/"前序分析":.*前次分析的线索/);
 assert.ok(next.includes('"本轮消息":"默认值是如何读取的？\\n每次调用都读取吗？"'));
 assert.doesNotMatch(next,/private-answer/);
 const record=await history(seq);
 assert.deepEqual(record.turns.map(r=>r.status),['planned','continued','answered']);
 assert.equal(record.turns[2]?.reply,'只在首次初始化时读取。');
 assert.doesNotMatch(JSON.stringify(record)+(await app.inject(base+'/'+seq+'/progress')).body,/前次分析的线索|private-answer/);
 await request(seq,3,1,'在哪里核实？');
 assert.deepEqual((await wait(seq)).plan,first.plan);
 const line=calls[3]!.input.split('\n').find(s=>s.startsWith('{')&&s.includes('"历史对话":'));
 assert.ok(line);
 const prior=JSON.stringify(z.object({历史对话:z.array(z.unknown())}).parse(JSON.parse(line)).历史对话);
 for(const text of ['默认值是如何读取的？','每次调用都读取吗？','只在首次初始化时读取。'])assert.ok(prior.includes(text),text);
 assert.doesNotMatch(prior,/前次分析的线索|在哪里核实/);
});

test('方案对话补充后手动停止才取消，继续时保留全部未完成要求，失败回退到暂缓草稿',async t=>{
 const {begin,wait,post,history,request,entered,store,state,calls}=await discussionFixture(t,proposal(2),'until-stop','fail',{answer:'测试需要覆盖初始化。'});
 const first=await begin(),{seq}=first,draft=store.getRecord('issue-fix-draft',seq);
 assert.equal((await post('/'+seq+'/hold',{version:1})).statusCode,200);
 await request(seq,1,1,'再调整一下');
 const signal=await entered(2);
 await request(seq,2,1,'不要改接口');
 assert.ok(!signal.aborted);
 await request(seq,3,1);
 assert.equal((await wait(seq)).state,'已暂缓');
 assert.ok(signal.aborted);
 await request(seq,3,1,'继续');
 const failed=await wait(seq);
 assert.ok(calls[2]?.input.includes('"接续要求":"再调整一下\\n不要改接口"'));
 assert.equal(failed.state,'已暂缓',failed.message);
 assert.deepEqual(failed.plan,first.plan);
 assert.deepEqual(store.getRecord('issue-fix-draft',seq),draft);
 await request(seq,4,1,'需要补什么测试？');
 const answered=await wait(seq);
 assert.deepEqual(answered.plan,first.plan);
 assert.deepEqual((await history(seq)).turns.map(row=>row.status),['planned','continued','stopped','failed','answered']);
 assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,200);
 const done=await wait(seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.deepEqual([state.analyses,state.uploads],[4,1]);
});

test('方案对话写入新草稿失败时回滚本轮方案和分析输入，原版仍可审批',async t=>{
 const {begin,store,post,request,wait,history,app}=await discussionFixture(t,proposal(2),proposal(7));
 const first=await begin(),{seq}=first;
 const snapshots=()=>['issue-fix-input','issue-fix-draft'].map(domain=>store.getRecord(domain,seq));
 const saved=snapshots();
 store.db.exec("CREATE TRIGGER block_draft BEFORE INSERT ON domain_records WHEN NEW.domain='issue-fix-draft' BEGIN SELECT RAISE(ABORT,'test'); END");
 await request(seq,1,1,'改为 7');
 const rolledBack=await wait(seq);
 store.db.exec('DROP TRIGGER block_draft');
 assert.equal(rolledBack.state,'待确认',rolledBack.message);
 assert.deepEqual(rolledBack.plan,first.plan);
 assert.deepEqual(snapshots(),saved);
 assert.deepEqual((await history(seq)).turns.map(row=>row.status),['planned','failed']);
 assert.doesNotMatch((await app.inject(base+'/'+seq+'/progress')).body,/使用 7|方案 V2 已生成/);
 assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,200);
 assert.equal((await wait(seq)).state,'已创建 MR');
});

test('方案对话中重启仅标记本轮中断，恢复暂缓方案和草稿，不自动重放',async t=>{
 const {begin,post,request,entered,store}=await discussionFixture(t,proposal(2),'until-stop');
 const first=await begin(),{seq}=first;
 assert.equal((await post('/'+seq+'/hold',{version:1})).statusCode,200);
 await request(seq,1,1,'请补充验证计划');
 await entered(2);
 // Restart from a real SQLite snapshot of the in-flight job, before shutdown hooks can change it.
 const root=await mkdtemp(join(tmpdir(),'issue-restart-')),file=join(root,'snapshot.db');
 await backup(store.db,file);
 const recovered=new TaskStore(file),app=Fastify();
 t.after(async()=>{await app.close();recovered.close();await rm(root,{recursive:true,force:true});});
 let calls=0;
 fixRoutes(app,recovered,()=>{throw Error('重启不重新读取单据');},async()=>{calls++;throw Error('不应自动重放');});
 const run=(await app.inject(base)).json<{runs:Run[]}>().runs[0]!;
 assert.equal(run.state,'已暂缓');
 assert.deepEqual(run.plan,first.plan);
 assert.deepEqual(run.discussion,{turn:2,canSend:true,canStop:false});
 const history=(await app.inject(base+'/'+seq+'/discussion')).json<Discussion>();
 assert.deepEqual(history.turns.map(row=>row.status),['planned','interrupted']);
 assert.deepEqual(recovered.getRecord('issue-fix-draft',seq),store.getRecord('issue-fix-draft',seq));
 assert.equal(calls,0);
});

test('方案对话旧待审任务从第 0 轮接入，保留原有方案及审批绑定',async t=>{
 const {begin,wait,history,request,store,post}=await discussionFixture(t,proposal(2),{answer:'只说明现有方案。'});
 const {seq}=await begin();
 const old=store.getRecord<Run&{discussionTurn?:number}>('issue-fix',seq)!;
 delete old.discussionTurn;
 store.putRecord('issue-fix',seq,old);
 store.deleteRecord('issue-fix-discussion',seq);
 assert.deepEqual((await wait(seq)).discussion,{turn:0,canSend:true,canStop:false});
 assert.deepEqual((await history(seq)).turns,[]);
 await request(seq,0,1,'说明一下');
 const answered=await wait(seq);
 assert.deepEqual(answered.plan,old.plan);
 assert.equal((await history(seq)).turns[0]?.status,'answered');
 assert.equal((await post('/'+seq+'/approve',{version:1})).statusCode,200);
 assert.equal((await wait(seq)).state,'已创建 MR');
});

test('只读分析可暂缓和调整，旧版本无法确认，重复确认只应用一次已审阅的修改',async t=>{
 const {app,state,begin,wait,post}=await fixture(t);
 const first=await begin(),path='/'+first.seq;
 assert.ok(first.plan);
 assert.equal(first.plan.version,1);
 assert.equal(first.plan.cause,'默认值错误');
 assert.equal(first.plan.solution,'使用 2');
 assert.deepEqual(first.plan.files,[src,ut]);
 assert.ok(first.plan.evidence.includes(src+' · 第 1 行'));
 assert.equal(first.plan.risks,'影响默认值');
 assert.equal(first.plan.validation,'新增默认值测试');
 assert.equal((await post(path+'/approve',{version:'1'})).statusCode,400);
 assert.equal((await post(path+'/approve',{version:1,edits:[]})).statusCode,400);
 assert.equal((await post(path+'/revise',{version:1,note:'  '})).statusCode,400);
 assert.equal((await post(path+'/hold',{version:1})).statusCode,200);
 assert.equal((await wait(first.seq)).state,'已暂缓');
 assert.equal((await app.inject(base+path+'/input')).json().input.note,'');
 assert.equal((await post('',{items:[item]})).statusCode,409);
 assert.equal((await post(path+'/revise',{version:1,note:'改为 3'})).statusCode,200);
 const second=await wait(first.seq);
 assert.equal(second.state,'待确认',second.message);
 assert.ok(second.plan);
 assert.equal(second.plan.version,2);
 assert.equal(second.plan.solution,'使用 3');
 assert.equal((await app.inject(base+path+'/input')).json().input.note,'改为 3');
 assert.deepEqual(second.previousPlan,first.plan);
 assert.equal(await git(second.dir,'status','--porcelain'),'');
 assert.equal((await post(path+'/approve',{version:1})).statusCode,409);
 assert.equal(state.tests,0);
 assert.equal(state.uploads,0);
 const approve=()=>post(path+'/approve',{version:2});
 const responses=await Promise.all([approve(),approve()]);
 assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,409]);
 const done=await wait(first.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.match(done.url,/merge_requests\/9$/);
 assert.equal(await git(done.dir,'branch','--show-current'),source);
 assert.equal(await git(done.dir,'log','-1','--format=%s'),'[DTS10001][fix]使用 3');
 assert.equal(await git(done.dir,'show','HEAD:'+src),'class Demo {int a=3;}');
 assert.equal(state.analyses,2);
 assert.equal(state.tests,2);
 assert.equal(state.uploads,1);
});

test('缺少或非法工号不创建任务，工号变化和旧命名的待确认方案不可启动',async t=>{
 const {configure,post,store,begin,state}=await fixture(t);
 for(const username of [undefined,'invalid/name']){
  configure(username);
  const res=await post('',{items:[item],review:true});
  assert.equal(res.statusCode,409);
  assert.match(res.body,/工号/);
  assert.equal(store.records('issue-fix').length,0);
 }
 configure('w00000001');
 const run=await begin();
 for(const username of ['w00000002','w00000001']){
  configure(username);
  if(username==='w00000001')store.putRecord('issue-fix',run.seq,{...run,source:'fix/'+item.id+'-'+run.seq});
  const res=await post('/'+run.seq+'/approve',{version:1});
  assert.equal(res.statusCode,409);
  assert.match(res.body,/工号|分支/);
 }
 assert.equal(state.tests,0);assert.equal(state.uploads,0);
});

for(const occupiedAt of [1,2])test((occupiedAt===1?'建分支':'上传')+'前发现同名远端分支时停止，不推送 MR',async t=>{
 const {state,begin,post,wait}=await fixture(t);
 const run=await begin();
 state.occupiedAt=occupiedAt;
 assert.equal((await post('/'+run.seq+'/approve',{version:1})).statusCode,200);
 const result=await wait(run.seq);
 assert.equal(result.state,'失败',result.message);
 assert.match(result.message,/分支/);
 assert.equal(state.tests,occupiedAt===1?0:2);
 assert.equal(state.uploads,0);
});

test('方案确认前工作区被修改，保留本地内容且不写入其他文件',async t=>{
 const {state,begin,post,wait}=await fixture(t);
 const run=await begin();
 const local='class Demo {int a=1; int b=4;}';
 await writeFile(join(run.dir,src),local);
 const response=await post('/'+run.seq+'/approve',{version:1});
 if(response.statusCode===200)assert.equal((await wait(run.seq)).state,'失败');
 else assert.equal(response.statusCode,409);
 assert.equal(await readFile(join(run.dir,src),'utf8'),local);
 await assert.rejects(readFile(join(run.dir,ut)),{code:'ENOENT'});
 assert.equal(state.tests,0);assert.equal(state.uploads,0);
});

test('远端目标分支前移后不能应用过期方案',async t=>{
 const {state,begin,post,wait}=await fixture(t);
 const run=await begin();
 state.remoteHead='a'.repeat(40);
 const response=await post('/'+run.seq+'/approve',{version:1});
 if(response.statusCode===200)assert.equal((await wait(run.seq)).state,'失败');
 else assert.equal(response.statusCode,409);
 assert.equal(await git(run.dir,'status','--porcelain'),'');
 assert.equal(state.tests,0);assert.equal(state.uploads,0);
});

test('已变更的单据不能沿用旧方案，暂缓或待确认的任务可删除',async t=>{
 const {state,begin,post,wait,store}=await fixture(t);
 const first=await begin();
 state.context='ticket-v2';
 const response=await post('/'+first.seq+'/approve',{version:1});
 if(response.statusCode===200)assert.equal((await wait(first.seq)).state,'失败');
 else assert.equal(response.statusCode,409);
 assert.equal(await git(first.dir,'status','--porcelain'),'');
 assert.equal((await post('/remove',{seqs:[first.seq]})).statusCode,200);
 const second=await begin();
 assert.equal((await post('/'+second.seq+'/hold',{version:1})).statusCode,200);
 assert.equal((await post('/remove',{seqs:[second.seq]})).statusCode,200);
 assert.equal(store.getRecord('issue-fix-draft',second.seq),undefined);
 assert.notEqual((await post('/'+second.seq+'/approve',{version:1})).statusCode,200);
 assert.equal(state.tests,0);assert.equal(state.uploads,0);
});

test('只读方案的编辑快照被意外替换时拒绝应用',async t=>{
 const {state,begin,post,wait,store}=await fixture(t);
 const run=await begin();
 const draft=store.getRecord<{proposal:{edits:{after:string}[]}}>('issue-fix-draft',run.seq);
 assert.ok(draft);
 draft.proposal.edits[0]!.after='a=99';
 store.putRecord('issue-fix-draft',run.seq,draft);
 assert.equal((await post('/'+run.seq+'/approve',{version:1})).statusCode,200);
 assert.equal((await wait(run.seq)).state,'失败');
 assert.equal(await readFile(join(run.dir,src),'utf8'),original);
 assert.equal(state.tests,0);assert.equal(state.uploads,0);
});

test('方案确认后 UT 失败不会上传，手动重试进入新的只读审阅',async t=>{
 const {state,begin,post,wait}=await fixture(t);
 const first=await begin();
 state.fail=true;
 assert.equal((await post('/'+first.seq+'/approve',{version:1})).statusCode,200);
 assert.equal((await wait(first.seq)).state,'UT 失败');
 state.fail=false;
 const retry=await begin('/'+first.seq+'/retry');
 assert.notEqual(retry.seq,first.seq);
 assert.notEqual(retry.dir,first.dir);
 assert.equal(state.analyses,2);
 assert.equal(state.tests,1);
 assert.equal(state.uploads,0);
});

test('空修改时传递可核对的候选文件和原因，忽略任意输出和不存在或超出范围的文件',async t=>{
 const {wait,post,state}=await fixture(t,{reason:'ambiguous_match',edits:[],cause:'private-output',candidates:[
  {path:src,line:1,detail:'private-output'},{path:'does-not-exist'},{path:'../secret'},{path:src,repository:'Other'},{path:'.git/config'}
 ]});
 const run=await wait((await post('',{items:[item],review:true})).json().ids[0]);
 assert.equal(run.state,'失败');
 assert.equal(run.diagnostic?.code,'ANALYSIS_FAILED');
 assert.match(run.diagnostic.reason,/多个可能/);
 assert.deepEqual(run.diagnostic.candidates,[{repository:item.repo,path:src,line:1}]);
 assert.doesNotMatch(JSON.stringify(run),/private-output|secret|does-not-exist/);
 assert.equal(state.analyses,1);
 assert.equal(state.branchChecks+state.uploads,0);
});

test('旧接口扩大修改范围后也需先审阅，批准后精确暂存中文空格与方括号文件名',async t=>{
 const path='.config/配置 [abc].yaml';
 const {wait,post,state,mr}=await fixture(t,{cause:'配置错误',solution:'补齐配置',edits:[{path,before:'',after:'enabled: true\n'}]});
 mr.linked=false;
 const run=await wait((await post('',{items:[item]})).json().ids[0]);
 assert.equal(run.state,'待确认',run.message);
 assert.equal(run.review,true);
 assert.equal(state.branchChecks+state.uploads,0);
 assert.equal(await git(run.dir,'status','--porcelain'),'');
 assert.equal((await post('/'+run.seq+'/approve',{version:1})).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.state,'已创建 MR',done.message);
 assert.equal(await git(run.dir,'show','HEAD:'+path),'enabled: true');
 assert.equal(state.tests,0);
 assert.equal(state.compiles,1);
 assert.equal(mr.uploadArgs[mr.uploadArgs.indexOf('-T')+1],'修正默认值');
 assert.deepEqual(mr.setup,[['--e2e-issues',item.id]]);
 assert.equal(state.analyses,1);
 assert.equal(state.uploads,1);
});

test('文件差异未通过检查时禁止提交和上传',async t=>{
 const {begin,post,state,wait}=await fixture(t,{cause:'说明过时',solution:'更新说明',edits:[{path:'README.md',before:'',after:'text   \n'}]});
 const run=await begin();
 assert.equal((await post('/'+run.seq+'/approve',{version:1})).statusCode,200);
 const done=await wait(run.seq);
 assert.equal(done.diagnostic?.stage,'变更验证');
 assert.equal(state.tests+state.uploads,0);
 assert.equal(await git(run.dir,'rev-parse','HEAD'),run.plan?.baseSha);
});

test('包含源码删除片段及新 UT 的扩大范围方案必须先审阅',async t=>{
 const {post,wait,state}=await fixture(t,{cause:'废弃字段',solution:'删除字段',edits:[
  {path:src,before:'int a=1;',after:''},{path:ut,before:'',after:'class DemoTest { @Test void test(){assertNotNull(new Demo());} }'}
 ]});
 const run=await wait((await post('',{items:[item]})).json().ids[0]);
 assert.equal(run.state,'待确认',run.message);
 assert.equal(await readFile(join(run.dir,src),'utf8'),original);
 assert.equal(state.uploads,0);
});

test('问题单 Skill 由服务端按业务复核，任务锁定版本，后续调整使用原始正文且不记录正文',async t=>{
 const prompts:string[]=[],modules=()=>['故障助手','近端探测'];
 const {app,store,mr,post,wait}=await fixture(t,undefined,{},{moduleName:'故障助手',versionCode:'27B',prompts});
 const add=(title:string,biz:Record<string,string>)=>createSkill(store,{title,desc:'业务指导',text:'private-skill-'+title,
  refs:[{name:'guide.md',body:'private-reference'}],route:{issue:'off',mr:'off',biz}},modules);
 const manual=add('辅助分析',{'故障助手':'manual'}),auto=add('通用指导',{'故障助手':'auto'}),other=add('其他',{'近端探测':'auto'});
 const preview=await app.inject({method:'POST',url:'/api/issues/analysis/preview',payload:{id:item.id,branch:item.branch,repositories:[item.repo]}});
 assert.equal(preview.statusCode,200);
 assert.deepEqual(new Set(preview.json<{skills:SkillRef[]}>().skills.map(s=>s.id)),new Set([auto.id,manual.id]));
 assert.doesNotMatch(preview.body,/private-skill|private-reference/);
 const submit=(skillIds:string[])=>post('',{items:[{...item,skillIds}],review:true});
 for(const id of [other.id,'code-review-skill']){
  assert.equal((await submit([id])).statusCode,400);
  assert.equal(store.records('issue-fix').length,0);
 }
 const result=await submit([manual.id]);
 assert.equal(result.statusCode,200,result.body);
 const seq=result.json<{ids:string[]}>().ids[0]!;
 updateSkill(store,manual.id,{revision:manual.revision,on:false,text:'更新后不可用于原任务'},modules);
 const run=await wait(seq);
 assert.equal(run.state,'待确认',run.message);
 assert.deepEqual(run.skills,[{id:manual.id,title:manual.title,version:'1.0',origin:'本单指定'}]);
 assert.equal((await post('/'+seq+'/revise',{version:1,note:'改为 3'})).statusCode,200);
 assert.equal((await wait(seq)).plan?.version,2);
 assert.equal(prompts.length,2);
 for(const prompt of prompts){
  assert.match(prompt,/private-skill-辅助分析/);
  assert.match(prompt,/guide\.md/);
  assert.doesNotMatch(prompt,/更新后不可用于原任务|private-skill-通用指导|private-reference/);
 }
 assert.doesNotMatch(JSON.stringify([run,mr.events]),/private-skill|private-reference/);
});

test('问题单 Skill 省略时加载模块默认，重新分析明确传空数组时不再加载',async t=>{
 const prompts:string[]=[];
 const {begin,store,post,wait}=await fixture(t,undefined,{},{moduleName:'故障助手',versionCode:'27B',prompts});
 const s=createSkill(store,{title:'排错',desc:'业务指导',text:'按模块指导排错',route:{issue:'off',mr:'off',biz:{'故障助手':'auto'}}},()=>['故障助手']);
 const first=await begin();
 assert.deepEqual(first.skills,[{id:s.id,title:s.title,version:s.version,origin:'模块默认'}]);
 assert.match(prompts[0]!,/按模块指导排错/);
 const response=await post('/'+first.seq+'/reanalyze',{version:1,note:'',item:{...item,skillIds:[]}});
 assert.equal(response.statusCode,200,response.body);
 const next=await wait(response.json<{ids:string[]}>().ids[0]!);
 assert.equal(next.state,'待确认',next.message);
 assert.deepEqual(next.skills,[]);
 assert.doesNotMatch(prompts[1]!,/按模块指导排错/);
});
