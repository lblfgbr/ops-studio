import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudio} from './helpers/studio-harness.mjs';

const api='/api/environment-probes';
const releaseVersion={id:1,code:'R27C10',name:'集成验证'};
const before='2026-12-19T02:03:00.000Z',after='2026-12-19T03:04:00.000Z',latest='2026-12-19T04:05:00.000Z';
const reason='管理面登录失败 <img src=x onerror="alert(1)">';
const row=id=>'.environment-row [data-env-probes="'+id+'"]';
const summary=id=>row(id)+' button[data-probe-open="'+id+'"]';
const channel=(id,key)=>'.env-probe-pop [data-el-key="'+id+'/'+key+'"]';
const button=(id,key)=>'.env-probe-pop button[data-env-probe="'+id+'/'+key+'"]';

async function setup(t,{read=items=>Response.json({items}),probe,connection}={}){
 const environments=['BUILD','CONTAINER','VM','CONTAINER'].map((type,i)=>({
  id:i+1,type,name:['构建机','集成集群','联调虚机','验证集群'][i],releaseVersion,version:1,
  host:'192.0.2.'+(i+1),sshPort:22,sshUser:type==='VM'?'ossuser':'sopuser',architecture:'X86_64',
  connectionStatus:'REACHABLE',rootPasswordConfigured:true,password:'mock-only',rootPassword:'mock-root',
  businessPlaneUrl:type==='VM'?'https://user:private-value@business.example.test':'https://business.example.test',
  managementPlaneUrl:type==='VM'?'https://management.example.test/console?secret=private-value#token':'https://management.example.test'
 }));
 const items=environments.flatMap(({id,name,type})=>(type==='BUILD'?['ssh']:['management','ssh','business']).map(key=>({
  environmentId:id,environmentName:name,type,channel:key,state:'healthy',configured:true,message:'登录成功',lastCheckedAt:before
 })));
 const entry=(id,key)=>items.find(p=>p.environmentId===id&&p.channel===key);
 Object.assign(entry(2,'management'),{state:'paused',message:reason,lastCheckedAt:after});
 Object.assign(entry(2,'business'),{state:'pending',message:'等待首次探测',lastCheckedAt:null});
 Object.assign(entry(3,'business'),{state:'unconfigured',configured:false,message:'请配置 HTTPS 地址、账号和密码。',lastCheckedAt:null});
 Object.assign(entry(4,'ssh'),{state:'running',message:'正在探测'});
 const posts=[],reads=[],connections=[];
 const app=await createStudio({route:'environments/container',beforeParse(w){
  const fallback=w.fetch;
  w.fetch=async(url,options={})=>{
   const path=new URL(url,'http://localhost').pathname,method=options.method||'GET';
   if(path==='/api/release-versions')return Response.json([releaseVersion]);
   if(path==='/api/environments')return Response.json(environments);
   if(path==='/api/environments/2/connection-test'){
    connections.push([method,JSON.parse(options.body)]);
    if(connection)await connection;
    return Response.json({status:'REACHABLE',architecture:'X86_64',version:2,latencyMs:18});
   }
   if(path===api){reads.push(method);return read(items);}
   if(path.startsWith(api+'/')){
    posts.push([path,method,options.body??undefined]);
    return probe(entry);
   }
   return fallback(url,options);
  };
 }});
 t.after(app.close);
 return {...app,posts,reads,connections};
}

