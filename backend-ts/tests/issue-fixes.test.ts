import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {z} from 'zod';
import {FileLogs} from '../src/infrastructure/file-logs.js';
import {TaskStore} from '../src/platform/store.js';
import {runProcess} from '../src/infrastructure/process.js';
import {fixRoutes} from '../src/modules/issues/fixes.js';

test('解决任务独立克隆与提交，UT 失败不上传，重试使用新目录，上传结果丢失仅查询核对',async()=>{
 const root=await mkdtemp(join(tmpdir(),'issue-run-')),git=async(cwd:string,...args:string[])=>{
  const res=await runProcess(['git',...args],cwd,10000);
  assert.equal(res.exitCode,0,res.output);return res.output.trim();
 };
 const src='src/main/java/Demo.java',ut='src/test/java/DemoTest.java';
 const app=Fastify(),store=new TaskStore(':memory:');
 const logs=new FileLogs(join(root,'logs')),directory=join(logs.root,'issues');
 store.putRecord('auto-ut-report-config','main',{config:{workspaceRoot:root,username:'w00000001'}});
 const base='/api/issues/runs',id='DTS10001';
 const source='main_w00000001_DTS10001',subject='[DTS10001][fix]使用 2';
 let uploadArgs:string[]=[];
 let fail=true,uploads=0,linked=false,title='old';
 try{
  await mkdir(join(root,'src/main/java'),{recursive:true});
  await writeFile(join(root,src),'class Demo {int a=1;}');
  await writeFile(join(root,'pom.xml'),'<project/>');
  await git(root,'init','-b','main');await git(root,'add','src','pom.xml');
  await git(root,'-c','user.email=demo@example.com','-c','user.name=test','commit','-m','initial');
  fixRoutes(app,store,()=>({title:'修复错误',context:'private-ticket-context'}),async(args,cwd,timeout)=>{
   const ok=(value:unknown)=>({exitCode:0,output:JSON.stringify(value)});
   if(args[0]==='git'&&args[1]==='clone'){
    await git(cwd,...args.slice(1,-2),root,'Demo');
    const dir=join(cwd,'Demo');
    await git(dir,'remote','set-url','origin',args.at(-2)!);
    await git(dir,'config','user.email','test@example.com');await git(dir,'config','user.name','test');
    return ok({});
   }
   if(args[0]==='git'&&args[1]==='ls-remote'){
    assert.deepEqual(args.slice(2),['--heads','origin','refs/heads/'+source]);
    return {exitCode:0,output:''};
   }
   if(args[0]==='git')return runProcess(args,cwd,timeout);
   if(args[0]==='pi')return ok({cause:'初始值错误',solution:'使用 2',edits:[
    {path:src,before:'a=1',after:'a=2'},{path:ut,before:'',after:'class DemoTest { @Test void test(){assertEquals(2,new Demo().a);} }'}
   ]});
   if(args[0]==='mvn'){
    const dir=join(cwd,'target/surefire-reports');
    await mkdir(dir,{recursive:true});
    const failure=fail?'<failure>private-test-output</failure>':'';
    await writeFile(join(dir,'TEST-DemoTest.xml'),'<testsuite><testcase classname="DemoTest" name="test">'+failure+'</testcase></testsuite>');
    if(fail)return {exitCode:1,output:'failed: authorization=Bearer private-maven-key'};
    return ok({});
   }
   const mr={iid:7,sha:await git(cwd,'rev-parse','HEAD'),web_url:'https://szv.codehub.huawei.com/o/Demo/merge_requests/7',state:'opened',target_branch:'main',source_branch:await git(cwd,'branch','--show-current'),title,e2e_issues:linked?[{id,title:'修复错误'}]:[]};
   if(args[2]==='upload'){
    uploads++;
    uploadArgs=args.slice(3,11);
    return {exitCode:1,output:'cookie: private-codehub-session'};
   }
   if(args[2]==='list')return ok([mr]);
   if(args.includes('--e2e-issues'))linked=true;
   if(args.includes('--title'))title='修复错误';
   return ok(mr);
  },logs);
  const post=(url:string,payload:object)=>app.inject({method:'POST',url,payload});
  const wait=async()=>{
   for(let i=0;i<500;i++){
    const r=(await app.inject(base)).json().runs[0];
    if(!['排队中','执行中'].includes(r.state))return r;
    await delay(20);
   }
   throw Error('超时');
  };
  const item={id,branch:'main',repo:'Demo'};
  assert.equal((await post(base,{items:[item,item]})).statusCode,409);
  assert.equal((await post(base,{items:[item],note:'private-repair-note'})).statusCode,200);
  const first=await wait();
  assert.equal(first.state,'UT 失败',first.message);assert.equal(uploads,0);
  assert.deepEqual((await app.inject(base+'/'+first.seq+'/input')).json(),{input:{title:'修复错误',detail:'',note:'private-repair-note'}});
  assert.equal(first.diagnostic.code,'UT_CASE_FAILED');
  assert.ok(z.string().datetime().safeParse(first.diagnostic.at).success);
  assert.equal(first.diagnostic.tool,'mvn');assert.equal(first.diagnostic.operation,'定向 UT');
  assert.equal(first.diagnostic.exitCode,1);assert.equal(first.diagnostic.timedOut,false);
  assert.deepEqual(first.diagnostic.reports,[{label:'定向 UT',tests:1,passed:0,failures:1,errors:0,skipped:0,missing:1}]);
  assert.doesNotMatch(JSON.stringify(first.diagnostic),/private-|w00000001|authorization|Bearer/);
  const path=join(directory,'solutions.jsonl'),initial=await readFile(path,'utf8');
  assert.ok(initial.includes(first.seq));
  fail=false;
  assert.equal((await post(base+'/'+first.seq+'/retry',{})).statusCode,200);
  const second=await wait();
  assert.equal(second.state,'已创建 MR',second.message);
  assert.notEqual(first.dir,second.dir);assert.equal(uploads,1);assert.equal(linked,true);assert.equal(title,'修复错误');
  assert.equal(first.source,source);assert.equal(second.source,source);
  assert.deepEqual(uploadArgs,['--dest','main','--br',source,'--topic',source,'-T','修复错误']);
  assert.equal(await git(second.dir,'branch','--show-current'),source);
  assert.equal(await git(second.dir,'log','-1','--format=%s'),subject);
  assert.equal(await git(second.dir,'show','HEAD:'+src),'class Demo {int a=2;}');
  assert.match(second.url,/merge_requests\/7$/);
  assert.deepEqual(await readdir(directory),['solutions.jsonl']);
  const content=await readFile(path,'utf8');
  assert.ok(content.startsWith(initial));
  assert.doesNotMatch(content,/w00000001|private-|初始值错误|assertEquals|修复错误/);
  const log=z.object({
   time:z.string().datetime(),id:z.literal(id),seq:z.string(),stage:z.string().min(1),event:z.string(),state:z.string(),attempt:z.number(),
   label:z.string().optional(),exitCode:z.number().optional(),durationMs:z.number().nonnegative().optional(),
   previousSeq:z.string().optional(),reason:z.string().optional()
  });
  const events=content.trim().split('\n').map(line=>log.parse(JSON.parse(line)));
  const failed=events.filter(e=>e.seq===first.seq),success=events.filter(e=>e.seq===second.seq);
  assert.ok(failed.some(e=>e.event==='command_end'&&e.label==='定向 UT'&&e.exitCode===1&&e.durationMs!==undefined));
  assert.equal(failed.at(-1)?.event,'finished');assert.equal(failed.at(-1)?.state,'UT 失败');
  assert.ok(failed.at(-1)?.reason);
  assert.equal(success[0]?.event,'queued');assert.equal(success[0]?.previousSeq,first.seq);
  assert.ok(success.every(e=>e.attempt===2));
  assert.ok(success.some(e=>e.event==='started'));
  assert.equal(success.filter(e=>e.event==='test_report').length,2);
  const recovery=success.findIndex(e=>e.event==='upload_recovery');
  assert.ok(recovery>=0&&success.slice(recovery+1).some(e=>e.event==='command_start'&&e.label==='核对已有MR'));
  assert.equal(success.at(-1)?.event,'finished');assert.equal(success.at(-1)?.state,'已创建 MR');
  assert.ok(success.at(-1)?.durationMs!==undefined);
  assert.deepEqual((await post(base+'/remove',{seqs:[second.seq]})).json(),{removed:[second.seq]});
  const remaining=(await app.inject(base)).json().runs;
  assert.equal(remaining.length,1);assert.equal(remaining[0].seq,first.seq);
  assert.equal(remaining[0].superseded,true);
  assert.equal((await post(base+'/'+first.seq+'/retry',{})).statusCode,409);
  await assert.rejects(readdir(join(root,'issues',id,'run-'+second.seq)),{code:'ENOENT'});
  assert.equal(await git(first.dir,'branch','--show-current'),source);
  assert.equal(uploads,1);
 }finally{await app.close();store.close();await rm(root,{recursive:true,force:true});}
});

