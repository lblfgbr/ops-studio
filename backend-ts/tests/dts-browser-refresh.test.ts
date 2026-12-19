import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {DtsRefresh} from '../src/modules/autout/dts-refresh.js';
import {DtsSettings} from '../src/modules/autout/dts-settings.js';
import {AuthorizationRequired,endpoint} from '../src/modules/autout/dts-sso.js';
import {SsoSessionStore,type SessionState} from '../src/modules/sso/session-store.js';
import {TaskStore} from '../src/platform/store.js';

const hour=3600000;
function fixture(t:TestContext){
 const previous=process.env.OPS_DTS_SSO_COOKIE_FILE;
 delete process.env.OPS_DTS_SSO_COOKIE_FILE;
 t.mock.method(globalThis,'fetch',async()=>{throw Error('测试禁止真实请求');});
 const root=mkdtempSync(join(tmpdir(),'dts-browser-')),store=new TaskStore(':memory:');
 const settings=new DtsSettings(store,join(root,'key'));
 const login=t.mock.fn(async(_signal:AbortSignal)=>'private-login-token');
 const refresh=t.mock.fn(async(_signal:AbortSignal)=>'private-renewed-token');
 const close=t.mock.fn(async()=>{});
 const sessions=new SsoSessionStore(store,endpoint,join(root,'sso.key'));
 const state:SessionState={cookies:[{
  name:'session',value:'private-login-state',domain:new URL(endpoint).hostname,path:'/',expires:-1,
  secure:true,httpOnly:true,sameSite:'Lax'
 }],origins:[]};
 const sessionState=t.mock.fn(async()=>state);
 const open=t.mock.fn((_saved?:SessionState)=>({login,refresh,close,sessionState}));
 const jobs:DtsRefresh[]=[];
 function start(){
  const job=new DtsRefresh(store,settings,undefined,open,sessions);
  jobs.push(job);
  return job;
 }
 t.after(async()=>{
  if(previous===undefined)delete process.env.OPS_DTS_SSO_COOKIE_FILE;else process.env.OPS_DTS_SSO_COOKIE_FILE=previous;
  for(const job of jobs)await job.stop();
  store.close();rmSync(root,{recursive:true,force:true});
 });
 return {job:start(),start,settings,store,open,login,refresh,close,sessions,state,sessionState};
}

test('显式登录后每小时复用会话，关闭刷新释放窗口并保留最近的 Token',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const {job,settings,store,open,login,refresh,close}=fixture(t);
 assert.equal(job.status().mode,'browser');
 assert.equal(open.mock.callCount(),0);
 const pending=job.login();
 assert.equal(pending.busy,true);assert.equal(pending.loginPending,true);
 await setImmediate();
 const ready=job.status();
 assert.equal(ready.busy,false);assert.equal(ready.loginPending,false);assert.equal(ready.enabled,true);
 assert.equal(ready.next-ready.last,hour);assert.equal(settings.token(),'private-login-token');
 t.mock.timers.tick(hour-1);assert.equal(refresh.mock.callCount(),0);
 t.mock.timers.tick(1);await setImmediate();
 assert.equal(refresh.mock.callCount(),1);assert.equal(open.mock.callCount(),1);assert.equal(login.mock.callCount(),1);
 assert.equal(settings.token(),'private-renewed-token');
 assert.doesNotMatch(JSON.stringify([ready,job.status(),store.records('dts-settings')]),/private-(login|renewed)-token/);
 const disabled=job.disable();await setImmediate();
 assert.equal(disabled.enabled,false);assert.equal(disabled.next,0);assert.equal(close.mock.callCount(),1);
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(refresh.mock.callCount(),1);assert.equal(settings.token(),'private-renewed-token');
});

test('首次登录失败不启用刷新，不泄漏异常原文或替换旧 Token',async t=>{
 const {job,settings,store,login,close}=fixture(t);
 settings.save('previous-token');
 login.mock.mockImplementationOnce(async()=>{throw Error('private-login-detail');});
 job.login();await setImmediate();
 const failed=job.status();
 assert.equal(failed.enabled,false);assert.equal(failed.next,0);assert.equal(failed.busy,false);
 assert.equal(failed.loginPending,false);assert.equal(close.mock.callCount(),1);
 assert.equal(settings.token(),'previous-token');
 assert.doesNotMatch(JSON.stringify([failed,store.records('dts-settings')]),/private-login-detail|previous-token/);
});

