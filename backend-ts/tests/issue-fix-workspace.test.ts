import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {link,mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,symlink,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test,type TestContext} from 'node:test';
import {TaskStore} from '../src/platform/store.js';
import {checkedRunDirectory,codeDirectory,createRunDirectory,issueWorkspace,prepareRunRemoval,removeRunDirectory,
 restoreRunRemoval,stageRunRemoval} from '../src/modules/issues/fix-workspace.js';

const run={id:'DTS12345',seq:'abcdef012345',workspaceVersion:2};
const denied={statusCode:409};

async function fixture(t:TestContext){
 const store=new TaskStore(':memory:'),previous=process.env.OPS_ISSUE_WORKSPACE;
 const base=await realpath(await mkdtemp(join(tmpdir(),'issue-workspace-')));
 delete process.env.OPS_ISSUE_WORKSPACE;
 t.after(async()=>{
  if(previous===undefined)delete process.env.OPS_ISSUE_WORKSPACE;
  else process.env.OPS_ISSUE_WORKSPACE=previous;
  store.close();
  await rm(base,{recursive:true,force:true});
 });
 assert.equal(issueWorkspace(store),resolve('data/platform/issues'));
 store.putRecord('auto-ut-report-config','main',{config:{workspaceRoot:base}});
 const root=join(base,'issues'),parent=join(root,run.id),path=join(parent,'run-'+run.seq);
 return {store,base,root,parent,path};
}

test('新任务独占创建，复用时核对任务号、单号、配置根及目录身份，保留无标记的历史目录',async t=>{
 const {store,root,base,path}=await fixture(t);
 const legacy={id:run.id,seq:run.seq};
 assert.equal(issueWorkspace(store),root);
 assert.equal(codeDirectory(root,legacy),path);
 assert.equal(codeDirectory(root,run),join(path,'code'));
 await mkdir(path,{recursive:true});
 assert.equal(checkedRunDirectory(store,legacy),undefined);
 assert.equal(prepareRunRemoval(store,legacy),undefined);
 assert.throws(()=>createRunDirectory(store,run),denied);
 assert.throws(()=>prepareRunRemoval(store,run),denied);
 await rename(path,path+'-legacy');
 assert.equal(createRunDirectory(store,run),path);
 assert.equal(createRunDirectory(store,run),path);
 assert.equal(checkedRunDirectory(store,run),path);
 for(const invalid of [{...run,id:'LOCAL123456'},{...run,id:'../other'},{...run,seq:'../../other'}]){
  assert.throws(()=>createRunDirectory(store,invalid),denied);
  assert.throws(()=>prepareRunRemoval(store,invalid),denied);
 }
 process.env.OPS_ISSUE_WORKSPACE=join(base,'other');
 assert.equal(issueWorkspace(store),join(base,'other','issues'));
 assert.throws(()=>prepareRunRemoval(store,run),denied);
 delete process.env.OPS_ISSUE_WORKSPACE;
 await rename(path,path+'-original');
 assert.throws(()=>createRunDirectory(store,run),denied);
 await mkdir(path);
 assert.throws(()=>checkedRunDirectory(store,run),denied);
 assert.throws(()=>prepareRunRemoval(store,run),denied);
});

