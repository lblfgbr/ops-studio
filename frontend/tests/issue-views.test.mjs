import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {issueHead,issueScopes,issueDtsBadge,issueClosedCells,issueStates,issueFilters,issueStage,issueStateMatches,issueBadge,issueBoard,issueCompletenessLink,issueInformation,versionButton,versionDetails} from '../src/issue-views.js';

const fragment=html=>JSDOM.fragment(html);

test('待处理保留列表和看板，已处理与已忽略分别计数且仅展示列表',()=>{
 const initial=fragment(issueHead({sync:'DTS <img src=x>'})+issueScopes({scope:'mine',mine:2,closed:0,ignored:1}));
 assert.equal(initial.querySelector('.iv-scope-title').textContent,'待处理');
 assert.equal(initial.querySelector('[data-ix]:not([data-mode])[aria-pressed=true]').dataset.ix,'mine');
 assert.equal(initial.querySelector('.iv-views [aria-pressed=true]').dataset.mode,'list');
 assert.equal(initial.querySelector('[data-ix=fetched],[data-ix=local],.iv-back,img'),null);
 assert.equal(initial.querySelector('[data-ix=closed] span').textContent,'0');
 assert.equal(initial.querySelector('[role=status]').textContent,'DTS <img src=x>');
 assert.equal(fragment(issueHead({mode:'board'})).querySelector('.iv-views [aria-pressed=true]').dataset.mode,'board');
 for(const [scope,label] of [['closed','已处理'],['ignored','已忽略']]){
  const archived=fragment(issueHead({scope,mode:'board'})+issueScopes({scope,mine:2,closed:3,ignored:1}));
  assert.equal(archived.querySelector('.iv-scope-title').textContent,label);
  assert.equal(archived.querySelector('[aria-pressed=true]').dataset.ix,scope);
  assert.equal(archived.querySelector('.iv-views'),null);
  assert.equal(archived.querySelector('.iv-back').dataset.ix,'mine');
  assert.deepEqual([...archived.querySelectorAll('button:has(span)')].map(b=>[b.dataset.ix,b.textContent]),
   [['mine','待处理2'],['closed','已处理3'],['ignored','已忽略1']]);
 }
 assert.equal(fragment(issueHead({scope:'all'})).querySelector('.iv-scope-title').textContent,'受影响的问题单');
});

test('已处理单的 DTS 状态以纯文本展示，缺少名称时回退到状态码',()=>{
 const badge=fragment(issueDtsBadge({status:'<img src=x>',statusCode:'DTS099'}));
 assert.equal(badge.querySelector('img'),null);
 assert.equal(badge.textContent,'DTS <img src=x>');
 assert.equal(fragment(issueDtsBadge({statusCode:'DTS099'})).textContent,'DTS099');
 assert.equal(fragment(issueDtsBadge({})).textContent,'DTS 状态未知');
});

