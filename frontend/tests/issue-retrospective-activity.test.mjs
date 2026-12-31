import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {showActivity} from '../src/issue-retrospective-activity.js';

const at=Date.parse('2026-12-30T14:19:00Z');
const prepare={at,kind:'阶段',title:'准备对照资料',summary:'准备原任务资料'};
const log={at,kind:'日志',title:'检索 taskId',summary:'AI 补查 · 返回 2 条脱敏摘录',detail:'collector.log 第 7、13 行'};
const code={at,kind:'代码',title:'读取 match.ts',summary:'系统预读 · 8c52a19',detail:'src/collector/match.ts 第 16–21 行'};
function page(t,events=[],archived=false){
 const {window:w}=new JSDOM('<section><p class="rv-caption"></p><div class="rv-inputs">本次材料</div></section>');
 t.after(()=>w.close());
 const $=s=>w.document.querySelector(s);
 const update=showActivity($('section'),{id:'one',start:at,events},archived);
 const box=$('.rv-feed-scroll');
 const view=k=>$('[data-view="'+k+'"]').click();
 const filter=k=>$('[data-filter="'+k+'"]').click();
 return {w,$,box,view,filter,update};
}

test('实时复盘按顺序追加同毫秒的事件，筛选及展开状态不受进度刷新影响',t=>{
 const {w,$,box,view,filter,update}=page(t);
 assert.match(box.textContent,/正在读取/);
 update([prepare,log]);
 assert.match($('.rv-caption').textContent,/准备对照资料/);
 assert.equal($('[data-filter=全部] small').textContent,'1');
 const row=$('details');
 row.open=true;row.dispatchEvent(new w.Event('toggle'));
 assert.equal($('[data-view=follow]').textContent,'跟随最新');
 box.scrollTop=27;
 update([prepare,log,code]);update([prepare,log,code]);update([prepare]);
 assert.equal(box.children.length,2);assert.equal(box.scrollTop,27);
 assert.equal(row,$('details'));assert.ok(row.open);
 filter('代码');assert.equal(box.children.length,1);assert.match(box.textContent,/第 16–21 行/);
 filter('日志');assert.equal($('details'),row);assert.ok(row.open);assert.match(box.textContent,/7、13/);
 filter('MR');assert.match(box.textContent,/暂无MR/);
 update([prepare,log,code,{at,kind:'MR',title:'读取 MR !13',summary:'未合入'}]);
 assert.equal(box.children.length,1);assert.match(box.textContent,/读取 MR !13/);
 assert.equal($('[data-filter=全部] small').textContent,'3');
 view('wide');assert.ok($('.rv-live[data-wide]'));view('wide');assert.equal($('.rv-live[data-wide]'),null);
 assert.equal($('.rv-live .rv-inputs').textContent,'本次材料');
 view('follow');assert.equal($('[data-view=follow]').textContent,'暂停跟随');
});

test('阶段记录按真实顺序分组，新增查询更新原阶段，未产生的后续阶段不会提前显示',t=>{
 const {box,view,update,$}=page(t,[prepare,log]);
 view('stages');
 assert.equal(box.children.length,1);assert.ok($('.rv-feed-filters').hidden);
 const stage=box.firstElementChild;
 stage.open=true;
 assert.match(stage.textContent,/进行中/);
 update([prepare,log,code]);
 assert.equal(box.firstElementChild,stage);assert.ok(stage.open);
 assert.match(stage.textContent,/检索 taskId[\s\S]*读取 match.ts/);
 const next={at,kind:'阶段',title:'生成复盘结论',summary:'核对引用来源'};
 update([prepare,log,code,next,{at,kind:'复盘',title:'核对修复依据'}]);
 assert.equal(box.children.length,2);
 assert.match(stage.textContent,/已完成/);assert.doesNotMatch(stage.textContent,/核对修复依据/);
 assert.match(box.lastElementChild.textContent,/进行中[\s\S]*核对修复依据/);
 assert.match($('.rv-caption').textContent,/生成复盘结论/);
 view('events');assert.equal(box.children.length,3);
});

test('回看历史只显示已完成的操作，标题、摘要及来源详情均按纯文本展示',t=>{
 const skill={at,kind:'Skill',title:'<img src=x>',summary:'</small><a href="#">链接</a>',detail:'<svg onload=alert(1)>'};
 const {box,view,filter,$}=page(t,[prepare,skill],true);
 assert.equal($('[data-live]'),null);assert.match($('.rv-feed-foot').textContent,/已完成.*1 条记录/);
 assert.match($('.rv-caption').textContent,/查看本轮使用的资料/);
 filter('Skill');
 assert.equal($('img,a,[onload]'),null);assert.match(box.textContent,/<img src=x>/);
 assert.equal($('.rv-feed-extra').textContent,skill.detail);
 box.scrollTop=19;view('follow');assert.equal(box.scrollTop,0);
 view('stages');assert.match(box.textContent,/已完成/);assert.doesNotMatch(box.textContent,/进行中/);
 assert.equal($('img'),null);assert.match($('.rv-feed-extra').textContent,/<img src=x>/);
});
