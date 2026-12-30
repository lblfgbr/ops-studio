import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick,setTimeout as pause} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
import {createAnalysis} from '../src/issue-analysis.js';

const api='/api/issues/analysis';
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const logId='3b81fe08-a70a-4402-9462-3151713d9049';
function setup(t,route='analysis'){
 const dom=new JSDOM('<main></main>',{url:'http://localhost/issues.html#/runs/'+route});
 const w=dom.window,d=w.document,$=selector=>d.querySelector(selector),root=$('main');
 t.after(()=>w.close());
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const cards=[{name:'故障助手',repos:['AssistantService','AssistantWeb']}];
 const rows=[{id:'DTS12345',title:'网元查询 <img src=x>',module:{name:'故障助手'}},
  {id:'DTS12346',title:'待复核',module:{name:'无法确定'}}];
 const context=()=>({rows,cards,moduleRepos:()=>cards[0].repos.map(name=>({name})),targetFor:()=>({branch:'release/27B'})});
 const calls=[],mock={};
 const settings={options:{repository:true,knowledge:true,logs:true},bindings:[],logConfigured:true};
 async function request(path,method='GET',body){
  calls.push({path,method,body:structuredClone(body)});
  if(path===api){
   if(method==='PUT')settings.options=body;
   return structuredClone(settings);
  }
  if(path===api+'/bindings'){settings.bindings=[body];return structuredClone(settings);}
  if(path==='/api/knowledge')return {
   folders:[{id:'parent',name:'产品'},{id:'child',name:'诊断',parentId:'parent'}],
   documents:[{id:'guide',name:'手册.md',folderId:'child',status:'ready'},{id:'old',name:'旧文档.md',status:'disabled'}]
  };
  if(path==='/api/knowledge/documents/guide')return {status:'ready',sections:[{text:'<img src=x> 分析指引'}]};
  if(path===api+'/preview'){
   const available=mock.available??body.repositories.map(repo=>repo==='AssistantService'?'网元查询':'报告导出');
   if(mock.preview)await mock.preview;
   return {moduleName:'故障助手',version:'27B',available,services:body.materials?.services??available.slice(0,1),
    environmentLink:mock.environmentLink,backgroundOsmu:mock.backgroundOsmu,...(mock.osmuServices?{osmuServices:mock.osmuServices}:{}),
    repositoryEnabled:true,repositories:[],previous:mock.previous,knowledge:[],knowledgeStatus:'没有匹配的补充资料',canFetch:mock.canFetch??true,canCollect:mock.canCollect,canUpload:mock.canUpload,logStatus:'未获取'};
  }
  if(path===api+'/logs'){
   if(mock.pending)await mock.pending;
   return {logId,log:{...body.selection,summary:'超时 2 次 <img src=x>'}};
  }
  if(mock.job)return mock.job(path,body);
  throw Error('意外请求 '+path);
 }
 const analysis=createAnalysis({root,context,esc,request});
 root.innerHTML=analysis.page()+'<dialog id="ixdialog"></dialog>';
 const click=async action=>{$('[data-ia="'+action+'"]').click();await tick();};
 const change=async(selector,value,event='change')=>{
  const el=$(selector);el.value=value;el.dispatchEvent(new w.Event(event,{bubbles:true}));await tick();
 };
 return {analysis,root,rows,calls,click,change,$,mock};
}

test('分析能力设置独立保存，补充资料按模块与服务关联多个仓库，只能选用就绪文档',async t=>{
 const {analysis,$,click,calls}=setup(t);
 assert.equal(analysis.active(),true);
 await analysis.show();
 assert.match($('[data-provider=logs]').closest('.ia-cap').textContent,/递归解压所选产品各服务的日志包.*所选 Skill.*读取日志原文.*本地上传仅使用统计摘要/);
 assert.equal($('[data-ia=save]').disabled,true);
 $('[data-provider=repository]').click();await click('save');
 assert.deepEqual(calls.at(-1),{path:api,method:'PUT',body:{repository:false,knowledge:true,logs:true}});
 assert.equal($('[data-ia=save]').disabled,true);
 await click('sources');
 assert.ok($('#ixdialog').open);assert.match($('.ia-repo').textContent,/已停用/);
 assert.equal($('[data-doc][value=old]'),null);
 assert.match($('.ia-items').textContent,/产品 \/ 诊断/);
 await click('read');assert.match($('.ia-items').textContent,/<img src=x> 分析指引/);assert.equal($('img'),null);
 $('[data-folder][value=child]').click();await click('add');await click('bind');
 assert.ok($('#ixdialog').open);
 assert.equal(calls.some(c=>c.path===api+'/bindings'),false);
 $('[data-name]').value=' 网元查询 ';
 $('[data-repo][value=AssistantService]').click();$('[data-repo][value=AssistantWeb]').click();
 $('.ia-scope:last-child [data-doc]').click();await click('bind');
 assert.equal($('#ixdialog').open,false);
 assert.deepEqual(calls.at(-1),{path:api+'/bindings',method:'PUT',body:{moduleName:'故障助手',scopes:[
  {service:'',repositories:[],folders:['child'],documents:[]},
  {service:'网元查询',repositories:['AssistantService','AssistantWeb'],folders:[],documents:['guide']}
 ]}});
 await click('sources');assert.equal($('[data-name]').value,'网元查询');
 assert.ok($('.ia-scope:last-child [data-doc]').checked);
});

test('资料预览在手动获取后才展示日志，切换单仓或服务会清空旧摘要，不重新拉取日志',async t=>{
 const {analysis,$,root,calls,click,change}=setup(t,'preview');
 await analysis.show();await tick();
 assert.equal($('img'),null);
 assert.deepEqual(calls,[{path:api+'/preview',method:'POST',body:{id:'DTS12345',branch:'release/27B',repositories:['AssistantService','AssistantWeb']}}]);
 await change('[data-env]','测试环境');await change('[data-window]','15');
 assert.equal(calls.length,1);
 await click('fetch');
 assert.deepEqual(calls.at(-1).body.selection,{service:'网元查询',environment:'测试环境',minutes:15});
 assert.match($('[data-summary]').textContent,/超时 2 次 <img src=x>/);assert.equal($('img'),null);
 assert.equal(analysis.choice(root).logId,logId);
 await change('[data-scope]','AssistantWeb');
 assert.deepEqual(calls.at(-1).body,{id:'DTS12345',branch:'release/27B',repositories:['AssistantWeb']});
 assert.equal($('[data-summary]').textContent,'');
 assert.equal($('[data-service]').value,'报告导出');assert.equal($('[data-service][value=网元查询]'),null);
 await click('fetch');assert.equal(calls.at(-1).body.selection.service,'报告导出');
 $('[data-service]').click();await tick();
 assert.deepEqual(calls.at(-1).body.materials,{services:[]});
 assert.equal($('[data-ia=fetch]'),null);
 assert.equal($('[data-summary]').textContent,'');
 assert.equal(calls.filter(c=>c.path===api+'/logs').length,2);
 const before=calls.length;
 await change('#ia-ticket','DTS12346');
 assert.equal(calls.length,before);assert.match($('[data-material]').textContent,/待复核/);
});

test('切换到模块待复核的单据，不再检索且忽略之前单据返回的预览',async t=>{
 const {analysis,$,calls,mock,change}=setup(t,'preview');
 let release;
 mock.preview=new Promise(resolve=>{release=resolve;});
 await analysis.show();
 await change('#ia-ticket','DTS12346');
 release();await tick();
 assert.equal(calls.length,1);
 assert.equal(calls[0].body.id,'DTS12345');
 assert.match($('[data-material]').textContent,/待复核/);
 assert.equal($('[data-scope],[data-service],[data-ia=fetch]'),null);
});

