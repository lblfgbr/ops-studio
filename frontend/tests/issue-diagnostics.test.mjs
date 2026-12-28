import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import metadata from '../../package.json' with {type:'json'};
import {issueDiagnostics as diagnostics} from '../src/issue-diagnostics.js';

const context={id:'DTS2026121512345',seq:'ba9876543210'};
const run={
 ...context,state:'UT 失败',step:2,attempt:2,plan:{version:3},repo:'java-demo',branch:'release/27A',
 created:'2026-12-15T01:22:20Z',
 diagnostic:{at:'2026-12-15T01:23:17Z',code:'UT_CASE_FAILED',stage:'补充并运行 UT',tool:'mvn',operation:'定向 UT',
  exitCode:1,reason:'定向 UT 失败，退出码 1',hint:'测试用例失败',
  reports:[{label:'定向 UT',tests:5,passed:2,failures:1,errors:1,skipped:1,missing:1}]}
};
function render(t,html){
 const dom=new JSDOM('<main>'+html+'</main>');
 t.after(()=>dom.window.close());
 const doc=dom.window.document,field=doc.querySelector('textarea');
 assert.ok(field?.readOnly);
 return {doc,field,text:field.value,button:doc.querySelector('[data-issue-copy]')};
}

test('诊断卡使用真实测试统计、阶段、时间和应用版本，预览与复制内容一致',async t=>{
 const {doc,button,text}=render(t,diagnostics.run(run));
 assert.ok(text.includes('Ops Studio V'+metadata.version));
 for(const item of ['DTS2026121512345','任务 #ba9876543210','第 2 次尝试','修复方案　V3','java-demo','release/27A',
   '异常时间　2026-12-15 09:23:17 +08:00','第 3 / 5 步','测试用例失败','UT_CASE_FAILED','退出码 1',
   '通过 2/5，失败 1，错误 1，跳过 1，缺少 1 个测试文件的通过记录','未推送'])assert.ok(text.includes(item),item);
 assert.doesNotMatch(text,/全量回归|NullPointerException/);
 assert.equal(button.type,'button');
 let sent;
 doc.defaultView.navigator.clipboard={writeText:value=>{sent=value;}};
 await diagnostics.copy(button);
 assert.equal(sent,text);
 assert.match(doc.querySelector('[role=status]').textContent,/已复制/);
 assert.equal(doc.querySelector('details').open,false);
});

test('只读方案区分字段超限、格式、模型长度和分段原因，兼容旧任务',t=>{
 for(const [reason,advice] of [
  ['Agent 修正格式后仍字段 cause 超过 600 字上限。','cause 只写根因和触发条件'],
  ['Agent 修正格式后仍字段 cause 超过 4000 字上限，字段 solution 超过 4000 字上限。','精简超长字段'],
  ['Agent 修正格式后仍字段 solution 超过 4000 字上限，字段 risks 超过 600 字上限。','修复方案放入 solution'],
  ['Agent 重新生成后仍未返回完整的 JSON 对象，请检查模型的结构化输出和输出长度限制','检查 Agent 的结构化输出和结束原因'],
  ['Agent 修正格式后仍未返回完整的 JSON 对象，内容在结束前中断。','检查 Agent 的结构化输出和结束原因'],
  ['Agent 回复达到模型输出长度上限，未采用不完整的方案。','提高模型的最大输出 Token'],
  ['Agent 分段方案第 2 段与文件清单不一致，未采用部分修改。','核对单仓修改范围和文件清单']
 ]){
  const diagnostic={code:'ANALYSIS_FAILED',stage:'只读分析',reason};
  const {doc,text}=render(t,diagnostics.run({...context,step:1,state:'失败',diagnostic}));
  assert.ok(doc.querySelector('.issue-diagnostic').textContent.includes(advice));
  assert.ok(text.includes(reason)&&text.includes(advice));
  assert.doesNotMatch(text,/核对仓库、分支与工作区/);
 }
});

test('多仓基线变化保留实际仓名，诊断卡、诊断复制及排查复制使用同一原因',async t=>{
 const reason='FMEMateWebsite 远端目标分支已变化，请重新发起分析';
 const task={...context,state:'失败',step:1,repo:'FMEMateService',repositories:['FMEMateWebsite','FMEMateService'],
  branch:'master',plan:{version:1},diagnostic:{stage:'修改代码',code:'REPAIR_FAILED',reason}};
 const {doc,text,button}=render(t,diagnostics.run(task)+diagnostics.inputs(task,{title:'标题'}));
 assert.equal(doc.querySelector('.issue-diagnostic p').textContent,reason);
 assert.ok(text.includes('仓库　FMEMateService')&&text.includes('原因　'+reason+'\n'));
 const copied=[];
 doc.defaultView.navigator.clipboard={writeText:v=>copied.push(v)};
 await diagnostics.copy(button);
 await diagnostics.copyReport(doc.querySelector('[data-issue-report-copy]'));
 assert.equal(copied[0],text);
 assert.ok(copied[1].startsWith(text));
 assert.ok(diagnostics.run({...task,diagnostic:undefined,message:reason}).includes(reason));
 const message='FMEMateService 工作区有其他改动，请重新发起分析';
 assert.ok(diagnostics.run({...task,repositories:undefined,diagnostic:undefined,message}).includes(message));
});

