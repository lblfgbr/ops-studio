import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,rmSync,unlinkSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TaskStore} from '../src/platform/store.js';
import {DtsSettings} from '../src/modules/autout/dts-settings.js';

test('DTS Token 加密保存，重启可解密，状态不返回密文或明文，支持替换清除',()=>{
 const root=mkdtempSync(join(tmpdir(),'dts-settings-')),db=join(root,'settings.db'),key=join(root,'secrets','dts.key');let store=new TaskStore(db);
 try{let settings=new DtsSettings(store,key);assert.deepEqual(settings.status(),{configured:false});assert.throws(()=>settings.token(),/配置 DTS Token/);
 settings.save('private-dts-token-1');assert.deepEqual(settings.status(),{configured:true});assert.equal(settings.token(),'private-dts-token-1');assert.ok(!JSON.stringify(store.getRecord('dts-settings','token')).includes('private-dts-token-1'));
 store.close();assert.ok(!readFileSync(db).includes(Buffer.from('private-dts-token-1')));store=new TaskStore(db);settings=new DtsSettings(store,key);assert.equal(settings.token(),'private-dts-token-1');settings.save('private-dts-token-2');assert.equal(settings.token(),'private-dts-token-2');settings.clear();assert.deepEqual(settings.status(),{configured:false});assert.throws(()=>settings.token(),/配置/);
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
test('密钥缺失或密文被篡改时不返回 Token，重新保存可恢复',()=>{
 const root=mkdtempSync(join(tmpdir(),'dts-key-')),key=join(root,'key'),store=new TaskStore(':memory:');
 try{const settings=new DtsSettings(store,key);settings.save('secret');const original=readFileSync(key);unlinkSync(key);assert.throws(()=>settings.token(),/重新配置/);writeFileSync(key,original);const saved=store.getRecord<{encrypted:string;iv:string;tag:string}>('dts-settings','token')!;saved.encrypted=Buffer.from('tampered').toString('base64');store.putRecord('dts-settings','token',saved);assert.throws(()=>settings.token(),/重新配置/);settings.save('replacement');assert.equal(settings.token(),'replacement');}finally{store.close();rmSync(root,{recursive:true,force:true});}
});

import {DtsRefresh,obtainDtsToken} from '../src/modules/autout/dts-refresh.js';
test('SSO 按小时刷新，失效暂停，失败不替换旧值，重启恢复开关',async()=>{
 const root=mkdtempSync(join(tmpdir(),'refresh-')),store=new TaskStore(':memory:');
 const settings=new DtsSettings(store,join(root,'key'));
 let denied=false;
 const obtain=(signal:AbortSignal)=>obtainDtsToken(signal,async()=>'session=test-only',async(url,options)=>{
  assert.equal(new URL(String(url)).pathname,'/ssoproxysvr/v2/tokens');
  assert.equal(options?.redirect,'manual');
  return denied?new Response('private',{status:302}):Response.json({status:'ok',result:{newToken:'fresh',token:'old'}});
 });
 const job=new DtsRefresh(store,settings,obtain);
 try{
  const state=await job.refresh(true);
  assert.equal(state.next-state.last,3600000);
  assert.equal(settings.token(),'fresh');
  assert.doesNotMatch(JSON.stringify(state),/fresh|session/);
  job.stop();
  const resumed=new DtsRefresh(store,settings,obtain);
  try{
   assert.equal(resumed.status().next,state.next);
   denied=true;
   const failed=await resumed.refresh();
   assert.equal(failed.problem,'authorization');assert.equal(failed.next,0);
   assert.equal(failed.authorizationIssue,'rejected');
   assert.equal(settings.token(),'fresh');
   denied=false;assert.equal((await resumed.refresh()).problem,'');
   assert.equal(resumed.disable().enabled,false);
  }finally{resumed.stop();}
 }finally{job.stop();store.close();rmSync(root,{recursive:true,force:true});}
});
test('SSO 未配置时不启用新任务，旧版暂停状态可诊断，修正文件后手动恢复',async t=>{
 const previous=process.env.OPS_DTS_SSO_COOKIE_FILE;
 const root=mkdtempSync(join(tmpdir(),'sso-private-')),path=join(root,'session.cookie');
 const store=new TaskStore(':memory:'),settings=new DtsSettings(store,join(root,'key'));
 const request=t.mock.method(globalThis,'fetch',async(_url:unknown,options?:RequestInit)=>{
  assert.equal(new Headers(options?.headers).get('cookie'),'session=approved');
  return Response.json({status:'ok',result:{newToken:'replacement',ticket:'example-ticket',token:'replacement'}});
 });
 delete process.env.OPS_DTS_SSO_COOKIE_FILE;
 let job=new DtsRefresh(store,settings);
 try{
  settings.save('previous-token');
  assert.equal(job.status().authorizationIssue,'unconfigured');
  assert.equal(job.status().problem,'');
  const first=await job.refresh(true);
  assert.equal(first.enabled,false);assert.equal(first.next,0);
  assert.equal(first.problem,'authorization');
  assert.equal(first.authorizationIssue,'unconfigured');
  const retry=await job.refresh();
  assert.equal(retry.enabled,false);assert.equal(retry.authorizationIssue,'unconfigured');
  assert.equal(settings.token(),'previous-token');assert.equal(request.mock.callCount(),0);
  assert.equal(job.disable().problem,'');assert.equal(settings.token(),'previous-token');
  job.stop();
  store.putRecord('dts-settings','refresh',{enabled:true,last:123,next:0,problem:'authorization'});
  job=new DtsRefresh(store,settings);
  assert.equal(job.status().authorizationIssue,'unconfigured');
  async function paused(issue:string){
   const state=await job.refresh();
   assert.equal(state.problem,'authorization');assert.equal(state.authorizationIssue,issue);
   assert.equal(state.enabled,true);assert.equal(state.next,0);assert.equal(state.last,123);
   assert.equal(settings.token(),'previous-token');
   assert.doesNotMatch(JSON.stringify(state),/sso-private-|previous-token|session=/);
  }
  process.env.OPS_DTS_SSO_COOKIE_FILE='relative.cookie';
  await paused('invalid-path');
  process.env.OPS_DTS_SSO_COOKIE_FILE=root;
  await paused('file-unreadable');
  process.env.OPS_DTS_SSO_COOKIE_FILE=path;
  await paused('file-missing');
  for(const invalid of ['session=private\nsecond=value','Cookie: session=private','session='+'x'.repeat(16384)]){
   writeFileSync(path,invalid,{mode:0o600});await paused('file-format');
  }
  writeFileSync(path,'session=approved\r\n');
  if(process.platform!=='win32'){
   chmodSync(path,0o644);await paused('file-permissions');chmodSync(path,0o600);
  }
  assert.equal(request.mock.callCount(),0);
  const resumed=await job.refresh();
  assert.equal(resumed.authorizationIssue,'');assert.equal(resumed.problem,'');
  assert.equal(resumed.next-resumed.last,3600000);assert.equal(settings.token(),'replacement');
  assert.doesNotMatch(JSON.stringify([resumed,store.records('dts-settings')]),/sso-private-|session=|approved|replacement|example-ticket/);
 }finally{
  if(previous===undefined)delete process.env.OPS_DTS_SSO_COOKIE_FILE;else process.env.OPS_DTS_SSO_COOKIE_FILE=previous;
  job.stop();store.close();rmSync(root,{recursive:true,force:true});
 }
});
test('SSO 返回一个有效 Token 时允许另一字段为空',async()=>{
 for(const result of [{newToken:'valid',token:null},{newToken:'',token:'valid'}]){
  const value=await obtainDtsToken(new AbortController().signal,async()=>'session=test',async()=>Response.json({status:'ok',result}));
  assert.equal(value,'valid');
 }
});
test('SSO 只返回 ticket 时不把票据当作 DTS Token',async()=>{
 const result={ticket:'example-ticket'};
 await assert.rejects(obtainDtsToken(new AbortController().signal,async()=>'session=test',async()=>Response.json({status:'ok',result})),
  {issue:'invalid-response'});
});
test('SSO 响应体中断按网络错误继续排期，异常响应暂停且不返回原文',async()=>{
 const store=new TaskStore(':memory:'),settings=new DtsSettings(store);
 let interrupted=true;
 const job=new DtsRefresh(store,settings,signal=>obtainDtsToken(signal,async()=>'session=test',async()=>interrupted
  ?new Response(new ReadableStream({start(controller){controller.error(new TypeError('private'));}}))
  :new Response('private')));
 try{
  const failed=await job.refresh(true);
  assert.equal(failed.problem,'network');assert.ok(failed.next>Date.now());
  interrupted=false;
  const invalid=await job.refresh();
  assert.equal(invalid.authorizationIssue,'invalid-response');assert.equal(invalid.next,0);
  assert.doesNotMatch(JSON.stringify([failed,invalid]),/private|session=/);
 }finally{job.stop();store.close();}
});
test('关闭刷新会取消进行中的写入，重复刷新被拒绝',async()=>{
 const store=new TaskStore(':memory:'),settings=new DtsSettings(store);
 const job=new DtsRefresh(store,settings,async()=>'discard');
 try{
  const pending=job.refresh(true);
  const second=job.refresh();
  job.disable();
  await assert.rejects(second,/正在刷新/);await pending;
  assert.equal(settings.status().configured,false);
  assert.equal(job.status().next,0);
 }finally{job.stop();store.close();}
});