test('创建任务时只传服务选择和摘要凭据，修改分支和单仓选择后忽略前一次的日志响应',async t=>{
 const {analysis,root,rows,$,calls,click,change,mock}=setup(t);
 root.innerHTML='<form id="fixForm"><section class="fxitem" data-id="DTS12345"><input name="branch" value="master"><div data-material></div></section></form>';
 const section=$('.fxitem');
 await analysis.prepare($('#fixForm'),rows);
 assert.equal($('[data-scope]'),null);
 await click('fetch');
 assert.deepEqual(analysis.choice(section),{services:['网元查询'],logId});
 await change('[data-window]','15');
 assert.deepEqual(analysis.choice(section),{services:['网元查询']});
 let release;
 mock.pending=new Promise(resolve=>{release=resolve;});
 await click('fetch');assert.equal($('[data-ia=fetch]').disabled,true);
 section.insertAdjacentHTML('afterbegin','<input name="repo" value="AssistantWeb">');
 analysis.refresh(section);
 await change('[name=branch]',' release/27B ','input');
 release();await pause(350);
 assert.deepEqual(calls.at(-1),{path:api+'/preview',method:'POST',body:{id:'DTS12345',branch:'release/27B',repositories:['AssistantWeb']}});
 assert.equal(analysis.choice(section)?.logId,undefined);
 assert.equal($('[data-summary]').textContent,'');
 assert.equal($('[data-service]').value,'报告导出');
 assert.equal(calls.filter(c=>c.path===api+'/logs').length,2);
});

test('预览中历史失败与待检出仓库的提示各展示一次，保留历史资料说明',async t=>{
 const {analysis,$,mock}=setup(t,'preview');
 mock.previous=[{repository:'AssistantService',revision:'a'.repeat(40),status:'unavailable',summary:'仓内知识读取失败，继续依据代码分析',refs:[]}];
 await analysis.show();await tick();
 const text=$('[data-material]').textContent;
 assert.equal(text.match(/仓内知识读取失败/g)?.length,1);
 assert.equal(text.match(/待校验分支后读取 AGENTS\.md/g)?.length,1);
 assert.match(text,/上次分析 · 仓内知识读取失败/);
 assert.match(text,/仅供参考。新任务会重新校验分支并读取资料/);
});

