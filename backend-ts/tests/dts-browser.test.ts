import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium,type LaunchOptions} from 'playwright-core';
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
  assert.equal(closed,true);assert.equal(url,endpoint);assert.equal(options.maxRedirects,0);assert.equal(options.maxRetries,0);
  return {ok:()=>status===200,status:()=>status,dispose:async()=>{disposed++;},
   json:async()=>({status:'ok',result:{newToken:disposed?'after-close':'initial',token:'other',ticket:'ignored'}})};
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
 assert.equal(launch.mock.callCount(),1);assert.equal(get.mock.callCount(),4);assert.equal(disposed,4);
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