test('重启记录解决任务中断，日志写入异常不影响恢复状态或触发重放',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:'),events:unknown[]=[];
 let calls=0;
 try{
  for(const [seq,step] of [['aaaaaaaaaaaa',1],['bbbbbbbbbbbb',4]] as const){
   store.putRecord('issue-fix',seq,{seq,id:'DTS12345',repo:'Demo',branch:'main',state:'执行中',step,attempt:1,created:new Date().toISOString()});
  }
  store.putRecord('issue-fix','cccccccccccc',{seq:'cccccccccccc',id:'DTS12346',repo:'Demo',branch:'main',state:'执行中',
   step:4,attempt:1,created:new Date().toISOString(),iid:'8',url:'https://szv.codehub.huawei.com/o/Demo/merge_requests/8'});
  fixRoutes(app,store,()=>{throw Error('不应读取单据');},async()=>{calls++;return {exitCode:0,output:''};},{
   task(_category,_id,event){events.push(event);if(events.length===1)throw Error('模拟磁盘已满');}
  });
  assert.equal(store.getRecord<{state:string}>('issue-fix','aaaaaaaaaaaa')?.state,'已中断');
  assert.equal(store.getRecord<{state:string}>('issue-fix','bbbbbbbbbbbb')?.state,'待核对');
  const runs=(await app.inject('/api/issues/runs')).json<{runs:{diagnostic:{code:string}}[]}>().runs;
  assert.deepEqual((await app.inject('/api/issues/runs/aaaaaaaaaaaa/input')).json(),{input:null});
  assert.equal(store.getRecord<{state:string}>('issue-fix','cccccccccccc')?.state,'失败');
  assert.deepEqual(runs.map(r=>r.diagnostic.code).sort(),['MR_RESULT_UNKNOWN','MR_SETUP_FAILED','TASK_INTERRUPTED']);
  assert.equal(events.length,3);assert.equal(calls,0);
  for(const event of events)assert.equal(z.object({event:z.string()}).parse(event).event,'interrupted');
 }finally{await app.close();store.close();}
});