test('仓库错误只接受本任务的固定原因，不放宽一般消息、路径或凭据过滤',()=>{
 const reason='远端目标分支已变化，请重新发起分析';
 const task={...context,state:'失败',step:1,repo:'Service',repositories:['Service','Website']};
 for(const message of ['Other '+reason,'website '+reason,'website '+reason+'，额外信息','Website '+reason+'\n',
  'Website 其他原因','Website '+reason+' Bearer secret','Website '+reason+'\n原始日志']){
  assert.match(diagnostics.run({...task,message}),/任务未完成/);
 }
 for(const name of ['private-key','w0056789','1234567','demo-token','example/path','a..b','example.']){
  const failed={...task,repositories:[name,task.repo],message:name+' '+reason};
  const html=diagnostics.run(failed)+diagnostics.inputs(failed,{title:'标题'});
  assert.ok(html.includes('原因　'+reason));
  assert.ok(!html.includes(name));
 }
 assert.doesNotMatch(diagnostics.error(Error('Website '+reason),task),/Website/);
});

test('只读分析的范围错误按实际原因给出建议，复制时不为旧任务补造修改项',async t=>{
 const task={...context,state:'失败',step:1,review:true};
 const reason='修改超出工作区范围',diagnostic={code:'ANALYSIS_FAILED',stage:'只读分析',reason};
 const impact='方案未写入工作区。本次未提交、未推送、未创建 MR。';
 const next='请核对目标仓库，使用仓库内的相对路径后重新分析。';
 for(const detail of ['修改超出源码或测试范围',reason,reason+'，方案第 2 项包含不安全的路径段，请核对仓库相对路径']){
  const {doc,text,button}=render(t,diagnostics.run({...task,diagnostic:{...diagnostic,reason:detail}}));
  assert.deepEqual([...doc.querySelectorAll('dd')].map(el=>el.textContent),[impact,next]);
  assert.doesNotMatch(text,/仅修改 Java|website|新增独立测试/);
  assert.ok(text.includes('原因　'+detail+'\n操作结果　'+impact+'\n建议　'+next));
  if(detail===reason)assert.doesNotMatch(text,/方案第|配置|异常时间|退出码/);
  let sent;
  doc.defaultView.navigator.clipboard={writeText:value=>{sent=value;}};
  await diagnostics.copy(button);
  assert.equal(sent,text);
 }
 for(const other of [{code:'REPAIR_FAILED'},{reason:'Pi 未输出修复方案'},{reason:reason+'，private/path'}]){
  const html=diagnostics.run({...task,diagnostic:{...diagnostic,...other}});
  assert.doesNotMatch(html,/未写入工作区|使用仓库内的相对路径|private/);
 }
});

const correction={repository:'Website',path:'src/i18n/zh.json',key:'/license/expired',index:3,line:12,attempts:0,
 cause:'请保留国际化资源原有的 Unicode 转义编码'};
const waiting={...context,review:true,step:1,state:'等待补充',branch:'master',repositories:['Service','Website'],
 diagnostic:{code:'ANALYSIS_FAILED',stage:'只读分析',correction}};

test('跨仓修正诊断只使用出错仓库的资源位置，保留上一版确认提示和实际纠正次数',t=>{
 const task={...waiting,state:'待确认',repo:'Service',plan:{version:3}};
 const {text}=render(t,diagnostics.run(task));
 assert.match(text,/仓库　Website/);
 assert.match(text,/文件　src\/i18n\/zh\.json\n第 3 处修改 · 资源键 \/license\/expired · 第 12 行\n未自动纠正/);
 assert.match(text,/下方仍为方案 V3，确认仅对该版本生效/);
 assert.doesNotMatch(text,/Service|V4|已自动纠正/);
 const fault={cause:'原代码片段在文件中出现多次，无法确定替换位置',attempts:1,matches:9999};
 const run={...waiting,diagnostic:{...waiting.diagnostic,correction:fault}};
 assert.match(render(t,diagnostics.run(run)).text,/匹配 至少 9999 处\n已自动纠正 1 次/);
});

