import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {z,ZodError} from 'zod';
import {TaskStore} from '../src/platform/store.js';
import {runProcess} from '../src/infrastructure/process.js';
import {fixRoutes,type FixInput} from '../src/modules/issues/fixes.js';

const base='/api/issues/runs',repositories=['First','Second'];
const item={id:'DTS12345',branch:'main',repositories};
const dependencies=repositories.map(name=>({name,role:'',shared:name==='First',
 url:'ssh://git@demo.codehub.huawei.com:2222/example/feature/'+name+'.git'}));
const info={title:'默认值错误',context:'private-context',dependencies};
const src='src/main/java/Demo.java',ut='src/test/java/DemoTest.java',original='class Demo {int a=1;}';
const independent='other-feature/src/main/java/Other.java';
const english='service/src/main/resources/i18n/helpResource_en_US.properties',chinese=english.replace('en_US','zh_CN');
const before='help.guide.text=Start the diagnosis in the next order';
const after='help.guide.text=Follow these steps to check the connection:';
const enText='help.title=Help\n'+before+'\n',zhText='help.guide.text=\\u68C0\\u67E5\\u8FDE\\u63A5\n';
type Run={seq:string;state:string;message:string;repo:string;repositories:string[];dir:string;tests:string;url:string;plan?:{version:number;files:string[];baseSha:string}};

test('自动选仓要求审阅和完整的模块仓库集合，拒绝缺失、重复和额外仓库',async t=>{
 const root=await mkdtemp(join(tmpdir(),'issue-rejected-')),app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();await rm(root,{recursive:true,force:true});});
 app.setErrorHandler((err,_,reply)=>{if(err instanceof ZodError)return reply.code(400).send({});throw err;});
 store.putRecord('auto-ut-report-config','main',{config:{username:'w00000001',workspaceRoot:root}});
 let calls=0;
 fixRoutes(app,store,()=>info,async()=>{calls++;throw Error();});
 for(const payload of [{items:[item]},{items:[item],review:false},
  ...[['First'],['First','First'],['First','Other'],[...repositories,'Other']].map(repositories=>({items:[{...item,repositories}],review:true}))]){
  const res=await app.inject({method:'POST',url:base,payload});
  assert.ok([400,409].includes(res.statusCode),res.body);
 }
 assert.equal(store.records('issue-fix').length,0);
 assert.equal(calls,0);
});

async function git(cwd:string,...args:string[]){
 const result=await runProcess(['git',...args],cwd,10000);
 assert.equal(result.exitCode,0,result.output);
 return result.output.trim();
}

