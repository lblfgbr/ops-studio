import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {lstat,mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join,resolve} from 'node:path';
import {test,type TestContext} from 'node:test';
import {zipSync} from 'fflate';
import {TaskStore} from '../src/platform/store.js';
import {createRunDirectory,prepareRunRemoval} from '../src/modules/issues/fix-workspace.js';
import {cleanupLogInputs,expandLogs} from '../src/modules/issues/log-workspace.js';
import type {RunOwner} from '../src/modules/osmu/jobs.js';

const owner:RunOwner={id:'DTS123456',seq:'012345abcdef',workspaceVersion:2};
const signal=new AbortController().signal;
const bytes=Buffer.from(zipSync({'pod/app.log':Buffer.from('original')}));
const archive={service:'api',read:async()=>bytes};

async function fixture(t:TestContext){
 const root=await realpath(await mkdtemp(join(tmpdir(),'issue-log-workspace-')));
 const previous=process.env.OPS_ISSUE_WORKSPACE,database=join(root,'tasks.sqlite');
 let store=new TaskStore(database);
 process.env.OPS_ISSUE_WORKSPACE=root;
 t.after(async()=>{
  if(previous===undefined)delete process.env.OPS_ISSUE_WORKSPACE;
  else process.env.OPS_ISSUE_WORKSPACE=previous;
  store.close();
  await rm(root,{recursive:true,force:true});
 });
 const run=createRunDirectory(store,owner);
 const code=join(run,'code'),logs=join(run,'logs',randomUUID());
 await mkdir(code);await mkdir(logs,{recursive:true});
 await writeFile(join(code,'keep'),'code');
 await writeFile(join(logs,'0.zip'),bytes);
 const restart=()=>{store.close();store=new TaskStore(database);return store;};
 return {store,run,code,logs,restart};
}

test('每轮只暴露当前目录和统计，读取失败计入跳过，清理时保留其它轮次、代码和原包',async t=>{
 const {store,run,code,logs}=await fixture(t);
 const first=await expandLogs(store,owner,[archive,{service:'missing',read:async()=>{throw Error('unavailable');}}],signal,1);
 const second=await expandLogs(store,owner,[archive],signal);
 const input=first.input(code),path=resolve(code,input.目录),other=resolve(code,second.input(code).目录);
 assert.notEqual(path,other);
 assert.equal(join(run,basename(path)),path);
 assert.deepEqual(input,{目录:'../'+basename(path),服务:[{service:'api',files:1}],文件数:1,跳过数:2});
 assert.equal(input.跳过数,first.skipped);
 assert.ok(first.contains(code,input.目录+'/api/pod/app.log'));
 assert.ok(first.contains(code,input.目录+'\\api\\pod\\app.log'));
 for(const outside of [other,path+'-other',input.目录+'/../code',logs])assert.ok(!first.contains(code,outside));
 if(process.platform!=='win32')assert.equal((await lstat(join(path,'api/pod/app.log'))).mode&0o222,0);
 await first.remove();
 assert.equal(await readFile(join(other,'api/pod/app.log'),'utf8'),'original');
 await second.remove();
 assert.deepEqual((await readdir(run)).sort(),['code','logs']);
 assert.equal(await readFile(join(code,'keep'),'utf8'),'code');
 assert.deepEqual(await readFile(join(logs,'0.zip')),bytes);
});

test('启动前取消不读原包，处理第二个服务时取消会清理已解压的文件',async t=>{
 const {store,run}=await fixture(t);
 const controller=new AbortController();
 let reads=0,partial=false;
 const next={service:'other',async read(){
  reads++;
  const dir=(await readdir(run)).find(name=>name.startsWith('log-input-'));
  partial=!!dir&&await readFile(join(run,dir,'api/pod/app.log'),'utf8')==='original';
  controller.abort();
  throw Error('cancelled');
 }};
 await assert.rejects(expandLogs(store,owner,[next],AbortSignal.abort()),{name:'AbortError'});
 assert.equal(reads,0);
 await assert.rejects(expandLogs(store,owner,[archive,next],controller.signal),{name:'AbortError'});
 assert.equal(reads,1);assert.ok(partial);
 assert.deepEqual((await readdir(run)).sort(),['code','logs']);
});

test('任务身份不符时拒绝解压，任务父目录替换后即使解压目录未变也不递归删除',async t=>{
 const {store,run}=await fixture(t);
 await assert.rejects(expandLogs(store,{...owner,id:'DTS654321'},[archive],signal));
 const result=await expandLogs(store,owner,[archive],signal);
 const dir=resolve(run,result.input(run).目录);
 await rename(run,run+'-old');
 await mkdir(run);
 await rename(join(run+'-old',basename(dir)),dir);
 await assert.rejects(result.remove());
 await assert.rejects(expandLogs(store,owner,[archive],signal));
 assert.equal(await readFile(join(dir,'api/pod/app.log'),'utf8'),'original');
});

test('解压目录被替换后不清理同名目录或链接指向的文件',async t=>{
 const {store,run,logs}=await fixture(t);
 const result=await expandLogs(store,owner,[archive],signal);
 const dir=resolve(run,result.input(run).目录);
 await rename(dir,dir+'-old');
 await mkdir(dir);
 await writeFile(join(dir,'keep'),'unrelated');
 await assert.rejects(result.remove());
 assert.equal(await readFile(join(dir,'keep'),'utf8'),'unrelated');
 if(process.platform!=='win32'){
  await rename(dir,dir+'-new');
  await symlink(logs,dir);
  await assert.rejects(result.remove());
  assert.ok((await lstat(dir)).isSymbolicLink());
  assert.deepEqual(await readFile(join(logs,'0.zip')),bytes);
 }
});

test('重启清理只删除已登记且身份未变的解压目录，保留原包和代码',async t=>{
 const {store,run,code,logs,restart}=await fixture(t);
 await expandLogs(store,owner,[archive],signal);
 assert.throws(()=>prepareRunRemoval(store,owner),{statusCode:409});
 const reopened=restart();
 assert.equal(await cleanupLogInputs(reopened),0);
 assert.equal(await cleanupLogInputs(reopened),0);
 assert.ok(prepareRunRemoval(reopened,owner));
 assert.deepEqual((await readdir(run)).sort(),['code','logs']);
 assert.equal(await readFile(join(code,'keep'),'utf8'),'code');
 assert.deepEqual(await readFile(join(logs,'0.zip')),bytes);
});

test('重启时不接管同名替换目录和未登记的 log-input 目录，整任务删除也不能绕过',async t=>{
 const {store,run,restart}=await fixture(t);
 const result=await expandLogs(store,owner,[archive],signal);
 const dir=resolve(run,result.input(run).目录),untracked=join(run,'log-input-'+randomUUID());
 await rename(dir,run+'-original');
 for(const path of [dir,untracked]){
  await mkdir(path);
  await writeFile(join(path,'keep'),'unrelated');
 }
 const reopened=restart();
 assert.equal(await cleanupLogInputs(reopened),1);
 assert.throws(()=>prepareRunRemoval(reopened,owner),{statusCode:409});
 for(const path of [dir,untracked])assert.equal(await readFile(join(path,'keep'),'utf8'),'unrelated');
});
