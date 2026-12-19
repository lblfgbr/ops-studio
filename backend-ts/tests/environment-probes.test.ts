import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import Fastify from 'fastify';
import {chromium,type LaunchOptions} from 'playwright-core';
import {SshOperations} from '../src/infrastructure/ssh.js';
import {environmentInput,EnvironmentService} from '../src/modules/environment/environment.js';
import {environmentProbeRoutes} from '../src/modules/environment/probes.js';
import {probeWebLogin} from '../src/modules/osmu/browser.js';
import {TaskStore} from '../src/platform/store.js';

const hour=3_600_000,base='/api/environment-probes',secrets=/secret|private-|\.invalid/;
const host={releaseVersionId:1,type:'VM',name:'虚机',host:'vm.invalid',sshPort:2222,sshUser:'private-vm',password:'ssh-secret'};
const management={managementPlaneUrl:'https://admin.invalid:31945',managementPlaneUser:'private-admin',managementPlanePassword:'admin-secret'};
const business={businessPlaneUrl:'https://portal.invalid/app',businessPlaneUser:'private-portal',businessPlanePassword:'portal-secret'};
type Item={environmentId:number;channel:string;state:string;configured:boolean;requiresHttps:boolean;lastCheckedAt:string|null;nextCheckAt:string|null};

async function fixture(t:TestContext){
 t.mock.timers.enable({apis:['Date','setInterval'],now:Date.parse('2026-12-10T10:15:00Z')});
 const root=await mkdtemp(join(tmpdir(),'env-probes-'));
 const ssh=new SshOperations();
 const online:SshOperations['test']=async()=>({status:'REACHABLE',latencyMs:2,error:null});
 const login=t.mock.method(ssh,'test',online);
 const web=t.mock.fn<typeof probeWebLogin>(async()=>true);
 function open(){
  const app=Fastify(),store=new TaskStore(join(root,'store.sqlite')),env=new EnvironmentService(store,ssh);
  const {tick}=environmentProbeRoutes(app,store,env,ssh,web);
  const items=async()=>{
   const res=await app.inject(base);
   assert.equal(res.statusCode,200);
   assert.doesNotMatch(res.body,secrets);
   assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM environment_probes').all()),secrets);
   return res.json<{items:Item[]}>().items;
  };
  const retry=(id:number,channel:string,payload={})=>app.inject({method:'POST',url:base+'/'+id+'/'+channel+'/retry',payload});
  return {app,env,store,items,retry,tick,close:async()=>{await app.close();store.close();}};
 }
 let current=open();
 t.after(async()=>{await current.close();await rm(root,{force:true,recursive:true});});
 return {...current,login,web,restart:async()=>{await current.close();current=open();return current;}};
}

test('定时探测所有版本的环境，虚机和容器共用前台登录，构建环境只测后台，成功一小时内不再登录',async t=>{
 const {env,items,login,web}=await fixture(t);
 const vm=env.create(environmentInput.parse({...host,...management,...business}));
 const container=env.create(environmentInput.parse({...host,...management,type:'CONTAINER',name:'容器',host:'container.invalid',rootPassword:'root-secret'}));
 const build=env.create(environmentInput.parse({...host,...management,...business,type:'BUILD',name:'构建',host:'build.invalid',releaseVersionId:2}));
 assert.ok((await items()).every(item=>item.state==='pending'||item.state==='unconfigured'));
 assert.equal(web.mock.callCount()+login.mock.callCount(),0);
 t.mock.timers.tick(60_000);await setImmediate();
 assert.deepEqual(login.mock.calls.map(call=>call.arguments[0]).sort((a,b)=>a.host.localeCompare(b.host)),
  [build,container,vm].map(row=>env.target(row)));
 assert.deepEqual(web.mock.calls.map(call=>{
  const {url,username,password,channel}=call.arguments[0];
  return [channel,new URL(url).hostname,username,password];
 }).sort(),[
  ['business','portal.invalid','private-portal','portal-secret'],
  ['management','admin.invalid','private-admin','admin-secret'],
  ['management','admin.invalid','private-admin','admin-secret']
 ]);
 const rows=await items();
 assert.deepEqual(rows.filter(row=>row.environmentId===build.id).map(row=>row.channel),['ssh']);
 assert.equal(rows.filter(r=>r.state==='healthy').length,6);
 for(const row of rows.filter(r=>r.state==='healthy')){
  assert.equal(Date.parse(row.lastCheckedAt!),Date.now());
  assert.equal(Date.parse(row.nextCheckAt!),Date.now()+hour);
 }
 assert.equal(env.get(vm.id).version,vm.version);
 t.mock.timers.tick(hour-1);await setImmediate();
 assert.equal(login.mock.callCount(),3);assert.equal(web.mock.callCount(),3);
 t.mock.timers.tick(1);await setImmediate();
 assert.equal(login.mock.callCount(),6);assert.equal(web.mock.callCount(),6);
});

