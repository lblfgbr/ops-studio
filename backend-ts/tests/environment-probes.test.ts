import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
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
type Item={environmentId:number;channel:string;state:string;message:string;configured:boolean;requiresHttps:boolean;lastCheckedAt:string|null;nextCheckAt:string|null};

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
  const post=(action:'retry'|'probe')=>async(id:number,channel:string,payload={})=>{
   const res=await app.inject({method:'POST',url:base+'/'+id+'/'+channel+'/'+action,payload});
   assert.doesNotMatch(res.body,secrets);
   return res;
  };
  return {app,env,store,items,retry:post('retry'),probe:post('probe'),tick,close:async()=>{await app.close();store.close();}};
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

test('失败通道两小时后自动复测，重启或更新密码不会提前登录，手动复测成功恢复每小时探测',async t=>{
 const {env,login,web,tick,items,restart}=await fixture(t);
 const vm=env.create(environmentInput.parse({...host,...management,...business}));
 login.mock.mockImplementationOnce(async()=>({status:'FAILED',latencyMs:0,error:'private-diagnostic'}));
 web.mock.mockImplementation(async input=>{if(input.channel==='business')throw Error(input.password);return true;});
 await tick();
 const paused=(rows:Item[])=>rows.filter(r=>r.state==='paused').map(r=>r.channel).sort();
 assert.deepEqual(paused(await items()),['business','ssh']);
 for(const row of (await items()).filter(r=>r.state==='paused')){
  assert.equal(row.nextCheckAt,new Date(Date.now()+2*hour).toISOString());
 }
 const next=await restart();
 next.env.update(vm.id,environmentInput.parse({...host,...management,...business,version:vm.version,businessPlanePassword:'new-secret'}));
 t.mock.timers.tick(hour);await setImmediate();
 assert.deepEqual(paused(await next.items()),['business','ssh']);
 assert.equal(login.mock.callCount(),1);
 assert.equal(web.mock.callCount(),3);
 const failed=await next.retry(vm.id,'business');
 assert.equal(failed.statusCode,200);assert.doesNotMatch(failed.body,secrets);
 assert.equal(failed.json<Item>().state,'paused');
 assert.equal(failed.json<Item>().nextCheckAt,new Date(Date.now()+2*hour).toISOString());
 assert.equal(web.mock.calls.at(-1)?.arguments[0].password,'new-secret');
 web.mock.mockImplementation(async()=>true);
 const ok=await next.retry(vm.id,'business');
 assert.equal(ok.statusCode,200);assert.equal(ok.json<Item>().state,'healthy');
 assert.deepEqual(paused(await next.items()),['ssh']);
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(login.mock.callCount(),2);assert.equal(web.mock.callCount(),7);
 assert.deepEqual(paused(await next.items()),[]);
});

test('手动复测失败后重新计时，持续失败每两小时只探测一次，自动恢复后每小时探测',async t=>{
 const {env,login,tick,retry,items}=await fixture(t);
 const build=env.create(environmentInput.parse({...host,type:'BUILD'}));
 const failed:SshOperations['test']=async()=>({status:'FAILED',latencyMs:1,error:'连接超时'});
 login.mock.mockImplementationOnce(failed);
 await tick();
 t.mock.timers.tick(hour);await setImmediate();
 login.mock.mockImplementationOnce(failed);
 assert.equal((await retry(build.id,'ssh')).json<Item>().state,'paused');
 login.mock.mockImplementationOnce(failed);
 const advance=async(ms:number,count:number)=>{
  t.mock.timers.tick(ms);await setImmediate();
  assert.equal(login.mock.callCount(),count);
 };
 await advance(2*hour-1,2);
 await advance(1,3);
 const [again]=await items();
 assert.equal(again?.state,'paused');
 assert.equal(again.nextCheckAt,new Date(Date.now()+2*hour).toISOString());
 await advance(2*hour-1,3);
 await advance(1,4);
 const [recovered]=await items();
 assert.equal(recovered?.state,'healthy');
 assert.equal(recovered.nextCheckAt,new Date(Date.now()+hour).toISOString());
 await advance(hour-1,4);
 await advance(1,5);
});