async function fixture(t:TestContext,scenario:'java'|'translation'='java',source:FixInput=info,design?:{scope:string}){
 const root=await mkdtemp(join(tmpdir(),'issue-multi-')),app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();await rm(root,{recursive:true,force:true});});
 store.putRecord('auto-ut-report-config','main',{config:{username:'w00000001',workspaceRoot:root}});
 const heads=new Map<string,string>(),clones:string[]=[],analyses:string[]=[],checks:string[]=[],actions:string[]=[];
 const hooks:{afterCheck?:()=>Promise<void>}={};
 async function advance(name:string,path:string,text:string){
  const origin=join(root,name);
  await writeFile(join(origin,path),text);
  await git(origin,'add','--',path);
  await git(origin,'-c','user.email=test@example.org','-c','user.name=test','commit','-m','update '+path);
  heads.set(name,await git(origin,'rev-parse','HEAD'));
 }
 const prompts:string[]=[];
 const ticket=scenario==='translation'?{...info,title:'英文引导语翻译错误',context:'根据中文“检查连接”修正英文为 '+after.split('=')[1]}:source;
 for(const name of repositories){
  const origin=join(root,name);
  await mkdir(dirname(join(origin,src)),{recursive:true});
  await writeFile(join(origin,src),original);
  await writeFile(join(origin,'pom.xml'),'<project/>');
  await mkdir(dirname(join(origin,independent)),{recursive:true});
  await writeFile(join(origin,independent),'class Other {}');
  if(scenario==='translation'&&name==='Second'){
   await mkdir(dirname(join(origin,english)),{recursive:true});
   await writeFile(join(origin,'.gitattributes'),'*.properties text eol=lf\n');
   await writeFile(join(origin,english),enText);
   await writeFile(join(origin,chinese),zhText);
  }
  await git(origin,'init','-b','main');
  await git(origin,'add','.');
  await git(origin,'-c','user.email=test@example.org','-c','user.name=test','commit','-m',name);
  heads.set(name,await git(origin,'rev-parse','HEAD'));
 }
 fixRoutes(app,store,()=>ticket,async(args,cwd,timeout,_file,_line,input)=>{
  if(args[0]==='pi'){
   analyses.push(cwd);
   assert.ok(input);
   prompts.push(input);
   assert.deepEqual(args.slice(-2),['--tools','read,grep,find,ls,report_progress']);
   for(const name of repositories){
    assert.ok(input.includes(name));
    assert.equal(await readFile(join(cwd,name,src),'utf8'),original);
   }
   const repository=analyses.length===1?'Second':'First';
   if(scenario==='translation'){
    assert.ok(input.includes(after.split('=')[1]!)&&input.includes('properties')&&input.includes('\\u68C0\\u67E5\\u8FDE\\u63A5'));
    assert.equal(await readFile(join(cwd,repository,english),'utf8'),enText);
    return {exitCode:0,output:JSON.stringify({repository,cause:'英文引导语误译',solution:'修正英文引导语',design,
     basis:['First/'+src,'Second/'+english,'Second/'+chinese],
     edits:[{path:english,before,after}]})};
   }
   return {exitCode:0,output:JSON.stringify({repository,cause:'默认值错误',solution:'改为 2',edits:[
    {path:src,before:'a=1',after:'a=2'},{path:ut,before:'',after:'class DemoTest { @Test void test(){assertEquals(2,new Demo().a);} }'}
   ]})};
  }
  if(args[0]==='mvn'&&args.includes('test-compile')){assert.equal(basename(cwd),'Second');actions.push('compile');return {exitCode:0,output:''};}
  if(args[0]==='mvn'||args[0]==='npm'){checks.push(cwd);return {exitCode:1,output:'private-output'};}
  if(scenario==='translation'&&args[1]==='mr'){
   assert.equal(basename(cwd),'Second');
   if(args[2]==='upload')actions.push('upload');
   return {exitCode:0,output:JSON.stringify({iid:9,web_url:'https://szv.codehub.huawei.com/o/Second/merge_requests/9',state:'opened',
    source_branch:await git(cwd,'branch','--show-current'),target_branch:'main',title:ticket.title,e2e_issues:[{id:item.id,title:ticket.title}]})};
  }
  assert.equal(args[0],'git');
  if(args[1]==='clone'){
   const name=args.at(-1)!,url=args.at(-2)!;
   assert.ok(repositories.includes(name));
   clones.push(url);
   await git(cwd,...args.slice(1,-2),join(root,name),name);
   await git(join(cwd,name),'remote','set-url','origin',url);
   if(scenario==='translation'&&name==='Second'){
    await git(join(cwd,name),'config','user.email','test@example.org');
    await git(join(cwd,name),'config','user.name','test');
   }
   return {exitCode:0,output:''};
  }
  if(args[1]==='ls-remote')return {exitCode:0,output:args.includes('--heads')?'':heads.get(basename(cwd))+'\trefs/heads/main\n'};
  if(args[1]==='fetch'){
   assert.ok(args.includes('origin'));
   return runProcess(args.map(arg=>arg==='origin'?join(root,basename(cwd)):arg),cwd,timeout);
  }
  if(scenario==='translation'&&args[1]==='diff'&&args.includes('--cached')&&args.includes('--check')){
   assert.equal(await git(cwd,'diff','--cached','--name-only'),english);
   actions.push('check');
   await hooks.afterCheck?.();
  }
  if(args[1]==='commit')actions.push('commit');
  assert.ok(['branch','rev-parse','status','remote','switch','add','diff','write-tree','commit','show','merge-base','ls-tree'].includes(args[1]!));
  return runProcess(args,cwd,timeout);
 });
 async function wait(){
  for(let i=0;i<1000;i++){
   const reply=await app.inject(base);
   assert.doesNotMatch(reply.body,/ssh:\/\/|private-context|private-output|assertEquals/);
   const {runs}=reply.json<{runs:Run[]}>();
   assert.equal(runs.length,1);
   if(!['排队中','分析中','执行中'].includes(runs[0]!.state))return runs[0]!;
   await delay(20);
  }
  throw Error('等待跨仓分析超时');
 }
 const started=await app.inject({method:'POST',url:base,payload:{items:[item],review:true}});
 assert.equal(started.statusCode,200,started.body);
 const run=await wait(),parent=dirname(run.dir);
 assert.equal(run.state,'待确认',run.message);
 assert.deepEqual(run.repositories,repositories);
 assert.deepEqual(clones.sort(),dependencies.map(d=>d.url).sort());
 assert.deepEqual(analyses,[parent]);
 assert.equal(run.repo,'Second');
 assert.equal(basename(run.dir),'Second');
 assert.deepEqual(run.plan?.files,scenario==='translation'?[english]:[src,ut]);
 assert.equal(run.plan?.baseSha,heads.get('Second'));
 for(const name of repositories)assert.equal(await git(join(parent,name),'status','--porcelain'),'');
 const request=(action:string,version:number)=>app.inject({method:'POST',url:base+'/'+run.seq+'/'+action,
  payload:action==='revise'?{version,note:'补充边界条件，请重新核对调用方'}:{version}});
 const approve=async(version=1)=>{
  const response=await request('approve',version);
  assert.equal(response.statusCode,200,response.body);
  return wait();
 };
 const input=async()=>(await app.inject(base+'/'+run.seq+'/input')).json();
 return {parent,heads,checks,approve,request,wait,analyses,input,actions,prompts,advance,hooks};
}