test('分析快照无引用时只显示一次仓库摘要，有引用的仓库仍可展开查看',t=>{
 const {analysis,$,root}=setup(t);
 const repositories=[
  {repository:'AssistantService',revision:'a'.repeat(40),status:'unavailable',summary:'仓内知识读取失败，继续依据代码分析',refs:[]},
  {repository:'AssistantWeb',revision:'b'.repeat(40),status:'ok',summary:'已读 AGENTS.md，引用 1 条',refs:[{location:'docs/a.md#L3',excerpt:'查询说明'}]}
 ];
 root.innerHTML=analysis.snapshot({moduleName:'故障助手',repositoryEnabled:true,repositories,knowledge:[]},'master');
 assert.equal(root.textContent.match(/仓内知识读取失败/g)?.length,1);
 assert.match(root.textContent,/AssistantService.*aaaaaaaaa/s);
 assert.equal(root.querySelectorAll('.ia-snapshot details').length,1);
 const refs=$('.ia-snapshot details');
 assert.match(refs.querySelector('summary').textContent,/AssistantWeb/);
 refs.querySelector('summary').click();
 assert.ok(refs.open);
 assert.match(refs.textContent,/docs\/a\.md#L3.*查询说明/s);
});

test('分析快照只读展示仓库版本、文档片段和日志，所有外部内容以纯文本呈现',t=>{
 const {analysis,$,root,calls}=setup(t);
 const unsafe='"><img src=x onerror="alert(1)">';
 const data={moduleName:unsafe,version:'27B',services:[unsafe],repositoryEnabled:true,canFetch:true,
  repositories:[{repository:'AssistantWeb',revision:'deadbeef1'+unsafe,summary:unsafe,refs:[{location:'AGENTS.md → docs/a.md',excerpt:unsafe}]}],
  knowledge:[{name:unsafe,location:'第三节',service:unsafe,excerpt:unsafe}],knowledgeStatus:unsafe,logStatus:unsafe,
  log:{service:unsafe,environment:'测试环境',minutes:5,summary:unsafe}};
 root.innerHTML=analysis.snapshot(data,unsafe);
 assert.match(root.textContent,/AssistantWeb.*deadbeef1.*AGENTS.md → docs\/a.md.*第三节.*测试环境/s);
 assert.ok(root.textContent.includes(unsafe));
 assert.equal($('img,[onerror],button,select,input'),null);
 assert.equal(analysis.snapshot(null,'master'),'');
 assert.equal(calls.length,0);
});

const collect=api+'/osmu';
const serviceNames=['网元查询','报告导出'];
const linked=id=>({state:'matched',type:'CONTAINER',id,name:id===1?'容器一':'容器二',match:'名称'});
async function osmuCase(t,{occurrence='2026-12-15 00:15:45',detail='',gateway=true,link=linked(1),osmuServices,available}={}){
 const ctx=setup(t),{mock,root,$,rows,calls,analysis}=ctx;
 Object.assign(rows[0],{occurredAt:occurrence,detail,environmentLink:linked(1)});
 mock.environmentLink=link;
 mock.canCollect=true;mock.canFetch=gateway;
 if(osmuServices)Object.assign(mock,{canUpload:true,osmuServices,available});
 const polls=[],jobs=new Map();
 root.ownerDocument.defaultView.setTimeout=fn=>polls.push(fn);
 const open=async(branch='master')=>{
  root.innerHTML='<dialog open id="ixdialog"><form id="fixForm"><section class="fxitem" data-id="DTS12345"><input name="branch"><div data-material></div></section></form></dialog>';
  $('[name=branch]').value=branch;
  await analysis.prepare($('#fixForm'),rows);
 };
 const requested=path=>calls.filter(c=>c.path===path);
 // The old server needs collection to finish before the plan can be submitted.
 const start=async()=>{
  assert.equal($('[data-osmu-collect]'),null);
  mock.plan=analysis.collectForPlan($('#fixForm'));
  await tick();
 };
 const poll=async()=>{assert.ok(polls.length);polls.shift()();await tick();};
 const pollAll=async()=>{
  assert.ok(polls.length);
  for(const next of polls.splice(0))next();
  await tick();
 };
 const choice=()=>analysis.choice($('.fxitem'));
 mock.environments=[{id:1,name:'容器一',url:'https://example.invalid'},{id:2,name:'容器二'}];
 mock.job=async(path,body)=>{
  if(path==='/api/osmu/environments')return {items:mock.environments};
  if(path===collect){
   const id=body.id===rows[0].id?logId:crypto.randomUUID();
   const task=mock.task={...body.selection,id,environment:mock.environments.find(e=>e.id===body.selection.environmentId).name,status:'queued',
    items:(body.repositoryScope?mock.osmuServices:body.materials.services).map(service=>({service,state:'queued',message:'等待采集'}))};
   jobs.set(id,task);
   await mock.start;
   return {job:structuredClone(task)};
  }
  if(path.startsWith('/api/osmu/jobs/')){
   if(mock.pollError)throw Error('读取进度失败');
   return structuredClone(jobs.get(path.split('/').at(-1)));
  }
  if(path===collect+'/summary'){
   await mock.summary;
   if(mock.summaryError)throw Error('摘要已失效');
   const {id,environment,start,end}=jobs.get(body.jobId);
   return {logId:id,log:{source:'osmu',service:'网元查询',environment,start,end,summary:'脱敏摘要 '+body.id+' <img src=x>'}};
  }
  throw Error('意外请求 '+path);
 };
 const finish=async(states=['downloaded','skipped'],status='finished')=>{
  mock.task.status=status;
  mock.task.items.forEach((item,i)=>Object.assign(item,{state:states[i],message:'消息 <img src=x>',summary:states[i]==='downloaded'?'统计摘要':undefined}));
  await poll();
 };
 await open();
 return {...ctx,open,start,poll,pollAll,finish,choice,requested,jobs};
}

test('OSMU 按最新预览的容器 ID 预选，允许手选，重新预览后清除已失效的选择',async t=>{
 const {mock,$,change,start,requested,open,finish,choice}=await osmuCase(t,{link:linked(2)});
 const env=()=>$('[data-evidence=osmuEnv]');
 assert.equal(env().value,'2');
 assert.match($('.ia-osmu').textContent,/关联环境 · 容器二/);
 await start();assert.equal(requested(collect)[0].body.selection.environmentId,2);
 await finish();assert.equal(choice().logId,logId);
 await change('[data-evidence=osmuEnv]','1');
 assert.equal(choice().logId,undefined);assert.equal($('[data-summary]').textContent,'');
 $('[data-service][value=报告导出]').click();await tick();
 assert.equal(env().value,'1');
 mock.environmentLink={state:'ambiguous'};
 $('[data-service][value=报告导出]').click();await tick();
 assert.equal(env().value,'');assert.match($('[data-collect-note]').textContent,/未选择容器环境.*跳过日志/);
 mock.environments[1].name='容器二 <img src=x>';
 mock.environmentLink=linked(2);
 await open();assert.equal(env().value,'2');
 assert.match($('.ia-osmu').textContent,/关联环境 · 容器二 <img src=x>/);assert.equal($('img'),null);
 mock.environments.pop();
 $('[data-service][value=报告导出]').click();await tick();
 assert.equal(env().value,'');assert.match($('[data-collect-note]').textContent,/未选择容器环境.*跳过日志/);
});

test('OSMU 未匹配、待核实、非容器或关联容器不可用时不默认选首项，手选后才能发起采集',async t=>{
 const {mock,$,rows,change,start,requested,open}=await osmuCase(t);
 for(const link of [{state:'missing'},{state:'ambiguous'},{state:'unknown'},undefined,
  {...linked(1),type:'VM'},{...linked(1),type:'BUILD'},linked(99)]){
  mock.environmentLink=link;
  if(!link)delete rows[0].environmentLink;
  await open();
  const env=$('[data-evidence=osmuEnv]');
  assert.equal(env.value,'');assert.equal(env.selectedOptions[0].textContent,'请选择环境');
  assert.match($('.ia-osmu').textContent,/请选择本次采集使用的容器环境/);
  assert.match($('[data-collect-note]').textContent,/未选择容器环境/);await start();
  assert.equal(requested(collect).length,0);
 }
 await change('[data-evidence=osmuEnv]','2');await start();
 assert.equal(requested(collect)[0].body.selection.environmentId,2);
});

test('关联环境改变后重新打开抽屉，不恢复旧采集缓存，不接收迟到的旧摘要',async t=>{
 const {mock,$,start,finish,open,requested,choice}=await osmuCase(t);
 const wait=Promise.withResolvers();mock.summary=wait.promise;
 await start();await finish();assert.ok($('[data-log-pending]'));
 mock.environmentLink=linked(2);
 await open();wait.resolve();await tick();
 assert.equal($('[data-evidence=osmuEnv]').value,'2');
 assert.equal($('[data-log-pending]'),null);assert.equal($('[data-osmu-collect]'),null);
 assert.deepEqual(choice(),{services:serviceNames});assert.equal($('[data-summary]').textContent,'');
 assert.equal(requested(collect).length,1);
 assert.equal(requested(collect+'/summary').length,1);
});

test('旧版生成方案才采集默认全选的服务，成功时只提交服务选择和摘要凭据',async t=>{
 const {analysis,$,calls,requested,choice,start,finish,mock,poll,click,change}=await osmuCase(t);
 const target={id:'DTS12345',branch:'master',repositories:['AssistantService','AssistantWeb'],materials:{services:serviceNames}};
 assert.deepEqual(requested(api+'/preview').at(-1).body,target);
 assert.equal(requested(collect).length,0);assert.equal($('[data-gateway]').hidden,true);
 assert.match($('.ia-osmu').textContent,/已获客户书面授权.*自动确认授权并下载日志包.*AI 只接收统计摘要/);
 assert.doesNotMatch($('.ia-osmu').textContent,/手动确认|OSMU 窗口|递归解压|读取日志原文/);
 assert.equal($('[data-evidence=osmuTime]').value,'自定义');
 assert.equal($('[data-evidence=osmuFrom]').value,'2026-12-14 23:15:45');
 assert.equal($('[data-evidence=osmuTo]').value,'2026-12-15 01:15:45');
 await start();
 assert.deepEqual(requested(collect),[{path:collect,method:'POST',body:{...target,autoCollect:true,selection:{environmentId:1,start:'2026-12-14 23:15:45',end:'2026-12-15 01:15:45'}}}]);
 assert.ok($('[data-log-pending]'));assert.equal($('.ia-osmu').getAttribute('aria-busy'),'true');
 mock.task.status='running';
 Object.assign(mock.task.items[0],{state:'running',message:'正在自动确认下载授权。'});await poll();
 assert.match($('[data-state=running]').textContent,/采集中.*正在自动确认下载授权/);
 assert.equal($('[data-state=authorization]'),null);
 assert.equal($('.ia-osmu').dataset.osmuState,'running');
 assert.equal(requested(collect+'/summary').length,0);
 await finish();
 assert.equal($('[data-log-pending]'),null);
 assert.equal(requested('/api/osmu/jobs/'+logId).length,2);
 assert.deepEqual(requested(collect+'/summary'),[{path:collect+'/summary',method:'POST',body:{...target,jobId:logId}}]);
 assert.deepEqual(choice(),{services:serviceNames,logId});
 assert.match($('[data-state=skipped]').textContent,/已跳过/);
 assert.match($('[data-summary]').textContent,/OSMU.*23:15:45.*01:15:45.*脱敏摘要/s);assert.equal($('img'),null);
 const log={source:'osmu',service:'网元查询',environment:'容器一',start:mock.task.start,end:mock.task.end,summary:'统计摘要'};
 const snapshot=analysis.snapshot({repositories:[],knowledge:[],log},'master');
 assert.match(snapshot,/OSMU.*23:15:45.*01:15:45/);assert.doesNotMatch(snapshot,/故障前后|undefined 分钟/);
 await change('[data-evidence=osmuEnv]','2');assert.deepEqual(choice(),{services:serviceNames});
 await change('[data-evidence=logSource]','gateway');assert.equal($('[data-gateway]').hidden,false);
 await click('fetch');assert.equal(calls.at(-1).path,api+'/logs');assert.equal(choice().logId,logId);
 await change('[data-evidence=logSource]','osmu');assert.equal(choice().logId,undefined);
 assert.equal(requested(collect).length,1);
});

test('没有明确时间时只允许手选，切换预设和服务保留编辑的秒级时间，未选服务时不可采集',async t=>{
 const {root,$,requested,change,choice,start,finish}=await osmuCase(t,{occurrence:'',gateway:false});
 assert.equal($('[data-evidence=logSource]'),null);assert.equal($('[data-gateway]'),null);
 assert.equal($('[data-evidence=osmuFrom]').value,'');assert.match($('[data-collect-note]').textContent,/未设置完整采集时段/);
 await change('[data-evidence=osmuFrom]','2026-12-15T15:05:03','input');
 await change('[data-evidence=osmuTo]','2026-12-15T15:04:06','input');
 assert.match($('[data-collect-note]').textContent,/跳过日志/);assert.match($('.rw-length[role=alert]').textContent,/晚于/);
 await change('[data-evidence=osmuTo]','2026-12-15T15:30:16','input');
 await change('[data-evidence=osmuTime]','最近 30 分钟');assert.ok($('[data-custom]').hidden);
 await change('[data-evidence=osmuTime]','自定义');
 $('[data-service][value=报告导出]').click();await tick();
 assert.equal($('[data-evidence=osmuTo]').value,'2026-12-15 15:30:16');
 assert.equal(requested(collect).length,0);
 await start();assert.deepEqual(requested(collect)[0].body.materials,{services:['网元查询']});
 assert.equal(requested(collect)[0].body.selection.end,'2026-12-15 15:30:16');
 await finish(['downloaded']);assert.equal(choice().logId,logId);
 await change('[data-evidence=osmuFrom]','2026-12-15T15:02:01','input');assert.equal(choice().logId,undefined);
 $('[data-service][value=网元查询]').click();await tick();
 assert.equal(root.querySelectorAll('[data-service]:checked').length,0);
 assert.match($('[data-collect-note]').textContent,/未选择服务/);assert.deepEqual(choice(),{services:[]});
});

test('多个候选等待选择，明示时段直接使用，最近时段保持北京时间',async t=>{
 const {$,change,start,requested,finish,choice}=await osmuCase(t,{detail:'日志时间段 2026-12-15 14:20 至 14:50'});
 const candidate=$('[data-evidence=osmuCandidate]');
 assert.equal(candidate.options.length,3);assert.equal(candidate.value,'');assert.match($('[data-collect-note]').textContent,/未设置完整采集时段/);
 await change('[data-evidence=osmuCandidate]',candidate.options[2].value);
 assert.equal($('[data-rw-edit=osmuFrom]').value,'2026-12-15 14:20:00');
 assert.equal($('[data-rw-edit=osmuTo]').value,'2026-12-15 14:50:00');
 await change('[data-rw-edit=osmuTo]','2026-12-15 14:55:00','input');
 $('[data-rw-reset]').click();
 assert.equal($('[data-rw-edit=osmuTo]').value,'2026-12-15 14:50:00');
 await start();assert.equal(requested(collect)[0].body.selection.end,'2026-12-15 14:50:00');
 await finish(['failed','skipped']);
 assert.equal(requested(collect+'/summary').length,0);assert.equal($('[data-log-pending]'),null);
 assert.match($('[data-log-status]').textContent,/继续分析/);assert.equal(choice().logId,undefined);
 await change('[data-evidence=osmuTime]','最近 1 小时');
 const before=Date.now();await start();
 const {start:from,end:to}=requested(collect)[1].body.selection;
 const end=Date.parse(to.replace(' ','T')+'+08:00');
 assert.equal(end-Date.parse(from.replace(' ','T')+'+08:00'),3600000);
 assert.ok(end>=before-1000&&end<=Date.now());
});

test('重新打开相同范围的抽屉继续已提交的采集，期间不重复启动和生成摘要',async t=>{
 const {open,mock,start,finish,choice,requested,$,change}=await osmuCase(t);
 const wait=Promise.withResolvers();mock.start=wait.promise;
 $('[data-service][value=报告导出]').click();await tick();
 await change('[data-evidence=osmuEnv]','2');
 await start();$('#ixdialog').close();
 const preview=Promise.withResolvers();mock.preview=preview.promise;
 const reopening=open();assert.ok($('[data-log-pending]'));
 preview.resolve();await reopening;
 assert.ok($('[data-log-pending]'));assert.equal($('.ia-osmu').getAttribute('aria-busy'),'true');
 assert.equal($('[data-evidence=osmuEnv]').value,'2');assert.ok(!$('[data-service][value=报告导出]').checked);
 wait.resolve();await tick();await finish(['downloaded']);
 assert.equal(requested(collect).length,1);assert.equal(requested(collect+'/summary').length,1);
 assert.deepEqual(choice(),{services:['网元查询'],logId});
});

test('切换服务、目标分支或仓库后，迟到的 OSMU 摘要不能回填',async t=>{
 const {open,mock,start,finish,choice,requested,$,change,analysis}=await osmuCase(t);
 const wait=Promise.withResolvers();mock.summary=wait.promise;
 await start();await finish();
 assert.ok($('[data-log-pending]'));
 $('[data-service][value=网元查询]').click();await tick();
 wait.resolve();await tick();
 assert.equal($('[data-log-pending]'),null);assert.deepEqual(choice(),{services:['报告导出']});
 await start();await change('[name=branch]','release/27B','input');
 assert.equal($('[data-log-pending]'),null);assert.equal(choice()?.logId,undefined);
 await open('release/27B');assert.equal($('[data-log-pending]'),null);
 await start();$('.fxitem').insertAdjacentHTML('afterbegin','<input name="repo" value="AssistantWeb">');
 analysis.refresh($('.fxitem'));assert.equal($('[data-log-pending]'),null);assert.equal(choice()?.logId,undefined);
 assert.equal(requested(collect+'/summary').length,1);
});

test('采集异常、中断以及范围校验失败均不阻塞继续分析或自动重试',async t=>{
 const {mock,start,finish,choice,requested,$,poll,open}=await osmuCase(t);
 await start();await finish(['failed','failed'],'interrupted');
 assert.equal($('[data-log-pending]'),null);assert.match($('[data-log-status]').textContent,/中断/);
 await open();await start();mock.task.start='2026-12-01 01:00:00';await finish();
 assert.match($('.ia-osmu [role=alert]').textContent,/范围/);
 await open();await start();mock.task.id='a77a3683-35fa-4786-85cf-ea03d55b88bc';await finish();
 assert.match($('.ia-osmu [role=alert]').textContent,/范围/);
 await open();await start();mock.pollError=true;await poll();
 assert.equal($('[data-log-pending]'),null);assert.match($('.ia-osmu [role=alert]').textContent,/进度失败/);
 assert.equal(requested(collect+'/summary').length,0);
 mock.pollError=false;mock.summaryError=true;await open();await start();await finish();
 assert.equal($('[data-log-pending]'),null);assert.match($('.ia-osmu [role=alert]').textContent,/失效/);
 assert.equal(choice().logId,undefined);assert.equal(requested(collect).length,5);
 assert.equal(requested(collect+'/summary').length,1);
});

async function skipPlanCollection({analysis,$,requested}){
 const before=requested(collect).length;
 const plan=analysis.collectForPlan($('#fixForm'),()=>assert.fail('未启动采集时不应显示采集中'));
 await tick();
 assert.equal(requested(collect).length,before);
 await plan;
}

const repoServices=['assistantservice','assistantweb'];
async function customTimeCase(t,options){
 const ctx=await osmuCase(t,{osmuServices:repoServices,available:[],...options});
 ctx.mock.backgroundOsmu=true;
 await ctx.open();
 return ctx;
}

test('自定义采集时间先选故障候选，四档快捷范围从该时间重新计算，跨年保留秒且不提前采集',async t=>{
 const ctx=await customTimeCase(t,{detail:'复现时间 2027-01-01 00:08:32'});
 const {$,choice,change,calls}=ctx;
 assert.equal(choice().logSkip,'time');
 assert.equal($('[data-rw-range]'),null);
 const candidate=$('[data-evidence=osmuCandidate]');
 await change('[data-evidence=osmuCandidate]',candidate.options[2].value);
 for(const [n,start,end] of [
  [5,'2027-01-01 00:03:32','2027-01-01 00:13:32'],
  [15,'2026-12-31 23:53:32','2027-01-01 00:23:32'],
  [30,'2026-12-31 23:38:32','2027-01-01 00:38:32'],
  [60,'2026-12-31 23:08:32','2027-01-01 01:08:32']
 ]){
  $('[data-rw-range="'+n+'"]').click();
  assert.equal($('[data-rw-range][aria-pressed=true]').dataset.rwRange,String(n));
  assert.equal($('[data-rw-edit=osmuFrom]').value,start);
  assert.equal($('[data-rw-edit=osmuTo]').value,end);
  assert.deepEqual(choice().osmu.selection,{environmentId:1,start,end});
 }
 assert.match($('.rw-length').textContent,/跨天.*2 小时/);
 await skipPlanCollection(ctx);
 assert.ok(calls.every(({path})=>path===api+'/preview'||path==='/api/osmu/environments'));
});

test('无候选可粘贴整段，手输时分秒沿用日期，切换最近时段后保留，非法日期不能沿用旧值',async t=>{
 const ctx=await customTimeCase(t,{occurrence:''});
 const {$,choice,change,requested}=ctx;
 const from=$('[data-rw-edit=osmuFrom]'),to=$('[data-rw-edit=osmuTo]');
 assert.equal(from.value,'');assert.equal(to.value,'');
 const paste=new from.ownerDocument.defaultView.Event('paste',{bubbles:true,cancelable:true});
 Object.defineProperty(paste,'clipboardData',{value:{getData:()=>'2026-12-31 23:58:12.123 至 2027-01-01 00:08:12'}});
 from.dispatchEvent(paste);
 assert.equal(paste.defaultPrevented,true);
 assert.deepEqual(choice().osmu.selection,{environmentId:1,start:'2026-12-31 23:58:12',end:'2027-01-01 00:08:12'});
 assert.match($('.rw-length').textContent,/跨天.*10 分钟/);
 to.focus();
 await change('[data-rw-edit=osmuTo]','00:12:19','input');
 to.blur();
 await change('[data-evidence=osmuTime]','最近 30 分钟');
 await change('[data-evidence=osmuTime]','自定义');
 assert.equal($('[data-rw-edit=osmuTo]').value,'2027-01-01 00:12:19');
 assert.equal(choice().osmu.selection.end,'2027-01-01 00:12:19');
 await change('[data-rw-edit=osmuFrom]','2026-02-30 10:00:00','input');
 assert.deepEqual(choice(),{services:[],logSkip:'time'});
 assert.match($('[data-collect-note]').textContent,/跳过日志/);
 await skipPlanCollection(ctx);
 assert.equal(requested(collect).length,0);
});

test('从输入框转到已滚动的分钟列时不跳回原位，Esc 撤销本次选择，点击外部收起',async t=>{
 const {$,choice}=await customTimeCase(t);
 const from=$('[data-rw-edit=osmuFrom]'),win=from.ownerDocument.defaultView;
 const original=choice().osmu.selection.start;
 from.focus();from.click();
 const minute=$('[data-rw-part="1"][data-rw-value="50"]');
 const column=minute.parentElement;
 column.scrollTop=1440;
 minute.focus();
 assert.equal(column.scrollTop,1440);
 minute.click();
 assert.equal(choice().osmu.selection.start,'2026-12-14 23:50:45');
 minute.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 assert.equal(choice().osmu.selection.start,original);
 assert.equal($('.rw-panel').hidden,true);
 from.click();
 assert.equal($('.rw-panel').hidden,false);
 $('[data-collect-note]').dispatchEvent(new win.Event('pointerdown',{bubbles:true}));
 assert.equal($('.rw-panel').hidden,true);
 assert.equal(choice().osmu.selection.start,original);
});

test('日历与时分秒选择只修改当前端点，分钟微调可跨天，完成后提交最新时段',async t=>{
 const ctx=await customTimeCase(t);
 const {$,choice,requested}=ctx;
 $('[data-rw-open=osmuTo]').click();
 $('[data-rw-day="2026-12-14"]').click();
 assert.equal(choice().logSkip,'time');
 for(const [i,value] of ['23','58','09'].entries())$('[data-rw-part="'+i+'"][data-rw-value="'+value+'"]').click();
 assert.equal(choice().osmu.selection.end,'2026-12-14 23:58:09');
 $('[data-rw-step="5"]').click();
 $('[data-rw-done]').click();
 assert.equal($('[data-rw-open=osmuTo]').getAttribute('aria-expanded'),'false');
 assert.equal($('[data-rw-range][aria-pressed=true]'),null);
 await skipPlanCollection(ctx);
 assert.deepEqual(choice().osmu.selection,{environmentId:1,start:'2026-12-14 23:15:45',end:'2026-12-15 00:03:09'});
 assert.equal(requested(collect).length,0);
});

test('后台模式只提交生成时的采集配置，未选环境跳过，不在采集前选择产品',async t=>{
 const ctx=await osmuCase(t,{osmuServices:repoServices,available:[]});
 const {mock,open,choice,change,requested,$}=ctx;
 mock.backgroundOsmu=true;
 await open();
 assert.equal($('[data-osmu-collect],[data-log-product],[data-evidence=osmuProduct]'),null);
 const help=$('.ia-osmu').textContent;
 assert.doesNotMatch(help,/立即采集|重新采集|提前采集|AI 只接收统计摘要/);
 assert.match(help,/递归解压本次所选产品各服务的日志包.*所选 Skill.*只读目录.*读取日志原文/);
 assert.match(help,/任务进度.*解压和跳过的文件数.*分析结束后.*清理该临时目录/);
 assert.match($('[data-collect-note]').textContent,/点击「生成修复方案」后，后台将采集 2 个服务的日志。采集到多个产品时，请选择一个用于分析。/);
 assert.equal($('[data-collect-note] b').textContent,'2 个服务');
 await skipPlanCollection(ctx);
 const selection={environmentId:1,start:'2026-12-14 23:15:45',end:'2026-12-15 01:15:45'};
 assert.deepEqual(choice(),{services:[],osmu:{selection,autoCollect:true}});
 await change('[data-evidence=osmuEnv]','');await skipPlanCollection(ctx);
 assert.deepEqual(choice(),{services:[],logSkip:'environment'});
 await change('[data-evidence=osmuEnv]','2');await skipPlanCollection(ctx);
 assert.deepEqual(choice(),{services:[],osmu:{selection:{...selection,environmentId:2}}});
 $('[data-log-mode=upload]').click();
 assert.match($('.ia-upload').textContent,/AI 只接收统计摘要/);
 assert.deepEqual(choice(),{services:[]});
 $('[data-log-mode=osmu]').click();
 assert.deepEqual(choice(),{services:[],osmu:{selection:{...selection,environmentId:2}}});
 assert.equal(requested(collect).length,0);
 assert.equal(requested(collect+'/summary').length,0);
});

test('后台批量生成逐单保留采集环境与时段，配置阶段不创建或轮询采集任务',async t=>{
 const ctx=await osmuCase(t,{osmuServices:repoServices,available:[]});
 const {mock,rows,analysis,$,calls}=ctx;
 mock.backgroundOsmu=true;
 Object.assign(rows[1],{module:rows[0].module,occurredAt:'2026-12-15 14:05:16'});
 const form=$('#fixForm');
 form.innerHTML=rows.map(row=>'<section class="fxitem" data-id="'+row.id+'"><input name="branch" value="master"><div data-material></div></section>').join('');
 await analysis.prepare(form,rows);
 const [first,second]=form.querySelectorAll('.fxitem');
 const env=second.querySelector('[data-evidence=osmuEnv]');
 env.value='2';env.dispatchEvent(new form.ownerDocument.defaultView.Event('change',{bubbles:true}));
 await skipPlanCollection(ctx);
 assert.deepEqual(analysis.choice(first),{services:[],osmu:{autoCollect:true,
  selection:{environmentId:1,start:'2026-12-14 23:15:45',end:'2026-12-15 01:15:45'}}});
 assert.deepEqual(analysis.choice(second),{services:[],osmu:{
  selection:{environmentId:2,start:'2026-12-15 13:05:16',end:'2026-12-15 15:05:16'}}});
 assert.equal(form.querySelector('[data-osmu-collect],[data-log-pending]'),null);
 assert.ok(calls.every(({path})=>path===api+'/preview'||path==='/api/osmu/environments'));
});

test('模块仓库自动采集无需配置补充资料，开始和读取摘要均保留原仓库名及全部仓范围',async t=>{
 const {analysis,$,requested,choice,finish}=await osmuCase(t,{osmuServices:repoServices,available:[]});
 assert.equal($('[data-service]'),null);
 assert.match($('[data-log-services]').textContent,/assistantservice.*assistantweb/s);
 assert.equal($('[data-osmu-collect]'),null);
 assert.equal(requested(collect).length,0);
 const target={id:'DTS12345',branch:'master',repositories:['AssistantService','AssistantWeb'],repositoryScope:'all',materials:{services:[]}};
 const plan=analysis.collectForPlan($('#fixForm'));await tick();
 assert.deepEqual(requested(collect)[0].body,{...target,autoCollect:true,
  selection:{environmentId:1,start:'2026-12-14 23:15:45',end:'2026-12-15 01:15:45'}});
 await finish();await plan;
 assert.deepEqual(requested(collect+'/summary')[0].body,{...target,jobId:logId});
 assert.deepEqual(choice(),{services:[],logId});
});

test('补充资料按预览勾选，切换知识服务不改变仓库采集名单或重采已有摘要',async t=>{
 const ctx=await osmuCase(t,{osmuServices:repoServices}),{$,start,finish,choice,requested}=ctx;
 assert.deepEqual(choice().services,['网元查询']);
 await start();
 assert.equal(requested(collect)[0].body.repositoryScope,'all');
 assert.deepEqual(requested(collect)[0].body.materials.services,['网元查询']);
 $('[data-service][value=网元查询]').click();await tick();
 assert.ok($('[data-log-pending]'));
 assert.deepEqual(choice().services,[]);
 await finish();
 assert.deepEqual(choice(),{services:[],logId});
 $('[data-service][value=报告导出]').click();await tick();
 assert.deepEqual(requested(api+'/preview').at(-1).body.materials,{services:['报告导出']});
 assert.match($('[data-log-services]').textContent,/assistantservice.*assistantweb/s);
 await skipPlanCollection(ctx);
 assert.deepEqual(choice(),{services:['报告导出'],logId});
 assert.equal(requested(collect).length,1);
 assert.equal(requested(collect+'/summary').length,1);
});

test('单仓切换只采集预览中的关联仓库，未关联或超限时不会回退到补充资料服务',async t=>{
 const ctx=await osmuCase(t,{osmuServices:repoServices}),{analysis,$,requested,mock,finish,choice,start,open}=ctx;
 await start();await finish();
 assert.equal(choice().logId,logId);
 const section=$('.fxitem');
 section.insertAdjacentHTML('afterbegin','<input name="repo" value="AssistantWeb">');
 mock.osmuServices=['assistantweb'];analysis.refresh(section);
 const plan=analysis.collectForPlan($('#fixForm'));await tick();
 assert.equal(choice().logId,undefined);
 assert.equal(requested(collect).length,2);
 assert.match($('[data-log-services]').textContent,/assistantweb/);
 assert.doesNotMatch($('[data-log-services]').textContent,/assistantservice/);
 await finish(['downloaded']);await plan;
 for(const path of [collect,collect+'/summary']){
  const {body}=requested(path).at(-1);
  assert.equal(body.repositoryScope,'single');
  assert.deepEqual(body.repositories,['AssistantWeb']);
 }
 assert.equal(choice().logId,logId);
 for(const [names,reason] of [[[],'repositories'],[Array.from({length:81},(_,i)=>'repo'+i),'limit']]){
  mock.osmuServices=names;await open();
  assert.ok($('[data-service]:checked'));
  assert.match($('[data-collect-note]').textContent,/跳过日志/);
  await skipPlanCollection(ctx);
  assert.equal(choice().logSkip,reason);
 }
 assert.equal(requested(collect).length,2);
});

test('生成修复方案才自动采集全部服务，部分成功时等待摘要，已有或已移除的摘要不再重采',async t=>{
 const ctx=await osmuCase(t),{analysis,$,requested,mock,finish,choice,click}=ctx;
 const target={id:'DTS12345',branch:'master',repositories:['AssistantService','AssistantWeb'],materials:{services:serviceNames}};
 assert.equal(requested(collect).length,0);
 const summary=Promise.withResolvers();mock.summary=summary.promise;
 let done=false;
 const plan=analysis.collectForPlan($('#fixForm')).then(()=>{done=true;});
 await tick();
 assert.deepEqual(requested(collect),[{path:collect,method:'POST',body:{...target,autoCollect:true,
  selection:{environmentId:1,start:'2026-12-14 23:15:45',end:'2026-12-15 01:15:45'}}}]);
 assert.equal(done,false);
 await finish(['downloaded','failed']);
 assert.equal(done,false);assert.equal(choice().logId,undefined);
 assert.deepEqual(requested(collect+'/summary'),[{path:collect+'/summary',method:'POST',body:{...target,jobId:logId}}]);
 summary.resolve();await plan;
 assert.deepEqual(choice(),{services:serviceNames,logId});
 assert.equal($('[data-log-pending]'),null);
 await skipPlanCollection(ctx);
 await click('clear');
 await skipPlanCollection(ctx);
 assert.deepEqual(choice(),{services:serviceNames});
});

test('生成修复方案沿用手选容器、时间段和服务子集，不套用默认全选校验',async t=>{
 const {analysis,$,requested,change,finish,choice}=await osmuCase(t,{link:{state:'ambiguous'}});
 await change('[data-evidence=osmuEnv]','2');
 await change('[data-evidence=osmuFrom]','2026-12-15T00:01:02','input');
 await change('[data-evidence=osmuTo]','2026-12-15T00:20:03','input');
 $('[data-service][value=报告导出]').click();await tick();
 assert.equal(requested(collect).length,0);
 const plan=analysis.collectForPlan($('#fixForm'));await tick();
 assert.deepEqual(requested(collect).map(c=>c.body),[{
  id:'DTS12345',branch:'master',repositories:['AssistantService','AssistantWeb'],materials:{services:['网元查询']},
  selection:{environmentId:2,start:'2026-12-15 00:01:02',end:'2026-12-15 00:20:03'}
 }]);
 await finish(['downloaded']);await plan;
 assert.deepEqual(choice(),{services:['网元查询'],logId});
});

test('旧版重复发起生成修复方案，等待同一个采集任务和摘要',async t=>{
 const {analysis,$,requested,start,mock,finish,choice}=await osmuCase(t);
 const started=Promise.withResolvers();mock.start=started.promise;
 await start();
 let done=false;
 const plan=analysis.collectForPlan($('#fixForm')).then(()=>{done=true;});
 await tick();
 assert.equal(done,false);assert.equal(requested(collect).length,1);
 started.resolve();await tick();
 assert.equal(done,false);
 await finish();await Promise.all([mock.plan,plan]);
 assert.equal(requested(collect).length,1);
 assert.equal(requested(collect+'/summary').length,1);
 assert.equal(choice().logId,logId);
});

test('生成修复方案时缺少环境、明确时间、服务或已选择日志网关均不发起 OSMU 采集',async t=>{
 const ctx=await osmuCase(t),{$,open,mock,change,rows,requested}=ctx;
 await change('[data-evidence=logSource]','gateway');
 await skipPlanCollection(ctx);
 assert.equal(requested(api+'/logs').length,0);
 await open();
 for(const name of serviceNames){$('[data-service][value='+name+']').click();await tick();}
 assert.deepEqual(ctx.choice().services,[]);
 await skipPlanCollection(ctx);
 mock.environmentLink={state:'missing'};await open();
 await skipPlanCollection(ctx);
 mock.environmentLink=linked(1);rows[0].occurredAt='';await open();
 await skipPlanCollection(ctx);
 mock.canCollect=false;await open();
 await skipPlanCollection(ctx);
 assert.equal(requested(collect).length,0);
});

async function batchOsmu(t,count=3){
 const ctx=await osmuCase(t,{osmuServices:repoServices,available:[]});
 const {analysis,$,rows,pollAll,requested}=ctx;
 Object.assign(rows[1],{module:rows[0].module,occurredAt:rows[0].occurredAt});
 if(count===3)rows.push({...rows[0],id:'DTS12347'});
 const form=$('#fixForm');
 form.innerHTML=rows.map(row=>'<section class="fxitem" data-id="'+row.id+'"><input name="branch" value="master"><div data-material></div></section>').join('');
 await analysis.prepare(form,rows);
 assert.equal(requested(collect).length,0);
 const sections=[...form.querySelectorAll('.fxitem')];
 const posts=()=>requested(collect).map(c=>c.body.id);
 const complete=async(job,states)=>{
  job.status='finished';
  job.items.forEach((item,i)=>Object.assign(item,{state:states[i],summary:states[i]==='downloaded'?'统计摘要':undefined}));
  await pollAll();
 };
 return {...ctx,form,sections,posts,complete};
}

test('批量生成按单据顺序提交，前两单采集时第三单排队，乱序完成后逐单使用有效摘要',async t=>{
 const ctx=await batchOsmu(t),{analysis,$,rows,form,sections,jobs,requested,posts,pollAll,complete}=ctx;
 const progress=[];
 form.insertAdjacentHTML('afterend','<dialog><button data-osmu-state="running"></button></dialog>');
 assert.match($('.ia-osmu').textContent,/最多执行 2 个采集任务.*提交顺序自动排队/);
 let done=false;
 const plan=analysis.collectForPlan(form,(mode,counts)=>progress.push({mode,...counts})).then(()=>{done=true;});
 await tick();
 assert.deepEqual(posts(),rows.map(r=>r.id));
 assert.ok(requested(collect).every(c=>c.method==='POST'&&c.body.autoCollect));
 const [first,second,third]=jobs.values();
 first.status=second.status='running';
 await pollAll();
 assert.deepEqual(progress.at(-1),{mode:'osmu',running:2,queued:1});
 const panels=sections.map(section=>section.querySelector('.ia-osmu'));
 assert.ok(panels.every(panel=>panel.getAttribute('aria-busy')==='true'));
 const statuses=sections.map(section=>section.querySelector('[data-log-status]'));
 assert.match(statuses[0].textContent,/采集中/);
 assert.match(statuses[1].textContent,/采集中/);
 assert.match(statuses[2].textContent,/排队中/);
 assert.match(sections[2].querySelector('[data-collect-note]').textContent,/轮到后自动开始/);
 assert.equal(form.querySelector('[data-osmu-collect]'),null);
 assert.equal(requested(collect+'/summary').length,0);
 third.status='running';
 await complete(second,['failed','downloaded']);
 assert.match(statuses[2].textContent,/采集中/);
 assert.match(sections[1].querySelector('[data-collect-note]').textContent,/已完成采集/);
 assert.deepEqual(progress.at(-1),{mode:'osmu',running:2,queued:0});
 assert.equal(analysis.choice(sections[1]).logId,second.id);
 assert.equal(analysis.choice(sections[0]).logId,undefined);
 await complete(third,['downloaded','skipped']);
 assert.deepEqual(progress.at(-1),{mode:'osmu',running:1,queued:0});
 assert.equal(done,false);
 await complete(first,['failed','failed']);
 await plan;
 assert.deepEqual(progress.at(-1),{mode:'osmu',running:0,queued:0});
 assert.deepEqual(requested(collect+'/summary').map(c=>[c.body.id,c.body.jobId]),[
  [rows[1].id,second.id],[rows[2].id,third.id]
 ]);
 assert.deepEqual(sections.map(section=>analysis.choice(section)),[
  {services:[],osmuJobId:first.id},{services:[],logId:second.id},{services:[],logId:third.id}
 ]);
 assert.equal(sections[0].querySelector('[data-summary]').textContent,'');
 for(const i of [1,2])assert.ok(sections[i].querySelector('[data-summary]').textContent.includes(rows[i].id));
 assert.equal($('[data-log-pending]'),null);
 await skipPlanCollection(ctx);
 assert.deepEqual(posts(),rows.map(r=>r.id));
});

test('第一单提交失败时仍提交后续单据，不重发失败请求',async t=>{
 const ctx=await batchOsmu(t,2),{analysis,rows,form,sections,mock,jobs,posts,complete}=ctx;
 const job=mock.job;
 mock.job=async(path,body)=>{
  if(path===collect&&body.id===rows[0].id)throw Error('无法提交采集');
  return job(path,body);
 };
 const plan=analysis.collectForPlan(form);await tick();
 assert.deepEqual(posts(),rows.map(r=>r.id));
 assert.match(sections[0].querySelector('.ia-osmu [role=alert]').textContent,/无法提交采集/);
 const [second]=jobs.values();
 await complete(second,['downloaded','skipped']);await plan;
 assert.deepEqual(analysis.choice(sections[0]),{services:[],logSkip:'unknown'});
 assert.deepEqual(analysis.choice(sections[1]),{services:[],logId:second.id});
 await skipPlanCollection(ctx);
});

test('批量提交首单时关闭抽屉，不再提交余下单据或获取摘要',async t=>{
 const {analysis,$,rows,form,mock,requested,posts}=await batchOsmu(t);
 const accepted=Promise.withResolvers();
 mock.start=accepted.promise;
 const plan=analysis.collectForPlan(form);
 await tick();
 assert.deepEqual(posts(),[rows[0].id]);
 $('#ixdialog').close();
 accepted.resolve();
 await plan;
 assert.deepEqual(posts(),[rows[0].id]);
 assert.equal(requested(collect+'/summary').length,0);
});

test('批量生成分别使用自动采集和本地上传，先采集再上传，两单只带各自的摘要',async t=>{
 const {analysis,rows,form,sections,jobs,requested,posts,complete,mock}=await batchOsmu(t,2);
 const uploadId='0ce41af2-c829-4d7f-b6c0-4b00ab8ad51e',job=mock.job;
 mock.job=(path,body)=>path===api+'/upload'?
  {logId:uploadId,log:{source:'upload',files:1,skipped:0,summary:'ERROR 1 行'}}:job(path,body);
 const [first,second]=sections,w=form.ownerDocument.defaultView;
 second.querySelector('[data-log-mode=upload]').click();
 const files=second.querySelector('[data-log-files=files]');
 Object.defineProperty(files,'files',{value:[new w.File(['ERROR'],'test.log')]});
 files.dispatchEvent(new w.Event('change',{bubbles:true}));
 const plan=analysis.collectForPlan(form);await tick();
 assert.deepEqual(posts(),[rows[0].id]);
 const [automatic]=jobs.values();
 assert.equal(requested(api+'/upload').length,0);
 await complete(automatic,['downloaded','skipped']);
 await plan;
 assert.equal(requested(api+'/upload').length,1);
 assert.deepEqual(posts(),[rows[0].id]);
 assert.deepEqual(analysis.choice(first),{services:[],logId:automatic.id});
 assert.deepEqual(analysis.choice(second),{services:[],logId:uploadId});
});

test('旧版采集失败后再次生成修复方案不会重试，分析可不带摘要继续',async t=>{
 const ctx=await osmuCase(t);
 await ctx.start();await ctx.finish(['failed','failed']);
 await skipPlanCollection(ctx);
 assert.equal(ctx.requested(collect).length,1);
 assert.equal(ctx.requested(collect+'/summary').length,0);
 assert.deepEqual(ctx.choice(),{services:serviceNames});
});

test('生成时等待单据预览，刚改分支也按最新范围采集，关闭后不再发起',async t=>{
 const {analysis,$,open,mock,requested,finish,change}=await osmuCase(t);
 const preview=Promise.withResolvers();
 mock.preview=preview.promise;
 const opening=open();
 const closing=analysis.collectForPlan($('#fixForm'));
 $('#ixdialog').close();
 preview.resolve();
 await Promise.all([opening,closing]);
 assert.equal(requested(collect).length,0);
 await open();
 await change('[name=branch]','release/27B','input');
 const plan=analysis.collectForPlan($('#fixForm'));await tick();
 assert.deepEqual(requested(collect).map(c=>c.body.branch),['release/27B']);
 await finish();await plan;
 assert.equal(requested(collect+'/summary')[0].body.branch,'release/27B');
});

test('批量等待超过摘要有效期仅重读原任务，记录已失效时清除凭据并继续',async t=>{
 const {analysis,$,start,finish,requested,choice,mock}=await osmuCase(t);
 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 await start();await finish();
 const submit=()=>analysis.collectForPlan($('#fixForm'));
 now+=16*60_000;
 await submit();
 assert.equal(choice().logId,logId);
 now+=16*60_000;
 mock.summaryError=true;
 await submit();
 assert.deepEqual(requested(collect+'/summary').map(c=>c.body.jobId),[logId,logId,logId]);
 assert.equal(requested(collect).length,1);
 assert.deepEqual(choice(),{services:serviceNames});
 assert.equal($('[data-summary]').textContent,'');
});

test('摘要续期期间移除凭据或切换环境，迟到的续期结果不会复活旧摘要或清除新摘要',async t=>{
 const {analysis,$,start,finish,requested,choice,mock,click,change}=await osmuCase(t);
 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 await start();await finish();
 const renew=async()=>{
  now+=16*60_000;
  const waiting=Promise.withResolvers();
  mock.summary=waiting.promise;
  const plan=analysis.collectForPlan($('#fixForm'));
  await tick();
  mock.summary=undefined;
  return {waiting,plan};
 };
 const removed=await renew();
 await click('clear');
 removed.waiting.resolve();await removed.plan;
 assert.equal(choice().logId,undefined);
 assert.equal($('[data-summary]').textContent,'');
 await change('[data-evidence=osmuEnv]','2');await start();await finish();
 const replaced=await renew();
 await change('[data-evidence=osmuEnv]','1');await start();await finish();
 replaced.waiting.reject(Error('旧摘要已失效'));await replaced.plan;
 assert.equal(choice().logId,logId);
 assert.match($('[data-summary]').textContent,/脱敏摘要/);
 assert.equal($('.ia-osmu [role=alert]').textContent,'');
 assert.equal(requested(collect).length,3);
 assert.equal(requested(collect+'/summary').length,5);
});

test('生成时等待手动网关请求，选择网关不会自动调用 OSMU',async t=>{
 const {analysis,$,requested,choice,change,mock,click}=await osmuCase(t);
 const pending=Promise.withResolvers();
 mock.pending=pending.promise;
 await change('[data-evidence=logSource]','gateway');
 await click('fetch');
 let done=false;
 const plan=analysis.collectForPlan($('#fixForm')).then(()=>{done=true;});
 await tick();assert.equal(done,false);
 pending.resolve();await plan;
 assert.equal(choice().logId,logId);
 assert.equal(requested(collect).length,0);
 assert.equal(requested(api+'/logs').length,1);
});

test('旧版生成方案取得摘要后切换本地日志不串用凭据，切回后复用，显式移除不再重采',async t=>{
 const ctx=await osmuCase(t),{mock,open,start,finish,$,choice,click,requested}=ctx;
 mock.canUpload=true;await open();
 const panel=$('.ia-osmu');
 assert.equal(panel.querySelector('[data-osmu-collect]'),null);
 await start();
 assert.equal(panel.getAttribute('aria-busy'),'true');
 await finish();
 assert.equal(panel.hasAttribute('aria-busy'),false);
 assert.doesNotMatch(panel.textContent,/立即采集|重新采集/);
 $('[data-log-mode=upload]').click();
 assert.ok($('[data-summary]').hidden);
 assert.deepEqual(choice(),{services:serviceNames});
 $('[data-log-mode=osmu]').click();
 assert.equal($('[data-summary]').hidden,false);
 await skipPlanCollection(ctx);
 assert.deepEqual(choice(),{services:serviceNames,logId});
 await click('clear');
 await skipPlanCollection(ctx);
 assert.deepEqual(choice(),{services:serviceNames,logSkip:'removed'});
 assert.equal(requested(collect).length,1);
});

test('日志采集时段、服务、网络和中断分别记录，未确认的结果不伪装成功或失败',async t=>{
 const ctx=await osmuCase(t),{mock,rows,open,choice,start,finish,poll,$}=ctx;
 mock.canUpload=true;rows[0].occurredAt='';await open();
 assert.equal(choice().logSkip,'time');
 assert.match($('[data-collect-note]').textContent,/时段/);
 for(const el of serviceNames){$('[data-service][value='+el+']').click();await tick();}
 assert.equal(choice().logSkip,'services');
 rows[0].occurredAt='2026-12-15 00:15:45';await open();
 mock.pollError=true;await start();await poll();
 assert.equal(choice().logSkip,'unknown');
 mock.pollError=false;await open();await start();await finish(['failed','failed'],'interrupted');
 assert.deepEqual(choice(),{services:serviceNames,osmuJobId:logId});
 mock.canCollect=false;await open();
 assert.equal(choice().logSkip,'unavailable');
 assert.ok($('[data-log-mode=upload]'));
 assert.equal($('[data-gateway]'),null);
});

test('本地上传的已存摘要展示统计结果，不显示网关或 OSMU 专属字段',t=>{
 const {analysis,root}=setup(t);
 root.innerHTML=analysis.snapshot({repositories:[],knowledge:[],services:[],log:{
  source:'upload',files:2,skipped:1,summary:'ERROR 3 行 <img src=x>'
 }},'master');
 assert.match(root.textContent,/本地日志.*已处理 2 个文件.*跳过 1 个文件.*ERROR 3 行/);
 assert.doesNotMatch(root.textContent,/undefined|故障前后/);
 assert.equal(root.querySelector('img'),null);
});