test('手动探测只登录所选通道，支持首次检查、主动刷新和解除告警，从本次结果重新计算下次探测时间',async t=>{
 const {env,items,probe,retry,login,web}=await fixture(t);
 const vm=env.create(environmentInput.parse({...host,...management,...business}));
 const run=async(state:'healthy'|'paused')=>{
  t.mock.timers.tick(10_000);
  const response=await probe(vm.id,'ssh');
  assert.equal(response.statusCode,200);
  const row=response.json<Item>();
  assert.equal(row.environmentId,vm.id);assert.equal(row.channel,'ssh');assert.equal(row.state,state);
  assert.equal(row.lastCheckedAt,new Date().toISOString());
  assert.equal(row.nextCheckAt,new Date(Date.now()+(state==='paused'?2:1)*hour).toISOString());
  const list=await items();
  assert.deepEqual(list.find(item=>item.channel==='ssh'),row);
  assert.equal(list.filter(item=>item.state==='pending'&&item.lastCheckedAt===null).length,2);
 };
 assert.equal((await retry(vm.id,'ssh')).statusCode,409);
 await run('healthy');
 assert.equal((await retry(vm.id,'ssh')).statusCode,409);
 await run('healthy');
 login.mock.mockImplementationOnce(async()=>({status:'FAILED',latencyMs:5,error:'连接超时'}));
 await run('paused');
 await run('healthy');
 assert.equal(web.mock.callCount(),0);assert.equal(login.mock.callCount(),4);
 assert.deepEqual(env.get(vm.id),vm);
});

test('SSH 和前台失败仅反馈可识别的原因，重启后按旧告警的上次探测时间恢复排期',async t=>{
 const {env,items,probe,web,login,store,restart}=await fixture(t);
 const vm=env.create(environmentInput.parse({...host,...management,...business}));
 const verify=async(channel:string,expected:RegExp)=>{
  const response=await probe(vm.id,channel);
  assert.equal(response.statusCode,200);
  const item=response.json<Item>();
  assert.equal(item.state,'paused');assert.match(item.message,expected);
  assert.equal(item.nextCheckAt,new Date(Date.now()+2*hour).toISOString());
  assert.deepEqual((await items()).find(row=>row.channel===channel),item);
 };
 for(const [error,expected] of [
  ['地址无法解析',/地址无法解析/],['端口拒绝连接',/端口拒绝连接/],['连接超时',/连接超时/],
  ['SSH 主机校验失败',/主机校验失败/],['private-diagnostic ssh-secret',/连接失败/],['账号或密码错误',/认证失败/]
 ] as const){
  login.mock.mockImplementationOnce(async()=>({status:'FAILED',latencyMs:1,error}));
  await verify('ssh',expected);
 }
 for(const [reason,expected] of [
  ['web_dns',/地址无法解析/],['web_refused',/拒绝连接/],['web_timeout',/超时/],['web_connection',/连接失败/],
  ['web_browser',/浏览器/],['web_origin',/登录页面地址/],['web_form',/登录表单/],['web_auth',/认证失败/],
  ['web_unverified',/未检测到登录成功标志/],['web_pin',/公钥指纹/],['web_tls',/TLS/],['web_certificate',/证书/]
 ] as const){
  web.mock.mockImplementationOnce(async(_input,report)=>{report?.(reason);return false;});
  await verify('management',expected);
 }
 web.mock.mockImplementationOnce(async input=>{throw Error('private-diagnostic '+input.url+input.password);});
 await verify('business',/网页登录/);
 store.db.prepare("UPDATE environment_probes SET reason='failed' WHERE channel='business'").run();
 const before=await items();
 assert.match(before.find(r=>r.channel==='business')!.message,/登录未通过/);
 t.mock.timers.tick(hour);await setImmediate();
 store.db.exec("UPDATE environment_probes SET next_at=NULL WHERE state='paused'");
 const next=await restart();
 assert.deepEqual(await next.items(),before);
 assert.equal((await next.retry(vm.id,'business')).json<Item>().state,'healthy');
 assert.equal((await next.items()).filter(r=>r.state==='paused').length,2);
 t.mock.timers.tick(hour);await setImmediate();
 assert.ok((await next.items()).every(row=>row.state==='healthy'));
});

