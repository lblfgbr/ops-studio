import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {issueHead,issueScopes,issueStates,issueFilters,issueStage,issueStateMatches,issueBoard,versionButton,versionDetails} from '../src/issue-views.js';

const fragment=html=>JSDOM.fragment(html);

test('默认展示我的待处理与列表，抓取后可切换三种范围和进度看板',()=>{
 const initial=fragment(issueHead({sync:'DTS <img src=x>'})+issueScopes({scope:'mine',mine:2,total:7}));
 assert.equal(initial.querySelector('.iv-scope-title').textContent,'我的待处理');
 assert.equal(initial.querySelector('[data-ix]:not([data-mode])[aria-pressed=true]').dataset.ix,'mine');
 assert.equal(initial.querySelector('.iv-views [aria-pressed=true]').dataset.mode,'list');
 assert.equal(initial.querySelector('[data-ix=fetched],.iv-back,img'),null);
 assert.equal(initial.querySelector('[role=status]').textContent,'DTS <img src=x>');
 const fetched=fragment(issueHead({scope:'fetched',mode:'board'})+issueScopes({scope:'fetched',mine:2,total:7,fetched:3}));
 assert.equal(fetched.querySelector('.iv-scope-title').textContent,'本次抓取');
 assert.equal(fetched.querySelector('[data-ix]:not([data-mode])[aria-pressed=true]').dataset.ix,'fetched');
 assert.equal(fetched.querySelector('.iv-views [aria-pressed=true]').dataset.mode,'board');
 assert.equal(fetched.querySelector('.iv-back').dataset.ix,'mine');
 assert.deepEqual([...fetched.querySelectorAll('button:has(span):not([data-mode])')].map(b=>[b.dataset.ix,b.querySelector('span').textContent]),
  [['mine','2'],['fetched','3'],['local','7']]);
});

test('问题版本按范围去重排序，切换视图后搜索和两种筛选仍显示当前取值',()=>{
 const rows=['26A','27B','27A','26A','','9A'].map(code=>({version:{code}}));
 const query='DTS "><img src=x>';
 const fields=fragment(issueFilters({rows,query,filter:'26A',state:'plan'}));
 assert.equal(fields.querySelector('img'),null);
 assert.equal(fields.querySelector('#ixquery').value,query);
 assert.deepEqual([...fields.querySelectorAll('#ixfilter option')].map(o=>o.value),['','27B','27A','26A','9A']);
 assert.equal(fields.querySelector('#ixfilter').value,'26A');
 const tickets=['待确认','失败','待核对','执行中','分析中'].map(state=>({run:{state}}));
 const states=fragment(issueStates(tickets,'plan',t=>t.run,()=>''));
 assert.equal(states.querySelector('[aria-pressed=true]').dataset.state,'plan');
 assert.equal(states.querySelector('[data-state=error] b').textContent,'2');
 assert.equal(states.querySelector('[data-state=auto] b').textContent,'2');
 assert.equal(states.querySelector('[data-state=""] b').textContent,'5');
});

test('筛选状态按真实任务区分识别、分析、确认、执行、失败、待核对与已提 MR',()=>{
 assert.equal(issueStage({},undefined,''),'ready');
 assert.equal(issueStage({},undefined,'请先识别业务模块'),'check');
 assert.equal(issueStage({review:true}),'check');
 assert.equal(issueStage({fixBlocked:'请先复核'}),'check');
 for(const stage of ['queued','enriching','module','category']){
  assert.equal(issueStage({job:{stage}},undefined,'识别中'),'identifying');
  assert.equal(issueStateMatches({job:{stage}},undefined,'auto'),true);
 }
 for(const [run,expected] of [
  [{state:'排队中',review:true},'analysis'],[{state:'排队中',review:true,step:4,iid:'821'},'running'],
  [{state:'排队中',review:true,plan:{version:1},message:'等待重新分析'},'analysis'],
  [{state:'排队中',review:true,plan:{version:1},message:'已确认，等待执行'},'running'],
  [{state:'排队中'},'running'],[{state:'分析中'},'analysis'],[{state:'待确认'},'plan'],
  [{state:'已暂缓'},'hold'],[{state:'执行中'},'running'],[{state:'UT 失败'},'failed'],
  [{state:'失败'},'failed'],[{state:'已中断'},'failed'],[{state:'待核对'},'verify'],[{state:'已创建 MR'},'mr'],[{state:'已合入'},'mr']
 ]){
  assert.equal(issueStage({},run,'待复核'),expected,run.state);
  assert.equal(issueStateMatches({},run,''),true);
  assert.equal(issueStateMatches({},run,expected),true);
  assert.equal(issueStateMatches({},run,'auto'),['analysis','running'].includes(expected));
  assert.equal(issueStateMatches({},run,'ready'),false);
 }
});

