import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudio} from './helpers/studio-harness.mjs';

const buildId='21111111-1111-4111-8111-111111111111';
const deployId='31111111-1111-4111-8111-111111111111';
const now='2026-10-25T01:02:03.000Z';
const release={id:1,code:'R27C10',name:'集成验证'};
const planes={businessPlaneUrl:'https://business.example.test',businessPlaneUser:'business',businessPlanePassword:'business-secret',
  managementPlaneUrl:'https://management.example.test',managementPlaneUser:'admin',managementPlanePassword:'management-secret'};
const coordinates={namespace:'team-a',group:'apps',version:'v1',resource:'deployments',name:'gateway'};
const originalYaml='apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: gateway\nspec:\n  replicas: 2\n';

async function scene(route,{storageFailure=false,search='',locked=false}={}){
  const calls=[],streams=[];
  const environment=(id,type,name)=>({id,type,name,host:`192.0.2.${id}`,sshPort:22,releaseVersion:release,version:1,workDirectory:'/srv/build',architecture:'X86_64',connectionStatus:'REACHABLE',rootPasswordConfigured:true});
  const task={id:buildId,mode:'SINGLE',environmentId:1,environmentName:'验证构建机',module:'mae-access',baseline:{cbbWebDevBranch:'main',archDesignBranch:'main',businessRepositories:[]},candidate:null,status:'RUNNING',progress:0,createdAt:now,workspaceRoot:'/srv/build/'+buildId,events:[],directories:[]};
  const deployment={id:deployId,mode:'REVIEW',artifactId:7,environmentId:2,namespace:'team-a',module:'mae-access',status:'ANALYZING',revision:1,createdAt:now,services:{gateway:null}};
  const resource={...coordinates,kind:'Deployment',category:'WORKLOAD',status:'Ready',serviceKey:'helm:gateway'};
  const editable={coordinates,resourceVersion:'42',managedByHelm:true,yaml:originalYaml};
  const types=[{group:'',version:'v1',resource:'configmaps',kind:'ConfigMap'},{group:'apps',version:'v1',resource:'statefulsets',kind:'StatefulSet'}];
  const history=[{...task,status:'SUCCEEDED',progress:100}];
  const app=await createStudio({route,beforeParse(w){
    if(search)w.history.replaceState({},'','/index.html'+search+w.location.hash);
    const fallback=w.fetch;
    w.EventSource=class{
      constructor(url){this.url=String(url);this.listeners=new Map();this.closed=false;streams.push(this)}
      addEventListener(type,listener){this.listeners.set(type,listener)}
      close(){this.closed=true}
      emit(item,lastEventId=''){this.onmessage?.({data:JSON.stringify(item),lastEventId})}
    };
    w.fetch=async(input,options={})=>{
      const url=new URL(String(input),'http://localhost'),path=url.pathname,method=options.method||'GET';
      const body=typeof options.body==='string'?JSON.parse(options.body):options.body;
      const record={path,search:url.search,method,body};
      const reply=(value,status=200)=>{calls.push(record);return new Response(status===204?null:JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}})};
      if(path==='/api/release-versions')return reply([locked?{...release,locked:true}:release]);
      if(path==='/api/environments'&&method==='POST')return reply({id:4});
      if(path==='/api/environments')return reply([environment(1,'BUILD','验证构建机'),
        {...environment(2,'CONTAINER','验证集群'),...planes,password:'container-secret',rootPassword:'root-secret'},
        {...environment(3,'VM','联调虚机'),...planes,sshUser:'ossuser',password:'vm-secret'}]);
      if(['/api/environments/2','/api/environments/3'].includes(path)&&method==='PUT')return reply({});
      if(path==='/api/connection-tests/preview')return reply({status:'REACHABLE',architecture:'AARCH64'});
      if(path==='/api/environments/3/connection-test'||path==='/api/environments/2/connection-test')return reply({status:'REACHABLE',architecture:'AARCH64',version:2,latencyMs:18});
      if(path==='/api/environments/2'&&method==='DELETE')return reply({message:'模拟删除失败'},503);
      if(path==='/api/build-configuration')return reply({cbbWebDevRepository:'https://example.test/CBB-Web-Dev.git',archDesignRepository:'https://example.test/ArchDesign.git',defaultBranch:'main',buildCommand:'mvn clean install',modules:[{name:'mae-access'}]});
      if(path==='/api/build-environments/1/storage')return storageFailure?reply({message:'存储读取失败'},503):reply({path:'/srv/build',usedBytes:1024,availableBytes:2048,filesystemUsage:'33%'});
      if(path==='/api/build-tasks'&&method==='POST'){Object.assign(task,body);return reply(task)}
      if(path==='/api/build-tasks')return reply(history);
      if(path==='/api/build-tasks/'+buildId&&method==='DELETE')return reply({message:'模拟删除失败'},503);
      if(path==='/api/build-tasks/'+buildId)return reply(task);
      if(path==='/api/build-tasks/'+buildId+'/results')return reply({taskId:buildId,mode:'SINGLE',packages:[],comparison:null});
      if(path==='/api/build-artifacts')return reply([{id:7,buildTaskId:buildId,module:'mae-access',archDesignBranch:'main',environmentId:1,createdAt:now}]);
      if(path==='/api/deployment-candidates')return reply({module:'mae-access',namespaces:['team-a','team-b'],workloads:url.searchParams.has('namespace')?[{name:'gateway',kind:'DEPLOYMENT',deployable:true},{name:'worker',kind:'STATEFUL_SET',deployable:true},{name:'legacy',kind:'DEPLOYMENT',deployable:false}]:[]});
      if(path==='/api/deployment-tasks'&&method==='POST'){Object.assign(deployment,body);deployment.services=Object.fromEntries(body.services.map(name=>[name,null]));return reply(deployment)}
      if(path==='/api/deployment-tasks')return reply([{...deployment,status:'FAILED',mode:'REVIEW',serviceCount:1,canDelete:true}]);
      if(path==='/api/deployment-tasks/'+deployId)return reply(deployment);
      if(path==='/api/deployment-tasks/'+deployId+'/services/gateway/values'){deployment.services.gateway.values=body.values;deployment.revision++;return reply(deployment)}
      if(path==='/api/deployment-tasks/'+deployId+'/execution')return reply({message:'部署未执行，请人工检查'},503);
      if(path==='/api/container-resource-namespaces')return reply({namespaces:['team-a','team-b']});
      if(path==='/api/container-resource-services')return reply({services:[{key:'helm:gateway',name:'gateway',source:'HELM',resourceCount:1}],groups:[{type:'SHARED',name:'共享资源',resourceCount:0}]});
      if(path==='/api/container-service-resources')return reply({resources:url.searchParams.get('serviceKey')==='helm:gateway'?[resource]:[]});
      if(path==='/api/container-resource-types')return reply(types);
      if(path==='/api/container-resources'&&method==='GET')return reply(editable);
      if(path==='/api/container-resource-changes/preview')return reply({diff:'- replicas: 2\n+ replicas: 3',warnings:['Helm 管理资源']});
      if(path==='/api/container-resource-changes/apply')return reply({message:'resourceVersion 冲突，请重新读取'},409);
      if(path==='/api/container-resources/preview')return reply({diff:'+ kind: ConfigMap',warnings:[]});
      if(path==='/api/container-resources'&&method==='POST')return reply({created:true});
      return fallback(input,options);
    };
  }});
  const {d,w,wait}=app;
  const find=selector=>{const node=d.querySelector(selector);assert.ok(node,selector);return node};
  const click=async selector=>{find(selector).click();await wait(60)};
  const input=async(selector,value,type='input')=>{const node=find(selector);node.value=value;node.dispatchEvent(new w.Event(type,{bubbles:true}));await wait(60)};
  const repaint=async()=>{const marker=d.createElement('span');find('main.variant-a-main').append(marker);await wait(30);marker.remove();await wait(30)};
  return {...app,calls,streams,task,deployment,find,click,input,repaint};
}