test('失败只暂停对应通道，重启或更新密码后仍需主动复测，复测失败保留告警，成功恢复排期',async t=>{
 const {env,login,web,tick,items,restart}=await fixture(t);
 const vm=env.create(environmentInput.parse({...host,...management,...business}));
 login.mock.mockImplementationOnce(async()=>({status:'FAILED',latencyMs:0,error:'private-diagnostic'}));
 web.mock.mockImplementation(async input=>{if(input.channel==='business')throw Error(input.password);return true;});
 await tick();
 const paused=(rows:Item[])=>rows.filter(r=>r.state==='paused').map(r=>r.channel).sort();
 assert.deepEqual(paused(await items()),['business','ssh']);
 const next=await restart();
 next.env.update(vm.id,environmentInput.parse({...host,...management,...business,version:vm.version,businessPlanePassword:'new-secret'}));
 t.mock.timers.tick(hour);await setImmediate();
 assert.deepEqual(paused(await next.items()),['business','ssh']);
 assert.equal(login.mock.callCount(),1);
 assert.equal(web.mock.callCount(),3);
 const failed=await next.retry(vm.id,'business');
 assert.equal(failed.statusCode,200);assert.doesNotMatch(failed.body,secrets);
 assert.equal(failed.json<Item>().state,'paused');
 assert.equal(web.mock.calls.at(-1)?.arguments[0].password,'new-secret');
 web.mock.mockImplementation(async()=>true);
 const ok=await next.retry(vm.id,'business');
 assert.equal(ok.statusCode,200);assert.equal(ok.json<Item>().state,'healthy');
 assert.deepEqual(paused(await next.items()),['ssh']);
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(login.mock.callCount(),1);assert.equal(web.mock.callCount(),7);
});

test('前台凭据缺失或地址不安全时不登录，复测接口拒绝指定目标、重复探测和未知环境',async t=>{
 const {env,items,tick,web,login,retry}=await fixture(t);
 const vm=env.create(environmentInput.parse({...host,...management,managementPlaneUrl:'http://admin.invalid'}));
 await tick();
 assert.equal(web.mock.callCount(),0);
 const rows=await items();
 assert.ok(rows.some(r=>r.channel==='management'&&r.state==='unconfigured'&&!r.configured&&r.requiresHttps));
 assert.ok(rows.some(r=>r.channel==='business'&&r.state==='unconfigured'&&!r.configured&&!r.requiresHttps));
 assert.equal((await retry(vm.id,'management')).statusCode,400);
 assert.equal((await retry(vm.id,'unknown')).statusCode,400);
 assert.equal((await retry(999,'ssh')).statusCode,404);
 assert.equal((await retry(vm.id,'ssh',{host:'other.invalid'})).statusCode,400);
 assert.equal((await retry(vm.id,'ssh')).statusCode,409);
 assert.equal(login.mock.callCount(),1);
 assert.equal(web.mock.callCount(),0);
});

