import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as tick} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
import * as agentDisplay from '../src/agent-display.js';
import * as issueViews from '../src/issue-views.js';
import {issueDiagnostics} from '../src/issue-diagnostics.js';
import {issueTarget} from '../src/issue-target.js';
import {createIssueDrawer} from '../src/issue-drawer.js';
import {createAnalysis} from '../src/issue-analysis.js';
import {createRecognition} from '../src/issue-recognition.js';
import {issueCategories} from '../../shared/issue-categories.ts';
import {version,localVersion} from '../../shared/issue-version.ts';
import {isLocalIssue} from '../src/issue-id.js';
import * as issueLocal from '../src/issue-local.js';

const source=(await readFile(new URL('../src/issues.js',import.meta.url),'utf8')).replace(/^import .*?;$/gm,'');
async function setup(t,closed=false){
 const url='http://localhost/issues.html#/list'+(closed?'?scope=closed':'');
 const dom=new JSDOM('<div id="issues-app"></div>',{url,runScripts:'outside-only'});
 t.after(()=>dom.window.close());
 const w=dom.window,d=w.document,$=selector=>d.querySelector(selector);
 w.HTMLElement.prototype.showPopover=function(){this.setAttribute('data-visible','');};
 w.HTMLElement.prototype.hidePopover=function(){this.removeAttribute('data-visible');};
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const items=['DTS12345','DTS12346'].map(id=>({id,title:'智能诊断超时',status:'开发人员实施修改',statusCode:'DTS009',developerFix:true,ignored:false,updated:'2026-12-12T12:10:22Z',
  ai:{business:{at:'2026-12-12T12:11:36Z'}},version:{code:'27B',branch:'master'},module:{name:'故障助手'},warnings:[],projects:[]}));
 if(closed)Object.assign(items[0],{status:'已关闭',statusCode:'',developerFix:false,closed:true,handled:true,experience:'待确认'});
 const runs=[{id:items[1].id,state:'分析中',seq:'new',created:'2026-12-12T12:30:30Z'},
  {id:items[0].id,state:'失败',seq:'prior',created:'2026-12-12T12:23:00Z',
   diagnostic:{at:'2026-12-12T12:23:32Z',stage:'只读分析',reason:'失败 <img src=x>'}}];
 const data={
  '/api/issues/settings':{enabled:false,active:'27B',documents:[]},
  '/api/auto-ut/dts-settings':{configured:false},'/api/auto-ut/dts-settings/refresh':{},
  '/api/knowledge':{folders:[],documents:[]},'/api/issues/runs':{runs,repositories:[]},
  '/api/issues':{items,modules:0,todos:{ids:items.filter(t=>!t.closed).map(t=>t.id)}}
 };
 const writes=[];
 w.fetch=async(path,{method})=>{
  if(method!=='GET')writes.push(path);
  return {ok:true,json:async()=>structuredClone(data[path])};
 };
 Object.assign(w,issueViews,agentDisplay,issueLocal,{isLocalIssue,localVersion,createIssueDrawer,createAnalysis,createRecognition,issueCategories,issueDiagnostics,issueTarget,version});
 w.eval(source);await tick();
 const key=(key,el=d.activeElement)=>el.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
 return {w,d,$,key,writes,trigger:$('#ixrows .iv-more'),menu:$('#ixrows .iv-menu')};
}

