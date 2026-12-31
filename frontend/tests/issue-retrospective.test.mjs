import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
import {openRetrospective} from '../src/issue-retrospective.js';

const url='https://codehub.huawei.com/group/repo/merge_requests/';
const api='/api/issues/LOCAL000001/retrospective';
const plan={seq:'000000000021',revision:3,cause:'超时',solution:'延长等待',branch:'master'};
const old={...plan,seq:'000000000022',cause:'刷新间隔过大'};
const ticket={id:'LOCAL000001',title:'<img src=x> 采集失败'};
const finding={kind:'补充排查规则',headline:'检查创建时间',stage:'问题解决',why:'时区不同',evidence:'</dd><img src=x>',
 draft:'核对时区',scope:'仅限跨时区',test:'核对同区、跨区',take:false};
function response(overrides={}){
 const record={revision:'r1',module:'采集',version:'27B',branch:'master',plan,manual:'',
  mrs:[{repo:'repo',iid:3,url:url+3,file:'task.ts'}],solution:'统一时间基准',
  findings:[finding,{...finding,kind:'保留待核实项',draft:'待核实'},{...finding,kind:'改善检索',draft:'关联任务资料'}]};
 return structuredClone({plans:[plan,old],record,module:'采集',version:'27B',branch:'master',busy:false,stale:false,
  count:0,approval:null,approvalGuard:null,...overrides});
}

async function fixture(t,data=response(),options={},issue=ticket){
 const {window:w}=new JSDOM('<div class="ix"><dialog id="ixdialog" open>原详情</dialog></div>');
 t.after(()=>w.close());
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
 const host=w.document.body,$=selector=>host.querySelector('#iq-retrospective '+selector);
 const action=name=>$('[data-act="'+name+'"]');
 const click=async name=>{action(name).click();await tick();};
 const card=i=>$('[data-idx="'+i+'"]').click();
 const input=(selector,value)=>{
  $(selector).value=value;
  $(selector).dispatchEvent(new w.Event('input',{bubbles:true}));
 };
 const calls=[],completed=[],library=[],mock={};
 w.fetch=async(path,{method,body})=>{
  calls.push({path,method,body:body&&JSON.parse(body)});
  if(mock.hold)await mock.hold;
  return {ok:!mock.error,json:async()=>mock.error?{message:mock.error}:structuredClone(data)};
 };
 const expectInvalid=async id=>{
  assert.equal(action('finish').disabled,false);
  await click('finish');
  assert.equal(w.document.activeElement.id,id);
  assert.ok($('#'+id+'Error').textContent);
  assert.equal(action('yes'),null);
  assert.equal(calls.length,1);
 };
 await openRetrospective(issue,{host,onFinish:data=>completed.push(data.decision),onLibrary:(...args)=>library.push(args),...options});
 return {w,host,$,input,action,click,card,mock,calls,data,completed,library,expectInvalid};
}

test('原详情之上粘贴多个 MR，校验数量与重复链接，无原方案也可生成，等待期间阻止重复提交',async t=>{
 const {host,$,input,action,click,mock,calls,data}=await fixture(t,response({record:null,plans:[]}));
 assert.deepEqual(calls,[{method:'GET',path:api,body:undefined}]);
 assert.equal(host.querySelector('#ixdialog').open,true);
 assert.equal($('img'),null);
 assert.match($('#summary').textContent,/无法判断原分析/);
 await openRetrospective(ticket,{host});
 for(const urls of ['',url+'3\n'+url+'3/diffs',url+'3\nhttp://CodeHub.huawei.com/group/repo/-/merge_requests/3#notes',
  Array.from({length:6},(_,i)=>url+i).join('\n'),'javascript:alert(1)','https://other.example/a/b/merge_requests/3']){
  input('#links',urls);await click('generate');
  assert.ok($('#error').textContent);
 }
 assert.equal(calls.length,1);
 input('#links',' '+url+'3\n'+url+'5 ');
 const pending=Promise.withResolvers();
 mock.hold=pending.promise;
 const start=action('generate');
 await click('generate');start.click();await tick();
 assert.equal(calls.length,2);
 assert.deepEqual(calls[1],{method:'POST',path:api,body:{urls:[url+'3',url+'5'],manual:'',seq:'',revision:null}});
 assert.equal(action('close').disabled,false);
 assert.ok($('.rv-state'));assert.equal(action('generate'),null);
 data.record=response().record;
 delete data.record.plan;
 pending.resolve();await tick();
 assert.match($('.compare').textContent,/无法判断原分析/);
 assert.equal($('.compare a').href,url+'3');
 assert.doesNotMatch($('.compare').textContent,/已合入|未合入|状态未知/);
 await click('evidence');await click('proof');
 assert.equal($('img'),null);
 await click('close');
 assert.equal(host.querySelector('#iq-retrospective'),null);
 assert.equal(host.querySelector('#ixdialog').open,true);
});

test('问题根因位于正确方案上方，暂时返回保留输入，不能替代修复材料或提交敏感信息',async t=>{
 const {w,$,input,click,calls,action,host}=await fixture(t,response({record:null}));
 assert.deepEqual([...$('.after').querySelectorAll('textarea')].map(el=>el.id),['links','rootCause','solution']);
 assert.match($('label[for=rootCause]').textContent,/问题根因.*选填/);
 assert.equal($('#rootCause').maxLength,6000);
 input('#rootCause','时区不一致');
 assert.equal($('#causeLength').textContent,'5 / 6000');
 await click('close');assert.equal($('#rootCause'),null);await openRetrospective(ticket,{host});
 assert.equal($('#rootCause').value,'时区不一致');
 await click('generate');
 assert.match($('#error').textContent,/修复 MR 或正确方案/);
 input('#solution','统一使用平台时区');
 for(const invalid of ['错','时'.repeat(6001),'密码：示例']){
  input('#rootCause',invalid);await click('generate');
  assert.match($('#error').textContent,/问题根因/);
  assert.equal(w.document.activeElement.id,'rootCause');
 }
 assert.equal(calls.length,2);assert.ok(calls.every(c=>c.method==='GET'));
});