test('只有登录配置变更的通道撤销原有成功状态，改名不触发重复登录',async t=>{
 const {env,web,login,tick,items}=await fixture(t);
 const config={...host,...management,...business};
 const vm=env.create(environmentInput.parse(config));
 await tick();
 const renamed=env.update(vm.id,environmentInput.parse({...config,name:'新名称',version:vm.version}));
 await tick();
 assert.equal(web.mock.callCount(),2);assert.equal(login.mock.callCount(),1);
 env.update(vm.id,environmentInput.parse({...config,version:renamed.version,managementPlaneUrl:'https://new.invalid'}));
 assert.deepEqual((await items()).filter(r=>r.state==='pending').map(r=>r.channel),['management']);
 await tick();
 assert.equal(web.mock.callCount(),3);assert.equal(login.mock.callCount(),1);
 assert.equal(new URL(web.mock.calls.at(-1)!.arguments[0].url).host,'new.invalid');
});

test('探测中不得重复提交，配置变更后不采纳过期成功结果，删除环境同时清理告警',async t=>{
 const {env,items,web,login,tick,retry,store}=await fixture(t);
 const vm=env.create(environmentInput.parse({...host,...management}));
 login.mock.mockImplementationOnce(async()=>({status:'FAILED',latencyMs:0,error:'private-diagnostic'}));
 let finish!:(result:boolean)=>void;
 web.mock.mockImplementationOnce(()=>new Promise<boolean>(resolve=>{finish=resolve;}));
 const running=tick();await setImmediate();
 try{
  assert.ok((await items()).some(r=>r.channel==='management'&&r.state==='running'));
  assert.equal((await retry(vm.id,'management')).statusCode,409);
  const independent=await retry(vm.id,'ssh');
  assert.equal(independent.statusCode,200);assert.equal(independent.json<Item>().state,'healthy');
  t.mock.timers.tick(hour);await setImmediate();assert.equal(web.mock.callCount(),1);
  env.update(vm.id,environmentInput.parse({...host,...management,version:vm.version,managementPlaneUrl:'https://new.invalid'}));
 }finally{finish(true);await running;}
 assert.ok((await items()).some(r=>r.channel==='management'&&r.state==='paused'));
 env.delete(vm.id);
 assert.deepEqual(await items(),[]);
 assert.deepEqual(store.db.prepare('SELECT * FROM environment_probes').all(),[]);
});

test('同一前台账号失败后，不自动使用其他环境保存的凭据再次登录',async t=>{
 const {env,web,restart,items,tick}=await fixture(t);
 env.create(environmentInput.parse({...host,...management}));
 env.create(environmentInput.parse({...host,...business,host:'vm2.invalid',name:'第二台',
  businessPlaneUrl:management.managementPlaneUrl+'/app',businessPlaneUser:management.managementPlaneUser,businessPlanePassword:'other-secret'}));
 web.mock.mockImplementation(async()=>false);
 await tick();
 assert.equal(web.mock.callCount(),1);
 assert.deepEqual((await items()).filter(r=>r.state==='paused').map(r=>r.channel).sort(),['business','management']);
 const next=await restart();
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(web.mock.callCount(),1);
 assert.equal((await next.items()).filter(r=>r.state==='paused').length,2);
});

test('相同账号的通道有一次登录失败时，其他通道已成功的排期也应立即暂停',async t=>{
 const {env,web,items,tick}=await fixture(t);
 env.create(environmentInput.parse({...host,...management,...business,
  businessPlaneUrl:management.managementPlaneUrl,businessPlaneUser:management.managementPlaneUser}));
 web.mock.mockImplementation(async input=>input.channel==='management');
 await tick();
 assert.equal(web.mock.callCount(),2);
 assert.deepEqual((await items()).filter(r=>r.state==='paused').map(r=>r.channel).sort(),['business','management']);
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(web.mock.callCount(),2);
});

test('进程中断留下的探测任务重启后标记待人工处理，不自动重放',async t=>{
 const {env,store,login,restart,tick}=await fixture(t);
 const build=env.create(environmentInput.parse({...host,type:'BUILD'}));
 await tick();
 store.db.prepare("UPDATE environment_probes SET state='running',next_at=NULL WHERE environment_id=?").run(build.id);
 const next=await restart();
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(login.mock.callCount(),1);
 const [interrupted]=await next.items();
 assert.equal(interrupted?.state,'paused');assert.equal(interrupted.nextCheckAt,null);
 assert.equal((await next.retry(build.id,'ssh')).json<Item>().state,'healthy');
 assert.equal(login.mock.callCount(),2);
});

