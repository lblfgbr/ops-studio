import assert from 'node:assert/strict';
import fs from 'node:fs';
import {link, mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {gzipSync} from 'node:zlib';
import Fastify from 'fastify';
import {zipSync} from 'fflate';
import {FileLogs} from '../src/infrastructure/file-logs.js';
import {SshOperations} from '../src/infrastructure/ssh.js';
import {environmentInput, EnvironmentService} from '../src/modules/environment/environment.js';
import {createRunDirectory} from '../src/modules/issues/fix-workspace.js';
import type {Collector} from '../src/modules/osmu/browser.js';
import {osmuRoutes, type RunOwner} from '../src/modules/osmu/jobs.js';
import {TaskStore} from '../src/platform/store.js';

const owner:RunOwner={id:'DTS123456',seq:'012345abcdef',workspaceVersion:2};
const another:RunOwner={...owner,seq:'987654abcdef'};
const scope='private-scope';
const input={environmentId:1,start:'2026-03-01 00:00:00',end:'2026-03-02 12:30:00',services:['a','b']};
const config={releaseVersionId:1,type:'CONTAINER',name:'测试容器',host:'example.test',sshPort:22,password:'ssh-secret',
  rootPassword:'root-secret',managementPlaneUrl:'https://example.test/',managementPlaneUser:'example-user',managementPlanePassword:'web-secret'};
const bytes=zipSync({'private.log':Buffer.from('ERROR private-line\n')});
const collector:Collector=async({path,update})=>{
  await writeFile(path(0),bytes);
  update(0,'downloaded','已下载');
  update(1,'skipped','无匹配日志');
};
const signal=new AbortController().signal;
const url=(id:string)=>'/api/osmu/jobs/'+id;
async function fixture(t:TestContext,collect:Collector=collector){
  const directory=fs.realpathSync(await mkdtemp(join(tmpdir(),'osmu-run-')));
  const previous=process.env.OPS_ISSUE_WORKSPACE;
  process.env.OPS_ISSUE_WORKSPACE=join(directory,'work');
  const data=join(directory,'data');
  const logs=new FileLogs(join(directory,'diagnostics'));
  const open=()=>{
    const app=Fastify(),store=new TaskStore(join(data,'tasks.sqlite')),env=new EnvironmentService(store,new SshOperations());
    app.addHook('onClose',async()=>store.close());
    return {app,store,jobs:osmuRoutes(app,store,env,data,collect,logs),env};
  };
  let current=open();
  t.after(async()=>{
    await current.app.close();
    if(previous===undefined)delete process.env.OPS_ISSUE_WORKSPACE;
    else process.env.OPS_ISSUE_WORKSPACE=previous;
    await rm(directory,{recursive:true,force:true});
  });
  current.env.create(environmentInput.parse(config));
  const restart=async()=>{await current.app.close();current=open();return current;};
  const original=(id:string)=>join(data,'osmu-logs',id);
  const run=(r=owner)=>join(directory,'work','issues',r.id,'run-'+r.seq);
  const folder=(id:string,r=owner)=>join(run(r),'logs',id);
  const diagnostic=(id:string)=>join(logs.root,'osmu',id+'.jsonl');
  return {...current,restart,directory,original,run,folder,logs,diagnostic};
}

test('问题单新任务直接写入独立工作目录，重启可下载，删除只影响本次采集',async t=>{
  const {app,jobs,folder,original,restart,directory,run,diagnostic}=await fixture(t);
  assert.equal((await app.inject({method:'POST',url:'/api/osmu/jobs',payload:{...input,owner}})).statusCode,400);
  const target={...owner,note:'sensitive-run-note'};
  const {id}=jobs.start(input,scope,undefined,target);
  assert.equal(jobs.findRun(owner)?.id,id);
  assert.equal(jobs.findRun(another),undefined);
  const job=await jobs.wait(id,signal);
  assert.equal(job.status,'finished');
  assert.match(job.items[0]?.summary??'',/ERROR 1 行/);
  assert.deepEqual(await readFile(join(folder(id),'0.zip')),Buffer.from(bytes));
  assert.equal(fs.existsSync(original(id)),false);
  await mkdir(join(run(),'code'));
  const container=await jobs.wait(jobs.start(input).id,signal);
  assert.ok(fs.existsSync(join(original(container.id),'0.zip')));
  const next=await restart();
  assert.deepEqual(next.jobs.findRun(owner),job);
  assert.deepEqual((await next.app.inject(url(id)+'/files/0')).rawPayload,Buffer.from(bytes));
  for(const endpoint of ['/api/osmu/jobs',url(id)]){
    const response=await next.app.inject(endpoint);
    assert.equal(response.body.includes(directory),false);
    assert.doesNotMatch(response.body,/private|owner|workspaceVersion|DTS123456|012345abcdef|sensitive-run-note/);
  }
  assert.doesNotMatch(JSON.stringify(next.store.records('osmu-job')),/private-line|private.log|sensitive-run-note/);
  assert.ok(fs.existsSync(diagnostic(id)));
  const snapshot={...owner,created:'2026-03-03T12:00:00Z',summary:'已生成分析'};
  next.store.putRecord('issue-fix',owner.seq,{...snapshot,osmu:{jobId:id}},snapshot.created);
  next.store.putRecord('issue-fix',another.seq,{...another,osmu:{jobId:id}});
  assert.equal((await next.app.inject({method:'DELETE',url:url(id)})).statusCode,204);
  assert.deepEqual(next.store.getRecord('issue-fix',owner.seq),snapshot);
  assert.deepEqual(next.store.getRecord('issue-fix',another.seq),{...another,osmu:{jobId:id}});
  assert.equal(next.store.db.prepare("SELECT created_at FROM domain_records WHERE domain='issue-fix' AND id=?")
    .get(owner.seq)?.created_at,snapshot.created);
  assert.equal(next.jobs.findRun(owner),undefined);
  assert.ok(fs.existsSync(join(run(),'code')));
  assert.equal(fs.existsSync(folder(id)),false);
  assert.equal(fs.existsSync(diagnostic(id)),false);
  assert.ok(fs.existsSync(diagnostic(container.id)));
  assert.equal((await next.app.inject(url(container.id)+'/files/0')).statusCode,200);
});

function simulateCrossDevice(t:TestContext){
  // 模拟不同盘符，仍使用真实异步文件拷贝。
  const rename=t.mock.method(fs,'renameSync',()=>{throw Object.assign(Error(),{code:'EXDEV'});});
  syncBuiltinESMExports();
  t.after(()=>{rename.mock.restore();syncBuiltinESMExports();});
}
for(const crossDevice of [false,true]){
  test('手动采集按精确范围归档，绑定幂等，拒绝转移给其它任务 · '+(crossDevice?'跨盘':'同盘'),async t=>{
    const {app,jobs,original,folder}=await fixture(t);
    const {id}=await jobs.wait(jobs.start(input,scope).id,signal);
    assert.throws(()=>jobs.evidenceArchives(id,owner,undefined,input.services));
    await assert.rejects(jobs.bindRun(id,owner),{statusCode:404});
    await assert.rejects(jobs.bindRun(id,owner,'other'),{statusCode:404});
    const container=await jobs.wait(jobs.start(input).id,signal);
    await assert.rejects(jobs.bindRun(container.id,owner,scope),{statusCode:404});
    assert.ok(fs.existsSync(original(id)));
    if(crossDevice)simulateCrossDevice(t);
    const pending=jobs.bindRun(id,owner,'other',scope);
    if(crossDevice)assert.throws(()=>jobs.forgetRun(owner),{statusCode:409});
    const result=await pending;
    assert.deepEqual(result,await jobs.bindRun(id,owner,scope));
    assert.equal(jobs.findRun(owner)?.id,id);
    await assert.rejects(jobs.bindRun(id,another,scope),{statusCode:409});
    assert.equal(fs.existsSync(original(id)),false);
    assert.deepEqual(await readFile(join(folder(id),'0.zip')),Buffer.from(bytes));
    assert.deepEqual((await app.inject(url(id)+'/files/0')).rawPayload,Buffer.from(bytes));
    const [file]=jobs.evidenceArchives(id,owner,undefined,input.services);
    assert.deepEqual(await file!.read(signal),Buffer.from(bytes));
    assert.ok(fs.existsSync(original(container.id)));
  });
  test('持久化绑定失败时回滚归档并保留原件 · '+(crossDevice?'跨盘':'同盘'),async t=>{
    const {app,jobs,original,folder,store,directory}=await fixture(t);
    const {id}=await jobs.wait(jobs.start(input,scope).id,signal);
    createRunDirectory(store,owner);
    if(crossDevice)simulateCrossDevice(t);
    t.mock.method(store,'putRecord',()=>{throw Error('database failure '+directory);});
    await assert.rejects(jobs.bindRun(id,owner,scope),{statusCode:409,message:'无法归档采集记录，请检查工作目录和文件权限'});
    assert.equal(jobs.findRun(owner),undefined);
    assert.equal(fs.existsSync(folder(id)),false);
    assert.deepEqual(await readFile(join(original(id),'0.zip')),Buffer.from(bytes));
    assert.equal((await app.inject(url(id)+'/files/0')).statusCode,200);
  });
}

test('问题单仅向本次任务提供所选服务的完整原包，包括纯嵌套 ZIP、TGZ 和超出统计限制的日志',async t=>{
  const nested=zipSync({'private-dir/nested.zip':bytes});
  const tar=zipSync({'private-dir/service.tgz':gzipSync(Buffer.alloc(1024))});
  const oversized=zipSync({'large.log.gz':gzipSync(Buffer.alloc(8*1024*1024+1,65))});
  const services=['nested','tar','logs','oversized'],archives=[nested,tar,bytes,oversized];
  const {jobs,store,app,folder,diagnostic}=await fixture(t,async({path,update})=>{
    for(const [slot,data] of archives.entries()){
      await writeFile(path(slot),data);
      update(slot,'downloaded','已下载');
    }
  });
  const {id}=jobs.start({...input,services},scope,undefined,owner);
  assert.throws(()=>jobs.evidenceArchives(id,owner,undefined,services));
  const job=await jobs.wait(id,signal);
  assert.ok(job.items.every(i=>i.state==='downloaded'));
  assert.deepEqual(job.items.map(i=>!!i.summary),[false,false,true,false]);
  for(const invalid of [another,{...owner,id:'DTS654321'}])assert.throws(()=>jobs.evidenceArchives(id,invalid,undefined,services));
  assert.throws(()=>jobs.evidenceArchives(id,owner,'MAE-1',services));
  assert.deepEqual(jobs.evidenceArchives(id,owner,undefined,[]),[]);
  const files=jobs.evidenceArchives(id,owner,undefined,services);
  assert.deepEqual(files.map(a=>a.service),services);
  for(const [i,file] of files.entries())assert.deepEqual(await file.read(signal),Buffer.from(archives[i]!));
  assert.deepEqual(jobs.evidenceArchives(id,owner,undefined,['tar','tar','unknown']).map(a=>a.service),['tar']);
  assert.deepEqual(fs.readdirSync(folder(id)).sort(),['0.zip','1.zip','2.zip','3.zip']);
  const response=await app.inject(url(id));
  assert.doesNotMatch(response.body,/digest|private-line|private-dir|private\.log|nested\.zip|service\.tgz/);
  assert.doesNotMatch(JSON.stringify([files,store.records('osmu-job')])+await readFile(diagnostic(id),'utf8'),/private-line|private-dir|private\.log|nested\.zip|service\.tgz/);
});

test('旧记录缺少采集时指纹时保留普通下载，不授权任务解压',async t=>{
  const {jobs,store,app}=await fixture(t);
  const {id}=await jobs.wait(jobs.start(input,scope,undefined,owner).id,signal);
  const [file]=jobs.evidenceArchives(id,owner,undefined,input.services);
  const record=store.getRecord<{digests?:Record<number,string>}>('osmu-job',id)!;
  assert.match(record.digests![0]!,/^[a-f0-9]{64}$/);
  delete record.digests;
  store.putRecord('osmu-job',id,record);
  assert.deepEqual(jobs.evidenceArchives(id,owner,undefined,input.services),[]);
  await assert.rejects(file!.read(signal),{statusCode:404});
  assert.deepEqual((await app.inject(url(id)+'/files/0')).rawPayload,Buffer.from(bytes));
});

test('原包同大小同摘要被替换、文件链接、读取中撤销或取消均拒绝返回原包',async t=>{
  const pack=(word:string)=>zipSync({'app.log':Buffer.from('ERROR '+word+'\n')},{level:0,mtime:new Date(2026,0,1)});
  const first=pack('first'),other=pack('other');
  assert.equal(first.length,other.length);
  const {jobs,folder}=await fixture(t,async({path,update})=>{
    await writeFile(path(0),first);
    update(0,'downloaded','已下载');
  });
  const {id}=await jobs.wait(jobs.start(input,scope,undefined,owner).id,signal);
  const path=join(folder(id),'0.zip');
  await writeFile(path,other);
  const [file]=jobs.evidenceArchives(id,owner,undefined,['a']);
  const denied=()=>assert.rejects(file!.read(signal),{statusCode:404,message:'日志文件已丢失或不可访问，请重新采集'});
  await denied();
  await writeFile(path,first);
  await link(path,path+'.link');
  await denied();
  await unlink(path+'.link');
  if(process.platform!=='win32'){
    for(const entry of [path,folder(id)]){
      await rename(entry,entry+'.bak');
      await symlink(entry+'.bak',entry);
      await denied();
      await unlink(entry);
      await rename(entry+'.bak',entry);
    }
  }
  const controller=new AbortController(),reading=file!.read(controller.signal);
  controller.abort();
  await assert.rejects(reading,{name:'AbortError'});
  await assert.rejects(file!.read(controller.signal),{name:'AbortError'});
  assert.deepEqual(await file!.read(signal),Buffer.from(first));
  const pending=denied();
  jobs.forgetRun(owner);
  await pending;
  assert.ok(fs.existsSync(path));
  await denied();
});

test('事务内仅撤销所属采集和 OSMU 摘要凭据，回滚可恢复，不单独删除文件',async t=>{
  const {store,jobs,folder,diagnostic}=await fixture(t);
  const a=await jobs.wait(jobs.start(input,scope,undefined,owner).id,signal);
  const b=await jobs.wait(jobs.start(input,scope,undefined,another).id,signal);
  const receipt={key:scope,log:{source:'osmu'}};
  for(const job of [a,b])store.putRecord('issue-analysis-log',job.id,receipt);
  store.db.exec('BEGIN IMMEDIATE');
  assert.deepEqual(jobs.forgetRun(owner),[a.id]);
  assert.equal(jobs.findRun(owner),undefined);
  assert.equal(store.getRecord('issue-analysis-log',a.id),undefined);
  store.db.exec('ROLLBACK');
  assert.ok(fs.existsSync(diagnostic(a.id)));
  assert.deepEqual(jobs.findRun(owner),a);
  assert.deepEqual(store.getRecord('issue-analysis-log',a.id),receipt);
  jobs.forgetRun(owner);
  assert.ok(fs.existsSync(folder(a.id)));
  assert.deepEqual(jobs.findRun(another),b);
  assert.deepEqual(store.getRecord('issue-analysis-log',b.id),receipt);
});

test('单任务诊断清理只接受完整采集编号，拒绝链接，保留问题单共享日志',async t=>{
  const {jobs,logs,diagnostic}=await fixture(t);
  const {id}=await jobs.wait(jobs.start(input,scope,undefined,owner).id,signal);
  const path=diagnostic(id),shared=join(logs.root,'issues','solutions.jsonl');
  logs.task('issues','solutions',{stage:'shared'});
  for(const value of ['../issues/solutions','solutions',id+'/../'+id])assert.throws(()=>logs.removeOsmuJob(value));
  await link(path,path+'.other');
  assert.throws(()=>logs.removeOsmuJob(id));
  await unlink(path+'.other');
  if(process.platform!=='win32'){
    for(const entry of [path,join(logs.root,'osmu'),logs.root]){
      await rename(entry,entry+'.saved');
      await symlink(entry+'.saved',entry);
      assert.throws(()=>logs.removeOsmuJob(id));
      assert.ok(fs.existsSync(path));
      await unlink(entry);
      await rename(entry+'.saved',entry);
    }
  }
  logs.removeOsmuJob(id);
  logs.removeOsmuJob(id);
  assert.equal(fs.existsSync(path),false);
  assert.match(await readFile(shared,'utf8'),/shared/);
});

test('按任务等待两个执行槽与排队任务，取消等待不影响采集或补位',async t=>{
  const release=new Map<string,()=>void>();
  const {jobs}=await fixture(t,async opts=>{
    await new Promise<void>(resolve=>{
      release.set(opts.services[0]!,resolve);
      opts.signal.addEventListener('abort',()=>resolve(),{once:true});
    });
    if(!opts.signal.aborted)await collector(opts);
  });
  const first=jobs.start({...input,services:['first','b']},scope,()=>true,owner);
  const second=jobs.start({...input,services:['second','b']});
  const third=jobs.start({...input,services:['third','b']},scope,()=>true,another);
  const ready=jobs.wait(third.id,signal);
  await t.waitFor(()=>assert.deepEqual([...release.keys()],['first','second']));
  assert.equal(jobs.findRun(another)?.status,'queued');
  const abort=new AbortController(),pending=jobs.wait(first.id,abort.signal),queued=jobs.wait(third.id,abort.signal);
  abort.abort();
  await assert.rejects(pending,{name:'AbortError'});
  await assert.rejects(queued,{name:'AbortError'});
  for(const run of [owner,another])assert.throws(()=>jobs.forgetRun(run),{statusCode:409});
  release.get('second')!();
  assert.equal((await jobs.wait(second.id,signal)).status,'finished');
  assert.equal(jobs.findRun(another)?.status,'running');
  release.get('third')!();
  const finished=await ready;
  assert.equal(finished.id,third.id);
  assert.equal(finished.items[0]?.state,'downloaded');
  assert.equal(jobs.findRun(owner)?.status,'running');
  release.get('first')!();
  assert.equal((await jobs.wait(first.id,signal)).status,'finished');
});

test('归档拒绝未知文件、硬链接和已存在的目标目录，原件仍可下载',async t=>{
  const {app,jobs,original,folder,store}=await fixture(t);
  const {id}=await jobs.wait(jobs.start(input,scope).id,signal);
  const file=join(original(id),'0.zip'),extra=join(original(id),'1.zip');
  const refused=async()=>{
    await assert.rejects(jobs.bindRun(id,owner,scope),{statusCode:409});
    assert.equal(jobs.findRun(owner),undefined);
    assert.ok(fs.existsSync(file));
  };
  await link(file,extra);
  await refused();
  await unlink(extra);
  await writeFile(join(original(id),'unknown'),'unrelated');
  await refused();
  await unlink(join(original(id),'unknown'));
  createRunDirectory(store,owner);
  await mkdir(folder(id),{recursive:true});
  await writeFile(join(folder(id),'0.zip'),'unrelated');
  await refused();
  assert.equal(await readFile(join(folder(id),'0.zip'),'utf8'),'unrelated');
  assert.equal((await app.inject(url(id)+'/files/0')).statusCode,200);
});

test('替换工作目录或重定向日志路径时拒绝下载和清理',{skip:process.platform==='win32'},async t=>{
  const {app,jobs,run,folder,directory,diagnostic,store}=await fixture(t);
  const {id}=await jobs.wait(jobs.start(input,scope,undefined,owner).id,signal);
  const snapshot={...owner,osmu:{jobId:id}};
  store.putRecord('issue-fix',owner.seq,snapshot);
  const denied=async()=>{
    assert.equal((await app.inject(url(id)+'/files/0')).statusCode,404);
    const response=await app.inject({method:'DELETE',url:url(id)});
    assert.equal(response.statusCode,409);
    assert.equal(response.body.includes(directory),false);
    assert.equal(jobs.findRun(owner)?.id,id);
    assert.ok(fs.existsSync(diagnostic(id)));
    assert.deepEqual(store.getRecord('issue-fix',owner.seq),snapshot);
  };
  for(const path of [folder(id),join(run(),'logs'),run()]){
    await rename(path,path+'-original');
    await symlink(path+'-original',path);
    await denied();
    await unlink(path);
    await rename(path+'-original',path);
  }
  await rename(run(),run()+'-original');
  await mkdir(folder(id),{recursive:true});
  await writeFile(join(folder(id),'0.zip'),bytes);
  await denied();
  assert.ok(fs.existsSync(join(folder(id),'0.zip')));
});

test('跨盘归档后原包被占用时明确提示并保留记录，不会再次尝试删除源文件',async t=>{
  const {jobs,folder,original,app}=await fixture(t);
  const {id}=await jobs.wait(jobs.start(input,scope).id,signal);
  simulateCrossDevice(t);
  const unlink=t.mock.method(fs,'unlinkSync',()=>{throw Error('busy');});
  syncBuiltinESMExports();
  try{
    await assert.rejects(jobs.bindRun(id,owner,scope),/原采集目录仍存在/);
    assert.throws(()=>jobs.forgetRun(owner),/原采集目录仍存在/);
    assert.equal((await app.inject({method:'DELETE',url:url(id)})).statusCode,409);
    assert.equal(unlink.mock.callCount(),1);
    assert.equal(jobs.findRun(owner)?.id,id);
    for(const dir of [folder(id),original(id)])assert.deepEqual(await readFile(join(dir,'0.zip')),Buffer.from(bytes));
  }finally{unlink.mock.restore();syncBuiltinESMExports();}
});