test('人工问题根因和正确方案分别提交、转义与回填，失败保留输入，清空后重新生成不沿用旧根因',async t=>{
 const {data,calls,input,$,click,mock}=await fixture(t,response({record:null}));
 const rootCause='平台时间未转换\n<img src=x>',manual='统一时间基准后重新匹配';
 input('#rootCause',rootCause);input('#solution',manual);
 mock.error='生成失败';await click('generate');
 assert.ok($('.rv-error').textContent.includes(mock.error));
 assert.equal($('#rootCause').value,rootCause);
 assert.equal($('#solution').value,manual);
 assert.deepEqual(calls[1].body,{seq:plan.seq,revision:null,urls:[],rootCause,manual});
 mock.error='';data.record={...response().record,mrs:[],rootCause,manual};
 await click('generate');
 assert.ok($('.compare').textContent.includes(rootCause));
 assert.equal($('.compare img'),null);
 await click('source');
 assert.equal($('#rootCause').value,rootCause);
 assert.equal($('#solution').value,manual);
 input('#rootCause','   ');
 delete data.record.rootCause;data.record.revision='r2';
 await click('generate');await click('yes');
 assert.deepEqual(calls[3].body,{seq:plan.seq,revision:'r1',urls:[],manual});
 assert.ok(!$('.compare').textContent.includes(rootCause));
 await click('source');
 assert.equal($('#rootCause').value,'');
});

test('手动复盘按站点和仓库区分同号 MR，跨分支混用并分别展示实际状态和目标分支',async t=>{
 const {data,calls,input,$,click}=await fixture(t,response({record:null}));
 assert.doesNotMatch($('#links').placeholder,/已合入/);
 const rootCause='时间戳单位不一致';
 const mrs=[
  {repo:'group/repo',iid:3,branch:'release/27A',state:'merged',merged:true},
  {repo:'group/web',iid:3,branch:'feature/time',state:'opened',merged:false},
  {repo:'group/api',iid:7,branch:'release/27B',state:'closed',merged:false},
  {repo:'group/web',iid:9,branch:'review/lock',state:'locked',merged:false},
  {host:'codehub-y.huawei.com',repo:'group/repo',iid:3,branch:'test/27A',state:'unknown',merged:false}
 ].map(({host='codehub.huawei.com',...m})=>({...m,url:'https://'+host+'/'+m.repo+'/merge_requests/'+m.iid,file:'task.ts'}));
 const urls=mrs.map(m=>m.url);
 input('#links',urls.join('\n'));input('#rootCause',rootCause);
 data.record={...response().record,mrs,rootCause};
 await click('generate');
 assert.equal(calls.length,2,$('#error')?.textContent);
 assert.deepEqual(calls[1].body,{seq:plan.seq,revision:null,urls,manual:'',rootCause});
 const sources=[...$('.compare').querySelectorAll('.mr-source')];
 assert.deepEqual(sources.map(el=>el.querySelector('a').href),urls);
 const labels=['已合入','未合入','已关闭（未合入）','已锁定','状态未知'];
 for(const [i,el] of sources.entries()){
  assert.ok(el.textContent.includes(mrs[i].branch));
  assert.ok(el.textContent.includes(labels[i]));
  if(!mrs[i].merged)assert.doesNotMatch(el.textContent,/已合入/);
 }
 await click('source');
 assert.equal($('#links').value,urls.join('\n'));
 assert.equal($('#rootCause').value,rootCause);
});

test('预选指定任务，接受单独文字或两份材料，重新生成前确认替换，保留原有经验',async t=>{
 const {data,calls,input,$,click,mock}=await fixture(t,response({approval:'prior',count:2}),{seq:old.seq});
 assert.equal(calls[0].path,api+'?seq='+old.seq);
 assert.equal($('#plan').value,old.seq);
 assert.equal($('#solution').value,'');
 assert.match($('#summary').textContent,/刷新间隔/);
 const manual='校对任务时区 <img src=x>';
 input('#solution',manual);await click('generate');await click('no');
 assert.equal(calls.length,1);
 assert.equal($('#solution').value,manual);
 data.record.plan=old;data.record.manual=manual;data.record.mrs=[];data.record.revision='r2';
 await click('generate');await click('yes');
 assert.deepEqual(calls[1].body,{seq:old.seq,revision:'r1',urls:[],manual});
 assert.match($('.compare').textContent,/人工说明/);
 assert.equal($('img'),null);
 await click('source');input('#links',url+5);input('#plan',plan.seq);
 mock.error='<img src=x> 服务不可用';
 await click('generate');await click('yes');
 assert.ok($('.rv-error').textContent.includes(mock.error));
 assert.equal($('#solution').value,manual);
 assert.deepEqual(calls[2].body,{seq:plan.seq,revision:'r2',urls:[url+5],manual});
 assert.equal($('img'),null);
 await click('report');await click('final');
 assert.match($('.warning').textContent,/已有 2 条/);
});

test('保存与选入均只写草稿，保留其他手改，重新验证和取消选择使用最新修订号',async t=>{
 const {data,calls,input,$,card,click,action,mock,completed}=await fixture(t);
 await click('edit');input('#draft','第一个修改');
 card(2);await click('edit');input('#draft','第二个修改');
 card(0);
 assert.equal($('#draft').value,'第一个修改');
 mock.error='版本冲突';
 await click('save');
 assert.equal($('#notice').textContent,mock.error);
 await click('copy');
 assert.equal($('#draft').selectionEnd,'第一个修改'.length);
 mock.error='';data.record.revision='r2';
 data.record.findings[0].draft='第一个修改';
 await click('save');
 assert.deepEqual(calls[2],{method:'PUT',path:api,body:{revision:'r1',items:[
  {take:false,draft:'第一个修改'},{take:false,draft:'待核实'},{take:false,draft:'关联任务资料'}]}});
 data.record.revision='r3';data.record.findings[0].take=true;
 await click('accept');
 assert.equal(calls[3].body.items[0].take,true);
 assert.equal(calls[3].body.revision,'r2');
 data.record.replay='核查本机时间 <script>0</script>';data.record.revision='r4';
 await click('replay');await click('run');
 assert.deepEqual(calls[4],{method:'POST',path:api+'/replay',body:{revision:'r3'}});
 assert.match($('#replay').textContent,/核查本机时间/);
 assert.equal($('script'),null);
 card(2);
 assert.equal($('#draft').value,'第二个修改');
 await click('final');assert.ok($('#detail'));
 await click('cancel');card(0);
 data.record.findings[0].take=false;delete data.record.replay;
 await click('withdraw');
 assert.equal(calls[5].body.revision,'r4');
 assert.equal(calls[5].body.items[0].take,false);
 assert.equal($('#replay').textContent,'');
 card(1);
 assert.equal(action('accept'),null);
 assert.deepEqual(completed,[]);
});

