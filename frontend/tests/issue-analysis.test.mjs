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
   const available=body.repositories.map(repo=>repo==='AssistantService'?'网元查询':'报告导出');
   if(mock.preview)await mock.preview;
   return {moduleName:'故障助手',version:'27B',available,services:body.materials?.services??available.slice(0,1),
    repositoryEnabled:true,repositories:[],previous:mock.previous,knowledge:[],knowledgeStatus:'没有匹配的补充资料',canFetch:true,logStatus:'未获取'};
  }
  if(path===api+'/logs'){
   if(mock.pending)await mock.pending;
   return {logId,log:{...body.selection,summary:'超时 2 次 <img src=x>'}};
  }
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
