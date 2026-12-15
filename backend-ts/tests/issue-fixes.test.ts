import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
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
 store.putRecord('auto-ut-report-config','main',{config:{workspaceRoot:root}});
 const base='/api/issues/runs',id='DTS10001';
 let fail=true,uploads=0,linked=false,title='old';
 try{
  await mkdir(join(root,'src/main/java'),{recursive:true});
  await writeFile(join(root,src),'class Demo {int a=1;}');
  await git(root,'init','-b','main');await git(root,'add','src');
  await git(root,'-c','user.email=demo@example.com','-c','user.name=test','commit','-m','initial');
  fixRoutes(app,store,()=>({title:'修复错误',context:'test'}),async(args,cwd,timeout)=>{
   const ok=(value:unknown)=>({exitCode:0,output:JSON.stringify(value)});
   if(args[0]==='git'&&args[1]==='clone'){
    await git(cwd,...args.slice(1,-2),root,'Demo');
    const dir=join(cwd,'Demo');
    await git(dir,'remote','set-url','origin',args.at(-2)!);
    await git(dir,'config','user.email','test@example.com');await git(dir,'config','user.name','test');
    return ok({});
   }
   if(args[0]==='git')return runProcess(args,cwd,timeout);
   if(args[0]==='pi')return ok({cause:'初始值错误',solution:'使用 2',edits:[
    {path:src,before:'a=1',after:'a=2'},{path:ut,before:'',after:'class DemoTest { @Test void test(){assertEquals(2,new Demo().a);} }'}
   ]});
   if(args[0]==='mvn'){
    if(fail)return {exitCode:1,output:'failed'};
    const dir=join(cwd,'target/surefire-reports');
    await mkdir(dir,{recursive:true});await writeFile(join(dir,'TEST-DemoTest.xml'),'<testsuite><testcase classname="DemoTest" name="test"/></testsuite>');
    return ok({});
   }
   const mr={iid:7,web_url:'https://szv.codehub.huawei.com/o/Demo/merge_requests/7',state:'opened',target_branch:'main',source_branch:await git(cwd,'branch','--show-current'),title,e2e_issues:linked?[{id,title:'修复错误'}]:[]};
   if(args[2]==='upload'){uploads++;return {exitCode:1,output:''};}
   if(args[2]==='list')return ok([mr]);
   if(args.includes('--e2e-issues'))linked=true;
   if(args.includes('--title'))title='修复错误';
   return ok(mr);
  });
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
  assert.equal((await post(base,{items:[item]})).statusCode,200);
  const first=await wait();
  assert.equal(first.state,'UT 失败',first.message);assert.equal(uploads,0);
  fail=false;
  assert.equal((await post(base+'/'+first.seq+'/retry',{})).statusCode,200);
  const second=await wait();
  assert.equal(second.state,'已创建 MR',second.message);
  assert.notEqual(first.dir,second.dir);assert.equal(uploads,1);assert.equal(linked,true);assert.equal(title,'修复错误');
  assert.equal(await git(second.dir,'log','-1','--format=%s'),'[DTS10001][fix] 修复错误');
  assert.equal(await git(second.dir,'show','HEAD:'+src),'class Demo {int a=2;}');
  assert.match(second.url,/merge_requests\/7$/);
 }finally{await app.close();store.close();await rm(root,{recursive:true,force:true});}
});

test('Jest 定向和全量均需包含新增用例，越界编辑拒绝落盘',async()=>{
 const {editCode,verify}=await import('../src/modules/issues/fix-code.js');
 const root=await mkdtemp(join(tmpdir(),'fix-js-')),dir=join(root,'repo');
 try{
  await mkdir(join(dir,'website'),{recursive:true});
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
  },{paths:[],tests:['src/test/java/DemoTest.java'],js:false,cause:'',solution:''}),/全量回归/);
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