test('多仓定位完整传入单据、信息初判和两张长截图摘要，分类字段不挤占截图文案的转义搜索提示',async t=>{
 const title='连接向导无法进入下一步',detail='测试环境中打开连接向导。\n选择演示设备后点击下一步，界面没有响应。';
 const result={分类:'功能单',置信度:'高',理由:'向导未响应',分析依据:['详情描述了操作步骤'],方案:'核对按钮的启用条件',
  信息初判:{发生环境:{状态:'已提供',说明:'详情 · 测试环境'},详情截图:{状态:'清晰',说明:'图 1 清晰，图 2 清晰'}}};
 const notes=['清晰度：清晰\n'+'设备列表中选中了一行，右侧显示设备详情。'.repeat(65)+'图一末尾显示状态正常。',
  '清晰度：清晰\n'+'向导下方出现灰色按钮，未显示错误信息。'.repeat(65)+'图二末尾按钮文案为“检查连接”。'];
 const images={status:'已识别 2 张',notes};
 const context=JSON.stringify({title,detail,ai:{category:{result},images}});
 const {prompts}=await fixture(t,'java',{title,detail,context,dependencies,images:{...images,items:[{state:'recognized'},{state:'recognized'}]}});
 const prompt=prompts[0]!;
 const lines=prompt.split('\n').filter(line=>line.startsWith('{')&&line.includes('"单据":'));
 assert.equal(lines.length,1);
 const data=z.object({单据:z.unknown(),截图摘要:z.unknown()}).parse(JSON.parse(lines[0]!));
 assert.deepEqual(data.单据,{title,detail,ai:{category:{result}}});
 assert.deepEqual(data.截图摘要,{状态:images.status,逐图:[
  {序号:1,状态:'已识别',摘要:notes[0]},{序号:2,状态:'已识别',摘要:notes[1]}
 ]});
 assert.ok(prompt.includes('\\u68C0\\u67E5\\u8FDE\\u63A5'));
});

test('所有关联仓只读分析生成一个方案，确认后仅写入并验证定位的仓库',async t=>{
 const {parent,checks,approve}=await fixture(t);
 const run=await approve();
 assert.equal(run.state,'UT 失败',run.message);
 assert.deepEqual(checks,[join(parent,'Second')]);
 assert.equal(await readFile(join(parent,'Second',src),'utf8'),'class Demo {int a=2;}');
 assert.match(await readFile(join(parent,'Second',ut),'utf8'),/assertEquals/);
 assert.equal(await git(join(parent,'First'),'branch','--show-current'),'main');
 assert.equal(await git(join(parent,'First'),'status','--porcelain'),'');
});