test('登录中拒绝并发，取消后迟到的成功结果不能覆盖新会话',async t=>{
 const {job,settings,login,close}=fixture(t);
 let release!:(token:string)=>void;
 const delayed=new Promise<string>(resolve=>{release=resolve;});
 login.mock.mockImplementationOnce(async()=>delayed);
 job.login();await setImmediate();
 assert.throws(()=>job.login(),{statusCode:409});
 await assert.rejects(job.refresh(),{statusCode:409});
 const cancelled=job.disable();await setImmediate();
 assert.equal(cancelled.busy,false);assert.equal(cancelled.loginPending,false);
 assert.equal(login.mock.calls[0]!.arguments[0].aborted,true);assert.equal(close.mock.callCount(),1);
 job.login();await setImmediate();
 const current=job.status();
 release('discarded-token');await setImmediate();
 assert.equal(settings.token(),'private-login-token');assert.deepEqual(job.status(),current);
 assert.equal(close.mock.callCount(),1);
});

test('刷新时关闭会话可取消写入，手动保存的 Token 优先',async t=>{
 const {job,settings,refresh,close}=fixture(t);
 job.login();await setImmediate();
 let release!:(token:string)=>void;
 refresh.mock.mockImplementationOnce(()=>new Promise<string>(resolve=>{release=resolve;}));
 const pending=job.refresh();await setImmediate();
 assert.throws(()=>job.login(),{statusCode:409});
 job.disable();settings.save('manual-token');
 release('discarded-token');await pending;
 assert.equal(refresh.mock.calls[0]!.arguments[0].aborted,true);assert.equal(close.mock.callCount(),1);
 assert.equal(settings.token(),'manual-token');assert.equal(job.status().next,0);assert.equal(job.status().enabled,false);
});

test('网络故障保留排期，授权过期暂停并保留旧 Token，重新登录恢复',async t=>{
 const {job,settings,refresh,login,close,store}=fixture(t);
 job.login();await setImmediate();
 const last=job.status().last;
 refresh.mock.mockImplementationOnce(async()=>{throw Error('private-network-detail');});
 const retry=await job.refresh();
 assert.equal(retry.problem,'network');assert.equal(retry.last,last);assert.ok(retry.next>Date.now());
 assert.equal(settings.token(),'private-login-token');assert.equal(close.mock.callCount(),0);
 assert.doesNotMatch(JSON.stringify([retry,store.records('dts-settings')]),/private-network-detail/);
 refresh.mock.mockImplementationOnce(async()=>{throw new AuthorizationRequired('rejected');});
 const expired=await job.refresh();
 assert.equal(expired.problem,'authorization');assert.equal(expired.enabled,true);
 assert.equal(expired.last,last);assert.equal(expired.next,0);assert.equal(settings.token(),'private-login-token');
 assert.equal(close.mock.callCount(),1);assert.equal(login.mock.callCount(),1);
 job.login();await setImmediate();
 const resumed=job.status();
 assert.equal(resumed.problem,'');assert.equal(resumed.next-resumed.last,hour);assert.equal(login.mock.callCount(),2);
});

test('兼容旧版本仅保存 Token 的记录，需首次认证，不自动启动窗口',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const {job,start,settings,open,refresh,close,sessions}=fixture(t);
 job.login();await setImmediate();
 const last=job.status().last;
 await job.stop();assert.equal(close.mock.callCount(),1);
 sessions.clear();
 const restored=start(),paused=restored.status();
 assert.equal(paused.mode,'browser');assert.equal(paused.enabled,true);assert.equal(paused.last,last);
 assert.equal(paused.authorizationIssue,'login-required');assert.equal(paused.next,0);
 t.mock.timers.tick(hour);await setImmediate();
 assert.equal(open.mock.callCount(),1);assert.equal(refresh.mock.callCount(),0);
 assert.equal(settings.token(),'private-login-token');
});

test('登录五分钟超时释放会话，随后返回的 Token 无效',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const {job,settings,login,close}=fixture(t);
 let release!:(value:string)=>void;
 login.mock.mockImplementationOnce(()=>new Promise<string>(resolve=>{release=resolve;}));
 settings.save('previous-token');
 job.login();
 t.mock.timers.tick(299999);await setImmediate();
 assert.equal(job.status().loginPending,true);
 t.mock.timers.tick(1);await setImmediate();
 assert.equal(job.status().authorizationIssue,'login-timeout');
 assert.equal(job.status().enabled,false);assert.equal(job.status().busy,false);
 assert.equal(close.mock.callCount(),1);
 release('discarded-token');await setImmediate();
 assert.equal(settings.token(),'previous-token');
});