test('前台凭据缺失或地址不安全时不登录，手动探测与复测拒绝指定目标和未知环境',async t=>{
 const {app,env,items,tick,web,login,retry,probe}=await fixture(t);
 const vm=env.create(environmentInput.parse({...host,...management,managementPlaneUrl:'http://admin.invalid'}));
 await tick();
 assert.equal(web.mock.callCount(),0);
 const rows=await items();
 assert.ok(rows.some(r=>r.channel==='management'&&r.state==='unconfigured'&&!r.configured&&r.requiresHttps));
 assert.ok(rows.some(r=>r.channel==='business'&&r.state==='unconfigured'&&!r.configured&&!r.requiresHttps));
 const build=env.create(environmentInput.parse({...host,...management,type:'BUILD'}));
 for(const run of [probe,retry]){
  assert.equal((await run(vm.id,'management')).statusCode,400);
  assert.equal((await run(vm.id,'business')).statusCode,400);
  assert.equal((await run(build.id,'management')).statusCode,400);
  assert.equal((await run(vm.id,'unknown')).statusCode,400);
  assert.equal((await run(999,'ssh')).statusCode,404);
  assert.equal((await run(vm.id,'ssh',{host:'other.invalid',password:'private-password'})).statusCode,400);
 }
 const query=await app.inject({method:'POST',url:base+'/'+vm.id+'/ssh/probe?host=other.invalid'});
 assert.equal(query.statusCode,400);assert.doesNotMatch(query.body,secrets);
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
 const {env,items,web,login,tick,retry,probe,store}=await fixture(t);
 const vm=env.create(environmentInput.parse({...host,...management}));
 login.mock.mockImplementationOnce(async()=>({status:'FAILED',latencyMs:0,error:'private-diagnostic'}));
 let finish!:(result:boolean)=>void;
 web.mock.mockImplementationOnce(()=>new Promise<boolean>(resolve=>{finish=resolve;}));
 const running=tick();await setImmediate();
 try{
  assert.ok((await items()).some(r=>r.channel==='management'&&r.state==='running'&&r.lastCheckedAt===null));
  assert.equal((await retry(vm.id,'management')).statusCode,409);
  assert.equal((await probe(vm.id,'management')).statusCode,409);
  const independent=await retry(vm.id,'ssh');
  assert.equal(independent.statusCode,200);assert.equal(independent.json<Item>().state,'healthy');
  t.mock.timers.tick(hour);await setImmediate();assert.equal(web.mock.callCount(),1);
  env.update(vm.id,environmentInput.parse({...host,...management,version:vm.version,managementPlaneUrl:'https://new.invalid'}));
  assert.equal((await probe(vm.id,'management')).statusCode,409);
 }finally{finish(true);await running;}
 t.mock.timers.tick(2*hour);await setImmediate();
 assert.equal(web.mock.callCount(),1);
 assert.ok((await items()).some(r=>r.channel==='management'&&r.state==='paused'&&r.nextCheckAt===null&&/配置已变更/.test(r.message)));
 env.delete(vm.id);
 assert.deepEqual(await items(),[]);
 assert.deepEqual(store.db.prepare('SELECT * FROM environment_probes').all(),[]);
});