test('每行只展示一个探测汇总，点开查看各通道状态和时间，构建环境仅展示 SSH',async t=>{
 const {d,find,click,posts,errors}=await setup(t);
 const keys=()=>[...d.querySelectorAll('.env-probe-pop [data-el-key]')].map(el=>el.dataset.elKey);
 assert.equal(d.querySelectorAll(row(2)+' button').length,1);
 assert.equal(find(summary(2)).textContent,'1 项异常');
 const description=find(summary(2)).getAttribute('aria-label');
 assert.match(description,/后台 SSH.*正常/);
 assert.match(description,/业务面.*待探测/);
 assert.match(description,/管理面.*失败/);
 assert.ok(!find(row(2)).textContent.includes(reason));
 assert.equal(d.querySelector(row(2)+' time'),null);
 await click(summary(2));
 assert.deepEqual(keys(),['2/ssh','2/business','2/management']);
 assert.equal(find(channel(2,'ssh')+' time').dateTime,before);
 assert.equal(find(channel(2,'management')+' time').dateTime,after);
 assert.match(find(channel(2,'management')+' time').textContent,/上次探测.*2026.*\d{1,2}:\d\d/);
 assert.equal(d.querySelector(channel(2,'business')+' time[datetime]'),null);
 for(const key of ['ssh','business','management']){
  const action=find(button(2,key));
  assert.equal(action.textContent.trim(),'重新探测');assert.equal(action.disabled,false);
 }
 assert.match(find(summary(4)).textContent,/探测中/);
 await click(summary(4));
 assert.match(find(channel(4,'management')).textContent,/正常/);
 assert.ok(!find(row(4)).textContent.includes(reason));
 assert.match(find(channel(4,'ssh')).textContent,/探测中/);
 assert.equal(find(button(4,'ssh')).disabled,true);
 assert.equal(find(button(4,'business')).disabled,false);
 await click('[data-resource-type=vm]');
 assert.equal(d.querySelector('.env-probe-pop'),null);
 assert.equal(find(summary(3)).textContent,'正常');
 await click(summary(3));
 assert.deepEqual(keys(),['3/ssh','3/business','3/management']);
 assert.match(find(channel(3,'business')).textContent,/未配置/);
 assert.equal(find(button(3,'business')).hidden,true);
 assert.equal(find(button(3,'business')).disabled,true);
 await click(button(3,'business'));
 await click('[data-resource-type=build]');
 await click(summary(1));assert.deepEqual(keys(),['1/ssh']);assert.ok(find(button(1,'ssh')));
 assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);
});

test('失败原因只在弹层中按纯文本展示，Esc 恢复焦点，切换、关闭及再次打开均不提交',async t=>{
 const {find,d,w,click,posts,errors}=await setup(t);
 const selector=summary(2),anchor=find(selector);
 await click(selector);
 assert.equal(anchor.getAttribute('aria-expanded'),'true');
 assert.match(find('.env-probe-pop[role=dialog] header').textContent,/集成集群.*探测详情/);
 assert.match(find(channel(2,'management')+' time').textContent,/上次探测.*2026/);
 assert.equal(find(channel(2,'management')+' .el-reason').textContent,reason);
 assert.match(find(channel(2,'management')+' .el-status').textContent,/失败.*已暂停/);
 assert.equal(d.querySelector('.env-probe-pop img,.env-probe-pop [onerror]'),null);
 d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 assert.equal(d.querySelector('.env-probe-pop'),null);assert.equal(d.activeElement,anchor);
 assert.equal(anchor.getAttribute('aria-expanded'),'false');
 await click(selector);await click(summary(4));
 assert.equal(d.querySelectorAll('.env-probe-pop').length,1);
 assert.ok(!find('.env-probe-pop').textContent.includes(reason));
 await click('[data-probe-close]');assert.equal(d.querySelector('.env-probe-pop'),null);
 await click(selector);await click('.environment-row-name');
 assert.equal(d.querySelector('.env-probe-pop'),null);
 assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);
});

test('首次探测只提交指定的业务面，等待期间连点和展开详情均不重发，完成后只读刷新',async t=>{
 const pending=Promise.withResolvers();
 const {find,d,click,input,posts,reads,errors,wait,connections}=await setup(t,{async probe(entry){
  await pending.promise;
  return Response.json(Object.assign(entry(2,'business'),{state:'healthy',message:'登录成功',lastCheckedAt:after}));
 }});
 await click(summary(2));assert.deepEqual(posts,[]);
 const selector=button(2,'business'),action=find(selector);
 action.click();action.click();await wait();
 assert.equal(find(selector).disabled,true);
 await click('[data-env-expand="db-2"]');
 assert.equal(d.querySelector('.env-probe-pop'),null);
 await input('[data-test-user="db-2"]','ROOT','change');
 await click(summary(2));assert.equal(find(selector).disabled,true);
 await click(selector);
 const previous=reads.length;
 pending.resolve();await wait(80);
 assert.ok(reads.length>previous);assert.ok(reads.every(method=>method==='GET'));
 assert.equal(find(channel(2,'business')+' time').dateTime,after);
 assert.match(find(channel(2,'business')).textContent,/正常/);
 assert.equal(find(selector).disabled,false);
 assert.equal(find('[data-test-user="db-2"]').value,'ROOT');
 assert.equal(find('#extra-db-2').hidden,false);
 assert.match(find(channel(2,'management')).textContent,/失败/);
 assert.deepEqual(posts,[[api+'/2/business/probe','POST',undefined]]);
 assert.deepEqual(connections,[]);assert.deepEqual(errors,[]);
});

