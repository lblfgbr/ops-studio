import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test,{type TestContext} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {chromium,request,type LaunchOptions} from 'playwright-core';
import {createApp} from '../src/app.js';
import {readConfig} from '../src/config.js';
import {DtsBrowser} from '../src/modules/autout/dts-browser.js';
import {endpoint} from '../src/modules/autout/dts-sso.js';

test('本机显式请求才能启动登录，不允许 URL、路径、代理、跨域或并发请求',async t=>{
 const previous=process.env.OPS_DTS_SSO_COOKIE_FILE;
 delete process.env.OPS_DTS_SSO_COOKIE_FILE;
 t.after(()=>{if(previous!==undefined)process.env.OPS_DTS_SSO_COOKIE_FILE=previous;});
 const pending=t.mock.method(DtsBrowser.prototype,'login',async(signal:AbortSignal)=>new Promise<string>((_,reject)=>{
  signal.addEventListener('abort',()=>reject(Error('discarded-error')),{once:true});
 }));
 const close=t.mock.method(DtsBrowser.prototype,'close',async()=>{});
 const app=await createApp({...readConfig({}),database:':memory:',workers:1,taskTimeoutMs:5000});
 t.after(()=>app.close());
 const url='/api/auto-ut/dts-settings/refresh',host='127.0.0.1:5173';
 const options={url:url+'/login',method:'POST',headers:{host,origin:'http://'+host},payload:{}} as const;
 assert.equal((await app.inject(url)).json().mode,'browser');
 for(const change of [
  {remoteAddress:'192.0.2.3'},
  {headers:{host,'x-kc-remote':'1'}},
  {headers:{host,origin:'https://example.org'}},
  {headers:{host:'example.org'}}
 ]){
  assert.equal((await app.inject({...options,...change})).statusCode,403);
 }
 for(const payload of [{url:'https://example.org'},{path:'arbitrary'},{token:'example'}]){
  assert.equal((await app.inject({...options,payload})).statusCode,400);
 }
 assert.equal(pending.mock.callCount(),0);
 const started=await app.inject(options);
 assert.equal(started.statusCode,202);assert.equal(started.json().loginPending,true);
 assert.equal((await app.inject(url)).json().busy,true);
 assert.equal((await app.inject(options)).statusCode,409);
 assert.equal((await app.inject({...options,url})).statusCode,409);
 assert.equal(pending.mock.callCount(),1);
 const off=await app.inject({...options,url,method:'PUT',payload:{enabled:false}});
 assert.equal(off.json().loginPending,false);assert.equal(off.json().enabled,false);
 assert.equal(close.mock.callCount(),1);
 assert.doesNotMatch((await app.inject(url)).payload,/discarded-error/);
 await app.inject(options);
 await app.close();
 assert.equal(close.mock.callCount(),2);
});

test('独立窗口仅接受固定回调，成功后关窗，无界面刷新不跟随重定向',async t=>{
 const session=new DtsBrowser(),{signal}=new AbortController();
 let connected=true,closed=false,disposed=0,status=200;
 const page={
  once:()=>{},off:()=>{},
  goto:async(url:string)=>{assert.equal(url,endpoint);return {ok:()=>true};},
  waitForURL:async(match:(url:URL)=>boolean)=>{
   assert.equal(match(new URL(endpoint+'?ticket=simulated')),true);
   assert.equal(match(new URL(endpoint+'/other')),false);
   assert.equal(match(new URL(endpoint.replace('https:','http:'))),false);
   assert.equal(match(new URL(endpoint.replace('https://','https://fake@'))),false);
   assert.equal(match(new URL(endpoint.replace(new URL(endpoint).hostname,'example.org'))),false);
  },
  isClosed:()=>closed,
  close:async()=>{closed=true;}
 };
 const get=t.mock.fn(async(url:string,options:{maxRedirects:number;maxRetries:number})=>{
  assert.equal(url,endpoint);assert.equal(options.maxRedirects,0);assert.equal(options.maxRetries,0);
  const code=closed?status:302;
  return {ok:()=>code===200,status:()=>code,headers:()=>({location:'https://login.huawei.com/portal'}),dispose:async()=>{disposed++;},
   json:async()=>({status:'ok',result:{newToken:disposed>1?'after-close':'initial',token:'other',ticket:'ignored'}})};
 });
 const context={once:()=>{},newPage:async()=>page,pages:()=>[page],request:{get}};
 const launch=t.mock.method(chromium,'launch',async(options:LaunchOptions)=>{
  assert.equal(options.headless,false);assert.equal(options.chromiumSandbox,true);
  assert.equal(options.channel,'msedge');
  return {newContext:async()=>context,isConnected:()=>connected,close:async()=>{connected=false;}};
 });
 assert.equal(await session.login(signal),'initial');
 assert.equal(closed,true);assert.equal(connected,true);
 assert.equal(await session.refresh(signal),'after-close');
 status=302;await assert.rejects(session.refresh(signal),{issue:'rejected'});
 status=503;await assert.rejects(session.refresh(signal),error=>error instanceof Error&&!('issue' in error));
 assert.equal(launch.mock.callCount(),1);assert.equal(get.mock.callCount(),5);assert.equal(disposed,5);
 await session.close();assert.equal(connected,false);
 await assert.rejects(session.refresh(signal),{issue:'login-required'});
});