test('刷新状态保存失败时回滚 Token，释放未启用的会话，修复后可以重新登录',async t=>{
 const {job,settings,store,close}=fixture(t);
 settings.save('previous-token');
 store.db.exec(`CREATE TRIGGER block_refresh BEFORE INSERT ON domain_records
  WHEN NEW.domain='dts-settings' AND NEW.id='refresh'
  BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
 job.login();await setImmediate();
 assert.equal(job.status().problem,'storage');assert.equal(job.status().enabled,false);
 assert.equal(job.status().next,0);assert.equal(job.status().busy,false);assert.equal(close.mock.callCount(),1);
 assert.equal(settings.token(),'previous-token');assert.equal(store.getRecord('sso','session'),undefined);
 store.db.exec('DROP TRIGGER block_refresh');
 job.login();await setImmediate();
 assert.equal(job.status().problem,'');assert.equal(job.status().enabled,true);
 assert.equal(settings.token(),'private-login-token');
});

test('重启按原定时间静默刷新，保留轮换后的登录状态，关闭自动刷新后彻底清除',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const {job,start,login,refresh,state,sessions,settings,open,store}=fixture(t);
 job.login();await setImmediate();
 const ready=job.status();
 assert.deepEqual(sessions.read(),state);
 await job.stop();
 t.mock.timers.tick(100000);
 const restored=start();
 assert.equal(restored.status().restored,true);assert.equal(restored.status().next,ready.next);
 assert.deepEqual(open.mock.calls[1]?.arguments[0],state);
 assert.equal(login.mock.callCount(),1);assert.equal(refresh.mock.callCount(),0);
 state.cookies[0]!.value='private-rotated-state';
 t.mock.timers.tick(hour-100001);await setImmediate();assert.equal(refresh.mock.callCount(),0);
 t.mock.timers.tick(1);await setImmediate();
 assert.equal(restored.status().restored,false);assert.equal(refresh.mock.callCount(),1);
 assert.equal(settings.token(),'private-renewed-token');assert.deepEqual(sessions.read(),state);
 assert.doesNotMatch(JSON.stringify([restored.status(),store.records('sso'),store.records('dts-settings')]),/private-/);
 await restored.stop();
 const again=start();assert.deepEqual(open.mock.calls[2]?.arguments[0],state);
 again.disable();assert.equal(sessions.read(),undefined);assert.equal(settings.token(),'private-renewed-token');
 const off=start();assert.equal(off.status().enabled,false);assert.equal(off.status().next,0);
 assert.equal(login.mock.callCount(),1);
});

test('重启时错过的多轮刷新仅补一次，断网保留会话，失效后暂停且不自动重新认证',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const {job,start,login,refresh,sessions,settings}=fixture(t);
 job.login();await setImmediate();await job.stop();
 t.mock.timers.tick(hour*5);
 refresh.mock.mockImplementationOnce(async()=>{throw Error('offline');});
 const restored=start();t.mock.timers.tick(10);await setImmediate();
 assert.equal(refresh.mock.callCount(),1);assert.equal(restored.status().problem,'network');
 assert.ok(sessions.read());assert.ok(restored.status().next>Date.now());
 await restored.stop();
 const online=start();
 refresh.mock.mockImplementationOnce(async()=>{throw new AuthorizationRequired('rejected');});
 const expired=await online.refresh();
 assert.equal(expired.next,0);assert.equal(expired.restored,false);
 assert.equal(expired.authorizationIssue,'rejected');assert.equal(sessions.read(),undefined);
 assert.equal(settings.token(),'private-login-token');
 await online.stop();
 const paused=start();t.mock.timers.tick(hour);await setImmediate();
 assert.equal(paused.status().next,0);assert.equal(refresh.mock.callCount(),2);assert.equal(login.mock.callCount(),1);
});

test('重启时已过期的会话不发送请求，原 Token 保留',async t=>{
 const {job,start,state,login,refresh,settings,sessions}=fixture(t);
 state.cookies[0]!.expires=Date.now()/1000-1;
 job.login();await setImmediate();await job.stop();
 const paused=start().status();
 assert.equal(paused.authorizationIssue,'login-required');assert.equal(paused.next,0);
 assert.equal(login.mock.callCount(),1);assert.equal(refresh.mock.callCount(),0);
 assert.equal(sessions.read(),undefined);assert.equal(settings.token(),'private-login-token');
});

test('登录状态受损时不误报为 SSO 到期，服务可启动且可手动重新授权',async t=>{
 const {job,start,store,settings,login,sessions}=fixture(t);
 job.login();await setImmediate();await job.stop();
 store.putRecord('sso','session',{encrypted:'corrupt'});
 const restored=start();
 assert.equal(restored.status().problem,'storage');assert.equal(restored.status().next,0);
 assert.equal(restored.status().authorizationIssue,'');assert.equal(settings.token(),'private-login-token');
 assert.equal(login.mock.callCount(),1);
 restored.login();await setImmediate();
 assert.ok(sessions.read());assert.equal(restored.status().problem,'');
});

test('读取登录状态期间关闭自动刷新，迟到的状态和 Token 都不能写回',async t=>{
 const {job,state,sessionState,sessions,settings}=fixture(t);
 let release!:(state:SessionState)=>void;
 sessionState.mock.mockImplementationOnce(()=>new Promise<SessionState>(resolve=>{release=resolve;}));
 job.login();await setImmediate();
 job.disable();settings.save('manual-token');
 release(state);await setImmediate();
 assert.equal(job.status().enabled,false);assert.equal(sessions.read(),undefined);assert.equal(settings.token(),'manual-token');
});
