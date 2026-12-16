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

test('只读分析的范围错误按实际原因给出建议，复制时不为旧任务补造修改项',async t=>{
 const task={...context,state:'失败',step:1,review:true};
 const reason='修改超出源码或测试范围',diagnostic={code:'ANALYSIS_FAILED',stage:'只读分析',reason};
 const impact='方案未写入工作区。本次未提交、未推送、未创建 MR。';
 const next='请在补充要求中限定仓库相对路径，仅修改 Java 源码并新增独立测试，或仅修改 website 下的 JS、TS 源码并新增 Jest 测试。';
 for(const detail of [reason,reason+'，方案第 2 项涉及构建或测试配置，请移除该项后重新分析']){
  const {doc,text,button}=render(t,diagnostics.run({...task,diagnostic:{...diagnostic,reason:detail}}));
  assert.deepEqual([...doc.querySelectorAll('dd')].map(el=>el.textContent),[impact,next]);
  assert.ok(text.includes('原因　'+detail+'\n操作结果　'+impact+'\n建议　'+next));
  if(detail===reason)assert.doesNotMatch(text,/方案第|配置|异常时间|退出码/);
  let sent;
  doc.defaultView.navigator.clipboard={writeText:value=>{sent=value;}};
  await diagnostics.copy(button);
  assert.equal(sent,text);
 }
 for(const other of [{code:'REPAIR_FAILED'},{reason:'Pi 未输出修复方案'},{reason:reason+'，private/path'}]){
  const html=diagnostics.run({...task,diagnostic:{...diagnostic,...other}});
  assert.doesNotMatch(html,/未写入工作区|限定仓库相对路径|private/);
 }
});

test('旧任务不补造失败时间、工具信息或测试统计，未失败的任务无卡片',t=>{
 for(const state of ['已创建 MR','待确认','已暂缓','排队中','执行中','分析中'])assert.equal(diagnostics.run({...run,state}),'');
 assert.equal(diagnostics.run({state:'已中断',superseded:true,message:'目标分支已更换，旧方案已失效，未执行修复'}),'');
 assert.match(diagnostics.run({...run,superseded:true}),/UT_CASE_FAILED/);
 const {text}=render(t,diagnostics.run({...run,diagnostic:undefined,step:1,state:'失败',review:true,plan:null,
  message:'Pi 未输出修复方案，请检查 Pi CLI 的登录状态和默认模型'}));
 assert.match(text,/只读分析与方案/);
 assert.match(text,/Pi 未输出修复方案/);
 assert.match(text,/任务创建时间　2026-12-15 09:22:20/);
 assert.doesNotMatch(text,/异常时间|退出码|测试用例失败|全量回归/);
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