test('使用本机已安装的浏览器，启动失败不暴露诊断信息，取消后关闭迟到的窗口',async t=>{
 const session=new DtsBrowser(),controller=new AbortController();
 let late=false,closed=false;
 const launch=t.mock.method(chromium,'launch',async()=>{
  if(!late)throw Error('private-launch-details');
  controller.abort();
  return {close:async()=>{closed=true;}};
 });
 await assert.rejects(session.login(controller.signal),{issue:'browser-unavailable',message:''});
 assert.equal(launch.mock.callCount(),2);
 late=true;
 await assert.rejects(session.login(controller.signal),{name:'AbortError'});
 assert.equal(closed,true);
});

const portal='https://login.huawei.com/portal';
const challengeHeaders={'x-login-url':portal,'x-login-appid':'demo-app'};
type Reply={status:number;headers?:Record<string,string>;data?:unknown};
function loginFixture(t:TestContext,replies:(Reply|Error)[]){
 const session=new DtsBrowser(),controller=new AbortController(),events=new EventEmitter();
 const visits:string[]=[];
 let current='',closed=false,disposed=0,connected=true;
 const page={
  once:events.once.bind(events),off:events.off.bind(events),
  isClosed:()=>closed,url:()=>current,
  goto:async(url:string)=>{visits.push(url);current=url;return {ok:()=>true};},
  close:async()=>{closed=true;events.emit('close');}
 };
 const get=t.mock.fn(async(url:string,options:{maxRedirects:number;maxRetries:number;headers:Record<string,string>})=>{
  assert.equal(url,endpoint);assert.equal(options.maxRedirects,0);assert.equal(options.maxRetries,0);
  assert.deepEqual(options.headers,{accept:'application/json','cache-control':'no-store'});
  const reply=replies.shift();
  if(!reply)throw Error('unexpected request');
  if(reply instanceof Error)throw reply;
  return {status:()=>reply.status,headers:()=>reply.headers??{},ok:()=>reply.status===200,
   json:async()=>reply.data,dispose:async()=>{disposed++;}};
 });
 const context={once:()=>{},request:{get},newPage:async()=>page,pages:()=>[page]};
 t.mock.method(chromium,'launch',async()=>{
  connected=true;
  return {newContext:async()=>context,isConnected:()=>connected,close:async()=>{connected=false;}};
 });
 t.after(async()=>{controller.abort();await session.close();});
 return {session,controller,visits,get,page,disposed:()=>disposed,navigate:(url:string)=>{current=url;}};
}
const challenge={status:401,headers:challengeHeaders};
const valid={status:200,data:{status:'ok',result:{newToken:'first',token:'old',ticket:'ignored'}}};

test('首次 401 指向登录门户，同会话轮询，拿到首个有效值即关窗，续期 401 不再弹窗',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date']});
 const f=loginFixture(t,[challenge,{status:401},new Error('temporary'),{status:200,data:{status:'pending'}},valid,challenge]);
 const pending=f.session.login(f.controller.signal);
 await setImmediate();
 assert.deepEqual(f.visits,[portal+'/?x_app_id=demo-app']);assert.equal(f.get.mock.callCount(),2);
 t.mock.timers.tick(2999);await setImmediate();assert.equal(f.get.mock.callCount(),2);
 for(const ms of [1,3000,3000]){t.mock.timers.tick(ms);await setImmediate();}
 assert.equal(await pending,'first');assert.equal(f.page.isClosed(),true);
 assert.equal(f.get.mock.callCount(),5);assert.equal(f.disposed(),4);
 await assert.rejects(f.session.refresh(f.controller.signal),{issue:'rejected'});
 assert.equal(f.disposed(),5);assert.equal(f.visits.length,1);
});