const count=(app,path,method)=>app.calls.filter(call=>call.path===path&&(!method||call.method===method));

test('正式构建布局保留表单、业务仓与 SSE，视觉刷新不重试读取或重放创建',async()=>{
 const app=await scene('container/build',{storageFailure:true});
 try{
  const {find,d,input,click,repaint,wait,calls,streams}=app;
  assert.equal(d.querySelectorAll('#single-build-form .cx-repository-pair').length,2);
  const form=find('#single-build-form'),branch=find('[name=cbbWebDevBranch]');
  await input('[name=cbbWebDevBranch]','feature/kept');await repaint();
  assert.equal(find('#single-build-form'),form);assert.equal(find('[name=cbbWebDevBranch]'),branch);
  assert.equal(branch.value,'feature/kept');assert.equal(count(app,'/api/build-environments/1/storage').length,1,'失败的只读请求不由增强层自动重试');
  await click('[data-business-add]');await input('[data-business-field=repository]','https://example.test/Business.git');await input('[data-business-field=branch]','release/v2');
  await click('[data-create-build-task=single]');
  const writes=count(app,'/api/build-tasks','POST');assert.equal(writes.length,1);assert.deepEqual(writes[0].body,{mode:'SINGLE',environmentId:1,module:'mae-access',baseline:{cbbWebDevBranch:'feature/kept',archDesignBranch:'main',businessRepositories:[{repository:'https://example.test/Business.git',branch:'release/v2'}]},candidate:null});
  const stream=streams.find(item=>item.url==='/api/build-tasks/'+buildId+'/events');assert.ok(stream);
  const log={sequence:1,type:'LOG',message:'实际构建输出',occurredAt:now,progress:30,taskStatus:'RUNNING'};stream.emit(log);stream.emit(log);await wait(180);
  assert.equal(find('#build-log-terminal').textContent.match(/实际构建输出/g)?.length,1,'SSE sequence 去重保持');
  await repaint();assert.equal(count(app,'/api/build-tasks','POST').length,1);assert.ok(calls.every(call=>call.path.startsWith('/api/')));
  await click('[data-build-tab=compare]');assert.equal(d.querySelectorAll('#compare-build-form .cx-repository-pair').length,4);
  await click('[data-build-tab=history]');assert.ok(find('[data-view-build-task]'));assert.ok(find('[data-delete-build-task]'));assert.ok(find('[data-clean-build-task]'));
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('单分支长短日志只追加一次，保持当前步骤、表单、搜索焦点和日志折叠状态',async()=>{
 const app=await scene('container/build');
 try{
  const {find,d,click,input,wait,streams}=app;
  await click('[data-create-build-task=single]');
  const stream=streams.find(item=>item.url==='/api/build-tasks/'+buildId+'/events');
  const step={sequence:1,type:'STEP',message:'单分支 · 构建 CBB-Web-Dev开始',occurredAt:now,progress:33,taskStatus:'RUNNING'};
  stream.emit(step);await wait(180);
  const status=find('.summary-stack>section.panel'),form=find('#single-build-form'),logs=find('.br-logs'),search=find('#build-log-search'),terminal=find('#build-log-terminal');
  search.focus();await input('#build-log-search','INFO');
  const long={...step,sequence:2,type:'LOG',message:'[INFO] '+'artifact.'.repeat(100)};
  stream.emit(long);stream.emit(long);await wait(180);
  assert.equal(find('.summary-stack>section.panel p').textContent,step.message);
  assert.ok(d.activeElement===search);
  assert.equal(terminal.textContent.match(/\[INFO\]/g)?.length,1);
  assert.ok(terminal.textContent.includes(long.message));
  logs.open=false;
  stream.emit({...long,sequence:3,message:'[INFO] 完成'});await wait(180);
  assert.equal(find('.br-status p').textContent,step.message);
  assert.equal(find('.br-status .badge').textContent,'执行中 33%');
  assert.match(terminal.textContent,/\[INFO\] 完成/);
  assert.ok([status,form,logs,search,terminal].every(node=>node.isConnected));
  assert.equal(logs.open,false);
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('切换构建历史后重新订阅运行任务，忽略旧事件及迟到的终态详情',async()=>{
 const app=await scene('container/build'),pending=Promise.withResolvers();
 try{
  const {find,w,click,wait,streams,task}=app;
  await click('[data-create-build-task=single]');
  const other={...task,id:'41111111-1111-4111-8111-111111111111',progress:40};
  const originalFetch=w.fetch;
  let details=0;
  w.fetch=async(url,options)=>{
   if(url==='/api/build-tasks'&&(options?.method||'GET')==='GET')return Response.json([task,other]);
   if(url==='/api/build-tasks/'+other.id){
    if(++details===1)return Response.json(other);
    await pending.promise;
    return Response.json({...other,status:'FAILED',error:'旧任务失败'});
   }
   return originalFetch(url,options);
  };
  const view=async id=>{await click('[data-build-tab=history]');await click('[data-view-build-task="'+id+'"]')};
  const streamFor=id=>streams.findLast(s=>s.url==='/api/build-tasks/'+id+'/events');
  const first=streamFor(buildId);
  await view(other.id);assert.equal(first.closed,true);
  const second=streamFor(other.id);assert.ok(second&&!second.closed);
  const step={sequence:1,type:'STEP',message:'当前任务步骤',occurredAt:now,progress:50,taskStatus:'RUNNING'};
  second.emit({...step,type:'TASK',taskStatus:'FAILED',message:'旧任务失败'});
  await view(buildId);assert.equal(details,2);
  const resumed=streamFor(buildId);assert.ok(resumed&&resumed!==first&&!resumed.closed);
  resumed.emit(step);
  first.emit({...step,sequence:2,progress:10,message:'已断开的旧订阅'});
  second.emit({...step,sequence:3,progress:20,message:'其他任务的步骤'});
  pending.resolve();await wait(180);
  assert.equal(find('.br-logs summary .mono').textContent,buildId);
  assert.equal(find('.br-status p').textContent,step.message);
  assert.equal(find('.br-status .badge').textContent,'执行中 50%');
  assert.equal(count(app,'/api/build-tasks','POST').length,1);
  Object.assign(task,{status:'FAILED',progress:60,error:'构建失败'});
  await view(buildId);
  assert.equal(resumed.closed,true);
  assert.equal(find('.br-status .badge').textContent,'失败 60%');
  await app.route('container/dashboard');
  assert.match(find('.home-task-list').textContent,/build-21111111.*失败/);
  assert.deepEqual(app.errors,[]);
 }finally{pending.resolve();app.close()}
});

test('恢复构建保留最近步骤，重放历史和断线重连不覆盖进度',async()=>{
 const app=await scene('container/build');
 try{
  const {task,click,find,wait,streams}=app;
  const step={sequence:20,type:'STEP',message:'构建 ArchDesign',progress:66,occurredAt:now,taskStatus:'RUNNING'};
  const log={...step,type:'LOG',sequence:21,message:'编译输出'};
  Object.assign(task,{progress:66,events:[step,log]});
  await click('[data-build-tab=history]');await click('[data-view-build-task]');
  const stream=streams.find(s=>s.url==='/api/build-tasks/'+buildId+'/events');
  assert.equal(find('.br-status p').textContent,step.message);
  stream.emit({...step,sequence:1,progress:0,message:'开始构建'});stream.emit(log);
  stream.onerror();await wait(180);
  assert.match(find('.br-status p').textContent,/正在重连/);
  stream.onopen();await wait(180);
  assert.equal(find('.br-status p').textContent,step.message);
  assert.equal(find('.br-status .badge').textContent,'执行中 66%');
  assert.equal(find('#build-log-terminal').textContent.match(/编译输出/g)?.length,1);
  assert.equal(count(app,'/api/build-tasks','POST').length,0);
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('正式部署保留服务选择、Values 与审阅确认；错误和 SSE 重绘不重放部署',async()=>{
 const app=await scene('container/deploy');
 try{
  const {find,d,w,click,input,wait,repaint,deployment,streams}=app;
  assert.equal(find('.cx-deploy-help').open,false);assert.equal(find('#deployment-namespace').disabled,true);
  await click('[data-deployment-candidates]');await input('#deployment-namespace','team-a','change');
  assert.equal(d.querySelectorAll('.deployment-service-option').length,3);assert.equal(find('[name=deploymentService][value=legacy]').disabled,true);
  find('[name=deploymentService][value=gateway]').checked=true;find('[name=deploymentService][value=gateway]').dispatchEvent(new w.Event('change',{bubbles:true}));await wait(30);
  await click('[data-create-deploy-task=REVIEW]');assert.equal(count(app,'/api/deployment-tasks','POST').length,1);assert.deepEqual(count(app,'/api/deployment-tasks','POST')[0].body,{mode:'REVIEW',artifactId:7,environmentId:2,namespace:'team-a',services:['gateway']});
  deployment.status='AWAITING_REVIEW';deployment.services.gateway={service:'gateway',stage:'ANALYZED',values:'replicas: 2\n',replaceItems:[],unresolvedImages:[],errors:[]};
  const stream=streams.find(item=>item.url==='/api/deployment-tasks/'+deployId+'/events?afterSequence=0');assert.ok(stream);
  stream.emit({stage:'ANALYZE',service:'gateway',message:'分析已完成',occurredAt:now},'7');await wait(210);
  assert.ok(find('#deployment-values'));assert.equal(w.localStorage.getItem('container-ops-kit.deployment-event-sequence.'+deployId),'7');
  await input('#deployment-values','replicas: 4\n');await repaint();assert.equal(find('#deployment-values').value,'replicas: 4\n');
  await click('[data-deployment-save-values]');assert.deepEqual(count(app,'/api/deployment-tasks/'+deployId+'/services/gateway/values','PUT')[0].body,{values:'replicas: 4\n'});
  await click('[data-deployment-action]');assert.equal(count(app,'/api/deployment-tasks/'+deployId+'/execution','POST').length,0);await click('[data-studio-cancel]');
  await click('[data-deployment-action]');await click('[data-studio-confirm]');await repaint();
  const writes=count(app,'/api/deployment-tasks/'+deployId+'/execution','POST');assert.equal(writes.length,1);assert.deepEqual(writes[0].body,{expectedRevision:2,services:['gateway']});assert.match(d.body.textContent,/部署未执行/);
  await click('[data-dh-tab=history]');assert.ok(find('[data-dh-view]'));assert.ok(find('[data-dh-delete]'));assert.equal(count(app,'/api/deployment-tasks','POST').length,1);
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('服务资源保留真实坐标、版本校验、草稿和创建流程，弹层关闭恢复焦点',async()=>{
 const app=await scene('container/operations');
 try{
  const {find,d,w,click,input,repaint,wait}=app;
  await click('[data-connect-resource-environment]');await input('#resource-namespace','team-a','change');await click('[data-load-resource-workspace]');
  const editor=find('#resource-yaml-editor');assert.equal(editor.value,originalYaml);assert.ok(editor.closest('.cx-code-surface'));
  await input('#resource-yaml-editor',originalYaml.replace('replicas: 2','replicas: 3'));await repaint();assert.equal(find('#resource-yaml-editor'),editor);assert.equal(find('.cx-code-lines').textContent.split('\n').length,editor.value.split('\n').length);
  await click('[data-cx-tree]');assert.equal(find('.cr-workbench').classList.contains('cx-tree-hidden'),true);assert.equal(find('#resource-yaml-editor'),editor);
  await click('[data-preview-resource]');assert.deepEqual(count(app,'/api/container-resource-changes/preview','POST')[0].body,{environmentId:2,coordinates,yaml:originalYaml.replace('replicas: 2','replicas: 3'),expectedResourceVersion:'42'});
  await click('[data-apply-resource]');assert.equal(count(app,'/api/container-resource-changes/apply','POST').length,0);await click('[data-studio-cancel]');
  await click('[data-apply-resource]');await click('[data-studio-confirm]');await repaint();assert.equal(count(app,'/api/container-resource-changes/apply','POST').length,1);assert.match(d.body.textContent,/resourceVersion 冲突/);
  await click('[data-resource-tab=yaml]');assert.match(find('#resource-yaml-editor').value,/replicas: 3/);
  await click('[data-cx-tree]');await click('[data-open-resource-create]');assert.equal(find('.cr-dialog').getAttribute('role'),'dialog');assert.ok(find('.cx-create-body #create-resource-yaml'));assert.equal(find('.studio-topbar').inert,true);
  await input('#create-resource-yaml','apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: gateway-extra\ndata:\n  key: value\n');await click('[data-preview-resource-create]');assert.match(find('#create-resource-yaml').value,/key: value/);assert.equal(count(app,'/api/container-resources/preview','POST')[0].body.serviceKey,'helm:gateway');
  await click('[data-create-resource]');await repaint();assert.equal(count(app,'/api/container-resources','POST').length,1);assert.equal(d.querySelector('.cr-dialog'),null);assert.equal(!!find('.studio-topbar').inert,false);
  await click('[data-open-resource-create]');find('#create-resource-yaml').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await wait(60);assert.equal(d.querySelector('.cr-dialog'),null);assert.ok(d.activeElement.hasAttribute('data-open-resource-create'));
  await click('[data-resource-service="group:shared"]');assert.equal(find('[data-open-resource-create]').disabled,true);assert.equal(find('.cr-workbench').dataset.cxPane,'resources');
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('环境列表直接展示工作路径、两面入口和账号测试，展开详情后可复制 SSH 命令和查看账号',async()=>{
 const app=await scene('container/resources');
 try{
  const {find,d,w,click,input}=app;
  const copied=[];
  Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>copied.push(text)}});
  await click('[data-resource-type=container]');
  assert.equal(find('#extra-db-2').hidden,true);
  const row=find('[data-env-probes="2"]').closest('.environment-row');
  assert.match(row.querySelector('.el-path').textContent,/\/srv\/build.*x86.*sopuser/);
  assert.doesNotMatch(row.outerHTML,/-secret/);
  const links=[...row.querySelectorAll('.el-entry a')];
  assert.deepEqual(links.map(a=>a.href),[planes.businessPlaneUrl+'/',planes.managementPlaneUrl+'/']);
  for(const link of links){
   assert.equal(link.closest('[hidden]'),null);
   assert.equal(link.target,'_blank');
   assert.ok(link.relList.contains('noopener')&&link.relList.contains('noreferrer'));
  }
  await input('[data-test-user="db-2"]','ROOT','change');
  await click('.env-quick [data-test-environment="db-2"]');
  assert.deepEqual(count(app,'/api/environments/2/connection-test','POST')[0].body,{user:'ROOT'});
  assert.match(find('.el-path').textContent,/ARM/);
  assert.equal(find('#extra-db-2').hidden,true);
  await click('[data-env-expand="db-2"]');
  assert.equal(find('#extra-db-2').hidden,false);
  assert.match(find('#extra-db-2').textContent,/SSH 测试.*18 ms/);
  assert.equal(find('[data-test-user="db-2"]').value,'ROOT');
  await click('#extra-db-2 [data-copy-environment="db-2"]');
  assert.deepEqual(copied,['ssh root@192.0.2.2 -p 22']);
  w.navigator.clipboard.writeText=async()=>{throw Error('denied')};
  d.execCommand=()=>false;
  await click('#extra-db-2 [data-copy-environment="db-2"]');
  assert.match(find('#global-toast[data-selectable]').textContent,/手动复制.*ssh root@192\.0\.2\.2 -p 22/);
  await click('[data-toggle-container-details="db-2"]');assert.ok(find('.container-detail-grid'));
  await click('[data-env-expand="db-2"]');
  assert.equal(find('#extra-db-2').hidden,true);assert.equal(d.querySelector('.container-detail-grid'),null);
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('同一环境修改 SSH 端口后，不沿用旧地址的 root 测试选择',async()=>{
 const app=await scene('environments/container');
 try{
  const {find,w,input,click}=app;
  const original=w.fetch;
  w.fetch=async(url,options)=>{
   const response=await original(url,options);
   if(url!=='/api/environments')return response;
   const rows=await response.json();
   rows.find(item=>item.id===2).sshPort=2222;
   return Response.json(rows);
  };
  await input('[data-test-user="db-2"]','ROOT','change');
  await click('[data-edit-environment="db-2"]');
  await input('#environment-form [name=port]','2222');
  await click('[data-save-environment]');
  assert.equal(count(app,'/api/environments/2','PUT')[0].body.sshPort,2222);
  assert.match(find('.environment-row-name').textContent,/:2222/);
  assert.equal(find('[data-test-user="db-2"]').value,'SOPUSER');
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('行末删除明确标识环境，取消不发请求，确认失败后不自动重试',async()=>{
 const app=await scene('environments/container');
 const pending=Promise.withResolvers();
 try{
  const {find,d,w,click,repaint}=app;
  const remove='.env-quick [data-delete-environment="db-2"]';
  assert.equal(find(remove).closest('[hidden]'),null);
  assert.equal(d.querySelector('[data-more-environment]'),null);
  find(remove).focus();
  await click(remove);
  assert.match(find('#studio-confirm-message').textContent,/验证集群.*无法恢复/);
  assert.equal(d.activeElement,find('[data-studio-cancel]'));
  await click('[data-studio-cancel]');
  assert.equal(count(app,'/api/environments/2','DELETE').length,0);
  assert.equal(d.activeElement,find(remove));
  const originalFetch=w.fetch;
  let attempts=0;
  w.fetch=async(url,options)=>{
   if(options?.method==='DELETE'){attempts++;await pending.promise}
   return originalFetch(url,options);
  };
  await click(remove);await click('[data-studio-confirm]');
  await click('[data-resource-type=vm]');await click('[data-resource-type=container]');
  await click(remove);
  assert.equal(d.querySelector('[data-studio-confirm]'),null);
  assert.equal(attempts,1);
  pending.resolve();await repaint();
  assert.equal(count(app,'/api/environments/2','DELETE').length,1);
  assert.match(d.body.textContent,/模拟删除失败/);
  assert.equal(find(remove).disabled,false);
  assert.ok(find('[data-edit-environment="db-2"]'));
  assert.deepEqual(app.errors,[]);
 }finally{pending.resolve();app.close()}
});

test('连接测试期间禁用行末删除，测试结束恢复操作',async()=>{
 const app=await scene('environments/container');
 const pending=Promise.withResolvers();
 try{
  const {find,d,w,click,wait}=app;
  const originalFetch=w.fetch;
  w.fetch=async(url,options)=>{
   if(url==='/api/environments/2/connection-test')await pending.promise;
   return originalFetch(url,options);
  };
  const remove='[data-delete-environment="db-2"]';
  await click('[data-test-environment="db-2"]');
  assert.equal(find(remove).disabled,true);
  find(remove).click();
  assert.equal(d.querySelector('[data-studio-confirm]'),null);
  pending.resolve();await wait(60);
  assert.equal(find(remove).disabled,false);
  assert.equal(count(app,'/api/environments/2','DELETE').length,0);
  assert.deepEqual(app.errors,[]);
 }finally{pending.resolve();app.close()}
});

test('后端标为只读的版本禁用行末删除、编辑和测试连接，仍可展开详情',async()=>{
 const app=await scene('environments/container',{locked:true});
 try{
  const {find,click}=app;
  for(const action of ['delete','edit','test'])assert.equal(find('[data-'+action+'-environment="db-2"]').disabled,true);
  await click('[data-env-expand="db-2"]');
  assert.equal(find('#extra-db-2').hidden,false);
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('构建历史删除及清理目录保持独立确认与原始 deleteWorkspace 参数',async()=>{
 const app=await scene('container/build');
 try{
  const {click,repaint}=app;await click('[data-build-tab=history]');
  await click('[data-delete-build-task]');assert.equal(count(app,'/api/build-tasks/'+buildId,'DELETE').length,0);await click('[data-studio-cancel]');
  await click('[data-clean-build-task]');await click('[data-studio-confirm]');await repaint();
  const writes=count(app,'/api/build-tasks/'+buildId,'DELETE');assert.equal(writes.length,1);assert.equal(writes[0].search,'?deleteWorkspace=true');
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('虚机环境独立路由、按类型批测和自定义 SSH 账号',async()=>{
 const app=await scene('home/tools');
 try{
  const {find,d,click,w}=app;
  assert.equal(d.querySelector('[data-workspace-card=environments]'),null);
  assert.equal(d.querySelectorAll('header .global-model-trigger').length,1);
  await click('header [data-portal-page=settings]');
  assert.equal(find('.cc-tabs [aria-current]').textContent,'通用配置');
  await click('.cc-tabs [data-portal-page=models]');
  assert.equal(w.location.hash,'#/home/models');
  assert.equal(d.querySelectorAll('[data-global-models]').length,2);
  await click('.cc-tabs [data-portal-space=environments]');
  assert.equal(find('.cc-tabs [aria-current]').textContent,'环境配置');
  await click('[data-resource-type=vm]');
  assert.equal(w.location.hash,'#/environments/vm');
  assert.equal(find('.env-quick [data-delete-environment="db-3"]').closest('[hidden]'),null);
  assert.match(find('.el-path').textContent,/ossuser/);
  assert.equal(d.querySelectorAll('.el-entry a').length,2);
  assert.doesNotMatch(find('.environment-table').textContent,/验证集群|验证构建机/);
  await click('[data-test-all]');
  assert.deepEqual(count(app,'/api/environments/3/connection-test','POST')[0].body,{user:'VM'});
  assert.match(find('.el-path').textContent,/ARM/);
  assert.equal(count(app,'/api/environments/2/connection-test','POST').length,0);
  await click('[data-edit-environment="db-3"]');
  assert.equal(find('[name=sshUser]').value,'ossuser');
  assert.equal(find('[name=password]').type,'password');
  assert.equal(d.querySelector('[name=rootPassword]'),null);
  await click('.drawer-header [data-close-drawer]');
  await click('[data-resource-type=build]');
  assert.equal(w.location.hash,'#/environments/build');
  assert.equal(find('.env-quick [data-delete-environment="db-1"]').closest('[hidden]'),null);
  assert.equal(d.querySelector('.el-entry'),null);
  assert.match(find('.el-path').textContent,/\/srv\/build.*huawei/);
  await click('[data-new-environment]');
  assert.equal(d.querySelector('[name=businessPlaneUrl],[name=managementPlaneUrl]'),null);
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('编辑虚机不回显密码，留空保留各自密码，SSH 预览只提交 SSH 连接信息',async()=>{
 const app=await scene('environments/vm');
 try{
  const {find,click}=app;
  await click('[data-edit-environment="db-3"]');
  assert.match(find('#environment-form').textContent,/前台连接.*每小时/);
  for(const name of ['password','businessPlanePassword','managementPlanePassword']){
   const field=find('[name='+name+']');
   assert.equal(field.type,'password');
   assert.equal(field.value,'');
   assert.match(field.placeholder,/留空表示不修改/);
  }
  assert.equal(find('[name=businessPlaneUrl]').value,planes.businessPlaneUrl);
  assert.equal(find('[name=managementPlaneUser]').value,planes.managementPlaneUser);
  await click('[data-drawer-test]');
  assert.deepEqual(count(app,'/api/connection-tests/preview','POST')[0].body,{user:'VM',sshUser:'ossuser',host:'192.0.2.3',sshPort:22,password:'vm-secret'});
  await click('[data-save-environment]');
  const {body}=count(app,'/api/environments/3','PUT')[0];
  assert.equal(body.password,'vm-secret');
  assert.equal(body.rootPassword,null);
  assert.equal(body.architecture,'AARCH64');
  for(const [name,value] of Object.entries(planes))assert.equal(body[name],value);
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('虚机更换前台来源或账号必须重新输入密码，同源路径调整可留空',async()=>{
 const app=await scene('environments/vm');
 try{
  const {find,input,click}=app;
  await click('[data-edit-environment="db-3"]');
  await input('[name=businessPlaneUrl]',planes.businessPlaneUrl+':8443');
  await click('[data-save-environment]');
  assert.equal(count(app,'/api/environments/3','PUT').length,0);
  assert.match(find('[name=businessPlanePassword]').validationMessage,/重新输入/);
  await input('[name=businessPlaneUrl]',planes.businessPlaneUrl+'/login');
  await input('[name=managementPlaneUser]','new-user');
  await click('[data-save-environment]');
  assert.equal(count(app,'/api/environments/3','PUT').length,0);
  assert.match(find('[name=managementPlanePassword]').validationMessage,/重新输入/);
  await input('[name=managementPlanePassword]','new-password');
  await click('[data-save-environment]');
  const {body}=count(app,'/api/environments/3','PUT')[0];
  assert.equal(body.businessPlanePassword,planes.businessPlanePassword);
  assert.equal(body.managementPlanePassword,'new-password');
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('问题单链接只打开一次新增抽屉，可切换到虚机并在校验后单独配置管理面',async()=>{
 const app=await scene('environments/container',{search:'?from=issues&addEnvironment=1'});
 try{
  const {find,input,click,d,w}=app;
  assert.equal(w.location.search,'?from=issues');
  assert.equal(w.location.hash,'#/environments/container');
  assert.equal(find('#environment-type-selector').value,'container');
  await input('#environment-type-selector','vm','change');
  for(const [name,value] of Object.entries({name:'测试虚机',ip:'192.0.2.4',sshUser:'tester',workdir:'/srv/test',password:'test-ssh',businessPlaneUrl:planes.businessPlaneUrl})){
   await input('[name='+name+']',value);
  }
  await click('[data-save-environment]');
  assert.equal(count(app,'/api/environments','POST').length,0);
  assert.match(find('[name=businessPlaneUser]').validationMessage,/业务面/);
  await input('[name=businessPlaneUrl]','');
  await input('[name=managementPlaneUrl]',planes.managementPlaneUrl);
  await input('[name=managementPlaneUser]',planes.managementPlaneUser);
  await click('[data-save-environment]');
  assert.equal(count(app,'/api/environments','POST').length,0);
  assert.match(find('[name=managementPlanePassword]').validationMessage,/管理面/);
  await input('[name=managementPlanePassword]','new-password');
  await click('[data-save-environment]');
  const writes=count(app,'/api/environments','POST');
  assert.equal(writes.length,1);
  assert.equal(writes[0].body.type,'VM');
  assert.equal(writes[0].body.managementPlanePassword,'new-password');
  assert.equal(writes[0].body.businessPlanePassword,'');
  assert.equal(w.location.hash,'#/environments/vm');
  assert.equal(d.querySelector('#environment-form'),null);
  assert.deepEqual(app.errors,[]);
 }finally{app.close()}
});

test('虚机和容器编辑可整组移除前台配置，不复用已清除的密码',async()=>{
 for(const [type,id] of [['vm',3],['container',2]]){
  const app=await scene('environments/'+type);
  try{
   const {click,input}=app;
   await click('[data-edit-environment="db-'+id+'"]');
   await input('[name=businessPlaneUrl]','');
   await input('[name=businessPlaneUser]','');
   await input('[name=businessPlanePassword]','');
   await input('[name=managementPlanePassword]','changed');
   await click('[data-save-environment]');
   const {body}=count(app,'/api/environments/'+id,'PUT')[0];
   assert.deepEqual([body.businessPlaneUrl,body.businessPlaneUser,body.businessPlanePassword],['','','']);
   assert.equal(body.managementPlanePassword,'changed');
   assert.deepEqual(app.errors,[]);
  }finally{app.close()}
 }
});