test('应用关闭时中止登录，迟到的成功结果不得解除暂停，停止后没有新探测',async t=>{
 const {env,app,web,login,tick,restart}=await fixture(t);
 env.create(environmentInput.parse({...host,...management}));
 web.mock.mockImplementationOnce(({signal})=>new Promise(resolve=>{
  signal.addEventListener('abort',()=>resolve(true),{once:true});
 }));
 const running=tick();await setImmediate();
 await app.close();await running;
 assert.equal(web.mock.calls[0]?.arguments[0].signal.aborted,true);
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(web.mock.callCount(),1);assert.equal(login.mock.callCount(),1);
 const next=await restart();
 assert.ok((await next.items()).some(r=>r.channel==='management'&&r.state==='paused'));
});

test('前台使用独立无头登录，核实成功标志且不进入采集，明文、跨源与登录未成功均停止',async t=>{
 const pin=process.env.OPS_OSMU_TLS_SPKI_SHA256;
 delete process.env.OPS_OSMU_TLS_SPKI_SHA256;
 t.after(()=>{if(pin!==undefined)process.env.OPS_OSMU_TLS_SPKI_SHA256=pin;});
 const submitted:string[]=[],filled:string[]=[],visited:string[]=[],checks:string[]=[];
 let foreign=false,rejected=false,closed=0,marker='';
 const locator=(selector:string)=>{
  const control={
   selector,or:(alt:{selector:string})=>locator(selector===marker?selector:alt.selector),
   first:()=>control,filter:({hasText}:{hasText:RegExp})=>locator(hasText.test('退出登录')?'logout':'other'),
   fill:async(value:string)=>{filled.push(selector+':'+value);},click:async()=>{submitted.push(selector);},
   waitFor:async({state}:{state?:string})=>{
    if(!selector.startsWith('#username')){
     if(marker!==selector)throw Error('unavailable');
     checks.push(selector);
    }
    if(rejected&&state==='hidden')throw Error('private-diagnostic');
   }
  };
  return control;
 };
 const page={
  context:()=>context,locator,on:()=>{},setDefaultTimeout:()=>{},
  goto:async(url:string)=>{visited.push(url);},url:()=>foreign?'https://other.invalid':visited.at(-1)
 };
 const context={newPage:async()=>page,route:async()=>{},routeWebSocket:async()=>{},
  newCDPSession:async()=>({on:()=>{},send:async()=>{}})};
 const launch=t.mock.method(chromium,'launch',async(options:LaunchOptions)=>{
  assert.equal(options.headless,true);assert.equal(options.chromiumSandbox,true);
  return {newContext:async({acceptDownloads}:{acceptDownloads:boolean})=>{
   assert.equal(acceptDownloads,false);return context;
  },close:async()=>{closed++;}};
 });
 const input={url:'https://test.invalid/app?token=secret#hash',username:'test-user',password:'secret',signal:new AbortController().signal};
 const probe=(channel:'business'|'management',url=input.url)=>probeWebLogin({...input,channel,url});
 assert.equal(await probe('business','http://test.invalid'),false);
 assert.equal(await probe('management','https://user:secret@test.invalid'),false);
 assert.equal(launch.mock.callCount(),0);
 for(marker of ['#run-log-tab:visible','logout']){
  assert.equal(await probe('management'),true);assert.equal(await probe('business'),true);
  assert.deepEqual(visited.splice(0),['https://test.invalid/adminhomeui/index.html#/data-collection','https://test.invalid/app']);
  assert.deepEqual(checks.splice(0),[marker,marker]);
  assert.deepEqual(submitted.splice(0),['div.loginformbutton','div.loginformbutton']);
  assert.deepEqual(filled.splice(0),['#username:test-user','#value:secret','#username:test-user','#value:secret']);
 }
 foreign=true;assert.equal(await probe('business'),false);assert.equal(filled.length,0);
 foreign=false;rejected=true;assert.equal(await probe('management'),false);
 assert.equal(submitted.length,1);assert.equal(launch.mock.callCount(),6);assert.equal(closed,6);
});