test('仅最终确认提交勾选项实际下标和人工补充，替换已有经验前再次确认，失败保留输入',async t=>{
 const {data,calls,input,$,click,action,mock,completed,library,expectInvalid}=await fixture(t,response({approval:'old',approvalGuard:'guard',count:1}),{lastStep:true,seq:plan.seq});
 assert.equal(action('finish').disabled,true);
 assert.equal($('[data-choose="1"]'),null);
 input('#symptom','任务卡住');
 await expectInvalid('method');
 $('[data-choose="2"]').click();
 await expectInvalid('method');
 input('#method','核实时间窗');input('#boundary','任务查询');input('#stage','模块识别');
 assert.match(action('finish').textContent,/2 条/);
 await click('finish');await click('no');
 assert.equal(calls.length,1);
 mock.error='录入失败';
 await click('finish');await click('yes');
 assert.equal($('#method').value,'核实时间窗');
 assert.deepEqual(completed,[]);
 assert.deepEqual(calls[1],{method:'POST',path:api+'/finish',body:{action:'confirm',revision:'r1',seq:plan.seq,
  indexes:[2],approval:'old',approvalGuard:'guard',module:'采集',version:'27B',
  manual:{symptom:'任务卡住',method:'核实时间窗',scope:'任务查询',stage:'模块识别'}}});
 data.decision={id:ticket.id,seq:plan.seq,decision:'confirmed'};
 data.approval='new';data.count=2;mock.error='';
 await click('finish');await click('yes');
 assert.deepEqual(completed,[data.decision]);
 assert.match($('.complete').textContent,/录入 2 条/);
 await click('library');
 assert.deepEqual(library,[[ticket.id]]);
});

test('缺少适用条件也可跳过另一任务，不串用旧建议，未录入时跳往经验列表',async t=>{
 const {data,calls,$,click,completed,library}=await fixture(t,response({module:'',version:''}),{lastStep:true,seq:old.seq});
 assert.equal($('.pick'),null);
 await click('previous');
 assert.equal($('#plan').value,old.seq);
 await click('manual');
 data.decision={id:ticket.id,seq:old.seq,decision:'skipped'};
 await click('skip');
 assert.deepEqual(calls[1],{method:'POST',path:api+'/finish',body:{action:'skip',seq:old.seq,revision:'r1'}});
 assert.deepEqual(completed,[data.decision]);
 await click('library');
 assert.deepEqual(library,[[]]);
});

test('没有复盘记录也能单独录入人工经验，离开前提示未确认内容',async t=>{
 const {data,calls,input,$,click,completed}=await fixture(t,response({record:null}),{lastStep:true});
 input('#symptom','异常时长');input('#method','检查超时时间');
 await click('library');await click('no');
 await click('previous');await click('manual');
 assert.equal($('#method').value,'检查超时时间');
 assert.equal(calls.length,1);
 data.approval='new';data.count=1;data.decision={id:ticket.id,decision:'confirmed'};
 await click('finish');
 assert.deepEqual(calls[1].body,{action:'confirm',revision:null,approval:null,approvalGuard:null,seq:'',indexes:[],module:'采集',version:'27B',
  manual:{symptom:'异常时长',method:'检查超时时间',scope:'',stage:'问题解决'}});
 assert.deepEqual(completed,[data.decision]);
});

test('已关闭的历史单无任务、无复盘，补齐模块与完整版本后直接录入多行经验',async t=>{
 const issue={id:'DTS2026110110321',title:'历史告警查询异常',closed:true,status:'已关闭'};
 const data=response({record:null,plans:[],module:'无法确定',version:''});
 const {$,input,click,calls,action,mock,expectInvalid}=await fixture(t,data,{lastStep:true},issue);
 assert.equal($('.pick'),null);
 for(const field of ['#experienceModule','#experienceVersion']){
  assert.equal($(field).readOnly,false);
  assert.equal($(field).value,'');
 }
 await expectInvalid('experienceModule');
 input('#experienceModule','  告警管理  ');
 input('#experienceVersion','未识别');
 await expectInvalid('experienceVersion');
 input('#experienceVersion',' MAE V100R027C10 ');
 input('#symptom',' \n\t ');
 await expectInvalid('symptom');
 await click('useTitle');
 assert.equal($('#symptom').value,issue.title);
 assert.equal(action('useTitle').hidden,true);
 input('#method',' 查 ');
 await expectInvalid('method');
 input('#symptom','  查询\n告警\t  不完整 ');
 input('#method',' 核实条件\r\n\t重新查询 ');
 input('#boundary','旧');
 await expectInvalid('boundary');
 input('#boundary','  历史\n告警\t查询 ');
 const pending=Promise.withResolvers();
 mock.hold=pending.promise;
 data.approval='new';data.count=1;
 await click('finish');await click('finish');
 pending.resolve();await tick();
 assert.deepEqual(calls.slice(1),[{method:'POST',path:'/api/issues/'+issue.id+'/retrospective/finish',body:{
  action:'confirm',revision:null,seq:'',approval:null,approvalGuard:null,indexes:[],module:'告警管理',version:'27B',
  manual:{symptom:'查询 告警 不完整',method:'核实条件 重新查询',scope:'历史 告警 查询',stage:'问题解决'}
 }}]);
});

test('已有经验回填手动补充的适用条件，敏感内容与取消替换均不写入',async t=>{
 const data=response({plans:[],record:null,module:'',version:'',savedScope:{module:'告警管理',version:'27B'},
  approval:'old',approvalGuard:'guard',count:1});
 const {$,input,click,calls,expectInvalid}=await fixture(t,data,{lastStep:true});
 assert.equal($('#experienceModule').value,'告警管理');
 assert.equal($('#experienceVersion').value,'27B');
 input('#symptom','查询异常');input('#method','请核对\n密码：示例');
 await expectInvalid('method');
 assert.match($('#methodError').textContent,/敏感/);
 input('#method','重新查询');
 await click('finish');await click('no');
 assert.equal(calls.length,1);
 assert.equal($('#method').value,'重新查询');
});