test('重新探测失败展示最新原因与时间，不自动重发，也不影响其它通道',async t=>{
 const {find,click,posts,errors}=await setup(t,{probe(entry){
  return Response.json(Object.assign(entry(2,'ssh'),{state:'paused',message:'SSH 认证失败',lastCheckedAt:after}));
 }});
 await click(summary(2));await click(button(2,'ssh'));
 assert.match(find(channel(2,'ssh')+' .el-reason').textContent,/SSH 认证失败/);
 assert.equal(find(channel(2,'ssh')+' time').dateTime,after);
 assert.equal(find(button(2,'ssh')).disabled,false);
 assert.equal(find(summary(2)).textContent,'2 项异常');
 assert.equal(find(channel(2,'management')+' .el-reason').textContent,reason);
 assert.deepEqual(posts,[[api+'/2/ssh/probe','POST',undefined]]);assert.deepEqual(errors,[]);
});

test('重新探测响应丢失只回查状态，切换页面也不重放探测请求',async t=>{
 const {find,click,reads,posts,route,errors}=await setup(t,{probe(entry){
  Object.assign(entry(2,'management'),{state:'healthy',message:'登录成功',lastCheckedAt:latest});
  throw Error('response lost');
 }});
 await click(summary(2));
 const previous=reads.length;
 await click(button(2,'management'));
 assert.ok(reads.length>previous);assert.ok(reads.every(method=>method==='GET'));
 assert.match(find(channel(2,'management')).textContent,/正常/);
 assert.equal(find(summary(2)).textContent,'待探测');
 assert.equal(find(channel(2,'management')+' time').dateTime,latest);
 await route('environments/vm');await route('environments/container');
 assert.deepEqual(posts,[[api+'/2/management/probe','POST',undefined]]);assert.deepEqual(errors,[]);
});

test('探测记录加载失败不显示虚假的成功状态，原有详情、账号连接测试与编辑仍可用',async t=>{
 const {find,d,click,input,reads,posts,connections,errors}=await setup(t,{read:()=>Response.json({}, {status:503})});
 await click('[data-env-expand="db-2"]');
 await click('[data-toggle-container-details="db-2"]');assert.ok(find('.container-detail-grid'));
 await input('[data-test-user="db-2"]','ROOT','change');await click('[data-test-environment="db-2"]');
 assert.deepEqual(connections,[['POST',{user:'ROOT'}]]);
 await click('[data-edit-environment="db-2"]');
 assert.equal(find('#environment-form [name=businessPlaneUrl]').value,'https://business.example.test');
 assert.ok(find('#environment-form [name=managementPlaneUrl]'));
 await click('.drawer-header [data-close-drawer]');
 assert.ok(reads.length>0);
 assert.match(find('.environment-table').textContent,/读取失败|加载失败|暂不可用|无法读取|无法获取|获取失败/);
 assert.equal(d.querySelector('.environment-row button[data-probe-open]:enabled,.env-probe-pop'),null);
 assert.equal(d.querySelector('.environment-row [data-env-probes] time[datetime]'),null);
 assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);
});