test('已处理单展示经验与解决记录，缺少经验时仅展示记录，不开放编辑和执行操作',()=>{
 const id='DTS12345';
 for(const [experience,next,tone] of [
  ['待确认','确认经验','warm'],['待合入','核对 MR','plain'],['已确认','查看经验','good'],['已忽略','查看经验','plain']
 ]){
  const row=fragment(issueClosedCells({id,experience}));
  assert.equal(row.querySelector('.iv-tag.iv-'+tone).textContent,experience);
  const link=row.querySelector('.ixops .iv-experience');
  assert.equal(link.textContent,next);
  assert.equal(link.getAttribute('href'),'/knowledge.html#experience?id='+id);
  assert.equal(row.querySelector('[data-ix=records]').dataset.id,id);
  assert.equal(row.querySelector('[data-ix=records]').getAttribute('aria-label'),'查看解决记录');
  assert.equal(row.querySelector('[data-ix=edit],[data-ix=remove],[data-ix=target],[data-ix=again],input,[data-fx]'),null);
 }
 const missing=fragment(issueClosedCells({id}));
 assert.equal(missing.querySelector('a'),null);
 assert.equal(missing.querySelector('.iv-tag').textContent,'待核实');
 assert.equal(missing.querySelector('[data-ix=records]').textContent,'解决记录');
 const escaped=fragment(issueClosedCells({id:'"><img src=x>',experience:'<img src=x>'}));
 assert.equal(escaped.querySelector('img'),null);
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

test('资料完整度与信息初判共用结论，无截图不扣分，资料缺失不改变自动化状态',()=>{
 const info={发生环境:{状态:'已提供'},发生时间:{状态:'未提供'},问题描述:{状态:'清晰'},复现条件:{状态:'已提供'},
  影响范围:{状态:'待核实'},详情文本:{状态:'部分清晰'},详情截图:{状态:'部分清晰'},资料矛盾:['端口不一致']};
 const t={id:'DTS12345',information:{发生环境:{状态:'未提供'}},ai:{category:{result:{信息初判:info}}}};
 const button=()=>fragment(issueCompletenessLink(t)).querySelector('button.iv-completeness');
 const link=button();
 assert.equal(link.dataset.ix,'result');
 assert.equal(link.dataset.id,t.id);
 assert.equal(link.dataset.completeness,'error');
 assert.equal(link.textContent,'完整度 43%');
 assert.match(link.title,/3\/7 项已提供或清晰.*发生时间 · 未提供.*影响范围 · 待核实.*详情文本 · 部分清晰.*详情截图 · 部分清晰/s);
 assert.match(link.getAttribute('aria-label'),/资料完整度 43%.*查看识别结果/);
 const result=issueInformation(t),panel=fragment(result.html);
 assert.deepEqual(result.conflicts,['端口不一致']);
 assert.deepEqual(result.gaps,['发生时间','影响范围','详情文本','详情截图']);
 assert.equal(panel.querySelector('.iv-completeness').textContent,'资料完整度 43%');
 assert.deepEqual([...panel.querySelectorAll('dd b')].map(b=>b.dataset.completeness),['good','error','good','good','error','warm','warm']);
 assert.equal(issueStage(t),'ready');
 info.详情截图.状态='未提供';
 assert.equal(button().dataset.completeness,'warm');
 assert.equal(button().textContent,'完整度 50%');
 assert.match(button().title,/3\/6 项已提供或清晰 · 无截图不计入/);
 assert.equal(fragment(issueInformation(t).html).querySelector('dd:last-child b').dataset.completeness,'plain');
 info.发生时间.状态=info.影响范围.状态='已提供';
 info.详情文本.状态='清晰';
 info.资料矛盾=[];
 assert.equal(button().dataset.completeness,'good');
 assert.equal(button().textContent,'完整度 100%');
 assert.deepEqual(issueInformation(t).gaps,[]);
 for(const status of ['未识别','无法判断','不清晰','未评估']){
  info.详情截图.状态=status;
  assert.equal(button().textContent,'完整度 86%');
  assert.deepEqual(issueInformation(t).gaps,['详情截图']);
 }
});

test('自动或手动关联环境可补全未提供项，资料冲突仍提示核实',()=>{
 const question='请确认问题发生时所用的环境。';
 const info={发生环境:{状态:'未提供',说明:'环境未找到'},建议补充:[question,'请补充时间。']};
 const t={id:'DTS12345',information:info,hasScreenshots:false};
 for(const match of ['手动关联','管理面地址']){
  t.environmentLink={state:'matched',match};
  const {html,questions}=issueInformation(t,'<div data-environment-link></div>');
  const panel=fragment(html);
  assert.match(panel.textContent,/1\/6 项已提供或清晰 · 5 项未评估 · 无截图不计入/);
  assert.doesNotMatch(panel.textContent,/环境未找到/);
  assert.equal(panel.querySelector('dd b').textContent,'已提供');
  assert.ok(panel.querySelector('dd [data-environment-link]'));
  assert.deepEqual(questions,['请补充时间。']);
  assert.equal(info.发生环境.状态,'未提供');
 }
 info.发生环境={状态:'待核实',说明:'环境不一致'};
 const {html,questions}=issueInformation(t);
 assert.deepEqual(questions,info.建议补充);
 assert.match(fragment(html).textContent,/资料完整度 0%.*发生环境待核实.*环境不一致/s);
});

test('旧单缺失项显示未评估，未评估不冒充零分，推断中不展示上次的完整度',()=>{
 const t={id:'DTS12345',information:{详情截图:{状态:'未提供'},其它字段:{状态:'清晰'}}};
 const button=fragment(issueCompletenessLink(t)).querySelector('button');
 assert.equal(button.dataset.completeness,'plain');
 assert.equal(button.textContent,'完整度 待评估');
 assert.equal(fragment(issueInformation(t).html).querySelectorAll('dt').length,7);
 t.information.问题描述={状态:'清晰'};
 assert.equal(fragment(issueCompletenessLink(t)).textContent,'完整度 17%');
 for(const stage of ['queued','enriching','module','category']){
  const active={...t,job:{stage}};
  assert.equal(issueCompletenessLink(active),'');
  assert.equal(issueInformation(active),null);
 }
 assert.equal(issueCompletenessLink({...t,closed:true}),'');
 assert.equal(issueCompletenessLink({...t,ignored:true}),'');
 assert.equal(issueInformation({}),null);
});

test('列表和初判将单号、状态和说明作为纯文本',()=>{
 const unsafe='"><img src=x onerror="alert(1)">';
 const ticket={id:unsafe,information:{详情文本:{状态:unsafe,说明:unsafe}}};
 const panel=fragment(issueCompletenessLink(ticket)+issueInformation(ticket).html);
 assert.equal(panel.querySelector('img,[onerror]'),null);
 assert.equal(panel.querySelector('button').dataset.id,unsafe);
 assert.ok(panel.querySelector('button').title.includes(unsafe));
 assert.ok(panel.querySelector('dl').textContent.includes(unsafe));
});

test('列表与看板仅在等待服务日志时覆盖原分析状态',()=>{
 const run={state:'排队中',osmu:{pending:true}};
 const label=()=>fragment(issueBadge('analysis',run)).textContent;
 assert.equal(label(),'等待采集');
 run.osmu.jobId='id';run.osmu.queued=true;assert.equal(label(),'等待采集');
 run.osmu.queued=false;assert.equal(label(),'采集中');
 run.osmu.pending=false;assert.equal(label(),'排队中');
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

test('本地单标记与自动化状态分开，缺失或手动修正的版本不引导至 DTS',()=>{
 const t={id:'LOCAL000001',title:'同步结果缺失',source:'local',status:'待处理',version:{raw:'27B',code:'27B',branch:'master',inDev:true}};
 const board=fragment(issueBoard([t],{latest:()=>undefined,blocked:()=>'',target:()=>'',action:()=>'',picked:new Set()}));
 assert.equal(board.querySelector('.iv-card-top .iv-by-id').textContent,'本地');
 assert.equal(board.querySelector('.iv-card-top .iv-tag').textContent,'可分析');
 assert.equal(board.querySelector('[data-ix=view]').dataset.id,t.id);
 assert.equal(fragment(issueDtsBadge({id:t.id})).textContent,'本地');
 assert.match(fragment(versionDetails(t)).textContent,/本地填写/);
 const missing=fragment(versionDetails({...t,version:{}}));
 assert.match(missing.textContent,/编辑问题单/);
 assert.doesNotMatch(missing.textContent,/DTS/);
 const corrected=fragment(versionDetails({...t,manual:{raw:'27B'},b:'27A'}));
 assert.match(corrected.textContent,/本地原值27A/);
 assert.doesNotMatch(corrected.textContent,/DTS/);
});

test('四栏看板不重复显示单据，保留勾选、真实仓库与分支操作，区分分析失败和验证失败',()=>{
 const runs=[undefined,{state:'失败',review:true,step:1},{state:'失败',plan:{version:1},diagnostic:{code:'ANALYSIS_FAILED'}},
  {state:'待确认'},{state:'已暂缓'},{state:'执行中',step:2,repo:'真实仓库'},
  {state:'UT 失败',step:2},{state:'待核对'},{state:'已创建 MR'}];
 const rows=runs.map((run,i)=>({id:'DTS'+i,title:'<img src=x>',status:i?'开发人员实施修改':'<img src=x>',module:{name:'网络维护'},version:{code:'27B'},run}));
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
 assert.equal(board.querySelector('.iv-dts-state'),null);
 assert.doesNotMatch(board.textContent,/开发人员实施修改/);
 assert.equal(board.querySelector('[data-row=DTS5] .iv-tag').textContent,'验证中');
 assert.equal(board.querySelector('[data-row=DTS6] .iv-tag').textContent,'验证失败');
 assert.equal(board.querySelector('img,script'),null);
 assert.equal(board.querySelector('strong').textContent,'<img src=x>');
 const single=fragment(issueBoard(rows.slice(0,1),{...options,picked:new Set()}));
 assert.equal(single.querySelector('[data-pick]'),null);
 assert.equal(single.querySelectorAll('.iv-none').length,3);
 assert.ok(fragment(issueBoard([],{...options,picked:new Set()})).querySelector('[data-ix=reset]'));
});