test('同一前台账号持续失败，跨环境共用两小时等待期，不连续尝试多份凭据',async t=>{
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
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(web.mock.callCount(),2);
 assert.equal(web.mock.calls[1]?.arguments[0].channel,web.mock.calls[0]?.arguments[0].channel);
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(web.mock.callCount(),2);
 const shared=(await next.items()).find(row=>row.state==='paused'&&row.nextCheckAt===null);
 assert.ok(shared);
 const failed=await next.retry(shared.environmentId,shared.channel);
 assert.equal(failed.json<Item>().nextCheckAt,new Date(Date.now()+2*hour).toISOString());
 await restart();
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(web.mock.callCount(),3);
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(web.mock.callCount(),4);
 assert.equal(web.mock.calls.at(-1)?.arguments[0].channel,shared.channel);
});

test('同账号通道失败后手动探测互斥，复测成功的通道先恢复每小时探测',async t=>{
 const {env,web,items,tick,probe,retry}=await fixture(t);
 const vm=env.create(environmentInput.parse({...host,...management,...business,
  businessPlaneUrl:management.managementPlaneUrl,businessPlaneUser:management.managementPlaneUser}));
 web.mock.mockImplementation(async input=>input.channel==='management');
 const first=new Date().toISOString();
 await tick();
 assert.equal(web.mock.callCount(),2);
 assert.deepEqual((await items()).filter(r=>r.state==='paused').map(r=>r.channel).sort(),['business','management']);
 t.mock.timers.tick(hour/2);await setImmediate();
 assert.equal(web.mock.callCount(),2);
 let finish!:(ok:boolean)=>void,entered!:()=>void;
 const gate=new Promise<boolean>(resolve=>{finish=resolve;});
 const started=new Promise<void>(resolve=>{entered=resolve;});
 web.mock.mockImplementationOnce(()=>{entered();return gate;});
 const running=probe(vm.id,'management');
 await Promise.race([started,running]);
 try{
  assert.ok((await items()).some(r=>r.channel==='management'&&r.state==='running'&&r.lastCheckedAt===first));
  assert.equal((await probe(vm.id,'business')).statusCode,409);
  assert.equal((await retry(vm.id,'business')).statusCode,409);
  assert.equal(web.mock.callCount(),3);
 }finally{finish(true);}
 assert.equal((await running).json<Item>().state,'healthy');
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(web.mock.callCount(),4);
 assert.equal(web.mock.calls.at(-1)?.arguments[0].channel,'management');
 assert.deepEqual((await items()).filter(r=>r.state==='paused').map(r=>r.channel),['business']);
});