test('已失效的复盘不能收录旧稿，保留只读模块，可补齐版本代号后仅录入人工经验',async t=>{
 const data=response({stale:true,version:''});
 data.record.findings[0].take=true;
 const {$,input,click,action,calls,expectInvalid}=await fixture(t,data);
 assert.equal(action('accept'),null);
 assert.equal(action('edit'),null);
 assert.equal($('#verify').hidden,true);
 await click('final');
 assert.equal($('.pick'),null);
 assert.equal($('#experienceModule').readOnly,true);
 assert.equal($('#experienceModule').value,'采集');
 input('#symptom','任务卡住');input('#method','核实时间窗');
 await expectInvalid('experienceVersion');
 assert.equal(action('skip').disabled,false);
 input('#experienceVersion','27b');
 await click('finish');
 assert.equal(calls[1].body.version,'27B');
 assert.deepEqual(calls[1].body.indexes,[]);
 assert.equal(calls[1].body.manual.method,'核实时间窗');
});

test('有建议且缺模块时可单独选入建议，已识别版本只读，补充条件不算人工经验',async t=>{
 const {$,input,click,action,calls,expectInvalid}=await fixture(t,response({module:''}),{lastStep:true});
 assert.equal($('#experienceVersion').readOnly,true);
 assert.equal($('#experienceVersion').value,'27B');
 assert.equal(action('finish').disabled,true);
 $('[data-choose="0"]').click();
 await expectInvalid('experienceModule');
 input('#experienceModule','  采集  ');
 await click('finish');
 assert.deepEqual(calls[1].body,{action:'confirm',revision:'r1',approval:null,approvalGuard:null,seq:plan.seq,
  indexes:[0],module:'采集',version:'27B'});
});

test('建议与人工经验可分别选择适用业务，按原下标提交，返回或取消替换后保留范围',async t=>{
 const data=response({approval:'old',approvalGuard:'guard',count:1});
 const {$,input,click,calls}=await fixture(t,data,{lastStep:true});
 assert.equal($('[data-business="1"]'),null);
 assert.equal($('[data-business="0"]').selectedOptions[0].textContent,'仅限采集');
 assert.equal($('#business').value,'module');
 $('[data-choose="0"]').click();$('[data-choose="2"]').click();
 input('[data-business="2"]','all');
 input('#business','all');
 assert.match($('#selection').textContent,/2 条经验 · 其中 1 条适用全部业务/);
 input('#symptom','查询失败');input('#method','核实系统时间');input('#boundary','跨时区 <img src=x>');
 assert.match($('#selection').textContent,/3 条经验 · 其中 2 条适用全部业务 · 27B/);
 await click('finish');await click('no');
 await click('previous');await click('final');
 assert.equal($('[data-business="0"]').value,'module');
 assert.equal($('[data-business="2"]').value,'all');
 assert.equal($('#business').value,'all');
 assert.equal(calls.length,1);
 data.count=3;
 await click('finish');await click('yes');
 assert.deepEqual(calls[1].body,{action:'confirm',revision:'r1',seq:plan.seq,approval:'old',approvalGuard:'guard',
  module:'采集',version:'27B',indexes:[0,2],allModuleIndexes:[2],manual:{
   symptom:'查询失败',method:'核实系统时间',scope:'跨时区 <img src=x>',stage:'问题解决',allModules:true
  }});
 assert.match($('.receipt').textContent,/仅限采集[\s\S]*改善检索 · 全部业务[\s\S]*人工补充 · 全部业务/);
 assert.equal($('.receipt img'),null);
 await click('again');
 assert.equal($('[data-business="2"]').value,'all');
 assert.equal($('#business').value,'all');
});

test('逐条设置版本和业务，保存草稿后按原始下标提交，回执和返回核对保留各自范围',async t=>{
 const data=response({approval:'old',count:1});
 data.record.findings[0].take=true;
 data.record.findings[2].take=true;
 const {$,input,click,calls,card,mock}=await fixture(t,data,{lastStep:true});
 const first='[data-vrow="0"] [data-vscope]',third='[data-vrow="2"] [data-vscope]',manual='[data-vrow=""] [data-vscope]';
 assert.equal($('[data-vrow="1"]'),null);
 assert.deepEqual([...$(third).options].map(o=>o.textContent),['仅问题单版本（27B）','全部版本']);
 assert.equal($(third).value,'current');
 input('[data-business="0"]','all');
 input(third,'all');
 input(manual,'all');
 assert.match($('#selection').textContent,/2 条经验 · 其中 1 条适用全部业务 · 其中 1 条适用全部版本/);
 await click('previous');card(2);await click('edit');
 input('#draft','先关联采集资料');
 data.record.findings[2].draft='先关联采集资料';data.record.revision='r2';
 await click('save');await click('final');
 assert.equal(calls[1].method,'PUT');
 assert.deepEqual(calls[1].body.items[2],{draft:'先关联采集资料',take:true});
 assert.equal($(first).value,'current');
 assert.equal($(third).value,'all');
 assert.equal($(manual).value,'all');
 input('#symptom','查询失败');input('#method','核实系统时间');
 assert.match($('#selection').textContent,/3 条经验 · 其中 1 条适用全部业务 · 其中 2 条适用全部版本/);
 await click('finish');await click('no');
 assert.equal(calls.length,2);
 mock.error='提交失败';
 await click('finish');await click('yes');
 assert.equal($(third).value,'all');
 mock.error='';data.count=3;
 await click('finish');await click('yes');
 assert.deepEqual(calls[3].body,{action:'confirm',revision:'r2',seq:plan.seq,approval:'old',approvalGuard:null,
  module:'采集',version:'27B',indexes:[0,2],allModuleIndexes:[0],versionScopes:{2:'all'},
  manual:{symptom:'查询失败',method:'核实系统时间',scope:'',stage:'问题解决',versionScope:'all'}});
 assert.deepEqual([...$('.receipt').children].map(el=>el.querySelector('small').textContent),[
  '问题解决 · 补充排查规则 · 全部业务 · 27B','问题解决 · 改善检索 · 仅限采集 · 全部版本','问题解决 · 人工补充 · 仅限采集 · 全部版本'
 ]);
 await click('again');
 assert.equal($(third).value,'all');
 assert.equal($(manual).value,'all');
});

test('仅修改版本也提示放弃，未选建议、未填写的人工经验和还原为本单版本的选择均不扩大范围',async t=>{
 const data=response();
 data.record.findings[2].take=true;
 const {$,input,click,calls,action}=await fixture(t,data,{lastStep:true});
 input('[data-vrow="0"] [data-vscope]','all');
 await click('close');assert.ok(action('yes'));await click('no');
 input('#versionScope','all');
 input('[data-vrow="2"] [data-vscope]','all');
 assert.match($('#selection').textContent,/1 条经验 · 仅限采集 · 全部版本/);
 input('[data-vrow="2"] [data-vscope]','current');
 assert.match($('#selection').textContent,/1 条经验 · 仅限采集 · 27B/);
 await click('finish');
 assert.deepEqual(calls[1].body,{action:'confirm',revision:'r1',approval:null,approvalGuard:null,seq:plan.seq,
  indexes:[2],module:'采集',version:'27B'});
});