test('跨仓定位英文资源，确认后仅校验和提交一行翻译，只构建目标服务且不新增 UT，只上传一次 MR',async t=>{
 const {parent,heads,checks,approve,analyses,actions}=await fixture(t,'translation');
 const dir=join(parent,'Second'),other=join(parent,'First');
 assert.deepEqual(actions,[]);
 assert.equal(await readFile(join(dir,english),'utf8'),enText);
 const done=await approve();
 assert.equal(done.state,'已创建 MR',done.message);
 assert.match(done.tests,/资源|文案|翻译|静态/);
 assert.match(done.url,/merge_requests\/9$/);
 assert.deepEqual(analyses,[parent]);
 assert.deepEqual(checks,[]);
 assert.deepEqual(actions,['check','compile','commit','upload']);
 assert.equal(await git(dir,'rev-parse','HEAD^'),heads.get('Second'));
 assert.equal(await git(dir,'diff','--numstat','HEAD^','HEAD'),'1\t1\t'+english);
 assert.equal(await readFile(join(dir,english),'utf8'),enText.replace(before,after));
 assert.equal(await readFile(join(dir,chinese),'utf8'),zhText);
 assert.equal(await git(dir,'status','--porcelain'),'');
 assert.equal(await git(other,'rev-parse','HEAD'),heads.get('First'));
 assert.equal(await git(other,'branch','--show-current'),'main');
 assert.equal(await git(other,'status','--porcelain'),'');
});

for(const changed of [['First'],['Second'],repositories])test('无关快进时从目标仓最新提交建分支，保留辅助仓工作区且只上传一次 · '+changed.join('+'),async t=>{
 const {parent,heads,advance,approve,actions,analyses}=await fixture(t,'translation');
 const old=new Map(heads),dir=join(parent,'Second'),other=join(parent,'First');
 for(const name of changed)await advance(name,independent,'class Other { int value=2; }');
 const done=await approve();
 assert.equal(done.state,'已创建 MR',done.message);
 assert.deepEqual(analyses,[parent]);
 assert.deepEqual(actions,['check','compile','commit','upload']);
 assert.equal(done.plan?.baseSha,old.get('Second'));
 assert.equal(await git(dir,'rev-parse','HEAD^'),heads.get('Second'));
 assert.equal(await git(dir,'diff','--name-only','HEAD^','HEAD'),english);
 assert.equal(await readFile(join(dir,english),'utf8'),enText.replace(before,after));
 assert.equal(await git(other,'rev-parse','HEAD'),old.get('First'));
 assert.equal(await git(other,'branch','--show-current'),'main');
 for(const name of repositories)assert.equal(await git(join(parent,name),'status','--porcelain'),'');
});

test('仅详细设计引用的文件也参与审批时的远端核对',async t=>{
 const {advance,approve,actions}=await fixture(t,'translation',info,{scope:'调用方 Other.java 依赖这个翻译键'});
 await advance('First',independent,'class Other { int value=2; }');
 const run=await approve();
 assert.match(run.message,/First 远端目标分支已变化/);
 assert.deepEqual(actions,[]);
});

test('调整方案不能拿上次的依据放行新分析范围',async t=>{
 const {parent,advance,request,wait,analyses,actions}=await fixture(t,'translation');
 await advance('First',independent,'class Other { int value=2; }');
 assert.equal((await request('revise',1)).statusCode,200);
 const result=await wait();
 assert.match(result.message,/First 远端目标分支已变化/);
 assert.deepEqual(analyses,[parent]);
 assert.deepEqual(actions,[]);
});

for(const [name,path,change] of [
 ['First',src,'class Demo {int a=5;}'],
 ['Second',english,enText+'new.key=extra\n'],
 ['Second',chinese,zhText+'new.key=extra\n']
] as const)test('远端快进触及方案依据或待改文件时停止，保持所有仓库原样 · '+name+'/'+path,async t=>{
 const {parent,heads,advance,approve,actions,analyses}=await fixture(t,'translation');
 const old=new Map(heads);
 await advance(name,path,change);
 const stopped=await approve();
 assert.equal(stopped.state,'失败',stopped.message);
 assert.ok(stopped.message.includes(name),stopped.message);
 assert.deepEqual(analyses,[parent]);
 assert.deepEqual(actions,[]);
 for(const repo of repositories){
  const dir=join(parent,repo);
  assert.equal(await git(dir,'rev-parse','HEAD'),old.get(repo));
  assert.equal(await git(dir,'branch','--show-current'),'main');
  assert.equal(await git(dir,'status','--porcelain'),'');
 }
});

