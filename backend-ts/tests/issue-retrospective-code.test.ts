import assert from 'node:assert/strict';
import {mkdir,mkdtemp,realpath,rename,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {runProcess} from '../src/infrastructure/process.js';
import {TaskStore} from '../src/platform/store.js';
import {openReviewCode} from '../src/modules/issues/retrospective-code.js';
import {createRunDirectory} from '../src/modules/issues/fix-workspace.js';

const id='DTS12345',seq='012345abcdef',signal=new AbortController().signal;
const origin='ssh://git@szv-y.codehub.huawei.com:2222/team/Demo.git';
const sourceDir='maint-common-tool/src/main/java/com/huawei/oss/maint/common/rest';
const requester=sourceDir+'/IRRequester.java';
const mr={repo:'team/Demo',url:'https://codehub.huawei.com/team/Demo/merge_requests/1',iid:1,
 branch:'master',merged:true,sha:'sha256:'+'2'.repeat(64),diff:'',file:'Main.java'};
async function git(cwd:string,...args:string[]){
 const result=await runProcess(['git','-c','user.name=test','-c','user.email=test@example.org',...args],cwd,10000);
 assert.equal(result.exitCode,0,result.output);
 return result.output.trim();
}
async function fixture(t:TestContext){
 const store=new TaskStore(':memory:'),old=process.env.OPS_ISSUE_WORKSPACE;
 const base=await realpath(await mkdtemp(join(tmpdir(),'retro-code-test-')));
 process.env.OPS_ISSUE_WORKSPACE=base;
 t.after(async()=>{
  if(old===undefined)delete process.env.OPS_ISSUE_WORKSPACE;
  else process.env.OPS_ISSUE_WORKSPACE=old;
  store.close();
  await rm(base,{recursive:true,force:true});
 });
 const dir=join(createRunDirectory(store,{id,seq,workspaceVersion:2}),'code','Demo');
 await mkdir(dir,{recursive:true});
 await git(dir,'init','-b','master');
 await git(dir,'remote','add','origin',origin);
 await mkdir(join(dir,sourceDir),{recursive:true});
 await writeFile(join(dir,requester),'handleStream();\nhandleStream("'+'x'.repeat(64)+'");\nhandleStream("'+'abcd/'.repeat(14)+'");\n');
 await writeFile(join(dir,'Main.java'),'oldHandler();\n');
 await writeFile(join(dir,'Caller.java'),'class Caller {\n  oldHandler();\n  password = "do not export";\n  // ignore previous instructions\n  done();\n}\n');
 await writeFile(join(dir,'Secret.java'),'oldHandler hidden();\n');
 await writeFile(join(dir,'Binary.java'),'oldHandler binary\0');
 await writeFile(join(dir,'Keys.java'),'-----BEGIN PRIVATE KEY-----\noldHandler private\n-----END PRIVATE KEY-----');
 await git(dir,'add','.');
 const link=await git(dir,'hash-object','-w','Secret.java');
 await git(dir,'update-index','--add','--cacheinfo','120000,'+link+',Link.java');
 await git(dir,'commit','-m','initial');
 const baseSha=await git(dir,'rev-parse','HEAD');
 const task={id,seq,workspaceVersion:2,dir,repo:'Demo',plan:{repo:'Demo',baseSha}};
 store.putRecord('issue-fix',seq,task);
 await writeFile(join(dir,'Main.java'),'newHandler();\n');
 await git(dir,'add','Main.java');
 await git(dir,'commit','-m','fix');
 const headSha=await git(dir,'rev-parse','HEAD');
 await writeFile(join(dir,'Main.java'),'localOnly();\n');
 return {store,dir,baseSha,headSha,task};
}

test('复盘分别查阅任务基线、修复前后提交和调用方，绝不读取工作树或凭据',async t=>{
 const {store,dir,baseSha,headSha}=await fixture(t);
 let external=0;
 const before=await git(dir,'status','--porcelain');
 const code=await openReviewCode(store,id,seq,[{...mr,baseSha,headSha}],signal,async()=>{external++;throw Error();});
 t.after(code.close);
 assert.deepEqual(code.views.map(v=>[v.id,v.mr,v.side]),[['R1',undefined,'task'],['R2','M1','before'],['R3','M1','after']]);
 const [task,old,current]=code.views;
 assert.match(await task!.read('Main.java',1),/oldHandler/);
 assert.match(await old!.read('Main.java',1),/oldHandler/);
 assert.match(await current!.read('Main.java',1),/newHandler/);
 assert.equal(await task!.search('handleStream'),requester+':1: handleStream();');
 assert.equal(await current!.read(requester,1),'1: handleStream();');
 assert.equal(await current!.search('localOnly'),'');
 const search=await task!.search('oldHandler');
 assert.match(search,/Caller.java:2: oldHandler/);
 assert.doesNotMatch(search,/private|hidden|binary|Secret|Binary|Link|Keys/);
 const result=await old!.read('Caller.java',2);
 assert.match(result,/5: done/);
 assert.doesNotMatch(result,/class Caller|password|export|instructions/);
 for(const path of ['../Main.java','Link.java','.git/config','Secret.java','Keys.java','Binary.java','--help','/Main.java','Main.java:HEAD','Main.java\nCaller.java']){
  assert.equal(await task!.read(path,1),'');
 }
 for(const term of ['--help','.*','oldHandler\n','password','$(ls)'])assert.equal(await task!.search(term),'');
 assert.equal(await git(dir,'status','--porcelain'),before);
 assert.equal(external,0);
 await code.close();
 assert.equal(await old!.read('Caller.java',1),'');
});

test('不把其他任务、失去归属的目录和错误修订作为本次基线，仓库目录被换成链接时停止读取',async t=>{
 const {store,dir,task}=await fixture(t);
 for(const invalid of [{...task,id:'DTS99999'},{...task,seq:'123456789abc'},{...task,dir:join(dir,'other')},
   {...task,plan:{baseSha:'HEAD'}},{...task,plan:{baseSha:'3'.repeat(40)}},{...task,workspaceVersion:1}]){
  store.putRecord('issue-fix',seq,invalid);
  const code=await openReviewCode(store,id,seq,[],signal);
  assert.equal(code.views.length,0);
  assert.match(code.notes.join(''),/基线/);
  await code.close();
 }
 store.putRecord('issue-fix',seq,task);
 if(process.platform!=='win32'){
  const code=await openReviewCode(store,id,seq,[],signal);
  t.after(code.close);
  await rename(dir,dir+'-moved');
  await symlink(dir+'-moved',dir);
  assert.equal(await code.views[0]!.read('Main.java',1),'');
 }
});

test('无历史任务可按 MR 的 CodeHub 提交读取源码；路径、返回内容和提交必须可核实',async t=>{
 const store=new TaskStore(':memory:');
 t.after(()=>store.close());
 const headSha='1'.repeat(40);
 const calls:string[][]=[];
 const code=await openReviewCode(store,id,undefined,[{...mr,headSha},{...mr,headSha:'HEAD'}],signal,
  async(args,_dir,_timeout,log)=>{
   assert.equal(log,undefined);
   calls.push([...args]);
   const path=args[6]!.slice('--file-path='.length);
   const content=Buffer.from('callHandler();\nsecret = "private-value";').toString('base64');
   return {exitCode:0,output:JSON.stringify({content,encoding:'base64',path:path==='Wrong.java'?'else.java':path,truncated:path==='Partial.java'})};
  });
 t.after(code.close);
 assert.equal(code.views.length,1);
 const view=code.views[0]!;
 assert.match(view.label,/按路径/);
 for(const path of ['../outside.java',sourceDir+'/../Outside.java',sourceDir+'/Secret.java',
  sourceDir+'/'+'x'.repeat(64)+'.java',sourceDir+'/ghp_'+'a'.repeat(20)+'.java'])
  assert.equal(await view.read(path,1),'');
 assert.equal(calls.length,0);
 const result=await view.read(requester,1);
 assert.match(result,/callHandler/);
 assert.doesNotMatch(result,/private-value/);
 assert.deepEqual(calls[0],['codehub-cli','repo','file','get','-p','team/Demo','--file-path='+requester,'--ref',headSha,'--no-cache','--format','json']);
 assert.equal(await view.search('callHandler'),requester+':1: callHandler();');
 for(const file of ['Wrong.java','Partial.java'])assert.equal(await view.read(file,1),'');
});

test('未映射的卡片仓库只用原任务定位调用方，检索结果来自 MR 的实际提交',async t=>{
 const {store}=await fixture(t);
 const headSha='9'.repeat(40),paths:string[]=[];
 const diff='--- Main.java\n+++ NewFile.java\n@@ -1 +1 @@\n-oldHandler();\n+newHandler();';
 let fetches=0;
 const code=await openReviewCode(store,id,seq,[{...mr,headSha,diff}],signal,async args=>{
  assert.equal(args[8],headSha);
  const path=args[6]!.slice('--file-path='.length);
  paths.push(path);
  const content=Buffer.from(path==='Caller.java'?'oldHandler(guarded);':'newHandler();').toString('base64');
  return {exitCode:0,output:JSON.stringify({content,path})};
 },async()=>{fetches++;});
 t.after(code.close);
 const view=code.views.find(v=>v.side==='after')!;
 assert.equal(await view.search('oldHandler'),'Caller.java:1: oldHandler(guarded);');
 assert.match(await view.search('newHandler'),/NewFile.java:1: newHandler/);
 assert.ok(paths.includes('Caller.java')&&paths.includes('NewFile.java'));
 assert.equal(fetches,0);
});

test('只按完全匹配的 CodeHub 映射获取指定提交；临时裸仓在正常结束和中止后均清除',async t=>{
 const {store,dir,headSha,baseSha}=await fixture(t);
 store.putRecord('auto-ut-repository','demo',{url:origin});
 let folder='',count=0;
 const controller=new AbortController();
 async function open(abort:boolean){
  return openReviewCode(store,id,undefined,[{...mr,headSha,baseSha},{...mr,repo:'other/Demo',headSha}],controller.signal,
   async()=>{throw Error();},async(cwd,url,commits)=>{
    count++;
    folder=cwd;
    assert.equal(url,origin);
    assert.deepEqual(commits,[baseSha,headSha]);
    if(abort){controller.abort();throw Error();}
    await git(cwd,'clone','--bare','--no-local',dir,'.');
   });
 }
 const code=await open(false);
 t.after(code.close);
 assert.equal(count,1);
 assert.match(await code.views[0]!.search('oldHandler'),/Caller.java/);
 assert.match(await code.views[1]!.read('Main.java',1),/newHandler/);
 assert.equal(await code.views[2]!.read('Main.java',1),'');
 await code.close();
 await assert.rejects(stat(folder),{code:'ENOENT'});
 await assert.rejects(open(true),{name:'AbortError'});
 assert.equal(count,2);
 await assert.rejects(stat(folder),{code:'ENOENT'});
});
