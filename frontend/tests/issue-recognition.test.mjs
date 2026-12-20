import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {setImmediate as tick} from 'node:timers/promises';
import {createRecognition} from '../src/issue-recognition.js';

function setup(t,config={}){
 const dom=new JSDOM('<main><nav></nav><div id="rc-tools"></div><div id="page"></div></main>');
 t.after(()=>dom.window.close());
 const w=dom.window,d=w.document;
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const $=selector=>d.querySelector(selector);
 const click=async action=>{$('[data-rec="'+action+'"]').click();await tick();};
 const rows=[
  {id:'DTS12345',title:'查询 <img src=x>',module:{name:'手动'},manual:{category:'规格单'},ai:{category:{result:{分类:'同步单'}}},version:{branch:'master',code:'27B'}},
  {id:'DTS12346',title:'告警',module:{name:'探测'},job:{stage:'queued'}},
  {id:'DTS12347',title:'历史单'}
 ];
 const docs=[{id:'first',name:'业务 <img src=x>.md'},{id:'second',name:'新卡片.txt'}];
 const cfg={enabled:true,text:true,vision:true,category:true,comments:false,mrs:true,documents:['first'],active:'27B',...config};
 const modelNames={text:'推理模型',vision:'截图模型'};
 const calls=[],saves=[];
 const mock={failure:config.failure||''};
 async function request(path,method='GET',body){
  calls.push({path,method,body});
  if(mock.failure)throw Error(mock.failure);
  if(path==='/api/knowledge/documents'){
   assert.equal(body.get('file').name,'第三份.md');
   return {id:'third',status:'ready',name:'第三份.md'};
  }
  if(path==='/api/issues/preview'){
   if(!body?.id)return {cards:[
    {name:'探测',document:'first',keywords:[{word:'OTDR',level:'P1'},{word:'Probe',level:'P0'},{word:'传输'},{word:'测量'},{word:'探测结果'}],repositories:[{name:'Probe',role:'后端'},{name:'Common',shared:true}]},
    {name:'光路',document:'second',keywords:[{word:'otdr',level:'P0'}],repositories:[]}
   ]};
   return {id:body.id,module:'探测',category:{result:{分类:'功能单',置信度:'中',分析依据:['单据描述']}},
    candidates:[{name:'探测',evidence:['OTDR <img src=x>']}],hints:[],branch:'master',reason:'唯一强匹配',repositories:[{name:'Common',shared:true}]};
  }
  if(path==='/api/issues/runs')return {runs:[{id:'DTS12345',state:'待确认'},{id:'DTS12346',state:'已暂缓',superseded:true},{id:'DTS12347',state:'已创建 MR'}]};
  if(path==='/api/issues/settings')return {modules:['探测'],terms:1,active:'28A'};
  throw Error('未知请求');
 }
 const syncLinks=()=>{$('nav').innerHTML=rec.links((_,key,title,current)=>`<button id="${key}" aria-pressed="${key===current}">${title}</button>`);};
 const rec=createRecognition({root:$('main'),context:()=>({cfg,docs,modelNames,rows,modules:1}),request,template:'模板',
  esc:v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),icon:()=>'',syncLinks,
  onSaved(next,ids){saves.push({next,ids});Object.assign(cfg,next);}
 });
 const render=()=>{$('#page').innerHTML=rec.render();$('#rc-tools').innerHTML=rec.tools();syncLinks();};
 rec.reset();if(!config.catalog)rec.select('base');
 render();
 return {rec,render,w,d,$,click,calls,saves,mock,modelNames};
}