test('修正诊断屏蔽越界路径、敏感资源键、其他仓库和原始输出',()=>{
 for(const data of [{repository:'Other'},{path:'../zh.json'},{path:'C:\\Users\\dev\\zh.json'},
  {path:'src/账号.json'},{path:'data/session-key.json'},{key:'/home/user'},{key:'db.password'},{key:'secret'}]){
  const fault={...correction,...data,lastError:'Bearer secret',cause:'密码：示例明文'};
  const diagnostic={...waiting.diagnostic,correction:fault,reason:'示例明文',hint:'https://private.example/'};
  const html=diagnostics.run({...waiting,diagnostic});
  assert.match(html,/方案待修正/);
  assert.doesNotMatch(html,/资源键|示例明文|Bearer|secret|private|账号|session-key|Users|Other/);
  if(!data.key)assert.doesNotMatch(html,/文件　|第 12 行|zh\.json/);
 }
});

test('只有仍可讨论且带有效修正记录的任务才展示待修正卡',()=>{
 for(const change of [{state:'分析中'},{state:'待确认'},{plan:{version:1}},{step:2},{review:false},{superseded:true},
  {diagnostic:{...waiting.diagnostic,correction:null}},{diagnostic:{...waiting.diagnostic,code:'REPAIR_FAILED'}},
  {diagnostic:{...waiting.diagnostic,correction:{...correction,attempts:3}}}]){
  assert.equal(diagnostics.run({...waiting,...change}),'');
 }
 assert.match(diagnostics.run({...waiting,state:'失败'}),/只读分析失败/);
});

test('旧任务不补造失败时间、工具信息或测试统计，未失败的任务无卡片',t=>{
 for(const state of ['已创建 MR','待确认','已暂缓','排队中','执行中','分析中'])assert.equal(diagnostics.run({...run,state}),'');
 assert.equal(diagnostics.run({state:'已中断',superseded:true,message:'目标分支已更换，旧方案已失效，未执行修复'}),'');
 assert.match(diagnostics.run({...run,superseded:true}),/UT_CASE_FAILED/);
 const {text}=render(t,diagnostics.run({...run,diagnostic:undefined,step:1,state:'失败',review:true,plan:null,
  message:'Pi 未输出修复方案，请检查 Pi CLI 的登录状态和默认模型'}));
 assert.match(text,/只读分析与方案/);
 assert.match(text,/Agent 未输出修复方案，请检查 Agent 的登录状态和默认模型/);
 assert.match(text,/任务创建时间　2026-12-15 09:22:20/);
 assert.doesNotMatch(text,/异常时间|退出码|测试用例失败|全量回归/);
});

test('新旧分析错误统一显示 Agent，复制保留用户原文和路径，工具标识仍受白名单限制',async t=>{
 for(const name of ['Pi','Agent']){
  const diagnostic={code:'ANALYSIS_FAILED',stage:name+' 分析',tool:'pi',operation:name+' 定位并生成修改',
   reason:name+' 未生成修改',hint:'模型上下文不足',candidates:[{repository:'Demo',path:'src/Pi.java'}]};
  const task={...context,state:'失败',step:1,repo:'Demo',diagnostic};
  const input={title:'Pi 取值问题',detail:'Pi CLI 用户原文',note:'修改 src/Pi.java'};
  const {doc,text,button}=render(t,diagnostics.run(task)+diagnostics.inputs(task,input));
  assert.match(text,/Agent 分析失败/);
  assert.match(text,/Agent 未生成修改\nAgent · Agent 定位并生成修改/);
  assert.match(diagnostics.run({...task,diagnostic:{...diagnostic,candidates:[]}}),/在 Agent 中选择/);
  assert.doesNotMatch(doc.querySelector('.issue-diagnostic').textContent,/\bpi\b|CLI/i);
  const report=doc.querySelector('.issue-inputs textarea').value;
  assert.ok(report.startsWith(text));
  for(const part of [...Object.values(input),'Demo/src/Pi.java'])assert.ok(report.includes(part),part);
  const copied=[];
  doc.defaultView.navigator.clipboard={writeText:value=>copied.push(value)};
  await diagnostics.copy(button);
  await diagnostics.copyReport(doc.querySelector('[data-issue-report-copy]'));
  assert.deepEqual(copied,[text,report]);
  assert.equal(diagnostic.tool,'pi');
  assert.equal(diagnostic.stage,name+' 分析');
  const untrusted={...diagnostic,tool:'pi-private',reason:name+' 凭据为 private'};
  assert.doesNotMatch(diagnostics.run({...task,diagnostic:untrusted}),/private|凭据为/);
 }
});

test('区分服务中断、本地提交结果未明及远端结果待核对，不声称已推送',t=>{
 const {text}=render(t,diagnostics.run({...context,step:4,state:'待核对',
  diagnostic:{code:'MR_RESULT_UNKNOWN',hint:'命令执行超时',timedOut:true,tool:'codehub-cli'}}));
 assert.match(text,/命令执行超时/);
 assert.match(text,/MR_RESULT_UNKNOWN/);
 assert.match(text,/先在 CodeHub/);
 assert.match(text,/请勿重复推送或创建 MR/);
 assert.doesNotMatch(text,/已推送|已创建 MR|未创建 MR|未推送/);
 assert.match(diagnostics.run({...context,state:'失败',step:3}),/核对本地是否已提交/);
 assert.match(diagnostics.run({...context,state:'已中断',step:1}),/TASK_INTERRUPTED/);
});