test('行尾菜单分组并对齐触发按钮，下方空间不足时翻转，方向键循环并跳过不可用项',async t=>{
 const {w,d,$,key,trigger,menu}=await setup(t);
 const second=$('#ixrows tr:nth-child(2) .iv-more');
 assert.equal(trigger.getAttribute('aria-controls'),menu.id);
 assert.equal(menu.getAttribute('role'),'menu');
 assert.equal(menu.querySelectorAll('[role=separator]').length,3);
 assert.deepEqual([...menu.querySelectorAll('[role=menuitem]')].map(el=>el.textContent),
  ['问题详情','解决记录','操作记录','AI 复盘','确认或补充经验','试识别','修正识别结果','重新识别','重新抓取','移至已忽略','删除本地记录']);
 assert.equal(menu.querySelector('[data-ix=ignore]').dataset.id,'DTS12345');
 trigger.getBoundingClientRect=()=>({right:w.innerWidth,top:w.innerHeight-46,bottom:w.innerHeight-16});
 Object.defineProperties(menu,{offsetHeight:{value:314},offsetWidth:{value:172}});
 trigger.click();assert.equal(trigger.getAttribute('aria-expanded'),'true');
 assert.equal(menu.style.left,w.innerWidth-181+'px');assert.equal(menu.style.top,w.innerHeight-365+'px');
 assert.equal(d.activeElement.dataset.ix,'view');
 key('ArrowUp');assert.equal(d.activeElement.dataset.ix,'remove');
 key('ArrowDown');assert.equal(d.activeElement.dataset.ix,'view');
 key('End');assert.equal(d.activeElement.dataset.ix,'remove');
 key('Home');assert.equal(d.activeElement.dataset.ix,'view');
 key('Escape');assert.equal(d.activeElement,trigger);assert.equal(trigger.getAttribute('aria-expanded'),'false');
 key('ArrowUp',second);assert.equal(d.activeElement.dataset.ix,'ignore');
 key('ArrowUp');assert.equal(d.activeElement.dataset.ix,'trial');
 key('ArrowDown');assert.equal(d.activeElement.dataset.ix,'ignore');
 key('ArrowDown');assert.equal(d.activeElement.dataset.ix,'view');
 key('Tab');assert.equal(second.getAttribute('aria-expanded'),'false');
});
test('列表和详情菜单都能按单号直达复盘或经验确认，返回仍是当前问题单',async t=>{
 const {w,d,$,trigger,menu,key,writes}=await setup(t);
 const calls=[];
 w.openRetrospective=(ticket,options)=>calls.push([ticket.id,options.lastStep,options.seq]);
 trigger.click();
 for(let i=0;i<3;i++)key('ArrowDown');
 assert.equal(d.activeElement.dataset.ix,'retrospective');
 d.activeElement.click();
 assert.equal(menu.hasAttribute('data-visible'),false);
 assert.equal($('#ixdialog[open] [data-ticket-view]').dataset.id,'DTS12345');
 assert.equal(d.activeElement,$('#ixdialog .rv-open'));
 $('#ixdialog .iv-tabs [data-ix=result]').click();
 $('#ixdialog .iv-more').click();
 $('#ixdialog .iv-menu [data-ix=finishExperience]').click();
 assert.equal($('#ixdialog [data-ticket-view]').dataset.ticketView,'result');
 assert.deepEqual(calls,[['DTS12345',false,undefined],['DTS12345',true,undefined]]);
 assert.deepEqual(writes,[]);
});
test('菜单只打开一处，外部点击、滚动、焦点离开与窗口变化均可关闭',async t=>{
 const {w,d,$,trigger,menu}=await setup(t);
 const second=$('#ixrows tr:nth-child(2) .iv-more');
 trigger.click();second.click();
 assert.equal(trigger.getAttribute('aria-expanded'),'false');
 assert.equal(second.getAttribute('aria-expanded'),'true');
 second.click();assert.equal(second.getAttribute('aria-expanded'),'false');
 let top=120;
 trigger.getBoundingClientRect=()=>({top,right:300,bottom:top+30});
 trigger.click();d.dispatchEvent(new w.Event('scroll'));
 assert.equal(menu.hasAttribute('data-visible'),true);
 top--;d.dispatchEvent(new w.Event('scroll'));
 assert.equal(menu.hasAttribute('data-visible'),false);
 for(const [target,type] of [[d.body,'pointerdown'],[d.body,'focusin'],[w,'resize']]){
  trigger.click();menu.dispatchEvent(new w.Event('scroll'));
  assert.equal(menu.hasAttribute('data-visible'),true);
  target.dispatchEvent(new w.Event(type));
  assert.equal(menu.hasAttribute('data-visible'),false);
 }
});
test('打开操作记录与详情抽屉时保持同一张单，删除操作仍需确认',async t=>{
 const {d,$,trigger,menu,writes}=await setup(t);
 trigger.click();menu.querySelector('[data-ix=log]').click();
 assert.equal(menu.hasAttribute('data-visible'),false);
 assert.ok($('#ixdialog').open);
 assert.equal($('[data-ticket-view]').dataset.id,'DTS12345');
 assert.match($('.iv-log').textContent,/只读分析.*创建解决任务 #prior.*业务模块识别完成.*抓取问题单/s);
 assert.equal(d.querySelectorAll('.iv-log time').length,4);
 assert.equal($('img'),null);
 $('#ixdialog .iv-more').click();$('#ixdialog .iv-menu [data-ix=view]').click();
 assert.equal($('[data-ticket-view]').dataset.ticketView,'view');
 $('#ixdialog .iv-more').click();$('#ixdialog .iv-menu [data-ix=remove]').click();
 assert.match($('#ixdialog').textContent,/删除本地记录.*DTS12345.*确认删除/s);
 assert.deepEqual(writes,[]);
});

test('已处理的行菜单可忽略单据，问题单行和解决记录指向同一份经验草稿，详情不提供修复操作',async t=>{
 const {$,writes,trigger,menu,key}=await setup(t,true);
 const url='/knowledge.html#experience?id=DTS12345';
 assert.equal($('#iq-links-list [aria-pressed=true]').dataset.ix,'closed');
 assert.equal($('#ixrows .iv-experience').getAttribute('href'),url);
 assert.equal($('#ixrows .iv-experience').textContent,'查看经验');
 trigger.click();
 assert.equal(menu.querySelector('[data-ix=ignore]').dataset.id,'DTS12345');
 assert.equal(menu.querySelector('[data-ix=remove]').dataset.id,'DTS12345');
 assert.equal(menu.querySelector('[data-ix=edit],[data-ix=again],[data-ix=refetch]'),null);
 key('Escape');
 $('#ixrows [data-ix=records]').click();
 assert.equal($('#ixdialog .iv-experience').getAttribute('href'),url);
 $('#ixdialog [data-ix=view]').click();
 assert.equal($('[data-ticket-view]').dataset.id,'DTS12345');
 assert.equal($('#ixdialog [data-ix=edit],#ixdialog [data-ix=target],#ixdialog [data-ix=remove]'),null);
 $('#ixdialog [data-ix=result]').click();
 assert.ok($('#ixdialog [data-ix=edit]'));
 assert.equal($('#ixdialog [data-ix=work],#ixdialog [data-ix=again],#ixdialog [data-fx=start]'),null);
 assert.deepEqual(writes,[]);
});