test('首页展示全部分类与模块，通过关键词或仓库搜索后在左抽屉查看映射和规则',async t=>{
 const {d,$,click,calls,w}=setup(t,{catalog:true});await tick();
 assert.equal($('nav').textContent,'分类与模块识别选项试识别');
 assert.equal($('#rc-tools').textContent,'识别选项试识别');
 assert.equal(d.querySelectorAll('.rc-kinds .rc-entry').length,8);
 assert.equal(calls.length,1);
 assert.equal(calls[0].method,'GET');assert.equal(calls[0].body,undefined);
 assert.match($('#rc-list').textContent,/探测.*OTDR、传输、测量….*2 个仓/s);
 assert.doesNotMatch($('#rc-list').textContent,/Probe|探测结果/);
 for(const value of ['probe','Common','探测结果','后端','未找到']){
  $('#rc-find').value=value;$('#rc-find').dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(d.querySelectorAll('#rc-list .rc-entry').length,value==='未找到'?0:1);
 }
 await click('reset-find');assert.equal($('#rc-find').value,'');
 await click('module');
 assert.ok($('dialog.rc-drawer').open);
 assert.match($('dialog').textContent,/探测结果.*Probe · 后端.*Common（共享）.*业务 <img src=x>/s);
 assert.equal($('#rc-rules').hidden,true);
 await click('rules');assert.match($('#rc-rules').textContent,/与 光路 的强特征 OTDR/);
 assert.equal($('#rc-rules').hidden,false);assert.equal($('img'),null);
 await click('rules');assert.equal($('#rc-rules').hidden,true);
 assert.equal(calls.length,1);
 await click('try-ticket');
 assert.equal(calls[1].body.id,'DTS12346');assert.equal(calls[1].body.runModels,true);
 assert.equal($('#rec-ticket').value,'DTS12346');assert.ok($('.rc-summary'));
 assert.equal($('details').open,false);
});
test('分类抽屉以手动修正优先显示本地单据，可按选中单据直接试识别',async t=>{
 const {d,$,click,calls}=setup(t,{catalog:true,documents:[]});
 assert.match($('#rc-list').textContent,/暂无模块规则/);
 await click('kind');assert.match($('dialog').textContent,/暂无此类问题单/);
 await click('cancel');d.querySelector('[data-rec=kind][data-index="4"]').click();
 assert.match($('dialog').textContent,/规格单.*示例.*本地问题单 · 1.*DTS12345/s);
 assert.equal($('img'),null);assert.equal(calls.length,0);
 await click('try-ticket');
 assert.equal(calls[0].body.id,'DTS12345');
 assert.match($('.rc-summary').textContent,/探测.*功能单.*27B.*master/s);
 assert.match($('#iq-rec').textContent,/模块依据.*OTDR.*分类依据.*单据描述.*关联仓库/s);
 assert.equal($('img'),null);
});
test('目录读取失败可重试，关闭模块匹配仍可浏览，不开启模型且不改变草稿',async t=>{
 const {$,click,calls,mock}=setup(t,{catalog:true,enabled:false,failure:'编译失败 <img src=x>'});await tick();
 assert.match($('#rc-list').textContent,/编译失败/);assert.equal($('img'),null);
 assert.match($('.rc-directory').textContent,/自动识别模块已关闭/);
 mock.failure='';await click('retry');
 assert.equal(calls[1].body.settings.enabled,true);assert.ok($('[data-rec=module]'));
 assert.equal(calls[1].body.id,undefined);
 assert.equal(calls[1].body.runModels,undefined);
 assert.equal(calls[1].body.settings.active,undefined);
 await click('base');assert.equal($('[name=enabled]').checked,false);
 assert.equal($('[data-rec=save]').disabled,true);
});
test('识别选项仅保留三项，映射支持搜索与冲突，草稿随导航保留',async t=>{
 const {d,$,click,calls}=setup(t);
 assert.equal(d.querySelectorAll('.rec-setting').length,3);
 assert.equal($('[name=active]'),null);
 await click('models');
 assert.ok($('a[href="/index.html#/home/models"]'));
 assert.doesNotMatch($('#iq-rec').textContent,/全文|八类问题单/);
 assert.equal(calls.length,0);
 await click('base');await click('mapping');
 assert.match($('#rec-matches').textContent,/特征重叠/);
 $('#rec-search').value='Probe';$('#rec-search').dispatchEvent(new d.defaultView.Event('input',{bubbles:true}));
 assert.equal(d.querySelectorAll('tbody tr').length,1);
 await click('card');
 assert.match($('#iq-rec').textContent,/Common（共享）/);
 assert.match($('#iq-rec').textContent,/光路/);
 assert.equal($('img'),null);
 await click('mapping');assert.equal($('#rec-search').value,'Probe');
 await click('base');$('[name=enabled]').click();
 assert.equal($('[data-rec=mapping]'),null);
 await click('catalog');assert.match($('.rc-banner').textContent,/未保存/);
 assert.ok($('[data-rec=module]'));assert.equal(calls.length,1);
 await click('base');assert.equal($('[name=enabled]').checked,false);
 await click('undo');assert.ok($('[data-rec=mapping]'));
});