test('MR 配置失败的简版和排查信息都标明原 MR 与失败步骤，仅允许已知人员角色',t=>{
 const setup={...context,step:4,state:'失败',mrRetry:true,iid:'821',url:'https://private.example/merge_requests/821',
  diagnostic:{stage:'完善 MR 信息',code:'MR_SETUP_FAILED',tool:'codehub-cli',exitCode:1}};
 for(const [role,key] of [['合并人','assignees'],['审核人','approvers'],['检视人','reviewers']]){
  const label='配置 MR '+role;
  setup.diagnostic.operation=label;
  setup.diagnostic.reason=label+'失败，退出码 1';
  const {doc,text}=render(t,diagnostics.run(setup)+diagnostics.inputs(setup,{title:'原始标题'}));
  assert.equal(doc.querySelector('.is-uncertain'),null);
  assert.ok(doc.querySelector('.issue-inputs textarea').value.startsWith(text));
  for(const part of ['MR_SETUP_FAILED','第 5 / 5 步',label+'（'+key+'）','退出码 1','已推送','MR !821 已创建','重试当前步骤','应用最新人员配置','不重跑 Agent'])assert.ok(text.includes(part),part);
  assert.doesNotMatch(text,/结果待核对|未提交|未推送|未创建|private|原始标题/);
 }
 setup.mrRetry=false;
 setup.diagnostic.operation='配置 MR 合并人（user@private.example）';
 const legacy=render(t,diagnostics.run(setup)).text;
 assert.match(legacy,/旧任务未保存人员配置，请应用最新人员配置/);
 assert.doesNotMatch(legacy,/重试当前步骤|private/);
 const unknown=render(t,diagnostics.run({...setup,state:'待核对',diagnostic:{code:'MR_RESULT_UNKNOWN'}})).text;
 assert.match(unknown,/远端结果待核对/);
 assert.doesNotMatch(unknown,/已推送|应用最新人员配置|重试当前步骤/);
});

test('自动核对进度与原诊断同时保留，暂停和只读状态按记录展示，过滤最近错误中的敏感内容',t=>{
 const setup={...context,state:'失败',step:4,iid:'821',
  diagnostic:{code:'MR_SETUP_FAILED',operation:'配置 MR 合并人',reason:'配置 MR 合并人失败，退出码 1'}};
 const status=mrRecovery=>{
  const r={...setup,mrRecovery};
  const {doc,text}=render(t,diagnostics.run(r)+diagnostics.inputs(r,{title:'单据标题'}));
  assert.ok(doc.querySelector('.issue-inputs textarea').value.startsWith(text));
  assert.match(text,/配置 MR 合并人失败，退出码 1/);
  return text;
 };
 assert.doesNotMatch(status(undefined),/自动核对|60 秒/);
 assert.doesNotMatch(status({attempts:'1',paused:false}),/自动核对|60 秒/);
 const waiting=status({attempts:0,paused:false});
 assert.match(waiting,/每 60 秒核对一次，最多 3 次。已核对 0 \/ 3 次/);
 assert.match(waiting,/使用当前仓库的人员配置/);
 assert.doesNotMatch(waiting,/重试当前步骤|不会自动重试/);
 const read=status({attempts:1,paused:false,readOnly:true,lastError:'连接超时'});
 assert.match(read,/已核对 1 \/ 3 次.*连接超时.*仅核对远端状态/);
 assert.doesNotMatch(read,/补齐|使用当前仓库/);
 const paused=status({attempts:3,paused:true,lastError:'认证失败或权限不足'});
 assert.match(paused,/已暂停.*3 \/ 3 次.*权限不足/);
 assert.doesNotMatch(paused,/每 60 秒/);
 assert.doesNotMatch(status({attempts:1,paused:true,lastError:'user x0000012 token=SECRET'}),/SECRET|x0000012/);
 for(const r of [{...setup,state:'待核对'},{...setup,state:'失败',step:1},{...setup,superseded:true}]){
  assert.doesNotMatch(diagnostics.run({...r,mrRecovery:{attempts:1,paused:false}}),/每 60 秒/);
 }
});