test('启动仅纠正已确认 MR 的旧合并人配置失败，无跟踪快照时拒绝重试且不访问远端',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:'),base='/api/issues/runs',events:unknown[]=[];
 t.after(async()=>{await app.close();store.close();});
 const seq='aaaaaaaaaaaa',iid='87',url='https://szv.codehub.huawei.com/o/Demo/merge_requests/'+iid;
 const at='2026-12-16T03:07:07.173Z',operation='配置MRassignees';
 const diagnostic={at,stage:'推送并创建 MR',code:'MR_RESULT_UNKNOWN',tool:'codehub-cli',exitCode:1,timedOut:false};
 const legacy={repo:'Demo',branch:'main',state:'待核对',step:4,attempt:1,created:at};
 const samples=[
  [seq,iid,url,operation],['bbbbbbbbbbbb','','','上传 CodeHub MR'],
  ['cccccccccccc','88',url,operation],['dddddddddddd',iid,url,undefined]
 ] as const;
 for(const [index,[key,number,link,action]] of samples.entries()){
  const reason=key===seq?'配置MRassignees 失败，退出码 1 · private-output':'操作失败';
  store.putRecord('issue-fix',key,{...legacy,seq:key,id:'DTS1234'+index,iid:number,url:link,
   message:reason,diagnostic:{...diagnostic,operation:action,reason}});
 }
 const pending='eeeeeeeeeeee',reason='MR 更新未确认生效，请核对权限或配置';
 store.putRecord('issue-fix',pending,{...legacy,seq:pending,id:'DTS12345',iid,url,message:reason,
  diagnostic:{at,code:'MR_RESULT_UNKNOWN',reason}});
 let calls=0;
 fixRoutes(app,store,()=>{calls++;throw Error('不应读取单据');},async()=>{calls++;throw Error('不应执行外部命令');},
  {task(_category,_id,event){events.push(event);}});
 assert.equal(store.getRecord<{state:string}>('issue-fix',pending)?.state,'失败');
 const failed=store.getRecord<{state:string;iid:string;url:string;diagnostic:typeof diagnostic&{operation:string}}>('issue-fix',seq);
 assert.equal(failed?.state,'失败');
 assert.equal(failed.iid,iid);assert.equal(failed.url,url);
 assert.equal(failed.diagnostic.code,'MR_SETUP_FAILED');
 assert.equal(failed.diagnostic.operation,'配置 MR 合并人');
 assert.equal(failed.diagnostic.at,at);assert.equal(failed.diagnostic.exitCode,1);
 for(const [key] of samples.slice(1)){
  const unchanged=store.getRecord<{state:string;diagnostic:{code:string}}>('issue-fix',key);
  assert.equal(unchanged?.state,'待核对');assert.equal(unchanged.diagnostic.code,'MR_RESULT_UNKNOWN');
 }
 assert.equal(store.getRecord('issue-fix-mr',seq),undefined);
 const retry=await app.inject({method:'POST',url:base+'/'+seq+'/mr-control',payload:{action:'retry'}});
 assert.equal(retry.statusCode,409,retry.body);
 assert.doesNotMatch((await app.inject(base)).body+retry.body+JSON.stringify(events),/private-output/);
 assert.equal(calls,0);
});