test('应用文档前真实编译，校验失败保持弹窗及草稿，上传使用 multipart',async t=>{
 const {w,d,$,click,calls,mock}=setup(t);
 await click('docs');
 assert.equal($('img'),null);
 $('[name=doc]').click();await click('compile');
 assert.match($('dialog [role=alert]').textContent,/请选择/);assert.equal(calls.length,0);
 $('[value=second]').click();mock.failure='卡片重复 <img src=x>';await click('compile');
 assert.ok($('dialog').open);assert.equal($('img'),null);
 assert.match($('dialog [role=alert]').textContent,/卡片重复/);
 mock.failure='';
 const file=new w.File(['章节'],'第三份.md');
 Object.defineProperty($('#rec-upload'),'files',{value:[file]});
 $('#rec-upload').dispatchEvent(new w.Event('change',{bubbles:true}));await tick();
 assert.equal(d.querySelectorAll('[name=doc]:checked').length,2);
 await click('compile');
 assert.equal($('dialog').open,false);
 assert.deepEqual(calls.at(-1).body.settings.documents,['second','third']);
 assert.match($('.rec-trigger').textContent,/已选 2 份/);
 await click('undo');assert.match($('.rec-trigger').textContent,/已选 1 份/);
});

test('查看模型和试识别沿用 Agent 默认名称，保留配置的模型 ID',async t=>{
 for(const [model,display] of [['Pi CLI','Agent'],['','Agent'],['vendor/Pi-v2','vendor/Pi-v2']]){
  const {rec,render,$,click,modelNames}=setup(t);
  modelNames.text=model;
  await click('models');
  assert.ok($('#iq-rec').textContent.includes(display));
  assert.doesNotMatch($('#iq-rec').textContent,/Pi CLI/);
  rec.go('test','DTS12345');render();
  assert.ok($('#iq-rec').textContent.includes('将调用 '+display+'，'));
  assert.equal(modelNames.text,model);
 }
});

test('试识别仅在明确点击执行后调用，显示草稿对照与命中依据，输入及输出按纯文本展示',async t=>{
 const {rec,render,$,click,calls}=setup(t);
 $('[name=comments]').click();
 rec.go('test','DTS12345');render();
 assert.equal(calls.length,0);
 assert.match($('#iq-rec').textContent,/将调用 推理模型/);
 await click('run');
 assert.equal(calls[0].body.id,'DTS12345');
 assert.equal(calls[0].body.runModels,true);
 assert.equal(calls[0].body.settings.comments,true);
 assert.match($('table').textContent,/按草稿试识别/);
 assert.match($('table').textContent,/规格单功能单/);
 assert.equal($('details').open,true);assert.match($('#iq-rec').textContent,/模块依据.*OTDR/s);
 assert.equal($('img'),null);
 rec.select('base');$('[name=text]').click();
 assert.equal($('[name=vision]').disabled,true);
 await click('test');await click('run');
 assert.equal(calls.at(-1).body.runModels,false);
});

test('确认保存列出受影响的问题和方案，失败不重放，独立版本不由识别草稿写回',async t=>{
 const {$,click,calls,saves,mock}=setup(t);
 $('[name=mrs]').click();await click('save');
 assert.match($('dialog').textContent,/1 单正在识别/);
 assert.match($('dialog').textContent,/待审和暂缓/);
 assert.equal(calls.some(c=>c.method==='PUT'),false);
 mock.failure='保存失败';await click('affected');
 assert.equal(calls.filter(c=>c.method==='PUT').length,1);
 assert.match($('dialog').textContent,/保存失败/);
 assert.equal(saves.length,0);
 mock.failure='';await click('affected');
 assert.deepEqual(saves[0].ids,new Set(['DTS12345','DTS12346']));
 assert.equal(saves[0].next.active,'28A');
 assert.equal(calls.at(-1).body.active,undefined);
 assert.equal(calls.at(-1).body.mrs,false);
 assert.equal($('[data-rec=save]').disabled,true);
});