test('复测响应丢失后等待回查，重新打开弹层保持禁用，拿到新结果后清除旧提示',async t=>{
 const resume=Promise.withResolvers();
 let submitted=false;
 const {find,click,posts,wait,errors}=await setup(t,{
  async read(items){if(submitted)await resume.promise;return Response.json({items});},
  probe(entry){
   submitted=true;
   Object.assign(entry(2,'management'),{state:'healthy',message:'登录成功',lastCheckedAt:latest});
   throw Error('connection lost');
  }
 });
 const status=summary(2),retest=button(2,'management');
 await click(status);await click(retest);
 try{
  await click('[data-probe-close]');await click(status);
  assert.equal(find(retest).disabled,true);
  await click(retest);
  assert.equal(posts.length,1);
 }finally{resume.resolve();}
 await wait(80);
 assert.match(find(channel(2,'management')).textContent,/正常/);
 assert.equal(find(channel(2,'management')+' [role=status]').textContent,'');
 assert.equal(find(retest).disabled,false);
 assert.deepEqual(errors,[]);
});

test('复测已明确失败、随后列表暂时不可用时，保留本次失败原因和时间，不重发',async t=>{
 let submitted=false;
 const {find,click,posts,errors}=await setup(t,{
  read:items=>submitted?Response.json({},{status:503}):Response.json({items}),
  probe(entry){
   submitted=true;
   return Response.json({...entry(2,'ssh'),state:'paused',message:'SSH 端口拒绝连接',lastCheckedAt:latest});
  }
 });
 assert.equal(find('[data-test-environment="db-4"]').disabled,true);
 assert.equal(find('[data-test-all]').disabled,true);
 await click(summary(2));await click(button(2,'ssh'));
 assert.match(find(channel(2,'ssh')+' .el-reason').textContent,/端口拒绝连接/);
 assert.equal(find(channel(2,'ssh')+' time').dateTime,latest);
 assert.match(find(channel(2,'business')).textContent,/读取失败/);
 assert.equal(find(summary(2)).textContent,'1 项异常');
 assert.equal(find('[data-test-environment="db-2"]').disabled,false);
 assert.equal(posts.length,1);
 assert.deepEqual(errors,[]);
});

test('虚机列表直接显示两面入口，隐藏地址内的凭据、查询参数和片段',async t=>{
 const {find,click,posts,errors}=await setup(t);
 await click('[data-resource-type=vm]');
 const links=find(row(3)).closest('.environment-row');
 assert.equal(links.querySelectorAll('.el-entry').length,2);
 assert.equal(find('#extra-db-3').hidden,true);
 assert.doesNotMatch(links.outerHTML,/private-value|#token|user:/);
 assert.equal(links.querySelectorAll('a').length,1);
 assert.equal(links.querySelector('a').href,'https://management.example.test/console');
 assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);
});

test('通道数据缺失时保留可用通道，提示 HTTPS 地址错误且不提交不可用连接',async t=>{
 const message='请改用不含账号密码的 HTTPS 地址，未尝试登录。';
 const {find,click,posts,errors}=await setup(t,{read(items){
  const partial=items.filter(row=>row.environmentId!==2||row.channel!=='management');
  const invalid=partial.find(row=>row.environmentId===2&&row.channel==='business');
  Object.assign(invalid,{state:'unconfigured',requiresHttps:true,configured:false,message});
  return Response.json({items:partial});
 }});
 assert.match(find(summary(2)).textContent,/读取失败/);
 await click(summary(2));
 assert.match(find(channel(2,'management')).textContent,/读取失败/);
 assert.equal(find(channel(2,'business')+' .el-reason').textContent,message);
 for(const key of ['management','business']){
  assert.equal(find(button(2,key)).disabled,true);
  await click(button(2,key));
 }
 assert.equal(find(button(2,'ssh')).disabled,false);
 assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);
});

test('地址不符合 HTTPS 要求时不把整行标为正常，不发送复测',async t=>{
 const {find,click,posts,errors}=await setup(t,{read(items){
  const invalid=items.find(row=>row.environmentId===3&&row.channel==='business');
  Object.assign(invalid,{requiresHttps:true,message:'请改用 HTTPS 地址。'});
  return Response.json({items});
 }});
 await click('[data-resource-type=vm]');
 assert.equal(find(summary(3)).textContent,'未配置');
 await click(summary(3));
 assert.match(find(channel(3,'business')+' .el-reason').textContent,/HTTPS/);
 assert.equal(find(button(3,'business')).hidden,true);
 assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);
});

