import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {renameSync, writeFileSync} from 'node:fs';
import {link, mkdtemp, readFile, rename, rm, stat, symlink, truncate, unlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {zipSync} from 'fflate';
import {SshOperations} from '../src/infrastructure/ssh.js';
import {environmentInput, EnvironmentService} from '../src/modules/environment/environment.js';
import {maxArchiveBytes, type Collector} from '../src/modules/osmu/browser.js';
import {osmuRoutes, type Job} from '../src/modules/osmu/jobs.js';
import {TaskStore} from '../src/platform/store.js';

const config={releaseVersionId:1,type:'CONTAINER',name:'测试容器',host:'example.test',sshPort:22,password:'ssh-secret',rootPassword:'root-secret',
  managementPlaneUrl:'https://example.test:31945/osmu?key=url-secret',managementPlaneUser:'example-user',managementPlanePassword:'web-secret'};
const input={environmentId:1,start:'2026-03-01 00:00:00',end:'2026-03-02 12:30:00',services:['测试服务.js']};
const jobsUrl='/api/osmu/jobs';
const secrets=/secret|example-user|login\.test|private-scope/;

async function fixture(t:TestContext,collector:Collector) {
  const directory=await mkdtemp(join(tmpdir(),'osmu-test-'));
  function open(){
    const app=Fastify(),store=new TaskStore(join(directory,'tasks.sqlite')),environments=new EnvironmentService(store,new SshOperations());
    app.addHook('onClose',async()=>store.close());
    const jobs=osmuRoutes(app,store,environments,directory,collector);
    return {app,store,environments,jobs};
  }
  let current=open();
  t.after(async()=>{await current.app.close();await rm(directory,{recursive:true,force:true});});
  current.environments.create(environmentInput.parse(config));
  return {...current,directory,restart:async()=>{await current.app.close();current=open();return current;}};
}
async function finished(jobs:ReturnType<typeof osmuRoutes>,id:string) {
  for(let n=0;n<200;n++){
    const job=jobs.read(id);
    if(job.status==='finished')return job;
    await delay(10);
  }
  throw Error('模拟任务未结束');
}

test('仅列可用容器，拒绝自带凭据、路径、非法日期、服务及未配置环境',async t=>{
  let calls=0;
  const {app,store,environments,jobs}=await fixture(t,async()=>{calls++;});
  for(const override of [{type:'BUILD'},{managementPlaneUrl:'http://example.test'},{managementPlaneUrl:'https://name:secret@login.test'},
    {managementPlaneUrl:null,managementPlaneUser:null,managementPlanePassword:null}]){
    const other=environments.create(environmentInput.parse({...config,...override}));
    const response=await app.inject({method:'POST',url:jobsUrl,payload:{...input,environmentId:other.id}});
    assert.equal(response.statusCode,400);
    assert.doesNotMatch(response.body,secrets);
  }
  const listed=await app.inject('/api/osmu/environments');
  assert.deepEqual(jobs.available(),listed.json<{items:unknown[]}>().items);
  assert.deepEqual(listed.json(),{items:[{id:1,name:config.name,url:'https://example.test:31945'}]});
  for(const override of [{url:'https://login.test'},{password:'secret'},{scope:'private-scope'},{path:'../'},
    {services:[]},{services:['a',' ']},{services:['../abc']},{services:Array.from({length:81},(_,i)=>'svc'+i)},
    {start:'2026-02-29 00:00:00'},{start:'2026-03-01 24:00:00'},{start:input.end},{end:input.start}]){
    const response=await app.inject({method:'POST',url:jobsUrl,payload:{...input,...override}});
    assert.equal(response.statusCode,400);
    assert.doesNotMatch(response.body,secrets);
  }
  assert.equal((await app.inject({method:'POST',url:jobsUrl,payload:{...input,environmentId:999}})).statusCode,404);
  assert.equal(calls,0);
  assert.deepEqual(store.records('osmu-job'),[]);
});

test('后台任务按序去重，不过滤 js，授权中禁止重复启动，跳过、失败与下载分开记录',async t=>{
  let resume=()=>{},received:Parameters<Collector>[0]|undefined;
  const {app,jobs,store}=await fixture(t,async options=>{
    received=options;
    const {update,path,signal,password}=options;
    update(0,'authorization','等待授权');
    await new Promise<void>(resolve=>{resume=resolve;signal.addEventListener('abort',()=>resolve(),{once:true});});
    update(0,'running','采集中');
    update(0,'skipped','没有匹配结果');
    update(1,'failed',password);
    await writeFile(path(2),'archive');
    update(2,'downloaded','已下载');
    throw Error('secret');
  });
  const services=[' api-one ','api-one','api_two','测试服务.js','last'];
  const response=await app.inject({method:'POST',url:jobsUrl,payload:{...input,services}});
  assert.equal(response.statusCode,202);
  const {id}=response.json<Job>();
  assert.ok(received);
  assert.equal(received.username,config.managementPlaneUser);
  assert.equal(received.password,config.managementPlanePassword);
  assert.equal(received.url,config.managementPlaneUrl);
  assert.deepEqual(received.services,['api-one','api_two','测试服务.js','last']);
  assert.equal(jobs.read(id).items[0]?.state,'authorization');
  assert.equal((await app.inject({method:'POST',url:jobsUrl,payload:input})).statusCode,409);
  assert.equal((await app.inject({method:'DELETE',url:jobsUrl+'/'+id})).statusCode,409);
  assert.equal(jobs.read(id).status,'running');
  resume();
  const job=await finished(jobs,id);
  assert.deepEqual(job.items.map(item=>item.state),['skipped','failed','downloaded','failed']);
  assert.equal(job.items[2]?.size,7);
  assert.equal(job.items[2]?.summary,undefined);
  assert.equal(job.items[2]?.message,'仅提供原包下载');
  assert.doesNotMatch(JSON.stringify(store.records('osmu-job')),secrets);
  assert.deepEqual((await app.inject(jobsUrl+'/'+id)).json(),job);
  assert.deepEqual((await app.inject(jobsUrl)).json(),{items:[job]});
  assert.throws(()=>jobs.read(id,'another-scope'),{statusCode:404});
});

test('问题分析读取需精确匹配上下文，普通采集记录可下载且不返回上下文或本机路径',async t=>{
  const paths:string[]=[];
  const {app,jobs,directory}=await fixture(t,async({path,update})=>{
    paths.push(path(0));
    await writeFile(path(0),'archive');
    update(0,'downloaded','已下载');
  });
  const {id}=jobs.start(input,'private-scope');
  const job=await finished(jobs,id);
  assert.deepEqual(jobs.read(id,'private-scope'),job);
  assert.throws(()=>jobs.read(id,'private-scope-2'),{statusCode:404});
  assert.throws(()=>jobs.read(id,''),{statusCode:404});
  for(const url of [jobsUrl,jobsUrl+'/'+id]){
    const response=await app.inject(url);
    assert.equal(response.statusCode,200);
    assert.doesNotMatch(response.body,secrets);
    assert.equal(response.body.includes(directory),false);
  }
  const url=jobsUrl+'/'+id+'/files/';
  const response=await app.inject(url+'0');
  assert.equal(response.body,'archive');
  assert.match(String(response.headers['content-disposition']),/attachment;.*\.zip/);
  assert.match(String(response.headers['cache-control']),/no-store/);
  for(const index of ['1','-1','0.0','%2E%2E%2F0'])assert.equal((await app.inject(url+index)).statusCode,404);
  const next=jobs.start(input);
  await finished(jobs,next.id);
  const [path,second]=paths;
  assert.ok(path&&second);
  assert.notEqual(dirname(path),dirname(second));
  if(process.platform!=='win32')assert.equal((await stat(dirname(path))).mode&0o077,0);
  await unlink(path);
  assert.equal((await app.inject(url+'0')).statusCode,404);
  await link(second,path);
  assert.equal((await app.inject(url+'0')).statusCode,404);
  if(process.platform!=='win32'){
    await unlink(path);
    await symlink(second,path);
    assert.equal((await app.inject(url+'0')).statusCode,404);
    await rename(dirname(path),dirname(path)+'-old');
    await symlink(dirname(second),dirname(path));
    assert.equal((await app.inject(url+'0')).statusCode,404);
  }
});

test('本地归档只持久化统计摘要，不写入日志正文或原始文件名',async t=>{
  const {jobs,store}=await fixture(t,async({path,update})=>{
    await writeFile(path(0),zipSync({'secret.log':Buffer.from('ERROR secret\n')}));
    update(0,'downloaded','已下载');
  });
  const job=await finished(jobs,jobs.start(input).id);
  assert.match(job.items[0]?.summary??'',/ERROR 1 行/);
  assert.doesNotMatch(JSON.stringify(store.records('osmu-job')),secrets);
});

test('删除已结束任务清理本地日志包和问题单临时摘要，保留其他任务，重复删除返回不存在',async t=>{
  const {app,jobs,directory,store,restart}=await fixture(t,async({path,update})=>{
    await writeFile(path(0),'archive');
    update(0,'downloaded','已下载');
    await writeFile(path(1),'');
    update(1,'failed','下载失败');
    update(2,'skipped','无匹配日志');
  });
  const batch={...input,services:['api','worker','frontend']};
  const {id}=await finished(jobs,jobs.start(batch,'private-scope').id);
  const other=await finished(jobs,jobs.start(batch).id);
  const receipt={key:'private-scope',log:{source:'osmu',summary:'统计摘要'}};
  store.putRecord('issue-analysis-log',id,receipt);
  store.putRecord('issue-analysis-log',other.id,{log:{summary:'其他来源'}});
  const url=jobsUrl+'/'+id;
  const response=await app.inject({method:'DELETE',url});
  assert.equal(response.statusCode,204);
  assert.equal(response.body,'');
  await assert.rejects(stat(join(directory,'osmu-logs',id)),{code:'ENOENT'});
  assert.equal(store.getRecord('issue-analysis-log',id),undefined);
  assert.throws(()=>jobs.read(id,'private-scope'),{statusCode:404});
  for(const target of [url,url+'/files/0'])assert.equal((await app.inject(target)).statusCode,404);
  for(const target of [url,jobsUrl+'/%2E%2E%2F'+other.id,jobsUrl+'/'+randomUUID()]){
    assert.equal((await app.inject({method:'DELETE',url:target})).statusCode,404);
  }
  const reopened=await restart();
  assert.deepEqual((await reopened.app.inject(jobsUrl)).json(),{items:[other]});
  const remaining=jobsUrl+'/'+other.id;
  assert.equal((await reopened.app.inject(remaining+'/files/0')).body,'archive');
  await unlink(join(directory,'osmu-logs',other.id,'0.zip'));
  assert.equal((await reopened.app.inject({method:'DELETE',url:remaining})).statusCode,204);
  assert.deepEqual(reopened.store.getRecord('issue-analysis-log',other.id),{log:{summary:'其他来源'}});
});

test('非法目录项、文件链接和目录链接均拒绝删除，保留记录和原文件',async t=>{
  const {app,jobs,directory,store}=await fixture(t,async({path,update})=>{
    await writeFile(path(0),'archive');
    update(0,'downloaded','已下载');
  });
  const {id}=await finished(jobs,jobs.start({...input,services:['api','worker']},'private-scope').id);
  const base=join(directory,'osmu-logs'),folder=join(base,id),file=join(folder,'0.zip'),extra=join(folder,'1.zip');
  const receipt={log:{source:'osmu'}};
  store.putRecord('issue-analysis-log',id,receipt);
  async function rejected(){
    const response=await app.inject({method:'DELETE',url:jobsUrl+'/'+id});
    assert.equal(response.statusCode,409);
    assert.equal(response.body.includes(directory),false);
    assert.equal(jobs.read(id).status,'finished');
    assert.deepEqual(store.getRecord('issue-analysis-log',id),receipt);
    assert.equal(await readFile(file,'utf8'),'archive');
  }
  await writeFile(join(folder,'other.zip'),'unrelated');
  await rejected();
  await unlink(join(folder,'other.zip'));
  await link(file,extra);
  await rejected();
  await unlink(extra);
  if(process.platform!=='win32'){
    await symlink(file,extra);
    await rejected();
    await unlink(extra);
    for(const path of [folder,base]){
      await rename(path,path+'-old');
      await symlink(path+'-old',path);
      await rejected();
      await unlink(path);
      await rename(path+'-old',path);
    }
  }
});

test('只清理已核实的空归档，检查中不开放下载，未知内容保留原包',async t=>{
  const files:string[]=[],pending:string[]=[];
  const archives=[zipSync({}),zipSync({'empty.log':Buffer.from('   \n')}),zipSync({'other.bin':Buffer.from('abc')})];
  const {app,jobs}=await fixture(t,async({path,update})=>{
    for(const [index,data] of archives.entries()){
      files.push(path(index));
      await writeFile(path(index),data);
      update(index,'downloaded','已下载');
      pending.push(jobs.read(id).items[index]!.state);
    }
  });
  const {id}=jobs.start({...input,services:['empty','blank','unknown']});
  const job=await finished(jobs,id);
  assert.deepEqual(pending,['running','running','running']);
  assert.deepEqual(job.items.map(item=>item.state),['skipped','skipped','downloaded']);
  for(const i of [0,1]){
    await assert.rejects(stat(files[i]!),{code:'ENOENT'});
    assert.equal((await app.inject(jobsUrl+'/'+id+'/files/'+i)).statusCode,404);
  }
  assert.equal(job.items[2]?.summary,undefined);
  assert.equal((await app.inject(jobsUrl+'/'+id+'/files/2')).statusCode,200);
});

test('下载后被替换的同名空包不可读取或删除',async t=>{
  let pathToCheck='';
  const empty=zipSync({});
  const {jobs}=await fixture(t,async({path,update})=>{
    pathToCheck=path(0);
    await writeFile(pathToCheck,empty);
    update(0,'downloaded','已下载');
    renameSync(pathToCheck,pathToCheck+'.old');
    writeFileSync(pathToCheck,empty);
  });
  const job=await finished(jobs,jobs.start(input).id);
  assert.equal(job.items[0]?.state,'failed');
  assert.deepEqual(await readFile(pathToCheck),Buffer.from(empty));
});

test('零字节文件、缺失文件均记失败，不提供下载',async t=>{
  const {app,jobs}=await fixture(t,async({update,path})=>{
    await writeFile(path(0),'');
    update(0,'downloaded','已下载');
    update(1,'downloaded','已下载');
  });
  const {id}=jobs.start({...input,services:['a','b']});
  const job=await finished(jobs,id);
  assert.deepEqual(job.items.map(item=>item.state),['failed','failed']);
  assert.equal((await app.inject(jobsUrl+'/'+id+'/files/0')).statusCode,404);
});

test('超限日志包不解析、不开放下载',{skip:process.platform==='win32'},async t=>{
  const {app,jobs}=await fixture(t,async({update,path})=>{
    await writeFile(path(0),'x');
    await truncate(path(0),maxArchiveBytes+1);
    update(0,'downloaded','已下载');
  });
  const job=await finished(jobs,jobs.start(input).id);
  assert.equal(job.items[0]?.state,'failed');
  assert.match(job.items[0]?.message??'',/超过大小限制/);
  assert.equal((await app.inject(jobsUrl+'/'+job.id+'/files/0')).statusCode,404);
});

test('关闭中止浏览器，重启仅标记未完成任务，保留已下载结果且不重放',async t=>{
  let calls=0,aborted=false;
  const {jobs,store,restart}=await fixture(t,async({signal,update,path})=>{
    calls++;
    await writeFile(path(0),'archive');
    update(0,'downloaded','已下载');
    update(1,'running','采集中');
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{aborted=true;resolve();},{once:true}));
  });
  const {id}=jobs.start({...input,services:['a','b']});
  for(let n=0;n<200&&jobs.read(id).items[0]?.state!=='downloaded';n++)await delay(10);
  const running=jobs.read(id);
  assert.equal(running.items[1]?.state,'running');
  const other=randomUUID();
  store.putRecord('osmu-job',other,{job:{...running,id:other}});
  const reopened=await restart();
  assert.equal(aborted,true);
  for(const key of [id,other]){
    const result=reopened.jobs.read(key);
    assert.equal(result.status,'interrupted');
    assert.deepEqual(result.items.map(item=>item.state),['downloaded','failed']);
  }
  assert.equal((await reopened.app.inject(jobsUrl+'/'+id+'/files/0')).body,'archive');
  for(const key of [id,other]){
    assert.equal((await reopened.app.inject({method:'DELETE',url:jobsUrl+'/'+key})).statusCode,204);
  }
  assert.deepEqual((await reopened.app.inject(jobsUrl)).json(),{items:[]});
  assert.equal(calls,1);
});