test('人工经验选择全部版本仍须补齐来源版本，跳过不提交范围，返回核对时保留输入',async t=>{
 const {$,input,click,calls,action,expectInvalid}=await fixture(t,response({record:null,version:''}),{lastStep:true});
 assert.equal($('#versionScope').options[0].textContent,'仅问题单版本');
 input('#versionScope','all');
 await click('close');assert.ok(action('yes'));await click('no');
 input('#symptom','统计错误');input('#method','核对时区');
 await expectInvalid('experienceVersion');
 input('#experienceVersion','MAE V100R027C10');
 assert.equal($('#versionScope').options[0].textContent,'仅问题单版本（27B）');
 assert.equal($('#versionScope').value,'all');
 await click('skip');
 assert.deepEqual(calls[1].body,{action:'skip',revision:null,seq:''});
 await click('again');
 assert.equal($('#versionScope').value,'all');
 await click('finish');
 assert.equal(calls[2].body.version,'27B');
 assert.deepEqual(calls[2].body.manual,{symptom:'统计错误',method:'核对时区',scope:'',stage:'问题解决',versionScope:'all'});
});

test('只有通用建议时忽略未选项和未使用的模块输入，改为混合录入后要求模块',async t=>{
 const {$,input,click,calls,expectInvalid}=await fixture(t,response({module:''}),{lastStep:true});
 assert.equal($('[data-business="2"]').selectedOptions[0].textContent,'指定模块');
 input('#experienceModule','无法确定');
 input('[data-business="0"]','all');input('[data-business="2"]','all');
 $('[data-choose="2"]').click();
 assert.equal($('#experienceModule').disabled,true);
 assert.match($('#selection').textContent,/1 条经验 · 全部业务 · 27B/);
 input('#symptom','任务异常');input('#method','检查时间');
 assert.equal($('#experienceModule').required,true);
 await expectInvalid('experienceModule');
 input('#symptom','');input('#method','');
 assert.equal($('#experienceModule').disabled,true);
 await click('finish');
 assert.deepEqual(calls[1].body,{action:'confirm',revision:'r1',seq:plan.seq,approval:null,approvalGuard:null,
  module:'',version:'27B',indexes:[2],allModuleIndexes:[2]});
});

test('历史单单独补充全部业务经验可省略模块，仍须校验版本，切换回指定模块可恢复输入',async t=>{
 const data=response({plans:[],record:null,module:'无法确定',version:''});
 const {$,input,click,calls,expectInvalid}=await fixture(t,data,{lastStep:true});
 input('#experienceModule','告警管理');input('#business','all');
 input('#symptom','记录重复');input('#method','检查去重条件');
 assert.equal($('#experienceModule').disabled,true);
 await expectInvalid('experienceVersion');
 input('#experienceVersion','MAE V100R027C10');
 input('#business','module');
 assert.equal($('#experienceModule').disabled,false);
 assert.match($('#selection').textContent,/仅限告警管理/);
 input('#business','all');
 await click('finish');
 assert.deepEqual(calls[1].body,{action:'confirm',revision:null,seq:'',approval:null,approvalGuard:null,
  module:'',version:'27B',indexes:[],manual:{symptom:'记录重复',method:'检查去重条件',scope:'',stage:'问题解决',allModules:true}});
});

test('全部业务保留原单已知模块，跳过时仍不提交范围或正文',async t=>{
 const {$,input,click,calls}=await fixture(t,response({record:null}),{lastStep:true});
 input('#business','all');
 assert.equal($('#experienceModule').readOnly,true);
 assert.equal($('#experienceModule').value,'采集');
 input('#symptom','任务异常');input('#method','核实时间');
 await click('skip');
 assert.deepEqual(calls[1].body,{action:'skip',revision:null,seq:''});
 assert.equal($('.receipt'),null);
 await click('again');await click('finish');
 assert.equal(calls[2].body.module,'采集');
 assert.equal(calls[2].body.manual.allModules,true);
});

test('首读失败或尚未返回时可以直接关闭，迟到响应不会重建已关闭的复盘',async t=>{
 const {window:w}=new JSDOM('<body></body>');
 t.after(()=>w.close());
 const host=w.document.body;
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
 w.fetch=async()=>{throw Error('接口未响应');};
 await openRetrospective(ticket,{host});
 assert.match(host.querySelector('#notice').textContent,/接口未响应/);
 host.querySelector('[data-act=close]').click();
 assert.equal(host.querySelector('dialog'),null);
 const pending=Promise.withResolvers();
 w.fetch=()=>pending.promise;
 const load=openRetrospective(ticket,{host});
 host.querySelector('[data-act=close]').click();
 pending.resolve({ok:true,json:async()=>response()});
 await load;
 assert.equal(host.querySelector('dialog'),null);
});

test('后台复盘可以逐级返回，同单重入只发一次，结果不覆盖编辑中的材料',async t=>{
 const statuses=[],onStatus=status=>statuses.push(status);
 const {w,host,$,input,click,mock,calls,data}=await fixture(t,response({record:null}),{onStatus});
 const pending=Promise.withResolvers();mock.hold=pending.promise;
 input('#solution','首次提交的材料');await click('generate');
 assert.equal($('#content').disabled,false);
 await click('source');input('#solution','返回后编辑的材料');await click('progress');
 assert.match($('.rv-state').textContent,/正在生成/);
 assert.match($('.rv-inputs').textContent,/首次提交/);
 assert.doesNotMatch($('.rv-inputs').textContent,/返回后编辑/);
 await click('close');
 assert.equal($('#content'),null);assert.equal(host.querySelector('#ixdialog').open,true);
 await openRetrospective(ticket,{host,onStatus});
 assert.match($('.rv-state').textContent,/正在生成/);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST']);
 host.querySelector('#iq-retrospective').dispatchEvent(new w.Event('cancel',{cancelable:true}));
 const editing=$('#solution');assert.equal(editing.value,'返回后编辑的材料');
 editing.focus();
 data.record={...response().record,manual:'首次提交的材料',mrs:[]};
 pending.resolve();await tick();
 assert.equal(w.document.activeElement,editing);assert.equal($('#solution').value,'返回后编辑的材料');
 assert.equal(statuses.at(-1),'done');assert.match($('#rvNote').textContent,/复盘已完成/);
 await click('report');assert.ok($('#queue'));await click('final');await click('previous');
 await click('source');assert.equal($('#solution').value,'返回后编辑的材料');
 assert.equal(calls.length,2);
});

