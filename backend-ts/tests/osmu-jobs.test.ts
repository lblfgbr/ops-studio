import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {renameSync, writeFileSync} from 'node:fs';
import {link, mkdtemp, readFile, rename, rm, stat, symlink, truncate, unlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {unzipSync,zipSync} from 'fflate';
import {FileLogs,type LogSink} from '../src/infrastructure/file-logs.js';
import {SshOperations} from '../src/infrastructure/ssh.js';
import {environmentInput, EnvironmentService} from '../src/modules/environment/environment.js';
import {analysisRoutes} from '../src/modules/issues/analysis.js';
import {issueRoutes} from '../src/modules/issues/issues.js';
import {maxArchiveBytes, type Collector} from '../src/modules/osmu/browser.js';
import {osmuRoutes, type Job} from '../src/modules/osmu/jobs.js';
import {TaskStore} from '../src/platform/store.js';

const config={releaseVersionId:1,type:'CONTAINER',name:'测试容器',host:'example.test',sshPort:22,password:'ssh-secret',rootPassword:'root-secret',
  managementPlaneUrl:'https://example.test:31945/osmu?key=url-secret',managementPlaneUser:'example-user',managementPlanePassword:'web-secret'};
const input={environmentId:1,start:'2026-03-01 00:00:00',end:'2026-03-02 12:30:00',services:['测试服务.js']};
const jobsUrl='/api/osmu/jobs';
const secrets=/secret|example-user|login\.test|private-scope/;

async function fixture(t:TestContext,collector:Collector,logs?:LogSink) {
  const directory=await mkdtemp(join(tmpdir(),'osmu-test-'));
  function open(){
    const app=Fastify(),store=new TaskStore(join(directory,'tasks.sqlite')),environments=new EnvironmentService(store,new SshOperations());
    app.addHook('onClose',async()=>store.close());
    const jobs=osmuRoutes(app,store,environments,directory,collector,logs);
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

test('容器运维和问题单均使用无人值守采集，接口不接受或返回模式设置',async t=>{
  const modes:(boolean|undefined)[]=[];
  const {app,jobs}=await fixture(t,async({unattended,update})=>{
    modes.push(unattended);
    update(0,'skipped','没有匹配结果');
  });
  for(const unattended of [true,false]){
    const rejected=await app.inject({method:'POST',url:jobsUrl,payload:{...input,unattended}});
    assert.equal(rejected.statusCode,400);
  }
  assert.equal(modes.length,0);
  const created=await app.inject({method:'POST',url:jobsUrl,payload:input});
  assert.equal(created.statusCode,202);
  assert.doesNotMatch(created.body,/unattended/);
  const container=await finished(jobs,created.json<Job>().id);
  const direct=await finished(jobs,jobs.start(input).id);
  const issue=await finished(jobs,jobs.start(input,'private-scope').id);
  assert.deepEqual(modes,[true,true,true]);
  for(const url of [jobsUrl,...[container,direct,issue].map(job=>jobsUrl+'/'+job.id)]){
    const response=await app.inject(url);
    assert.equal(response.statusCode,200);
    assert.doesNotMatch(response.body,/unattended/);
  }
});

test('容器和问题单共享两个采集名额，按提交顺序补位，队首失败也会释放名额',async t=>{
  const started:string[]=[],release=new Map<string,()=>void>();
  let peak=0;
  const {app,jobs,store,environments}=await fixture(t,async({services,signal,update})=>{
    const service=services[0]!;
    started.push(service);
    update(0,'running','采集中');
    await new Promise<void>(resolve=>{
      release.set(service,resolve);
      peak=Math.max(peak,release.size);
      signal.addEventListener('abort',()=>resolve(),{once:true});
    });
    release.delete(service);
    if(service==='container-b')throw Error('模拟采集失败');
    update(0,'skipped','无日志');
  });
  app.decorate('osmu',jobs);
  analysisRoutes(app,store,()=>({
    title:'采集测试',dependencies:[{name:'issue-a'},{name:'issue-b'}],
    environmentLink:{state:'matched',match:'手动关联',id:1,type:'CONTAINER',name:config.name}
  }),new AbortController().signal,{logs:undefined});
  async function container(service:string,environmentId=input.environmentId){
    const response=await app.inject({method:'POST',url:jobsUrl,payload:{...input,environmentId,services:[service]}});
    assert.equal(response.statusCode,202,response.body);
    return response.json<Job>();
  }
  async function issue(id:string,service:string){
    const {environmentId,start,end}=input;
    const response=await app.inject({method:'POST',url:'/api/issues/analysis/osmu',payload:{
      id,branch:'main',repositories:[service],repositoryScope:'single',materials:{services:[]},
      selection:{environmentId,start,end},autoCollect:true
    }});
    assert.equal(response.statusCode,202,response.body);
    return response.json<{job:Job}>().job;
  }
  const other=environments.create(environmentInput.parse({...config,name:'另一容器',managementPlaneUrl:'https://other.test'}));
  const first=await container('container-a'),second=await issue('DTS00001','issue-a');
  const third=await container('container-b'),fourth=await issue('DTS00002','issue-b');
  const batch=[first,second,third,fourth,await container('container-c',other.id)];
  const states=()=>batch.map(job=>jobs.read(job.id).status);
  assert.ok(batch.every(job=>job.status==='queued'));
  assert.deepEqual(started,['container-a','issue-a']);
  assert.deepEqual(states(),['running','running','queued','queued','queued']);
  for(const {id} of batch){
    assert.equal((await app.inject({method:'DELETE',url:jobsUrl+'/'+id})).statusCode,409);
  }
  // 先结束第二个任务，不能等首个任务结束才开始补位。
  release.get('issue-a')!();
  await t.waitFor(()=>assert.deepEqual(states(),['running','finished','running','queued','queued']));
  assert.deepEqual(started,['container-a','issue-a','container-b']);
  release.get('container-b')!();
  await t.waitFor(()=>assert.deepEqual(states(),['running','finished','finished','running','queued']));
  assert.equal(jobs.read(third.id).items[0]?.state,'failed');
  release.get('container-a')!();
  await t.waitFor(()=>assert.deepEqual(states(),['finished','finished','finished','running','running']));
  release.get('issue-b')!();
  release.get('container-c')!();
  await Promise.all(batch.map(job=>finished(jobs,job.id)));
  assert.equal(peak,2);
  assert.deepEqual(started,['container-a','issue-a','container-b','issue-b','container-c']);
  assert.doesNotMatch(JSON.stringify(store.records('osmu-job')),secrets);
});

test('DTS 同步期间队首问题单等待核对，抓取结束后即使同步失败也按序继续',async t=>{
  const started:string[]=[];
  const {jobs,app,store}=await fixture(t,async({services,update})=>{
    started.push(services[0]!);
    update(0,'skipped','无日志');
  });
  let release!:()=>void,fetching=false;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  app.decorate('osmu',jobs);
  issueRoutes(app,store,async()=>{
    fetching=true;
    await gate;
    fetching=false;
    throw Error('模拟 DTS 不可用');
  });
  const pending=app.inject({method:'POST',url:'/api/issues/sync'}).then(response=>response.statusCode);
  try{
    await t.waitFor(()=>assert.ok(fetching));
    const first=jobs.start({...input,services:['issue']},'private-scope',()=>!fetching);
    const second=jobs.start({...input,services:['other']});
    await delay(0);
    assert.deepEqual([first,second].map(job=>jobs.read(job.id).status),['queued','queued']);
    release();
    assert.equal(await pending,424);
    await Promise.all([finished(jobs,first.id),finished(jobs,second.id)]);
    assert.deepEqual(started,['issue','other']);
  }finally{release();await pending;}
});

test('出队时拒绝已换管理面、账号或已删除的环境，继续用轮换后的密码执行下一项',async t=>{
  const started:string[]=[],release:(()=>void)[]=[],events:unknown[]=[];
  let rotated=false;
  const {jobs,environments,store}=await fixture(t,async({services,signal,update,password})=>{
    const service=services[0]!;
    started.push(service);
    if(service.startsWith('hold-'))await new Promise<void>(resolve=>{
      release.push(resolve);
      signal.addEventListener('abort',()=>resolve(),{once:true});
    });
    if(service==='rotate')rotated=password==='rotated-secret';
    update(0,'skipped','无日志');
  },{task:(_category,_id,event)=>events.push(event)});
  const first=jobs.start({...input,services:['hold-a']}),second=jobs.start({...input,services:['hold-b']});
  await t.waitFor(()=>assert.equal(release.length,2));
  function enqueue(name:string){
    const env=environments.create(environmentInput.parse({...config,name}));
    return jobs.start({...input,environmentId:env.id,services:[name]});
  }
  function change(job:Job,fields:Partial<typeof config>){
    const {id,version,name}=environments.get(job.environmentId);
    environments.update(id,environmentInput.parse({...config,name,version,...fields}));
  }
  const moved=enqueue('move'),renamed=enqueue('account'),removed=enqueue('remove'),next=enqueue('rotate');
  const invalid=[moved,renamed,removed];
  change(moved,{managementPlaneUrl:'https://login.test'});
  change(renamed,{managementPlaneUser:'changed-secret'});
  environments.delete(removed.environmentId);
  change(next,{managementPlanePassword:'rotated-secret'});
  for(const job of [...invalid,next])assert.equal(jobs.read(job.id).status,'queued');
  assert.doesNotMatch(JSON.stringify(store.records('osmu-job')),secrets);
  release[0]!();
  assert.equal((await finished(jobs,next.id)).items[0]?.state,'skipped');
  assert.deepEqual(started,['hold-a','hold-b','rotate']);
  assert.equal(rotated,true);
  assert.equal(jobs.read(second.id).status,'running');
  for(const job of invalid){
    const result=jobs.read(job.id);
    assert.equal(result.status,'finished');
    assert.equal(result.items[0]?.state,'failed');
    assert.match(result.items[0]?.message??'',/环境/);
  }
  release[1]!();
  await Promise.all([finished(jobs,first.id),finished(jobs,second.id)]);
  assert.doesNotMatch(JSON.stringify([store.records('osmu-job'),events]),secrets);
});

test('后台任务按序去重，不过滤 js，授权中禁止删除，跳过、失败与下载分开记录',async t=>{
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
  assert.doesNotMatch(JSON.stringify(store.records('osmu-job')),/digests/);
});

test('OSMU 按任务写诊断日志，只含来源、序号、固定阶段和结果，不记录管理面或问题单内容',async t=>{
  const root=await mkdtemp(join(tmpdir(),'osmu-diagnostics-')),previous=process.env.PLATFORM_LOG_DIR;
  t.after(async()=>{
    if(previous===undefined)delete process.env.PLATFORM_LOG_DIR;else process.env.PLATFORM_LOG_DIR=previous;
    await rm(root,{recursive:true,force:true});
  });
  process.env.PLATFORM_LOG_DIR=root;
  const {jobs,directory}=await fixture(t,async({diagnose,update,path,url,username,password})=>{
    diagnose?.(0,'打开运行日志','start');
    diagnose?.(0,'选择服务日志','multiple_matches');
    update(0,'failed',username);
    const files=[zipSync({'private-file.log':Buffer.from('ERROR private-line')}),zipSync({}),Buffer.from('private-archive')];
    for(const [index,file] of files.entries()){
      await writeFile(path(index+1),file);
      update(index+1,'downloaded','private-message');
    }
    update(4,'downloaded','private-message');
    throw Error('private-error '+url+' '+password+' '+path(0));
  },new FileLogs());
  const batch={...input,services:['private-service',...input.services,'private-empty','private-raw','private-lost']};
  const job=await finished(jobs,jobs.start(batch,'private-scope').id);
  const raw=await readFile(join(root,'osmu',job.id+'.jsonl'),'utf8');
  assert.doesNotMatch(raw,/secret|private|example|测试|2026-03-01 00:00:00|2026-03-02 12:30:00|ERROR|https:/);
  assert.equal(raw.includes(directory),false);
  const entries=raw.trim().split('\n').map((line):Record<string,unknown>=>JSON.parse(line));
  for(const entry of entries){
    assert.equal(entry.jobId,job.id);
    assert.equal(entry.source,'issue');
    assert.ok(Number.isFinite(Date.parse(String(entry.time))));
    assert.ok(typeof entry.elapsedMs==='number'&&entry.elapsedMs>=0);
  }
  assert.partialDeepStrictEqual(entries[0],{stage:'采集任务',code:'job_started',total:5});
  assert.partialDeepStrictEqual(entries[1],{stage:'打开运行日志',item:1,code:'start'});
  assert.partialDeepStrictEqual(entries[2],{stage:'选择服务日志',item:1,code:'multiple_matches'});
  assert.ok(entries.some(entry=>entry.code==='collector_failed'));
  const checked=entries.filter(entry=>entry.stage==='检查日志包');
  assert.deepEqual(checked.map(entry=>[entry.item,entry.code]).sort(),[
    [2,'archive_saved'],[3,'archive_empty'],[4,'archive_download_only'],[5,'archive_unavailable']
  ]);
  assert.partialDeepStrictEqual(entries.at(-1),{code:'job_finished',downloaded:2,skipped:1,failed:2});
});

test('搜索、选择和核对阶段只记录搜索前总计、当前总计和已选数，禁止写入行文本或非法数字',async t=>{
  const root=await mkdtemp(join(tmpdir(),'osmu-counts-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {jobs}=await fixture(t,async({diagnose,update,username,url})=>{
    const counts={before:377,total:4,picked:0,username,url,rowText:'private-row',labels:['private-service'],extra:1234};
    diagnose?.(0,'搜索采集对象','success',counts);
    diagnose?.(0,'选择采集对象','success',{...counts,picked:4});
    diagnose?.(0,'核对采集参数','success',{before:377,total:4,picked:4});
    diagnose?.(0,'搜索采集对象','search_unfiltered',{before:377,total:377,picked:0});
    diagnose?.(0,'核对采集参数','count_mismatch',{total:4,picked:3});
    diagnose?.(0,'选择采集对象','count_mismatch',{before:1.5,total:0,picked:-1});
    diagnose?.(0,'搜索采集对象','search_unfiltered',{before:Infinity,total:Number.MAX_SAFE_INTEGER+1,picked:NaN});
    // 模拟页面返回的字段类型与约定不符，数字字符串也不能转换后落盘。
    const invalid={...counts};
    Reflect.set(invalid,'total','private-content');
    Reflect.set(invalid,'picked','4');
    Reflect.set(invalid,'before',{username});
    diagnose?.(0,'核对采集参数','count_mismatch',invalid);
    diagnose?.(0,'提交采集任务','start',counts);
    update(0,'failed','未提交');
  },new FileLogs(root));
  const job=await finished(jobs,jobs.start(input).id);
  const raw=await readFile(join(root,'osmu',job.id+'.jsonl'),'utf8');
  assert.doesNotMatch(raw,/private|example|secret|username|rowText|labels|extra|https:/);
  const entries=raw.trim().split('\n').map((line):Record<string,unknown>=>JSON.parse(line));
  assert.deepEqual(entries.filter(entry=>entry.item===1).map(entry=>entry.counts),[
    {before:377,total:4,picked:0},{before:377,total:4,picked:4},{before:377,total:4,picked:4},
    {before:377,total:377,picked:0},{total:4,picked:3},{total:0},undefined,undefined,undefined
  ]);
});

test('容器采集遇到目录错误时记录失败阶段，不启动浏览器也不泄露路径',async t=>{
  const entries:unknown[]=[];
  let calls=0;
  const {jobs,directory}=await fixture(t,async()=>{calls++;},{task:(_category,_id,event)=>entries.push(event)});
  await writeFile(join(directory,'osmu-logs'),'occupied');
  const job=await finished(jobs,jobs.start(input).id);
  assert.equal(calls,0);
  assert.equal(job.items[0]?.state,'failed');
  assert.match(job.items[0]?.message??'',/目录/);
  assert.partialDeepStrictEqual(entries[1],{jobId:job.id,source:'container',stage:'准备目录',code:'directory_failed'});
  assert.partialDeepStrictEqual(entries[2],{code:'job_finished',failed:1});
  assert.equal(JSON.stringify([entries,job]).includes(directory),false);
});

test('诊断日志写入异常不影响采集、检查和持久化',async t=>{
  let writes=0;
  const {jobs,store}=await fixture(t,async({path,update,diagnose})=>{
    diagnose?.(0,'打开运行日志','start');
    await writeFile(path(0),'archive');
    update(0,'downloaded','已下载');
  },{task(){writes++;throw Error('secret-write-error');}});
  const job=await finished(jobs,jobs.start(input).id);
  assert.ok(writes>=4);
  assert.equal(job.items[0]?.state,'downloaded');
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
  const entries:unknown[]=[];
  const empty=zipSync({});
  const {jobs}=await fixture(t,async({path,update})=>{
    pathToCheck=path(0);
    await writeFile(pathToCheck,empty);
    update(0,'downloaded','已下载');
    renameSync(pathToCheck,pathToCheck+'.old');
    writeFileSync(pathToCheck,empty);
  },{task:(_category,_id,event)=>entries.push(event)});
  const job=await finished(jobs,jobs.start(input).id);
  assert.equal(job.items[0]?.state,'failed');
  assert.partialDeepStrictEqual(entries[1],{item:1,stage:'检查日志包',code:'archive_failed'});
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

test('关闭时中断两个运行中任务和所有排队任务，不补位，重启后不重放',async t=>{
  const started:string[]=[],aborted:string[]=[];
  const {jobs,restart}=await fixture(t,async({services,signal,update})=>{
    const service=services[0]!;
    started.push(service);
    update(0,'running','采集中');
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
    aborted.push(service);
  });
  const batch=['first','second','third','fourth'].map((service,index)=>
    jobs.start({...input,services:[service]},index%2?'private-scope':undefined));
  await t.waitFor(()=>assert.deepEqual(started,['first','second']));
  assert.deepEqual(batch.map(job=>jobs.read(job.id).status),['running','running','queued','queued']);
  const reopened=await restart();
  assert.deepEqual(aborted.sort(),['first','second']);
  for(const {id} of batch){
    const job=reopened.jobs.read(id);
    assert.equal(job.status,'interrupted');
    assert.equal(job.items[0]?.state,'failed');
  }
  assert.deepEqual(started,['first','second']);
});

test('关闭中止浏览器，重启仅标记未完成任务，保留已下载结果且不重放',async t=>{
  let calls=0,aborted=false;
  const entries=new Map<string,unknown>();
  const {jobs,store,restart}=await fixture(t,async({signal,update,path})=>{
    calls++;
    await writeFile(path(0),'archive');
    update(0,'downloaded','已下载');
    update(1,'running','采集中');
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{aborted=true;resolve();},{once:true}));
  },{task:(_category,id,event)=>entries.set(id,event)});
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
    assert.partialDeepStrictEqual(entries.get(key),{code:'job_interrupted',downloaded:1,failed:1});
  }
  assert.equal((await reopened.app.inject(jobsUrl+'/'+id+'/files/0')).body,'archive');
  for(const key of [id,other]){
    assert.equal((await reopened.app.inject({method:'DELETE',url:jobsUrl+'/'+key})).statusCode,204);
  }
  assert.deepEqual((await reopened.app.inject(jobsUrl)).json(),{items:[]});
  assert.equal(calls,1);
});

test('容器日志按服务下载，两个产品同名原包独立保存，单命中不建产品目录，重启后仍可清理',async t=>{
  const filename='log_20261228171501.123.zip';
  const content=(slot:number)=>zipSync({'server.log':Buffer.from('ERROR internal-'+slot+'\n')},{mtime:new Date(2026,0,1)});
  const {app,jobs,restart,directory}=await fixture(t,async({products,services,path,update})=>{
    const names=products?.(['MAE-1','MAE-2']);
    if(!names)return;
    for(let i=0;i<names.length*services.length;i++){
      if(i===1){update(i,'skipped','无匹配对象');continue;}
      await writeFile(path(i,filename),content(i));
      update(i,'downloaded','已下载');
    }
  });
  const payload={...input,services:['example1','example2']};
  const invalid=await app.inject({url:jobsUrl,method:'POST',payload:{...payload,product:'MAE-1'}});
  assert.equal(invalid.statusCode,400);
  const {id}=jobs.start(payload);
  await finished(jobs,id);
  const {app:again}=await restart();
  const url=jobsUrl+'/'+id;
  const job=(await again.inject(url)).json<Job>();
  assert.deepEqual(job.items.map(i=>i.service),payload.services);
  assert.deepEqual(job.items.map(i=>i.state),['downloaded','downloaded']);
  assert.match(job.items[0]!.message,/MAE-1、MAE-2/);
  assert.deepEqual((await again.inject(jobsUrl)).json().items,[job]);
  for(const index of [0,1]){
    const response=await again.inject(url+'/files/'+index);
    assert.equal(response.statusCode,200,response.body.slice(0,100));
    const files=unzipSync(response.rawPayload);
    const root=Object.keys(files)[0]!.split('/')[0]+'/';
    assert.match(root,/^probe_\d{8}_\d{6}_\d{6}\/$/);
    assert.doesNotMatch(Buffer.from(files[root+'diagnostic.txt']!).toString(),/secret|internal|example/);
    if(index===0){
      assert.deepEqual(Object.keys(files),[root+'diagnostic.txt',root+'MAE-1/'+filename,root+'MAE-2/'+filename]);
      for(const [folder,slot] of [['MAE-1',0],['MAE-2',2]] as const)
        assert.deepEqual(files[root+folder+'/'+filename],content(slot));
    }else{
      assert.deepEqual(Object.keys(files),[root+'diagnostic.txt',root+filename]);
      assert.deepEqual(files[root+filename],content(3));
    }
  }
  assert.equal((await again.inject(url+'/files/2')).statusCode,404);
  const folder=join(directory,'osmu-logs',id);
  await truncate(join(folder,'2.zip'),1);
  assert.equal((await again.inject(url+'/files/0')).statusCode,404);
  assert.equal((await again.inject({method:'DELETE',url})).statusCode,204);
  await assert.rejects(stat(folder),{code:'ENOENT'});
});

const owner={id:'DTS123456',seq:'012345abcdef',workspaceVersion:2} as const;
const scope='private-scope';
const signal=new AbortController().signal;
async function issueFixture(t:TestContext,collector:Collector){
  const result=await fixture(t,collector);
  const previous=process.env.OPS_ISSUE_WORKSPACE;
  process.env.OPS_ISSUE_WORKSPACE=join(result.directory,'work');
  t.after(()=>{
    if(previous===undefined)delete process.env.OPS_ISSUE_WORKSPACE;
    else process.env.OPS_ISSUE_WORKSPACE=previous;
  });
  return result;
}

test('问题单采完所有产品才给出候选，提前采集归档后单次选择，仅读取该产品的服务、摘要和原包',async t=>{
  const first=zipSync({'a.log':Buffer.from('ERROR first')});
  const second=zipSync({'b.log':Buffer.from('TIMEOUT second')});
  const names=['MAE-1','MAE-2','MAE-3','MAE-4'];
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const {app,jobs,restart}=await issueFixture(t,async({products,path,update})=>{
    assert.deepEqual(products!(names),names);
    // 第一个产品两个服务都命中，第二个只命中首个，第三个无日志，第四个只有不可解析的原包。
    for(const [slot,bytes] of [first,first,second,undefined,undefined,undefined,Buffer.from('binary'),undefined].entries()){
      if(!bytes){update(slot,'skipped','没有日志');continue;}
      await writeFile(path(slot),bytes);
      update(slot,'downloaded','已下载');
    }
    await gate;
  });
  const services=['one','two'];
  const {id}=jobs.start({...input,services},scope);
  const url=jobsUrl+'/'+id;
  const choose=(product:string,seq:string=owner.seq)=>app.inject({method:'POST',url:url+'/product',payload:{product,seq}});
  try{
    await t.waitFor(()=>assert.equal(jobs.read(id).items[0]?.state,'downloaded'));
    const running=jobs.read(id);
    assert.equal(running.products,undefined);
    assert.equal(running.product,undefined);
    assert.equal(running.items[0]?.downloadable,false);
    assert.ok(running.items.every(item=>!item.summary));
    assert.equal((await app.inject(url+'/files/0')).statusCode,404);
    assert.equal((await choose('MAE-2')).statusCode,409);
  }finally{release();}
  const done=await jobs.wait(id,signal);
  assert.deepEqual(done.products,['MAE-1','MAE-2','MAE-4']);
  assert.equal(done.product,undefined);
  assert.deepEqual(done.items.map(item=>item.service),services);
  assert.ok(done.items.every(item=>item.downloadable===false));
  assert.ok(done.items.every(item=>!item.summary));
  assert.deepEqual((await app.inject(url)).json(),done);
  assert.deepEqual((await app.inject(jobsUrl)).json(),{items:[done]});
  assert.deepEqual(jobs.checkRun(id,owner,scope),done);
  await assert.rejects(jobs.waitForProduct(id,owner,signal),{statusCode:409});
  assert.deepEqual(await jobs.bindRun(id,owner,scope),done);
  for(const product of [undefined,'MAE-1','MAE-2'])assert.throws(()=>jobs.evidenceArchives(id,owner,product,services));
  assert.deepEqual(jobs.findRun(owner),done);
  assert.equal((await choose('MAE-2')).statusCode,409);
  await assert.rejects(jobs.waitForProduct(id,{...owner,id:'DTS999999'},signal),{statusCode:409});
  const pending=jobs.waitForProduct(id,owner,signal);
  assert.equal((await app.inject(url)).json().awaitingProduct,true);
  assert.equal((await app.inject(jobsUrl)).json().items[0].awaitingProduct,true);
  await assert.rejects(jobs.waitForProduct(id,owner,signal),{statusCode:409});
  assert.equal((await app.inject({method:'DELETE',url})).statusCode,409);
  assert.throws(()=>jobs.forgetRun(owner),{statusCode:409});
  assert.equal((await app.inject(url+'/files/0')).statusCode,404);
  assert.equal((await choose('MAE-2','000000000000')).statusCode,409);
  assert.equal((await choose('../')).statusCode,400);
  for(const invalid of ['MAE-3','mae-1','unmatched'])assert.equal((await choose(invalid)).statusCode,409);
  const response=await choose('MAE-2');
  assert.equal(response.statusCode,200,response.body);
  const selected=await pending;
  assert.deepEqual(response.json(),selected);
  assert.equal(selected.product,'MAE-2');
  assert.equal((await app.inject(url)).json().awaitingProduct,undefined);
  assert.notEqual(selected.items[0]?.downloadable,false);
  assert.deepEqual(selected.items.map(i=>i.state),['downloaded','skipped']);
  assert.match(selected.items[0]!.summary!,/超时 1 行/);
  assert.doesNotMatch(JSON.stringify(selected),/ERROR 1 行/);
  assert.deepEqual(jobs.read(id,scope),selected);
  assert.deepEqual(await jobs.waitForProduct(id,owner,signal),selected);
  assert.deepEqual(await jobs.bindRun(id,owner,scope),selected);
  assert.equal((await choose('MAE-1')).statusCode,409);
  assert.equal((await choose('MAE-2')).statusCode,409);
  const next=await restart();
  assert.deepEqual(next.jobs.findRun(owner),selected);
  for(const product of [undefined,'MAE-1','mae-2'])assert.throws(()=>next.jobs.evidenceArchives(id,owner,product,services));
  const evidence=next.jobs.evidenceArchives(id,owner,'MAE-2',services);
  assert.deepEqual(evidence.map(file=>file.service),['one']);
  assert.deepEqual(await evidence[0]!.read(signal),Buffer.from(second));
  assert.deepEqual(next.jobs.evidenceArchives(id,owner,'MAE-2',['two']),[]);
  assert.deepEqual((await next.app.inject(url+'/files/0')).rawPayload,Buffer.from(second));
  for(const index of [1,2,3,4,5,6,7])assert.equal((await next.app.inject(url+'/files/'+index)).statusCode,404);
  assert.equal((await next.app.inject({method:'DELETE',url})).statusCode,204);
  await assert.rejects(evidence[0]!.read(signal),{statusCode:404});
});

test('问题单只自动使用唯一有原包的产品，空包或无日志时不要求选择，产品核对失败不能使用已有摘要',async t=>{
  const log=zipSync({'a.log':Buffer.from('ERROR second')});
  let visible=['MAE-1','MAE-2'],empty=false,mismatch=false;
  const {jobs,app}=await issueFixture(t,async({products,update,path,diagnose})=>{
    if(!products!(visible).length)return;
    update(0,'skipped','没有日志');
    await writeFile(path(1),empty?zipSync({}):log);
    update(1,'downloaded','已下载');
    if(mismatch)diagnose?.(1,'核对产品','product_mismatch');
  });
  const run=async()=>jobs.wait(jobs.start(input,scope,undefined,owner).id,signal);
  for(const product of ['MAE-2','../','CON'])assert.throws(()=>jobs.start({...input,product},scope),{statusCode:400});
  const job=await run();
  assert.deepEqual(job.products,['MAE-2']);
  assert.equal(job.product,'MAE-2');
  assert.match(job.items[0]?.summary??'',/ERROR 1 行/);
  assert.deepEqual(await jobs.waitForProduct(job.id,owner,signal),job);
  assert.deepEqual((await app.inject(jobsUrl+'/'+job.id+'/files/0')).rawPayload,Buffer.from(log));
  empty=true;
  const skipped=await run();
  assert.equal(skipped.products,undefined);
  assert.equal(skipped.product,undefined);
  assert.deepEqual(await jobs.waitForProduct(skipped.id,owner,signal),skipped);
  empty=false;
  mismatch=true;
  const bad=await run();
  assert.ok(bad.productError);
  assert.equal(bad.product,undefined);
  assert.equal(bad.items[0]?.summary,undefined);
  assert.throws(()=>jobs.evidenceArchives(bad.id,owner,undefined,input.services),{statusCode:404});
  assert.equal((await app.inject(jobsUrl+'/'+bad.id+'/files/0')).statusCode,404);
  visible=['MAE-3','mae-3'];
  assert.ok((await run()).productError);
});

test('问题单取消或重启立即结束等待，迟到的产品选择失效，重启不自动分析或重采',async t=>{
  let calls=0;
  const {app,jobs,restart}=await issueFixture(t,async({products,path,update})=>{
    calls++;
    for(const [i] of products!(['MAE-1','MAE-2']).entries()){
      await writeFile(path(i),'binary');
      update(i,'downloaded','已下载');
    }
  });
  const run=async()=>jobs.wait(jobs.start(input,scope,undefined,owner).id,signal);
  const first=await run(),controller=new AbortController();
  const waiting=jobs.waitForProduct(first.id,owner,controller.signal);
  controller.abort();
  await assert.rejects(waiting,{name:'AbortError'});
  const late=(id:string)=>({method:'POST' as const,url:jobsUrl+'/'+id+'/product',payload:{seq:owner.seq,product:'MAE-2'}});
  assert.equal((await app.inject(late(first.id))).statusCode,409);
  assert.equal((await app.inject({method:'DELETE',url:jobsUrl+'/'+first.id})).statusCode,204);
  const next=await run();
  const closed=assert.rejects(jobs.waitForProduct(next.id,owner,signal),{statusCode:503});
  const after=await restart();
  await closed;
  assert.equal((await after.app.inject(late(next.id))).statusCode,409);
  assert.equal(after.jobs.read(next.id).product,undefined);
  assert.equal((await after.app.inject(jobsUrl+'/'+next.id)).json().awaitingProduct,undefined);
  assert.equal(calls,2);
});