test('完整 x_app_id 参数只拼一次，离开门户足够久才补一次固定端点导航',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date']});
 const first={status:401,headers:{'x-login-url':portal+'/','x-login-appid':'x_app_id=demo-app'}};
 const f=loginFixture(t,[first,...Array<Reply>(7).fill({status:401}),valid]);
 const pending=f.session.login(f.controller.signal);
 await setImmediate();
 const tick=async()=>{t.mock.timers.tick(3000);await setImmediate();};
 f.navigate(endpoint+'?ticket=sample');await tick();
 f.navigate(portal+'/continue');await tick();
 f.navigate(endpoint+'/done');await tick();await tick();
 assert.deepEqual(f.visits,[portal+'/?x_app_id=demo-app']);
 await tick();await tick();await tick();
 assert.equal(await pending,'first');
 assert.deepEqual(f.visits,[portal+'/?x_app_id=demo-app',endpoint]);assert.equal(f.disposed(),9);
});

test('预检拒绝伪造门户、无效应用 ID 及响应头注入，不发起浏览器导航',async t=>{
 const replies=[
  ...['','http://login.huawei.com','https://login.huawei.com.example.org','https://fake@login.huawei.com',
   'https://login.huawei.com:9999',portal+'?return=bad',portal+'#login','https://127.0.0.1'].map(value=>({...challengeHeaders,'x-login-url':value})),
  ...['','other=id','x_app_id=','id&param=bad','x_app_id=id&x_app_id=id2','id\r\nextra','id#part'].map(value=>({...challengeHeaders,'x-login-appid':value}))
 ];
 const f=loginFixture(t,replies.map(headers=>({status:401,headers})));
 for(let i=0;i<replies.length;i++){
  await assert.rejects(f.session.login(f.controller.signal),{issue:'rejected',message:''});
  await f.session.close();
 }
 assert.deepEqual(f.visits,[]);assert.equal(f.disposed(),replies.length);
});

test('等待 SSO 期间关窗立即停止轮询，不将后续结果当作登录成功',async t=>{
 const f=loginFixture(t,[challenge,{status:401},valid]);
 const pending=f.session.login(f.controller.signal);
 await setImmediate();
 assert.equal(f.get.mock.callCount(),2);
 await f.page.close();
 await assert.rejects(pending,{issue:'login-cancelled'});
 assert.equal(f.get.mock.callCount(),2);assert.equal(f.disposed(),2);
});

test('预检直接返回有效 Token 时不重复请求或打开门户',async t=>{
 const f=loginFixture(t,[{status:200,data:{status:'ok',result:{token:'ready'}}}]);
 assert.equal(await f.session.login(f.controller.signal),'ready');
 assert.deepEqual(f.visits,[]);assert.equal(f.get.mock.callCount(),1);assert.equal(f.disposed(),1);
});

test('恢复登录只使用无窗口请求，拒绝重定向并更新会话，网络故障和权限不足不误判为过期',async t=>{
 const original={cookies:[],origins:[]};
 const session=new DtsBrowser(original),{signal}=new AbortController();
 const launch=t.mock.method(chromium,'launch',async()=>{throw Error('unexpected browser launch');});
 let code=200,disposed=0,closed=0;
 const api=t.mock.method(request,'newContext',async(options:{storageState:unknown})=>{
  assert.deepEqual(options.storageState,original);
  return {
   get:async(url:string,params:{maxRedirects:number;maxRetries:number})=>{
    assert.equal(url,endpoint);assert.equal(params.maxRedirects,0);assert.equal(params.maxRetries,0);
    return {status:()=>code,ok:()=>code===200,headers:()=>({location:'https://other.example/redirect'}),
     json:async()=>valid.data,dispose:async()=>{disposed++;}};
   },
   storageState:async()=>({cookies:[],origins:[]}),
   dispose:async()=>{closed++;}
  };
 });
 assert.equal(await session.refresh(signal),'first');
 assert.notEqual(await session.sessionState(),original);
 for(code of [302,403,429,503]){
  await assert.rejects(session.refresh(signal),error=>error instanceof Error&&!('issue' in error));
 }
 code=401;await assert.rejects(session.refresh(signal),{issue:'rejected'});
 await session.close();await assert.rejects(session.refresh(signal),{issue:'login-required'});
 assert.equal(api.mock.callCount(),6);assert.equal(launch.mock.callCount(),0);
 assert.equal(disposed,6);assert.equal(closed,6);
});