function reviewing(){
 return response({busy:true,reviewing:{id:'r2',start:Date.now()-28000,plan,
  body:{urls:[url+4],seq:plan.seq,manual:'按平台时区查询',rootCause:'查询使用本地时区',revision:'r1'}}});
}

test('刷新后从服务端恢复本轮复盘和耗时，退出重入只读轮询至新报告',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const statuses=[],onStatus=status=>statuses.push(status);
 const {host,$,click,calls,data}=await fixture(t,reviewing(),{onStatus});
 assert.equal(statuses.at(-1),'working');assert.ok($('.rv-state'));
 assert.ok(Number($('#elapsed').textContent.match(/\d+/)[0])>=28);
 assert.match($('.rv-inputs').textContent,/延长等待/);
 assert.match($('.rv-inputs').textContent,/!4/);
 assert.match($('.rv-inputs').textContent,/按平台时区查询/);
 await click('close');await openRetrospective(ticket,{host,onStatus});
 assert.ok($('.rv-inputs'));
 data.busy=false;delete data.reviewing;
 Object.assign(data.record,{revision:'r2',solution:'本轮更新的结论'});
 t.mock.timers.tick(3100);await tick();
 assert.equal(statuses.at(-1),'done');assert.ok($('#queue'));
 assert.match($('.compare').textContent,/本轮更新的结论/);
 assert.ok(calls.length>=2&&calls.every(c=>c.method==='GET'));
});

test('恢复后轮询不覆盖正在编辑的材料，结束时版本未变可查看上次复盘',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {$,click,input,data,calls}=await fixture(t,reviewing());
 await click('source');input('#solution','编辑中的方案');
 t.mock.timers.tick(3100);await tick();
 assert.equal($('#solution').value,'编辑中的方案');
 data.busy=false;delete data.reviewing;
 t.mock.timers.tick(3100);await tick();
 assert.ok($('.rv-error'));assert.equal($('#solution').value,'编辑中的方案');
 assert.equal($('#links').value,url+4);assert.equal($('#rootCause').value,'查询使用本地时区');
 await click('report');assert.match($('.compare').textContent,/统一时间基准/);
 assert.ok(calls.every(c=>c.method==='GET'));
});

test('恢复时短暂断网可继续查询，其他操作产生的版本不能当作本次复盘结果',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {$,data,mock,calls}=await fixture(t,reviewing());
 mock.error='网络中断';
 t.mock.timers.tick(3100);await tick();
 assert.ok($('.rv-state'));assert.equal($('.rv-error'),null);
 mock.error='';data.busy=false;delete data.reviewing;
 data.record.revision='another-revision';
 t.mock.timers.tick(3100);await tick();
 assert.ok($('.rv-error'));assert.equal($('#queue'),null);
 assert.equal($('#solution').value,'按平台时区查询');
 assert.deepEqual(calls.map(c=>c.method),['GET','GET','GET']);
});

test('其他标签页提交复盘不替换本页草稿，连续离线后自动恢复同一轮结果',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {host,$,click,input,data,mock,calls}=await fixture(t);
 await click('source');input('#solution','本页未提交');await click('close');
 Object.assign(data,reviewing());
 await openRetrospective(ticket,{host});
 assert.match($('.rv-inputs').textContent,/按平台时区查询/);
 await click('source');assert.equal($('#solution').value,'本页未提交');
 await click('progress');
 mock.error='离线';
 for(const delay of [3100,3100,6100]){
  t.mock.timers.tick(delay);await tick();
  assert.ok($('.rv-state'));
 }
 mock.error='';data.busy=false;delete data.reviewing;
 data.record.revision='r2';
 t.mock.timers.tick(9100);await tick();
 assert.ok($('#queue'));
 await click('source');assert.equal($('#solution').value,'本页未提交');
 assert.ok(calls.every(c=>c.method==='GET'));
});

test('其他任务的复盘材料不出现在当前任务，普通忙碌状态也不显示生成进度',async t=>{
 const {$,action,click,host,data}=await fixture(t,reviewing(),{seq:old.seq,lastStep:true});
 assert.equal(action('source'),null);assert.equal($('.rv-inputs'),null);
 assert.doesNotMatch($('#content').textContent,/按平台时区查询/);
 await click('close');delete data.reviewing;
 await openRetrospective(ticket,{host});
 assert.equal($('#elapsed'),null);assert.equal(action('generate'),null);
 assert.ok($('#content [role=status]'));
});

test('离开后失败仅保留本单输入，支持手工重试，删除后不保留旧材料',async t=>{
 const statuses=[],onStatus=phase=>statuses.push(phase);
 const {host,$,input,click,mock,calls,data}=await fixture(t,response({record:null}),{onStatus});
 const pending=Promise.withResolvers();mock.hold=pending.promise;
 input('#solution','按批次匹配');await click('generate');await click('close');
 mock.error='读取失败 <img src=x>';pending.resolve();await tick();
 assert.equal($('#content'),null);assert.equal(statuses.at(-1),'failed');
 mock.error='';mock.hold=null;
 await openRetrospective({...ticket,id:'LOCAL000002'},{host});assert.equal($('#solution').value,'');await click('close');
 await openRetrospective(ticket,{host,onStatus});
 assert.match($('.rv-error').textContent,/读取失败/);assert.equal($('img'),null);
 assert.equal($('#solution').value,'按批次匹配');
 data.record={...response().record,manual:'按批次匹配',mrs:[]};await click('generate');
 assert.ok($('#queue'));assert.equal(calls.filter(c=>c.method==='POST').length,2);
 await click('source');input('#solution','未提交的材料');await click('close');
 openRetrospective.forget(ticket.id,host.ownerDocument);
 await openRetrospective(ticket,{host});await click('source');assert.equal($('#solution').value,'按批次匹配');
});

test('从确认入口重入时等本次生成完成，其他任务不能选入本次的建议',async t=>{
 const {host,$,input,click,mock,calls,data}=await fixture(t,response({record:null}));
 const pending=Promise.withResolvers();mock.hold=pending.promise;
 input('#solution','按本轮任务匹配');await click('generate');await click('close');
 await openRetrospective(ticket,{host,seq:old.seq,lastStep:true});
 assert.ok($('.rv-state'));assert.equal($('[data-choose]'),null);
 data.record=response().record;pending.resolve();await tick();
 assert.ok($('#method'));assert.equal($('[data-choose]'),null);
 assert.equal(calls.filter(c=>c.method==='POST').length,1);
});