test('复制内容排除请求参数、命令输出、原始单据、附加要求、工号及不可信字段',t=>{
 const secret='w00789509',payload='</textarea><img src=x onerror=alert(1)>';
 const html=diagnostics.run({...run,source:'master_'+secret+'_'+run.id,dir:'/Users/'+secret,repo:'sdk-123',
  branch:'hotfix/'+secret,note:'补充要求原文',title:'单据标题',message:'Bearer not-for-copy',
  diagnostic:{...run.diagnostic,reason:'Key=sk-private',hint:'密钥为测试',stage:payload,operation:payload,code:payload,tool:payload,
   reports:[{...run.diagnostic.reports[0],label:payload}]}
 });
 assert.doesNotMatch(html,/w00789509|sdk-123|补充要求原文|单据标题|not-for-copy|sk-private|密钥为测试|onerror/);
 const e=diagnostics.http('Authorization: Bearer secret','GET','/api/issues?token=secret',500);
 const {text}=render(t,diagnostics.error(e,{action:'刷新问题单列表',id:payload}));
 assert.match(text,/GET · \/api\/issues · HTTP 500/);
 assert.doesNotMatch(text,/secret|token|onerror/);
 assert.doesNotMatch(diagnostics.error(diagnostics.http('读取失败','GET','https://internal.example/private',502)),/internal|private/);
});

test('网络中断或异常响应保留请求位置，写操作提示先核对，校验拒绝不暗示远端写入',t=>{
 for(const [status,code] of [[0,'NETWORK_ERROR'],[200,'RESPONSE_INVALID'],[503,'HTTP_503']]){
  const err=diagnostics.http(undefined,'POST','/api/issues/runs/'+context.seq+'/approve',status);
  const {text}=render(t,diagnostics.error(err,{action:'更新修复方案',...context}));
  assert.ok(text.includes(code));
  assert.ok(text.includes('/api/issues/runs/'+context.seq+'/approve'));
  assert.match(text,/结果尚未确认，系统不会自动重试/);
  if(!status)assert.doesNotMatch(text,/HTTP 0/);
 }
 const err=diagnostics.http('目标分支未变化，无需重新分析','PUT','/api/issues/'+context.id+'/target',409);
 const {text}=render(t,diagnostics.error(err,{action:'修改目标分支'}));
 assert.match(text,/目标分支未变化，无需重新分析/);
 assert.match(text,/HTTP_409/);
 assert.doesNotMatch(text,/结果待核对/);
 assert.match(diagnostics.error(Error('查无此单'),{action:'按单号抓取',id:context.id}),/查无此单/);
});

test('本地单诊断保留合法单号和接口，排除参数与非本地编辑路径',t=>{
 const id='LOCAL000001';
 const path='/api/issues/local/'+id;
 const err=diagnostics.http('问题单已更新，请刷新列表后重新编辑','PUT',path+'?title=失效草稿',409);
 const {text}=render(t,diagnostics.error(err,{id,action:'编辑问题单'}));
 assert.ok(text.includes(path));
 assert.doesNotMatch(text,/失效草稿/);
 assert.ok(render(t,diagnostics.run({...run,id})).text.includes(id));
 for(const route of ['/api/issues/local','/api/issues/'+id+'/environment','/api/issues/'+id+'/target']){
  assert.equal(diagnostics.http('','POST',route,400).path,route);
 }
 for(const bad of ['LOCAL1','LOCAL1234567890123','DTS12345',id+'/../']){
  assert.equal(diagnostics.http('','PUT','/api/issues/local/'+bad,400).path,'');
 }
});

test('输入校验可复制静态示例，剪贴板被拒时只选中所在卡片内容',async t=>{
 const message='请输入目标分支，例如 master 或 release/27A。';
 const {doc,field,button,text}=render(t,diagnostics.validation(message,{...context,action:'修改目标分支'})+diagnostics.run(run));
 assert.ok(text.includes(message));
 assert.match(text,/INPUT_INVALID/);
 assert.match(text,/本次操作未提交/);
 doc.defaultView.navigator.clipboard={writeText:async()=>{throw Error('denied');}};
 await diagnostics.copy(button);
 assert.equal(doc.querySelector('details').open,true);
 assert.equal(doc.querySelectorAll('details')[1].open,false);
 assert.equal(doc.activeElement,field);
 assert.equal(field.selectionStart,0);
 assert.equal(field.selectionEnd,text.length);
 assert.match(doc.querySelector('[role=status]').textContent,/Ctrl\+C 或 ⌘C/);
});