test('SSH 复测时即使汇总显示其他异常，单台和批量 SSH 测试仍互斥，切换页面不重发',async t=>{
 const pending=Promise.withResolvers();
 const {find,click,wait,connections,posts,errors}=await setup(t,{
  read:items=>Response.json({items:items.map(row=>row.environmentId===4?{...row,state:'healthy'}:row)}),
  async probe(entry){
   await pending.promise;
   return Response.json(Object.assign(entry(2,'ssh'),{lastCheckedAt:latest}));
  }
 });
 const testOne='[data-test-environment="db-2"]';
 await click(summary(2));await click(button(2,'ssh'));
 try{
  assert.equal(find(summary(2)).textContent,'1 项异常');
  assert.equal(find(testOne).disabled,true);
  assert.equal(find('[data-test-all]').disabled,true);
  assert.equal(find('[data-test-environment="db-4"]').disabled,false);
  assert.equal(find(button(2,'management')).disabled,false);
  await click(testOne);await click('[data-test-all]');
  await click('[data-resource-type=vm]');await click('[data-resource-type=container]');
  await click(summary(2));
  assert.equal(find(testOne).disabled,true);
  assert.equal(find(button(2,'ssh')).disabled,true);
  await click(button(2,'ssh'));
 }finally{pending.resolve();}
 await wait(80);
 assert.equal(find(channel(2,'ssh')+' time').dateTime,latest);
 assert.equal(find(testOne).disabled,false);
 assert.equal(find('[data-test-all]').disabled,false);
 assert.deepEqual(connections,[]);
 assert.deepEqual(posts,[[api+'/2/ssh/probe','POST',undefined]]);assert.deepEqual(errors,[]);
});

test('手动测试连接期间禁止 SSH 复测，业务面和管理面仍可单独探测',async t=>{
 const pending=Promise.withResolvers();
 const {find,click,posts,wait,connections,errors}=await setup(t,{connection:pending.promise});
 await click('[data-test-environment="db-2"]');
 try{
  await click(summary(2));
  assert.equal(find(button(2,'ssh')).disabled,true);
  assert.equal(find(button(2,'management')).disabled,false);
  assert.equal(find(button(2,'business')).disabled,false);
  await click(button(2,'ssh'));
 }finally{pending.resolve();}
 await wait(80);
 await click(summary(2));
 assert.equal(find(button(2,'ssh')).disabled,false);
 assert.equal(connections.length,1);assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);
});

test('复测冲突只提示当前通道，不把错误显示到另一条记录',async t=>{
 const {find,click,posts,errors}=await setup(t,{probe:()=>Response.json({},{status:409})});
 await click(summary(2));await click(button(2,'business'));
 assert.match(find(channel(2,'business')+' [role=status]').textContent,/正在探测|状态已变化/);
 assert.equal(find(channel(2,'management')+' [role=status]').textContent,'');
 assert.equal(find(channel(2,'management')+' .el-reason').textContent,reason);
 await click(summary(4));
 assert.doesNotMatch(find('.env-probe-pop').textContent,/状态已变化/);
 assert.deepEqual(posts,[[api+'/2/business/probe','POST',undefined]]);assert.deepEqual(errors,[]);
});

test('较早的列表回查晚于复测返回时，不覆盖新的结果和时间',async t=>{
 const late=Promise.withResolvers();
 let hold=false;
 const {d,w,find,wait,click,posts,errors}=await setup(t,{
  async read(items){
   const response=Response.json({items});
   if(hold){hold=false;await late.promise;}
   return response;
  },
  probe(entry){
   return Response.json(Object.assign(entry(2,'management'),{state:'healthy',message:'登录成功',lastCheckedAt:latest}));
  }
 });
 await click(summary(2));
 try{
  hold=true;
  d.dispatchEvent(new w.Event('visibilitychange'));
  assert.equal(hold,false);
  await click(button(2,'management'));
  assert.equal(find(summary(2)).textContent,'待探测');
 }finally{late.resolve();}
 await wait();
 assert.equal(find(summary(2)).textContent,'待探测');
 assert.equal(find(channel(2,'management')+' time').dateTime,latest);
 assert.deepEqual(posts,[[api+'/2/management/probe','POST',undefined]]);assert.deepEqual(errors,[]);
});