test('删除先隔离，回滚恢复代码、未完成的检出和日志，提交后只清指定任务',async t=>{
 const {store,parent,path}=await fixture(t);
 const other={...run,seq:'012345abcdef'};
 const sibling=createRunDirectory(store,other);
 createRunDirectory(store,run);
 const job=randomUUID(),archive=join(path,'logs',job),code=join(path,'code','repo');
 await mkdir(code,{recursive:true});
 await mkdir(join(path,'code.partial-'+randomUUID()));
 await mkdir(archive,{recursive:true});
 await writeFile(join(archive,'79.zip'),'data');
 await writeFile(join(code,'source'),'source');
 if(process.platform!=='win32')await symlink(sibling,join(code,'link'));
 const plan=prepareRunRemoval(store,run);
 assert.ok(plan);
 assert.throws(()=>stageRunRemoval(store,plan,[randomUUID()]),denied);
 store.db.exec('BEGIN IMMEDIATE');
 stageRunRemoval(store,plan,[job]);
 assert.equal(checkedRunDirectory(store,run),undefined);
 store.db.exec('ROLLBACK');
 restoreRunRemoval(plan);
 assert.equal(checkedRunDirectory(store,run),path);
 assert.equal(await readFile(join(archive,'79.zip'),'utf8'),'data');
 assert.equal(await readFile(join(code,'source'),'utf8'),'source');
 store.db.exec('BEGIN IMMEDIATE');
 stageRunRemoval(store,plan,[job]);
 store.db.exec('COMMIT');
 await removeRunDirectory(plan);
 assert.deepEqual(await readdir(parent),['run-'+other.seq]);
 assert.equal(checkedRunDirectory(store,other),sibling);
 assert.equal(store.getRecord('issue-fix-workspace',run.seq),undefined);
});

test('从未创建或已移除的目录可以清理记录，预检后出现的目录不接管',async t=>{
 const {store,path}=await fixture(t);
 const none=prepareRunRemoval(store,run);
 stageRunRemoval(store,none);
 await removeRunDirectory(none);
 createRunDirectory(store,run);
 await rm(path,{recursive:true});
 const missing=prepareRunRemoval(store,run);
 await mkdir(path);
 assert.throws(()=>stageRunRemoval(store,missing),denied);
 await rm(path,{recursive:true});
 stageRunRemoval(store,missing);
 assert.equal(store.getRecord('issue-fix-workspace',run.seq),undefined);
});

test('拒绝未知内容、归档硬链接、预检后替换及隔离后替换',async t=>{
 const {store,path}=await fixture(t);
 createRunDirectory(store,run);
 const job=randomUUID(),logs=join(path,'logs',job);
 await mkdir(logs,{recursive:true});
 const file=join(logs,'0.zip');
 await writeFile(file,'archive');
 for(const extra of [join(path,'other'),join(logs,'80.zip'),join(logs,'unknown')]){
  await writeFile(extra,'preserve');
  assert.throws(()=>prepareRunRemoval(store,run),denied);
  await unlink(extra);
 }
 await link(file,join(logs,'1.zip'));
 assert.throws(()=>prepareRunRemoval(store,run),denied);
 await unlink(join(logs,'1.zip'));
 const plan=prepareRunRemoval(store,run);
 assert.ok(plan);
 await rename(path,path+'-original');
 await mkdir(path);
 assert.throws(()=>stageRunRemoval(store,plan,[job]),denied);
 await rm(path,{recursive:true});
 await rename(path+'-original',path);
 stageRunRemoval(store,plan,[job]);
 assert.ok(plan.staged);
 await rename(plan.staged,plan.staged+'-original');
 await mkdir(plan.staged);
 await assert.rejects(removeRunDirectory(plan),denied);
 assert.deepEqual(await readdir(plan.staged),[]);
});

test('工作区和采集目录拒绝通过符号链接创建、读取或删除',{skip:process.platform==='win32'},async t=>{
 const {store,base,parent,path}=await fixture(t);
 const external=join(base,'elsewhere');
 await mkdir(external);
 await mkdir(join(base,'issues'));
 await symlink(external,parent);
 assert.throws(()=>createRunDirectory(store,run),denied);
 await unlink(parent);
 createRunDirectory(store,run);
 for(const name of ['logs','code','code.partial-'+randomUUID()]){
  await symlink(external,join(path,name));
  assert.throws(()=>prepareRunRemoval(store,run),denied);
  await unlink(join(path,name));
 }
 await rename(path,path+'-original');
 await symlink(external,path);
 assert.throws(()=>checkedRunDirectory(store,run),denied);
 assert.throws(()=>prepareRunRemoval(store,run),denied);
 assert.deepEqual(await readdir(external),[]);
});