test('排查信息包含同一份失败诊断和四项输入，单据正文只按文字显示，简版仍不包含输入',async t=>{
 const reason='Agent 未定位到可修改的代码（edits 为空），请核对仓库、目标分支并补充复现步骤';
 const failed={...context,state:'失败',step:1,review:true,repo:'FMEMateService',branch:'master',
  title:'其他标题',note:'其他要求',dir:'/private/folder',diagnostic:{stage:'只读分析',code:'ANALYSIS_FAILED',reason}};
 const payload='</textarea><img src=x onerror=alert(1)> & "';
 const input={title:'原始标题'+payload,detail:'复现步骤\n问题描述'+payload,note:'修复要求'+payload,
  images:{status:'已识别 2 张 · 识别失败 1 张'+payload,notes:['第一张的文字',payload],model:'模型地址'},comments:'原始评论'};
 const {doc,text,button}=render(t,diagnostics.run(failed)+diagnostics.inputs(failed,input));
 const box=doc.querySelector('.issue-inputs'),field=box.querySelector('textarea');
 assert.equal(doc.querySelector('img'),null);
 assert.equal(box.querySelectorAll('textarea').length,1);
 assert.equal(field.readOnly,false);
 assert.deepEqual([...box.querySelectorAll('dt')].map(el=>el.textContent),['问题标题','问题描述','截图摘要','补充要求']);
 assert.ok(field.value.startsWith(text+'\n\n【本次分析输入】'));
 for(const part of [context.id,context.seq,'ANALYSIS_FAILED',reason,input.title,input.detail,input.note,input.images.status,'摘要 1　第一张的文字','摘要 2　'+payload]){
  assert.ok(field.value.includes(part),part);
 }
 assert.doesNotMatch(field.value,/其他标题|其他要求|private|原始评论|模型地址/);
 const sent=[];
 doc.defaultView.navigator.clipboard={writeText:value=>sent.push(value)};
 await diagnostics.copyReport(box.querySelector('[data-issue-report-copy]'));
 await diagnostics.copy(button);
 assert.deepEqual(sent,[field.value,text]);
 assert.doesNotMatch(text,/原始标题|修复要求|复现步骤\n问题描述|第一张的文字|onerror/);
});

test('逐图匹配摘要和失败原因，复制稿仅保留文字，不包含预览地址或标识',async t=>{
 const previewId='d8baa82e-89ee-40ac-bb8a-717627423941';
 const images={status:'已识别 2 张 · 识别失败 1 张 · 已跳过 1 张',notes:['缺少停止按钮','当前任务在运行'],
  items:[{state:'recognized',previewId},{state:'failed',reason:'模型无响应',previewId:'f4632711-cc7b-4e34-a525-d082b523c988'},
   {state:'skipped',reason:'无法解码 <img src=x>'},{state:'recognized'}]};
 const {doc,text}=render(t,diagnostics.run(run)+diagnostics.inputs(run,{title:'标题',images}));
 const box=doc.querySelector('.issue-inputs');
 assert.equal(box.querySelector('.ix-shot-total').textContent,images.status);
 assert.deepEqual([...box.querySelectorAll('.ix-shot-text')].map(el=>el.textContent),
  ['缺少停止按钮','模型无响应','无法解码 <img src=x>','当前任务在运行']);
 assert.deepEqual([...box.querySelectorAll('img')].map(el=>el.getAttribute('src')),
  images.items.slice(0,2).map(item=>'/api/issues/'+run.id+'/screenshots/'+item.previewId));
 let copied;
 doc.defaultView.navigator.clipboard={writeText:value=>{copied=value}};
 await diagnostics.copyReport(box.querySelector('[data-issue-report-copy]'));
 assert.equal(copied,box.querySelector('textarea').value);
 assert.match(copied,/截图 1 · 已识别　缺少停止按钮\n截图 2 · 识别失败　模型无响应\n截图 3 · 已跳过　无法解码 <img src=x>\n截图 4 · 已识别　当前任务在运行/);
 assert.doesNotMatch(copied,/d8baa82e|f4632711|\/screenshots\/|查看原图/);
 assert.doesNotMatch(text,/模型无响应|缺少停止按钮|d8baa82e/);
});

test('预览只接收合法单号与 UUID v4，旧数据及非法预览标识仍可阅读摘要',()=>{
 const previewId='d8baa82e-89ee-40ac-bb8a-717627423941';
 const images={notes:['旧图'],items:[{state:'recognized',previewId}]};
 assert.ok(diagnostics.screenshots('LOCAL000001',images).html.includes('/api/issues/LOCAL000001/screenshots/'+previewId));
 for(const id of ['LOCAL000001/../','LOCAL00001','LOCAL'+'1'.repeat(13),'DTS1234','DTS'+'1'.repeat(25),'DTS12345/../','DTS12345" onerror="x']){
  assert.doesNotMatch(diagnostics.screenshots(id,images).html,/img|data-shot/);
 }
 for(const bad of ['https://example.invalid/img',previewId+'/../',previewId.replace('40ac','10ac'),previewId.replace('bb8a','0b8a'),[previewId]]){
  const shot=diagnostics.screenshots(run.id,{...images,items:[{state:'recognized',previewId:bad}]});
  assert.doesNotMatch(shot.html,/img|data-shot/);
  assert.match(shot.text,/旧图/);
 }
 for(const items of [undefined,[],[{state:'" onerror="x'}]]){
  assert.deepEqual(diagnostics.screenshots(run.id,{...images,items}),{html:'',text:'摘要 1　旧图'});
 }
});