test('进程中断留下的探测任务重启后标记待人工处理，不自动重放',async t=>{
 const {env,store,login,restart,tick}=await fixture(t);
 const build=env.create(environmentInput.parse({...host,type:'BUILD'}));
 await tick();
 store.db.prepare("UPDATE environment_probes SET state='running',next_at=NULL WHERE environment_id=?").run(build.id);
 const next=await restart();
 t.mock.timers.tick(3*hour);await setImmediate();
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

const site='https://test.invalid',custom=site+'/app',admin=site+'/adminhomeui/index.html#/data-collection';
const login=site+'/login',home=site+'/home';
type WebPage={
 url?:string;entry?:string;landing?:string;form?:boolean;marker?:string;notice?:string;
 before?:string;transition?:string;alert?:boolean;portalMenu?:boolean;menuDelay?:number;
 buttons?:boolean[];status?:number;entries?:(number|'incomplete')[];navigationError?:string;landingStatus?:number;
};

function webFixture(t:TestContext){
 const pin=process.env.OPS_OSMU_TLS_SPKI_SHA256;
 delete process.env.OPS_OSMU_TLS_SPKI_SHA256;
 t.after(()=>{if(pin===undefined)delete process.env.OPS_OSMU_TLS_SPKI_SHA256;else process.env.OPS_OSMU_TLS_SPKI_SHA256=pin;});
 let current:WebPage={},closed=0;
 const launch=t.mock.method(chromium,'launch',async(options:LaunchOptions)=>{
  assert.equal(options.headless,true);assert.equal(options.chromiumSandbox,true);
  assert.deepEqual(options.args,[]);
  return {newContext:async({acceptDownloads,ignoreHTTPSErrors}:{acceptDownloads:boolean;ignoreHTTPSErrors?:boolean})=>{
   assert.equal(acceptDownloads,false);assert.equal(ignoreHTTPSErrors,true);return context;
  },close:async()=>{closed++;}};
 });
 const actions:string[]=[],visited:string[]=[];
 const events=new EventEmitter(),frame={};
 let submitted=false,polls=0;
 const transitioning=()=>!!current.transition&&polls<3;
 const locator=(selector:string)=>{
  const checkButtons=()=>{
   if(!selector.startsWith('div.loginformbutton'))return;
   const matches=(current.buttons??[true]).filter(visible=>visible||!selector.endsWith(':visible'));
   if(matches.length!==1)throw Error('strict mode violation');
  };
  const control={
   selector,or:(alt:{selector:string})=>locator(selector===current.marker?selector:alt.selector),
   first:()=>control,filter:({hasText}:{hasText:RegExp})=>selector.startsWith('[role=alert]')?control:locator(hasText.test('退出登录')?'logout':'other'),
   fill:async(value:string)=>{actions.push(selector+':'+value);},
   click:async()=>{
    checkButtons();
    actions.push(selector);submitted=true;
    events.emit('response',{request:()=>({isNavigationRequest:()=>true}),frame:()=>frame,status:()=>current.landingStatus??200});
   },
   waitFor:async()=>{
    checkButtons();
    if(selector==='#value:visible'&&current.entries?.[visited.length-1]==='incomplete')throw Error('private-diagnostic');
   },
   isVisible:async()=>{
    if(selector.startsWith('#username'))return transitioning()||!!current.form;
    if(selector.startsWith('[role=alert]'))return !!current.alert;
    if(selector.startsWith('nav:visible'))return !!current.portalMenu&&polls>(current.menuDelay??0);
    return selector===current.marker;
   },
   innerText:async()=>!submitted?current.before??'登录':transitioning()?current.transition:current.notice??'首页'
  };
  return control;
 };
 const page={
  context:()=>context,locator,on:events.on.bind(events),mainFrame:()=>frame,setDefaultTimeout:()=>{},
  waitForTimeout:async(ms:number)=>{if(submitted)polls++;actions.push('wait:'+ms);},
  goto:async(url:string)=>{
   visited.push(url);
   if(current.navigationError)throw Error('net::'+current.navigationError+' private-diagnostic');
   const status=current.entries?.[visited.length-1]??current.status??200;
   return {status:()=>status==='incomplete'?200:status};
  },
  url:()=>submitted&&!transitioning()&&current.landing?current.landing:current.entry??visited.at(-1)
 };
 const context={newPage:async()=>page,route:async()=>{},routeWebSocket:async()=>{},
  newCDPSession:async()=>({on:()=>{},send:async()=>{}})};
 async function probe(input:WebPage,expected='success',channel:'business'|'management'='business'){
  current=input;submitted=false;polls=0;visited.length=0;actions.length=0;
  events.removeAllListeners();
  const reasons:string[]=[];
  const ok=await probeWebLogin({channel,url:input.url??custom+'?token=secret#hash',username:'test-user',password:'secret',
   signal:new AbortController().signal},reason=>reasons.push(reason));
  assert.deepEqual({ok,reasons},{ok:expected==='success',reasons:expected==='success'?[]:[expected]});
  const attempt=['#username:visible:test-user','#value:visible:secret','wait:500','div.loginformbutton:visible'];
  assert.deepEqual(actions.slice(0,4),submitted?attempt:[]);
  assert.ok(actions.slice(4).every(step=>step==='wait:500'));
  return {visited:[...visited],polls:actions.length-4,submitted};
 }
 return {probe,launch,closed:()=>closed};
}

test('管理面和业务面均从指定路径查找完整表单，缺失时依次检查管理入口和根路径，只提交一次',async t=>{
 const {probe,launch,closed}=webFixture(t);
 for(const channel of ['management','business'] as const){
  for(const marker of ['#run-log-tab:visible','logout']){
   const direct=await probe({marker},'success',channel);
   assert.deepEqual(direct.visited,[custom]);
   assert.ok(direct.submitted);
  }
  const fallback=await probe({entries:[404,'incomplete'],entry:login,landing:home},'success',channel);
  assert.deepEqual(fallback.visited,[custom,admin,site+'/']);
  assert.equal(fallback.polls,2);
  const root=await probe({url:site,entries:[404],entry:login,landing:home},'success',channel);
  assert.deepEqual(root.visited,[admin,site+'/']);
  const route=await probe({url:admin,entries:[404],entry:login,landing:home},'success',channel);
  assert.deepEqual(route.visited,[admin,site+'/']);
  const fromLogin=await probe({entry:login,landing:home+'?from=login'},'success',channel);
  assert.equal(fromLogin.polls,2);
 }
 assert.equal(closed(),launch.mock.callCount());
});

test('两个登录按钮只匹配唯一可见项，两个都可见时不提交凭据',async t=>{
 const {probe}=webFixture(t);
 for(const channel of ['management','business'] as const){
  for(const buttons of [[false,true],[true,false]]){
   const result=await probe({buttons,url:site,marker:'#run-log-tab:visible'},'success',channel);
   assert.deepEqual(result.visited,[admin]);
   assert.ok(result.submitted);
  }
  const ambiguous=await probe({buttons:[true,true],url:site},'web_form',channel);
  assert.ok(!ambiguous.submitted);
 }
});

test('探测提交后必须确认同源落地且表单已消失，认证失败和超时均不换入口重试',async t=>{
 const {probe,closed,launch}=webFixture(t);
 for(const notice of ['用户名或密码错误','登录失败：账号或密码错误，请重试','Incorrect username or password']){
  const result=await probe({entry:login,form:true,notice},'web_auth');
  assert.deepEqual(result.visited,[custom]);assert.equal(result.polls,1);
 }
 const denied=await probe({entry:login,landing:home,notice:'登录失败：账号或密码错误，请重试'},'web_auth');
 assert.deepEqual(denied.visited,[custom]);assert.equal(denied.polls,1);
 for(const input of [
  {entry:login,form:true,notice:'用户名或密码错误时请重试'},
  {entry:custom},{entry:login,landing:home,form:true,marker:'logout'},{entry:login,landing:home,notice:''}
 ]){
  const result=await probe(input,'web_unverified');
  assert.deepEqual(result.visited,[custom]);assert.equal(result.polls,30);
 }
 const foreign=await probe({entry:login,landing:'https://other.invalid/home'},'web_origin');
 assert.deepEqual(foreign.visited,[custom]);assert.ok(foreign.submitted);
 const failed=await probe({entry:login,landing:home,landingStatus:503,marker:'logout'},'web_http_server');
 assert.deepEqual(failed.visited,[custom]);assert.ok(failed.submitted);
 assert.equal(closed(),launch.mock.callCount());
});

test('业务面根路径提交一次，等待跳转完成，不把历史告警和跳转中的提示当作本次认证失败',async t=>{
 const {probe}=webFixture(t);
 const landing=site+'/ossfacewebsite/index.html';
 for(const screen of [
  {marker:'logout',notice:'历史告警\n认证失败'},
  {portalMenu:true,notice:'运维首页\n认证失败'},
  {portalMenu:true,menuDelay:2,notice:'运维首页\n认证失败'},
  {notice:'上次认证失败时间 08:00\n首页'},
  {transition:'Invalid license',notice:'业务首页'},
  {transition:'认证失败',notice:'业务首页'}
 ]){
  const result=await probe({url:site,entries:[404],entry:login,landing,...screen});
  assert.deepEqual(result.visited,[admin,site+'/']);
  assert.ok(result.submitted);
  if(screen.transition||screen.menuDelay)assert.ok(result.polls>=4);
 }
});

test('登录页原有提示和非认证英文不等于拒绝，活动错误、拒绝页及 HTTP 错误不能判成功',async t=>{
 const {probe}=webFixture(t);
 const landing=site+'/ossfacewebsite/index.html';
 for(const notice of ['连续密码错误将锁定账号','Invalid license','incorrect settings']){
  await probe({entry:login,before:notice,form:true,notice},'web_unverified');
 }
 for(const screen of [
  {landing,notice:'身份验证失败'},
  {landing:site+'/help',transition:'认证失败',notice:'请联系管理员'},
  {landing,portalMenu:true,notice:'账号或密码错误',alert:true},
  {landing,portalMenu:true,notice:'密码错误'},
  {landing,marker:'logout',notice:'Incorrect username or password'},
  {landing,portalMenu:true,notice:'Invalid password'},
  {landing,transition:'账号或密码错误',notice:'权限不足'},
  {landing,marker:'logout',notice:'认证失败',alert:true},
  {form:true,before:'连续密码错误将锁定账号',notice:'连续密码错误将锁定账号\n用户名或密码错误'},
  {form:true,notice:'Invalid credentials'}
 ]){
  const result=await probe({entry:login,...screen},'web_auth');
  assert.deepEqual(result.visited,[custom]);
 }
 await probe({entry:login,landing,marker:'logout',landingStatus:403},'web_http_denied');
 await probe({entry:login,landing,portalMenu:true,notice:'',form:false},'web_unverified');
});

test('探测禁止明文、跨源和异常入口提交凭据，保留访问失败原因，证书错误及限流立即停止',async t=>{
 const {probe,launch,closed}=webFixture(t);
 for(const url of ['http://test.invalid','https://user:secret@test.invalid','test.invalid']){
  await probe({url},'web_origin');
 }
 assert.equal(launch.mock.callCount(),0);
 const foreign=await probe({entry:'https://other.invalid'},'web_origin');
 assert.deepEqual(foreign.visited,[custom]);assert.ok(!foreign.submitted);
 const missing=await probe({entries:['incomplete','incomplete','incomplete']},'web_form');
 assert.ok(!missing.submitted);
 for(const [status,reason] of [[401,'web_http_auth'],[403,'web_http_denied'],[404,'web_http_missing'],
  [429,'web_http_limit'],[503,'web_http_server'],[400,'web_http_client']] as const){
  const result=await probe({status},reason);
  assert.ok(!result.submitted);
  if(status===429)assert.deepEqual(result.visited,[custom]);
 }
 for(const [navigationError,reason] of [
  ['ERR_CERT_AUTHORITY_INVALID','web_certificate'],['ERR_NAME_NOT_RESOLVED','web_dns'],['ERR_SSL_PROTOCOL_ERROR','web_tls'],
  ['ERR_CONNECTION_REFUSED','web_refused'],['ERR_CONNECTION_TIMED_OUT','web_timeout'],
  ['ERR_FAILED at https://test.invalid/ERR_CERT_AUTHORITY_INVALID','web_connection']
 ] as const){
  const result=await probe({navigationError},reason);
  assert.ok(!result.submitted);
  if(reason==='web_certificate')assert.deepEqual(result.visited,[custom]);
 }
 assert.equal(closed(),launch.mock.callCount());
 launch.mock.mockImplementation(async()=>{throw Error('private-diagnostic');});
 await probe({},'web_browser');
});

test('两面探测只在独立上下文忽略证书错误，不加载日志采集的公钥指纹',async t=>{
 const {probe,launch}=webFixture(t);
 for(const value of ['',Buffer.alloc(32,1).toString('base64'),'invalid-pin']){
  process.env.OPS_OSMU_TLS_SPKI_SHA256=value;
  for(const channel of ['management','business'] as const){
   const result=await probe({entry:login,landing:home},'success',channel);
   assert.ok(result.submitted);
  }
 }
 assert.equal(launch.mock.callCount(),6);
});