test('已存的旧待核实项仅折叠完全相同的记录，证据不同保留，选择仍按原始下标',async t=>{
 const data=response(),hold=data.record.findings[1];
 data.record.findings=[hold,{...hold},{...hold,evidence:'另一条证据'},finding];
 const {card,$,click,calls}=await fixture(t,data);
 assert.equal($('#queue').querySelectorAll('.item').length,3);
 assert.equal($('[data-idx="1"]'),null);
 assert.match($('[data-idx="0"] small').textContent,/1\/3/);
 assert.match($('[data-idx="2"] small').textContent,/2\/3/);
 card(2);await click('proof');assert.match($('#detail .note').textContent,/另一条证据/);
 card(3);await click('accept');
 assert.deepEqual(calls[1].body.items.map(i=>i.take),[false,false,false,true]);
});

test('待核实显示原文和单独的核实原因，优先概括可收录的建议',async t=>{
 const data=response();
 data.record.findings=[{...finding,kind:'保留待核实项',originalKind:'补充知识',pendingReason:'请核对 <img src=x>',
  headline:'需要验证的假设',why:'推断的依据',draft:'逐一比对各个响应分支'},{...finding,contextNote:'只有修复证据'}];
 const {$,action,card,click}=await fixture(t,data);
 assert.match($('.focus').textContent,/核对时区/);assert.doesNotMatch($('.focus').textContent,/假设/);
 assert.equal($('[data-idx="1"]').getAttribute('aria-pressed'),'true');
 card(0);assert.match($('.rv-pending').textContent,/补充知识.*待核实.*请核对/);
 assert.match($('#detail').textContent,/推断的依据/);assert.match($('#detail').textContent,/逐一比对/);
 assert.equal($('img'),null);assert.equal(action('accept'),null);
 card(1);assert.match($('#detail').textContent,/只有修复证据/);
 await click('final');assert.equal($('[data-choose="0"]'),null);assert.ok($('[data-choose="1"]'));
});

test('另一任务生成失败后仍按当前入口的任务确认，不显示旧任务报告或重试材料',async t=>{
 const {host,$,action,input,click,mock,calls}=await fixture(t);
 await click('source');input('#solution','第一项任务的私有材料');await click('generate');
 const held=Promise.withResolvers();mock.hold=held.promise;
 await click('yes');await click('close');
 await openRetrospective(ticket,{host,seq:old.seq,lastStep:true});
 assert.ok($('.rv-state'));assert.equal(action('source'),null);
 assert.doesNotMatch($('#content').textContent,/第一项任务的私有材料/);
 const fetch=host.ownerDocument.defaultView.fetch;
 host.ownerDocument.defaultView.fetch=(url,opts)=>{mock.error='';return fetch(url,opts);};
 mock.error='生成失败';held.resolve();await tick();
 assert.equal(calls.at(-1).path,api+'?seq='+old.seq);
 assert.ok($('#method'));assert.equal($('[data-choose]'),null);
 await click('skip');assert.equal(calls.at(-1).body.seq,old.seq);
});

test('已有手动经验没保存时后台生成仍可返回，放弃前提示并允许继续填写',async t=>{
 const {action,$,input,click,mock,data}=await fixture(t,response({record:null}),{lastStep:true});
 input('#symptom','连续查询结果不一致');input('#method','核对两次查询条件');await click('previous');
 input('#solution','改为按任务编号查询');
 const held=Promise.withResolvers();mock.hold=held.promise;
 await click('generate');await click('close');assert.ok(action('yes'));await click('no');
 data.record=response().record;delete data.record.plan;held.resolve();await tick();
 await click('final');assert.equal($('#method').value,'核对两次查询条件');
});

test('结果页可直接重新复盘，只发送上次提交材料；修改中的材料保留，重入及重复点击不再提交',async t=>{
 const data=response({approval:'recorded',count:1});
 const rootCause='查询用了本地时区',manual='按平台时区查询';
 data.record.mrs.push({...data.record.mrs[0],url:url+4,iid:4});
 Object.assign(data.record,{rootCause,manual});
 const {host,$,input,action,click,calls,mock}=await fixture(t,data);
 assert.match($('.rv-original .usertext').textContent,/超时\n延长等待/);
 assert.equal(action('source').textContent,'修改材料');
 assert.equal(action('rerun').textContent,'重新复盘');
 assert.equal(action('replay').textContent,'重新验证');
 await click('source');
 input('#plan',old.seq);input('#links',url+7);input('#rootCause','未提交的根因');input('#solution','未提交的方案');
 await click('report');await click('rerun');
 assert.match($('.prompt').textContent,/未提交的材料会保留/);
 assert.match($('.prompt').textContent,/已录入的经验保持不变/);
 await click('no');assert.equal(calls.length,1);
 const hold=Promise.withResolvers();mock.hold=hold.promise;
 await click('rerun');const yes=action('yes');
 await click('yes');yes.click();await tick();
 assert.equal(action('rerun'),null);
 assert.match($('.rv-inputs').textContent,/按平台时区查询/);
 assert.doesNotMatch($('.rv-inputs').textContent,/未提交的/);
 assert.deepEqual(calls.slice(1),[{method:'POST',path:api,body:{urls:[url+3,url+4],seq:plan.seq,revision:'r1',manual,rootCause}}]);
 await click('close');
 await openRetrospective(ticket,{host});
 assert.ok($('.rv-state'));assert.equal(calls.length,2);
 data.record.revision='r2';hold.resolve();await tick();
 assert.ok($('#queue'));await click('source');
 assert.equal($('#plan').value,old.seq);assert.equal($('#links').value,url+7);
 assert.equal($('#rootCause').value,'未提交的根因');assert.equal($('#solution').value,'未提交的方案');
 assert.equal(calls.length,2);
});