test('预览编辑仅影响当前任务的排查信息，恢复原文和拒绝访问剪贴板时使用当前文本',async t=>{
 const active={...run,state:'待确认'},input={title:'标题',note:'补充要求内容',detail:'描述'};
 const other={...active,seq:'aaaaaaaaaaaa'};
 const {doc}=render(t,diagnostics.run(run)+diagnostics.inputs(active,input)+diagnostics.inputs(other,{...input,note:'另一条'}));
 const [box,second]=doc.querySelectorAll('.issue-inputs'),field=box.querySelector('textarea');
 const [copy,copyEdited]=box.querySelectorAll('[data-issue-report-copy]');
 const original=field.value;
 assert.match(original,/仓库　java-demo\n目标分支　release\/27A/);
 assert.doesNotMatch(original,/UT_CASE_FAILED|另一条|aaaaaaaaaaaa/);
 const sent=[];
 doc.defaultView.navigator.clipboard={writeText:value=>sent.push(value)};
 field.value='删改后的内容';
 diagnostics.editReport(field);
 assert.equal(copy.textContent,'复制编辑稿');
 await diagnostics.copyReport(copy);
 await diagnostics.copyReport(copyEdited);
 assert.deepEqual(sent,[field.value,field.value]);
 assert.equal(second.querySelector('textarea').value.includes('另一条'),true);
 assert.equal(second.querySelector('[role=status]').textContent,'');
 field.value=' ';
 diagnostics.editReport(field);
 await diagnostics.copyReport(copy);
 assert.equal(sent.length,2);
 assert.match(box.querySelector('[role=status]').textContent,/为空/);
 diagnostics.resetReport(box.querySelector('[data-issue-report-reset]'));
 assert.equal(field.value,original);
 assert.equal(copy.textContent,'复制排查信息');
 box.querySelector('details').open=false;
 doc.defaultView.navigator.clipboard={writeText:async()=>{throw Error('denied')}};
 field.value='仅选中这部分';
 diagnostics.editReport(field);
 await diagnostics.copyReport(copy);
 assert.equal(doc.querySelectorAll('details[open]').length,1);
 assert.equal(doc.activeElement,field);
 assert.equal(field.selectionStart,0);
 assert.equal(field.selectionEnd,field.value.length);
 assert.match(box.querySelector('[role=status]').textContent,/Ctrl\+C/);
});

test('旧任务明确区分任务记录和当前单据，单据缺失时不虚构历史输入',t=>{
 const old={...run,title:'原始标题',note:'原始要求'};
 const current={title:'更新标题',note:'更新要求',detail:'最新描述',images:{status:'识别失败 1 张',notes:[]}};
 const {doc}=render(t,diagnostics.run(run)+diagnostics.inputs(old,current,true)+diagnostics.inputs(old,null,true));
 const [latest,missing]=[...doc.querySelectorAll('.issue-inputs textarea')].map(el=>el.value);
 for(const text of [latest,missing]){
  assert.match(text,/旧任务未保存完整输入/);
  assert.match(text,/原始标题/);
  assert.match(text,/原始要求/);
  assert.doesNotMatch(text,/本次分析输入|更新标题|更新要求/);
 }
 assert.match(latest,/描述和截图摘要来自当前单据/);
 assert.match(latest,/最新描述/);
 assert.match(latest,/识别失败 1 张/);
 assert.match(missing,/当前单据不可用/);
 assert.doesNotMatch(missing,/最新描述|识别失败 1 张/);
});

test('等待剪贴板授权期间修改了文字时，提醒重新复制修改稿',async t=>{
 const {doc}=render(t,diagnostics.run(run)+diagnostics.inputs(run,{title:'原始标题',detail:'原始描述'}));
 const box=doc.querySelector('.issue-inputs'),field=box.querySelector('textarea');
 let finish;
 doc.defaultView.navigator.clipboard={writeText:()=>new Promise(resolve=>{finish=resolve})};
 const pending=diagnostics.copyReport(box.querySelector('[data-issue-report-copy]'));
 field.value='脱敏内容';
 diagnostics.editReport(field);
 finish();
 await pending;
 assert.match(box.querySelector('[role=status]').textContent,/请重新复制/);
});

test('多仓定位失败保留分析范围，不把首个候选当作目标仓库',t=>{
 const task={...context,state:'失败',step:1,review:true,branch:'master',repo:'',
  repositories:['ProbeWebsite','IncidentRCA','invalid?token=secret'],diagnostic:{code:'ANALYSIS_FAILED',stage:'只读分析'}};
 const {doc}=render(t,diagnostics.run(task)+diagnostics.inputs(task,{title:'标题'}));
 const report=doc.querySelector('.issue-inputs textarea').value;
 assert.match(report,/分析范围　ProbeWebsite、IncidentRCA、（仓库名已隐藏）/);
 assert.doesNotMatch(report,/仓库　ProbeWebsite|secret/);
});

