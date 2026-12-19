import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,existsSync,mkdtempSync,readFileSync,rmSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TaskStore} from '../src/platform/store.js';
import {scopedSession,SsoSessionStore,type SessionState} from '../src/modules/sso/session-store.js';

const endpoint='https://sso.example.test/service/v2/tokens';
const cookie:SessionState['cookies'][number]={
 name:'app-session',value:'synthetic-session-value',domain:'sso.example.test',path:'/service',
 httpOnly:true,secure:true,sameSite:'Strict',expires:-1
};
const state:SessionState={
 cookies:[cookie,{...cookie,domain:'login.example.test',value:'synthetic-portal-value'}],
 origins:[{origin:'https://sso.example.test',localStorage:[{name:'item',value:'synthetic-local-value'}]}]
};
const invalid={message:'SSO 登录状态无效，请重新登录。'};

test('SSO 仅保留适用服务域名和路径的非分区 Cookie，保持会话及过期时间，不保留本地存储',()=>{
 const parent={...cookie,name:'parent',domain:'.example.test',path:'/',expires:123.5};
 const exact={...cookie,name:'exact',domain:'.sso.example.test',path:'/service/v2/tokens',expires:0};
 const partitioned={...cookie,name:'partitioned',partitionKey:'https://other.test'};
 const cookies=[...state.cookies,parent,exact,partitioned,
  {...cookie,domain:'example.test'},{...cookie,domain:'.test'},{...cookie,domain:'.ample.test'},{...cookie,domain:'sso.example.test.other.test'},
  {...cookie,path:'/serv'},{...cookie,path:'/service/v2/tokens/'},{...cookie,path:'/other'}];
 const result=scopedSession({...state,cookies},endpoint);
 assert.deepEqual(result,{cookies:[cookie,parent,exact],origins:[]});
 assert.notEqual(result.cookies[0],cookie);
 assert.equal(state.origins.length,1);
});

test('SSO 拒绝不安全的服务地址和无效或过大的状态，错误不包含登录信息',()=>{
 for(const url of ['http://sso.example.test','https://user:pass@sso.example.test','not-a-url']){
  assert.throws(()=>scopedSession(state,url),{message:'SSO 服务地址无效。'});
 }
 for(const cookies of [
  [{...cookie,expires:-2}],[{...cookie,path:'relative'}],[{...cookie,value:'private\r\ninvalid'}],
  [{...cookie,value:'x'.repeat(16385)}],Array.from({length:257},()=>cookie),
  Array.from({length:5},(_,i)=>({...cookie,name:'id'+i,value:'x'.repeat(15000)}))
 ])assert.throws(()=>scopedSession({cookies,origins:[]},endpoint),invalid);
});

test('SSO 使用独立密钥和随机 IV 加密，SQLite 重启后可读，支持空会话和清除',()=>{
 const root=mkdtempSync(join(tmpdir(),'sso-state-')),key=join(root,'private','sso.key'),db=join(root,'state.db');
 let store=new TaskStore(db);
 try{
  let sessions=new SsoSessionStore(store,endpoint,key);
  assert.equal(sessions.read(),undefined);
  assert.equal(existsSync(key),false);
  sessions.save(state);
  const first=store.getRecord<{iv:string}>('sso','session')!;
  assert.equal(statSync(key).size,32);
  if(process.platform!=='win32')assert.equal(statSync(key).mode&0o777,0o600);
  sessions.save(state);
  const second=store.getRecord<{iv:string}>('sso','session')!;
  assert.notEqual(first.iv,second.iv);
  assert.deepEqual(Object.keys(second).sort(),['encrypted','iv','tag']);
  assert.doesNotMatch(JSON.stringify(second),/synthetic-|app-session|example\.test/);
  store.close();
  store=new TaskStore(db);
  assert.ok(!readFileSync(db).includes(Buffer.from('synthetic-')));
  sessions=new SsoSessionStore(store,endpoint,key);
  assert.deepEqual(sessions.read(),{cookies:[cookie],origins:[]});
  sessions.save({cookies:[],origins:[]});
  assert.deepEqual(sessions.read(),{cookies:[],origins:[]});
  sessions.clear();sessions.clear();
  assert.equal(sessions.read(),undefined);
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('SSO 拒绝不同服务地址、异常密文、密钥丢失或替换，读取失败不创建密钥',()=>{
 const root=mkdtempSync(join(tmpdir(),'sso-key-')),key=join(root,'sso.key'),store=new TaskStore(':memory:');
 try{
  const sessions=new SsoSessionStore(store,endpoint,key);
  sessions.save(state);
  assert.throws(()=>new SsoSessionStore(store,endpoint+'/other',key).read(),invalid);
  const saved=store.getRecord<{iv:string;tag:string;encrypted:string}>('sso','session')!;
  for(const field of ['iv','tag','encrypted'] as const){
   const bytes=Buffer.from(saved[field],'base64');
   bytes.writeUInt8(bytes.readUInt8(0)^1,0);
   store.putRecord('sso','session',{...saved,[field]:bytes.toString('base64')});
   assert.throws(()=>sessions.read(),invalid);
  }
  store.putRecord('sso','session',{...saved,tag:'synthetic-invalid'});
  assert.throws(()=>sessions.read(),invalid);
  store.putRecord('sso','session',saved);
  const original=readFileSync(key);
  writeFileSync(key,Buffer.alloc(32));
  assert.throws(()=>sessions.read(),invalid);
  writeFileSync(key,original);
  if(process.platform!=='win32'){
   chmodSync(key,0o644);assert.throws(()=>sessions.read(),invalid);chmodSync(key,0o600);
  }
  assert.deepEqual(sessions.read(),{cookies:[cookie],origins:[]});
  unlinkSync(key);
  assert.throws(()=>sessions.read(),invalid);
  assert.equal(existsSync(key),false);
  sessions.save(state);
  assert.deepEqual(sessions.read(),{cookies:[cookie],origins:[]});
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