test('问题版本只读详情可区分手工版本、DTS 原值、建议分支与实际目标分支',()=>{
 const raw='MAE-MIE V100R027C10SPC150B041';
 const ticket={id:'DTS12345',manual:{raw},automatic:{version:{raw:'DTS <img src=x>'}},
  version:{raw,product:'MAE-MIE',stage:'TR4A',code:'27B',spc:'SPC150',build:'B041',branch:'master',source:'手动修正',inDev:true}};
 const button=fragment(versionButton(ticket)).querySelector('[data-ix=version]');
 assert.equal(button.dataset.id,ticket.id);
 assert.equal(button.title,raw);
 assert.match(button.getAttribute('aria-label'),/27B · SPC150 · B041/);
 const details=fragment(versionDetails(ticket,'release/v27B'));
 assert.equal(details.querySelector('img,input'),null);
 assert.match(details.textContent,/手动修正/);
 assert.match(details.textContent,/DTS 原值DTS <img src=x>/);
 assert.deepEqual([...details.querySelectorAll('code')].map(n=>n.textContent),['master','release/v27B']);
 assert.match(details.textContent,/在研版本/);
 assert.equal(details.querySelector('#ixhead').textContent,'问题版本');
 assert.ok(details.querySelector('[data-ix=close]'));
 const missing=fragment(versionDetails({version:{source:'sProdCNoName',raw:'未知'}}));
 assert.match(missing.textContent,/DTS 的 C 版本字段/);
 assert.match(missing.textContent,/版本信息不足/);
 assert.doesNotMatch(missing.textContent,/实际目标分支|undefined/);
});

test('四栏看板不重复显示单据，保留勾选、真实仓库与分支操作，区分分析失败和验证失败',()=>{
 const runs=[undefined,{state:'失败',review:true,step:1},{state:'失败',plan:{version:1},diagnostic:{code:'ANALYSIS_FAILED'}},
  {state:'待确认'},{state:'已暂缓'},{state:'执行中',step:2,repo:'真实仓库'},
  {state:'UT 失败',step:2},{state:'待核对'},{state:'已创建 MR'}];
 const rows=runs.map((run,i)=>({id:'DTS'+i,title:'<img src=x>',module:{name:'网络维护'},version:{code:'27B'},run}));
 const options={latest:t=>t.run,blocked:()=>'',target:()=>'<button data-ix="target">master</button>',
  action:()=>'<button data-fx="detail">查看详情</button>',repo:()=>'<script>',picked:new Set(['DTS3'])};
 const board=fragment(issueBoard(rows,options));
 assert.deepEqual([...board.querySelectorAll('.kc-count')].map(n=>n.textContent),['3','2','3','1']);
 assert.deepEqual([...board.querySelectorAll('article')].map(n=>n.dataset.row),rows.map(t=>t.id));
 assert.equal(board.querySelectorAll('[data-ix=target]').length,rows.length);
 assert.equal(board.querySelectorAll('[data-fx=detail]').length,rows.length);
 assert.equal(board.querySelectorAll('[data-pick]').length,rows.length);
 assert.equal(board.querySelector('.ixselected input:checked').dataset.pick,'DTS3');
 assert.equal(board.querySelector('[data-row=DTS5] .iv-card-foot span').textContent,'真实仓库');
 assert.equal(board.querySelector('[data-row=DTS5] .iv-tag').textContent,'验证中');
 assert.equal(board.querySelector('[data-row=DTS6] .iv-tag').textContent,'验证失败');
 assert.equal(board.querySelector('img,script'),null);
 assert.equal(board.querySelector('strong').textContent,'<img src=x>');
 const single=fragment(issueBoard(rows.slice(0,1),{...options,picked:new Set()}));
 assert.equal(single.querySelector('[data-pick]'),null);
 assert.equal(single.querySelectorAll('.iv-none').length,3);
 assert.ok(fragment(issueBoard([],{...options,picked:new Set()})).querySelector('[data-ix=reset]'));
});