test('未生成修改时显示 Agent 的受控原因，只有排查信息包含分析范围内的候选相对路径与行号',async t=>{
 const repository='ExampleService',path='service/src/main/resources/i18n/helpResource_en_US.properties';
 const reason='Pi 找到多个可能的修改位置，请指定文件或翻译键';
 const task={...context,state:'失败',step:1,review:true,repo:'',repositories:[repository,'SharedUI'],
  diagnostic:{stage:'只读分析',code:'ANALYSIS_FAILED',reason,candidates:[
   {repository,path,line:1152},{repository:'SharedUI',path:'语言包/中文提示.json'},
   {repository:'Other',path:'other.txt'},{repository,path:'../wrong'},{repository,path:'hidden/token.properties'}
  ]}};
 const {doc,text,button}=render(t,diagnostics.run(task)+diagnostics.inputs(task,{title:'英文界面提示错误'}));
 assert.match(text,/Agent 找到多个可能的修改位置，请指定文件或翻译键/);
 assert.doesNotMatch(text,/properties|语言包|1152/);
 const box=doc.querySelector('.issue-inputs');
 assert.match(box.querySelector('.issue-privacy').textContent,/候选文件路径/);
 const report=box.querySelector('textarea').value;
 assert.ok(report.includes('候选文件　'+repository+'/'+path+':1152、SharedUI/语言包/中文提示.json'));
 assert.doesNotMatch(report,/other.txt|wrong|hidden/);
 const sent=[];
 doc.defaultView.navigator.clipboard={writeText:value=>sent.push(value)};
 await diagnostics.copyReport(box.querySelector('[data-issue-report-copy]'));
 await diagnostics.copy(button);
 assert.deepEqual(sent,[report,text]);
});

test('候选文件不接受绝对路径、凭据、越界路径、空路径段、未关联仓库或不可信行号',t=>{
 const repo='Demo',task={...context,repo,state:'失败',step:1};
 const input={title:'输入'};
 const diagnostic={stage:'只读分析',code:'ANALYSIS_FAILED',reason:'分析证据不足，请补充定位依据'};
 for(const path of ['/tmp/demo.txt','C:/demo.txt','a/../demo.txt','a/./demo.txt','a//demo.txt','C:\\demo.txt','src/.env','unsafe</textarea>','users/w1234567/report.txt']){
  const failed={...task,diagnostic:{...diagnostic,candidates:[{repository:repo,path}]}};
  assert.doesNotMatch(diagnostics.inputs(failed,input),/候选文件/);
 }
 const failed={...task,diagnostic:{...diagnostic,candidates:[{repository:repo,path:'demo.txt',line:'unsafe'},{repository:'../../other',path:'a.txt'}]}};
 const {doc}=render(t,diagnostics.run(failed)+diagnostics.inputs(failed,input));
 const report=doc.querySelector('.issue-inputs textarea').value;
 assert.match(report,/候选文件　Demo\/demo.txt/);
 assert.doesNotMatch(report,/unsafe|other/);
});

test('混合修复保留第二套测试的失败统计，文件校验错误不冒充测试失败',t=>{
 const counts={...run.diagnostic.reports[0],tests:2,passed:2,failures:0};
 const reports=[counts,{...counts,label:'全量回归'},counts,{...counts,label:'全量回归',tests:9,passed:8,failures:1}];
 const failed=render(t,diagnostics.run({...run,diagnostic:{...run.diagnostic,stage:'变更验证',reports}}));
 assert.match(failed.text,/全量回归　通过 8\/9，失败 1/);
 const reason='请保留国际化资源原有的 Unicode 转义编码';
 const file=render(t,diagnostics.run({...run,diagnostic:{code:'UT_CHECK_FAILED',reason}}));
 assert.match(file.text,/变更验证/);
 assert.ok(file.text.includes(reason));
 assert.doesNotMatch(file.text,/单元测试|测试用例失败|定向 UT|全量回归/);
});

test('发布命令校验只复制固定提示，不复制核对凭据或输入内容',t=>{
 const message='请检查核对凭据和编译命令，仅支持 Maven 编译或 npm run build';
 const diagnostic=text=>render(t,diagnostics.error(diagnostics.http(text,'POST','/api/issues/runs/'+context.seq+'/publish-retry',400),context)).text;
 assert.ok(diagnostic(message).includes(message));
 assert.match(diagnostic(message),/publish-retry/);
 for(const suffix of [' token=proof',' mvn -Dsecret=private','，输入内容']){
  const text=diagnostic(message+suffix);
  assert.match(text,/请求参数未通过校验/);
  assert.ok(!text.includes(suffix));
 }
});