test('仅有正确方案也能直接重新复盘，取消或失败不丢草稿，失败后可按最新修订重试',async t=>{
 const data=response({plans:[]});
 const manual='核对两轮任务标识';
 Object.assign(data.record,{mrs:[],manual,plan:undefined});
 const {input,$,click,calls,mock}=await fixture(t,data);
 await click('edit');input('#draft','保留这条修改');
 await click('rerun');assert.match($('.prompt').textContent,/尚未保存的建议修改/);
 await click('no');assert.equal($('#draft').value,'保留这条修改');
 mock.error='读取失败';await click('rerun');await click('yes');
 assert.deepEqual(calls[1],{method:'POST',path:api,body:{seq:'',urls:[],manual,revision:'r1'}});
 assert.match($('.rv-error').textContent,/读取失败/);assert.equal($('#solution').value,manual);
 await click('report');assert.equal($('#draft').value,'保留这条修改');
 mock.error='';data.record.revision='r2';data.record.findings[0].draft='保留这条修改';
 await click('save');data.record.revision='r3';await click('rerun');await click('yes');
 assert.equal(calls[3].body.revision,'r2');
 assert.ok($('#queue'));
});

test('原分析已失效时不会无声切换到无原方案重跑',async t=>{
 const {click,calls,$}=await fixture(t,response({plans:[old],stale:true}));
 await click('rerun');
 assert.match($('#toast').textContent,/原分析已失效/);
 assert.equal(calls.length,1);
});

test('本页发起后按轮次增量读取，关闭重入不重发，完成后可核对报告时间与对应的执行记录',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {w,host,$,click,input,calls,data,mock}=await fixture(t,response({record:null}));
 const pending=Promise.withResolvers(),start=Date.now()-4000;
 const fetch=w.fetch,progress=[],events=[
  {kind:'代码',title:'读取 Query.java',summary:'预读',at:start},
  {kind:'日志',title:'搜索 Timeout',summary:'补查',at:start}
 ];
 mock.hold=pending.promise;
 w.fetch=async(path,options)=>{
  if(!path.startsWith(api+'/progress?'))return fetch(path,options);
  const after=progress.length;
  progress.push([path,options.method]);
  return {ok:true,json:async()=>({busy:true,reviewing:{id:'r2',start,after,events:events.slice(after,after+1)}})};
 };
 input('#solution','按任务发生时间检索');await click('generate');
 t.mock.timers.tick(1050);await tick();
 assert.match($('.rv-feed-scroll').textContent,/读取 Query.java/);
 await click('close');
 t.mock.timers.tick(1050);await tick();
 await openRetrospective(ticket,{host});
 assert.equal($('.rv-feed-scroll').childElementCount,2);
 assert.match($('.rv-feed-scroll').textContent,/搜索 Timeout/);
 assert.deepEqual(progress,[[api+'/progress?seq='+plan.seq,'GET'],[api+'/progress?seq='+plan.seq+'&id=r2&after=1','GET']]);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST']);
 data.record={...response().record,revision:'r2',manual:'按任务发生时间检索',mrs:[],created:new Date().toISOString(),activity:{id:'r2',start,events}};
 pending.resolve();await tick();
 assert.match($('#meta').textContent,/复盘生成于/);
 await click('source');input('#solution','正在编辑的下一轮内容');await click('report');
 await click('history');
 assert.match($('.rv-inputs').textContent,/按任务发生时间检索/);
 assert.doesNotMatch($('.rv-inputs').textContent,/正在编辑/);
 assert.match($('.rv-feed-foot').textContent,/已完成.*2 条/);
 await click('report');await click('source');
 assert.equal($('#solution').value,'正在编辑的下一轮内容');
 t.mock.timers.tick(4000);await tick();assert.equal(progress.length,2);
});

test('刷新后按生成编号认领结果，编辑过的草稿也能辨认同一轮，结论相同时同时显示两次时间',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const initial=reviewing(),{id,start}=initial.reviewing;
 initial.reviewing.events=[{kind:'MR',at:start,title:'读取修复 MR !4',summary:'group/repo'}];
 const {w,$,data,calls}=await fixture(t,initial);
 assert.match($('.rv-feed-scroll').textContent,/读取修复 MR !4/);
 const fetch=w.fetch,paths=[];
 w.fetch=async(path,options)=>{
  if(!path.startsWith(api+'/progress?'))return fetch(path,options);
  paths.push(path);return {ok:true,json:async()=>({busy:false})};
 };
 Object.assign(data.record,{revision:'edited',activity:{id,start,events:data.reviewing.events},
  created:'2026-12-22T03:00:00Z',sameAsPrevious:true,previousTime:'2026-12-12T03:00:00Z'});
 data.busy=false;delete data.reviewing;
 t.mock.timers.tick(1050);await tick();
 assert.deepEqual(paths,[api+'/progress?seq='+plan.seq+'&id=r2&after=1']);
 assert.ok(calls.every(c=>c.method==='GET'));
 assert.match($('#meta').textContent,/复盘生成于 2026-12-2/);
 assert.match($('#notice').textContent,/本次已重新生成，结论和建议与上次相同。上次生成于 2026-12-1/);
});

test('重新打开时区分最近失败和上次成功，失败不展示相同结论提示，旧版不会虚构记录',async t=>{
 const data=response({lastFailure:{id:'r2',seq:plan.seq,start:Date.parse('2026-12-22T03:00:00Z'),reason:'失败 <img src=x>'}});
 Object.assign(data.record,{created:'2026-12-12T03:00:00Z',sameAsPrevious:true,previousTime:'2026-12-05T03:00:00Z'});
 const {$,click,action,host}=await fixture(t,data);
 assert.match($('#notice').textContent,/2026-12-2.*复盘失败.*显示上次成功的报告，生成于 2026-12-1/);
 assert.equal($('img'),null);assert.doesNotMatch($('#notice').textContent,/结论和建议与上次相同/);
 assert.equal(action('history'),null);
 await click('close');
 data.record.activity={id:'r1',start:Date.parse(data.record.created)-5000,events:[{kind:'代码',title:'上次读取',at:Date.parse(data.record.created),summary:'old.java'}]};
 await openRetrospective(ticket,{host});
 assert.match(action('history').textContent,/上次执行记录/);
 await click('history');assert.match($('.rv-feed-scroll').textContent,/old.java/);
 await click('report');assert.match($('#notice').textContent,/复盘失败/);
 data.record.revision='edited';data.record.findings[0].take=true;
 await click('accept');assert.ok($('#notice .rv-error'));
 await click('close');data.record=null;
 await openRetrospective(ticket,{host});
 assert.match($('.rv-error').textContent,/复盘失败/);
 assert.doesNotMatch($('.rv-error').textContent,/材料已保留/);
 assert.equal(action('history'),null);assert.equal(action('report'),null);
});