test('解决任务仅删除勾选的本地记录，缺失、无效或受保护的任务使整批保留',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:'),base='/api/issues/runs',domain='issue-fix';
 const id='DTS12345',done='aaaaaaaaaaaa',older='bbbbbbbbbbbb',blocked='cccccccccccc',missing='dddddddddddd';
 const remove=(seqs:unknown)=>app.inject({method:'POST',url:base+'/remove',payload:{seqs}});
 try{
  fixRoutes(app,store,()=>{throw Error('不应读取问题单');},async()=>{throw Error('不应执行外部命令');},
   undefined,()=>{throw Error('不应修改目标分支');});
  store.putRecord('issue-data',id,{id});
  store.putRecord(domain,done,{seq:done,id,state:'失败',created:'2026-12-15T01:00:00Z'});
  store.putRecord(domain,older,{seq:older,id,state:'已中断',created:'2026-12-15T00:00:00Z'});
  for(const seqs of [[],done,[done,'------------'],[done,'../other'],[done,id]]){
   assert.equal((await remove(seqs)).statusCode,400);
  }
  assert.equal((await remove([done,missing])).statusCode,404);
  for(const state of ['排队中','执行中','分析中','待核对','未知']){
   store.putRecord(domain,blocked,{seq:blocked,id,state,created:'2026-12-15T02:00:00Z'});
   assert.equal((await remove([done,blocked])).statusCode,409);
   assert.equal(store.records(domain).length,3);
   if(state!=='未知'){
    const payload={branch:'release/27A'};
    assert.equal((await app.inject({method:'PUT',url:'/api/issues/'+id+'/target',payload})).statusCode,409);
    assert.equal((await app.inject({method:'POST',url:base+'/'+blocked+'/retarget',payload})).statusCode,409);
   }
   if(state==='待核对'){
    const payload={items:[{id,repo:'Demo',branch:'main'}]};
    assert.equal((await app.inject({method:'POST',url:base,payload})).statusCode,409);
   }
  }
  assert.deepEqual((await remove([done,older,done])).json(),{removed:[done,older]});
  assert.equal(store.records(domain).length,1);assert.ok(store.getRecord(domain,blocked));
  assert.deepEqual(store.getRecord('issue-data',id),{id});
 }finally{await app.close();store.close();}
});