test('无关快进通过后，验证期间目标仓再次变化则停止提交及上传',async t=>{
 const {parent,heads,advance,approve,actions,hooks}=await fixture(t,'translation');
 await advance('Second',independent,'class Other { int value=2; }');
 const verified=heads.get('Second');
 hooks.afterCheck=()=>advance('Second',english,enText+'new.key=extra\n');
 const stopped=await approve();
 assert.equal(stopped.state,'失败',stopped.message);
 assert.notEqual(heads.get('Second'),verified);
 assert.equal(await git(join(parent,'Second'),'rev-parse','HEAD'),verified);
 assert.deepEqual(actions,['check','compile']);
});

for(const [scenario,description] of [
 ['java','缺少结构化依据时辅助仓远端快进仍拒绝执行'],
 ['translation','辅助仓拉取结果与远端查询不一致时拒绝执行']
] as const)test(description+'，不切换分支或写入任何仓库',async t=>{
 const {parent,advance,heads,checks,approve}=await fixture(t,scenario);
 if(scenario==='java')await advance('First',independent,'class Other { int value=2; }');
 else heads.set('First','f'.repeat(40));
 const run=await approve();
 assert.equal(run.state,'失败',run.message);
 assert.match(run.message,/远端|基线/);
 assert.deepEqual(checks,[]);
 for(const name of repositories){
  assert.equal(await git(join(parent,name),'branch','--show-current'),'main');
  assert.equal(await git(join(parent,name),'status','--porcelain'),'');
 }
});

test('调整方案重新核对全部仓库，定位变化后旧版本不能批准',async t=>{
 const {parent,heads,checks,request,wait,approve,analyses,input}=await fixture(t);
 assert.deepEqual(await input(),{input:{title:info.title,detail:'',note:''}});
 assert.equal((await request('revise',1)).statusCode,200);
 const next=await wait();
 assert.equal(next.state,'待确认',next.message);
 assert.deepEqual(analyses,[parent,parent]);
 assert.equal(next.repo,'First');
 assert.deepEqual(await input(),{input:{title:info.title,detail:'',note:'补充边界条件，请重新核对调用方'}});
 assert.equal(next.plan?.version,2);
 assert.equal(next.plan?.baseSha,heads.get('First'));
 assert.equal((await request('approve',1)).statusCode,409);
 for(const name of repositories)assert.equal(await git(join(parent,name),'status','--porcelain'),'');
 const run=await approve(2);
 assert.equal(run.state,'UT 失败',run.message);
 assert.deepEqual(checks,[join(parent,'First')]);
 assert.equal(await git(join(parent,'Second'),'status','--porcelain'),'');
});

test('任一关联仓拉取失败时标明仓名，不用不完整的代码生成方案',async t=>{
 const root=await mkdtemp(join(tmpdir(),'issue-checkout-')),app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();await rm(root,{recursive:true,force:true});});
 store.putRecord('auto-ut-report-config','main',{config:{username:'w00000001',workspaceRoot:root}});
 const commands:string[][]=[];
 fixRoutes(app,store,()=>info,async args=>{
  commands.push([...args]);
  return {exitCode:args.at(-1)==='First'?0:128,output:'private-output'};
 });
 const started=await app.inject({method:'POST',url:base,payload:{items:[item],review:true}});
 assert.equal(started.statusCode,200,started.body);
 for(let i=0;i<250;i++){
  const response=await app.inject(base);
  assert.doesNotMatch(response.body,/private-output|ssh:\/\//);
  const run=response.json<{runs:(Run&{diagnostic?:{code:string}})[]}>().runs[0]!;
  if(run.state==='失败'){
   assert.equal(run.diagnostic?.code,'CHECKOUT_FAILED');
   assert.match(run.message,/Second/);
   assert.equal(run.plan,undefined);
   assert.deepEqual(commands.map(args=>[args[0],args[1],args.at(-1)]),repositories.map(name=>['git','clone',name]));
   return;
  }
  await delay(20);
 }
 assert.fail('等待拉取失败超时');
});

test('跨仓方案确认时检测到额外目录，停止执行',async t=>{
 const {parent,checks,approve}=await fixture(t);
 await mkdir(join(parent,'Extra'));
 const run=await approve();
 assert.equal(run.state,'失败');
 assert.match(run.message,/仓库范围已变化/);
 assert.deepEqual(checks,[]);
 for(const name of repositories)assert.equal(await git(join(parent,name),'status','--porcelain'),'');
});
