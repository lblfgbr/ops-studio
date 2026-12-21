import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudio} from './helpers/studio-harness.mjs';

const path='/api/auto-ut/report-settings';
const open='[data-qw-drawer="shared-execution"]';
const direct='[data-open-shared="shared-execution"]';
const current={username:'demo002',workspaceRoot:'/demo/current'};
const previous={username:'demo001',workspaceRoot:'/demo/previous'};

// 只控制工号和目录读取的返回顺序，其他字段和写入沿用正式页面测试的模拟服务。
async function settings(t,route,read){
 let reads=0,saved=false;
 const app=await createStudio({route,beforeParse(w){
  const request=w.fetch;
  w.fetch=async(url,options={})=>{
   const response=await request(url,options);
   if(url!==path)return response;
   if(options.method==='PUT'){saved=true;return response;}
   if(saved)return response;
   const identity=await read(++reads);
   if(identity instanceof Response)return identity;
   const data=await response.json();
   return Response.json({...data,config:{...data.config,...identity}});
  };
 }});
 t.after(app.close);
 const row=()=>app.find(open).closest('.sc-row');
 const status=()=>row().querySelector('.sc-state').textContent;
 function check({username,workspaceRoot}){
  assert.equal(status(),'已配置');
  assert.deepEqual(row().querySelector('.sc-identity').textContent.split(/\s*·\s*/),[username,workspaceRoot]);
 }
 const writes=()=>app.requests.filter(r=>r.method!=='GET');
 return {...app,status,check,writes};
}

test('从问题单直达 DTS，公共参数读取不清除正在输入的内容，关闭后保留最新工号和工作目录',async t=>{
 const pending=Promise.withResolvers();
 const {d,find,input,wait,click,check,writes}=await settings(t,'home/settings?dts',()=>pending.promise);
 find('#dts-token').focus();
 await input('#dts-token','demo-draft');
 pending.resolve(current);await wait();
 assert.equal(find('#dts-token').value,'demo-draft');
 assert.equal(d.activeElement,find('#dts-token'));
 await click('[data-qw-close]');
 check(current);
 await click(open);
 assert.equal(find('#sc-employee').value,current.username);
 assert.equal(find('#sc-path').value,current.workspaceRoot);
 assert.equal(writes().length,0);
});

test('两次进入通用配置，较早的公共参数响应不覆盖最新结果',async t=>{
 const first=Promise.withResolvers();
 const {click,check,wait,writes}=await settings(t,'home/settings',n=>n===1?first.promise:current);
 await click('.cc-tabs [data-portal-page="settings"]');
 check(current);
 first.resolve(previous);await wait();
 check(current);
 assert.equal(writes().length,0);
});

test('公共参数保存后，先前发出的读取请求才返回也不会回滚已保存的值',async t=>{
 const first=Promise.withResolvers();
 const {click,input,wait,check,writes}=await settings(t,'home/settings',n=>n===1?first.promise:current);
 await click('.cc-tabs [data-portal-page="settings"]');
 await click(open);
 await input('#sc-path','/demo/saved');
 await click('[data-qw-save]');
 const saved={...current,workspaceRoot:'/demo/saved'};
 check(saved);
 first.resolve(previous);await wait();
 check(saved);
 assert.deepEqual(Array.from(writes(),r=>[r.path,r.method,r.body.workspaceRoot]),[[path,'PUT',saved.workspaceRoot]]);
});

test('自动化设置直达公共参数时读取新值，取消后概览不回滚为自动化页缓存',async t=>{
 const {click,check,find,writes}=await settings(t,'automation/settings',n=>n===1?previous:current);
 assert.match(find('.sc-identity').textContent,/demo001/);
 await click(direct);
 assert.equal(find('#sc-employee').value,current.username);
 assert.equal(find('#sc-path').value,current.workspaceRoot);
 await click('[data-qw-close]');
 check(current);
 assert.equal(writes().length,0);
});

test('较早的 UT 请求在编辑公共参数时返回，不覆盖工号和目录草稿',async t=>{
 const first=Promise.withResolvers();
 const {click,input,find,wait,check,writes}=await settings(t,'automation/settings',n=>n===1?first.promise:current);
 await click(direct);
 assert.equal(find('#sc-employee').value,current.username);
 await input('#sc-employee','demo003');
 await input('#sc-path','/demo/draft');
 first.resolve(previous);await wait();
 assert.equal(find('#sc-employee').value,'demo003');
 assert.equal(find('#sc-path').value,'/demo/draft');
 await click('[data-qw-close]');
 check(current);
 assert.equal(writes().length,0);
});

test('公共参数读取失败不误报待填工号，点击配置重读，加载完成前禁止空白保存',async t=>{
 const retry=Promise.withResolvers();
 const {d,click,find,status,wait,check,writes}=await settings(t,'home/settings',n=>
  n===1?Response.json({message:'模拟读取失败'},{status:503}):retry.promise);
 assert.equal(status(),'读取失败');
 await click(open);
 assert.match(find('.qw-drawer-body').textContent,/读取中/);
 assert.equal(d.querySelector('[data-qw-save]'),null);
 retry.resolve(current);await wait();
 assert.equal(find('#sc-employee').value,current.username);
 assert.equal(find('#sc-path').value,current.workspaceRoot);
 await click('[data-qw-close]');
 check(current);
 assert.equal(writes().length,0);
});

test('UT 治理有未保存的业务域时，公共参数仍更新，返回后保留业务域草稿',async t=>{
 const {input,route,find,check,writes}=await settings(t,'automation/auto-ut',n=>n===1?previous:current);
 await input('[data-ut-domain]','draft-domain');
 await route('home/settings');
 check(current);
 await route('automation/auto-ut');
 assert.equal(find('[data-ut-domain]').value,'draft-domain');
 assert.equal(writes().length,0);
});

test('返回可见的配置中心同步工号、目录和在研版本，保留输入中的草稿',async t=>{
 let latest=previous,active='27B';
 const app=await createStudio({route:'home/settings',beforeParse(w){
  const request=w.fetch;
  w.fetch=async(url,options)=>{
   if(url==='/api/automation/development-version')return Response.json({active});
   const response=await request(url,options);
   if(url!==path)return response;
   const {config}=await response.json();
   return Response.json({config:{...config,...latest}});
  };
 }});
 t.after(app.close);
 const {d,w,find,wait,click,input}=app;
 assert.match(find('.sc-identity').textContent,/demo001/);
 latest=current;active='28A';
 d.dispatchEvent(new w.Event('visibilitychange'));w.dispatchEvent(new w.Event('focus'));await wait(150);
 assert.match(find('.sc-identity').textContent,/demo002/);
 assert.equal(find('#sc-version-state').textContent,'28A');
 await click(open);
 await input('#sc-path','/draft');
 latest=previous;
 w.dispatchEvent(new w.Event('focus'));await wait(150);
 assert.equal(find('#sc-path').value,'/draft');
 await click('[data-qw-close]');
 assert.match(find('.sc-identity').textContent,/demo001/);
 assert.ok(!app.requests.some(r=>r.method!=='GET'));
});