test('Jest 定向和全量均需包含新增用例，越界编辑拒绝落盘',async()=>{
 const {editCode,verify}=await import('../src/modules/issues/fix-code.js');
 const root=await mkdtemp(join(tmpdir(),'fix-js-')),dir=join(root,'repo');
 try{
  await mkdir(join(dir,'website'),{recursive:true});
  await writeFile(join(dir,'website/package.json'),'{"scripts":{"test":"jest"}}');
  const edits=[{path:'website/feature.js',before:'',after:'export const feature=1;'},{path:'website/feature.test.js',before:'',after:'test("feature",()=>expect(feature).toBe(1))'}];
  const plan=()=>JSON.stringify({cause:'根因',solution:'修复',edits});
  const changes=await editCode(dir,async()=>plan(),'test');
  const steps:string[]=[];
  const result=await verify(dir,async(args,label)=>{
   steps.push(label);
   const output=args.find(a=>a.startsWith('--outputFile='));
   if(output)await writeFile(output.slice(13),JSON.stringify({numTotalTests:1,testResults:[{name:'feature.test.js',status:'passed',assertionResults:[{title:'feature',status:'passed'}]}]}));
   return '';
  },changes);
  assert.equal(steps.length,3);assert.match(result,/全量通过 1/);
  assert.deepEqual(await readdir(root),['repo'],'Jest 报告不应干扰多仓范围复核');
  edits[0]!.path='website/../../outside.js';
  await assert.rejects(editCode(dir,async()=>plan(),'test'),/范围/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('全量回归不能复用定向 UT 的旧报告',async()=>{
 const {verify}=await import('../src/modules/issues/fix-code.js');
 const root=await mkdtemp(join(tmpdir(),'stale-report-'));
 try{
  const dir=join(root,'target/surefire-reports');
  await mkdir(dir,{recursive:true});
  await assert.rejects(verify(root,async(_,label)=>{
   if(label==='定向 UT')await writeFile(join(dir,'TEST-DemoTest.xml'),'<testsuite><testcase classname="DemoTest" name="test"/></testsuite>');
   return '';
  },{suites:[{tests:['src/test/java/DemoTest.java'],js:false}],resources:0}),/全量回归/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('Pi 输出格式异常仅重新生成一次，解析最终助手消息，不采用诊断文本',async()=>{
 const {editCode}=await import('../src/modules/issues/fix-code.js');
 const root=await mkdtemp(join(tmpdir(),'pi-plan-'));
 const edits=[{path:'website/demo.js',before:'',after:'export const demo=1;'},
  {path:'website/demo.test.js',before:'',after:'test("demo",()=>expect(demo).toBe(1))'}];
 const plan=JSON.stringify({cause:'初始值错误',solution:'修正',edits});
 let calls=0;
 try{
  const result=await editCode(root,async(args,_label,_,input)=>{
   assert.equal(args.at(-1),'read,grep,find,ls');
   if(!calls++)return '{"cause":"异常","edits":[{}]}';
   assert.match(input??'',/缺失或格式错误/);
   return JSON.stringify({message:{role:'assistant',content:[{type:'text',text:'```json\n'+plan+'\n```'}]}});
  },'context');
  assert.equal(calls,2);assert.equal(result.paths.length,2);
  for(const [reply,message,count] of [
   ['',/未输出/,1],['{"edits":[]}',/未定位/,1],['secret',/完整的 JSON/,2],
   [JSON.stringify({cause:'因'.repeat(4001),solution:'修改',edits}),/字段 cause 超过 4000 字/,2],
   [JSON.stringify({cause:'说明',solution:'改'.repeat(4001),edits}),/字段 solution 超过 4000 字/,2],
   ['{"cause":"secret","solution":"x","edits":[{}]}',/edits.0.path/,2]
  ] as const){
   calls=0;
   await assert.rejects(editCode(root,async()=>{calls++;return reply;},'context'),(error:Error)=>{
    assert.match(error.message,message);assert.doesNotMatch(error.message,/secret/);return true;
   });
   assert.equal(calls,count);
  }
 }finally{await rm(root,{recursive:true,force:true});}
});

test('并行解决任务的失败日志按单号和任务编号区分，仅提取可公开的错误原因',async()=>{
 const root=await mkdtemp(join(tmpdir(),'fix-logs-')),app=Fastify(),store=new TaskStore(':memory:');
 const logs=new FileLogs(root),base='/api/issues/runs';
 store.putRecord('auto-ut-report-config','main',{config:{workspaceRoot:root,username:'w00000001'}});
 try{
  fixRoutes(app,store,()=>({title:'private-title',context:'private-context'}),async args=>{
   if(args.at(-1)==='DemoA')return {exitCode:128,output:'fatal: Authentication failed for https://user:private-token@host/'};
   throw Object.assign(Error('private-spawn-message'),{code:'ENOENT'});
  },logs);
  const items=['DemoA','DemoB'].map((repo,i)=>({id:'DTS1000'+i,repo,branch:'main'}));
  const start=await app.inject({method:'POST',url:base,payload:{items}});
  assert.equal(start.statusCode,200);
  for(let i=0;i<100;i++){
   if(store.records<{state:string}>('issue-fix').every(r=>r.state==='失败'))break;
   await delay(10);
  }
  const text=await readFile(join(root,'issues','solutions.jsonl'),'utf8');
  assert.doesNotMatch(text,/w00000001|private-|https:|user:/);
  const runs=(await app.inject(base)).json<{runs:{repo:string;message:string;diagnostic:{code:string;hint?:string;reason:string}}[]}>().runs;
  for(const {repo,message,diagnostic} of runs){
   assert.equal(diagnostic.code,'CHECKOUT_FAILED');
   assert.doesNotMatch(JSON.stringify({message,diagnostic}),/w00000001|private-|https:|user:/);
   if(repo==='DemoA')assert.equal(diagnostic.hint,'认证失败或权限不足');
   else assert.equal(diagnostic.reason,'ENOENT');
  }
  const schema=z.object({id:z.string(),seq:z.string(),event:z.string(),hint:z.string().optional(),reason:z.string().optional()});
  const events=text.trim().split('\n').map(line=>schema.parse(JSON.parse(line)));
  for(const [i,item] of items.entries()){
   const rows=events.filter(e=>e.id===item.id);
   assert.equal(rows.at(-1)?.event,'finished');
   assert.ok(rows.every(e=>e.seq===start.json().ids[i]));
  }
  assert.ok(events.some(e=>e.id===items[0]!.id&&e.hint==='认证失败或权限不足'));
  assert.ok(events.some(e=>e.id===items[1]!.id&&e.event==='command_error'&&e.reason==='ENOENT'));
 }finally{await app.close();store.close();await rm(root,{recursive:true,force:true});}
});

test('同仓混合修改没有新增测试时，按项目分别核验 Maven 和 Jest 全量报告，不构造空定向参数',async t=>{
 const {editCode,verify}=await import('../src/modules/issues/fix-code.js');
 const root=await mkdtemp(join(tmpdir(),'mixed-')),dir=join(root,'repo');
 t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(dir,'website'),{recursive:true});
 await writeFile(join(dir,'pom.xml'),'<project/>');
 await writeFile(join(dir,'website/package.json'),'{"scripts":{"test":"jest"}}');
 const edits=[{path:'website/src/page.ts',before:'',after:'export const page=2;'},
  {path:'module/src/main/java/Count.java',before:'',after:'class Count {int n=1;}'},
  {path:'module/src/test/resources/example.txt',before:'',after:'1'}];
 const changes=await editCode(dir,async()=>JSON.stringify({cause:'计数有误',solution:'同步计数',edits}),'');
 const labels:string[]=[];
 const result=await verify(dir,async(args,label)=>{
  labels.push(label);
  assert.ok(!args.some(a=>a.startsWith('-Dtest=')||a==='--runTestsByPath'));
  if(args[0]==='mvn'){
   const report=join(dir,'target/surefire-reports');
   await mkdir(report,{recursive:true});
   await writeFile(join(report,'TEST-DemoTest.xml'),'<testsuite><testcase classname="DemoTest" name="test"/></testsuite>');
  }
  const output=args.find(a=>a.startsWith('--outputFile='));
  if(output)await writeFile(output.slice(13),JSON.stringify({numTotalTests:1,testResults:[{name:'demo.test.js',status:'passed',assertionResults:[{title:'demo',status:'passed'}]}]}));
  return '';
 },changes);
 assert.deepEqual(labels,['全量回归','安装 website 依赖','全量回归']);
 assert.match(result,/Java 全量通过 1 条，Jest 全量通过 1 条/);
});

test('仅改已有测试时，Gradle 和 Vitest 项目不误执行 Maven 或 Jest',async t=>{
 const {editCode,verify}=await import('../src/modules/issues/fix-code.js');
 const root=await mkdtemp(join(tmpdir(),'other-runners-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,'src/test/java'),{recursive:true});
 await mkdir(join(root,'website'));
 await writeFile(join(root,'build.gradle'),'plugins {}');
 await writeFile(join(root,'website/package.json'),'{"scripts":{"test":"vitest"}}');
 const edits=['src/test/java/DemoTest.java','website/demo.test.ts'].map(path=>({path,before:'old',after:'new'}));
 for(const {path} of edits)await writeFile(join(root,path),'// old');
 const changes=await editCode(root,async()=>JSON.stringify({cause:'说明错误',solution:'修正注释',edits}),'');
 assert.match(await verify(root,async()=>assert.fail('不应运行外部测试工具'),changes),/未运行 UT/);
});
