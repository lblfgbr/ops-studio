import assert from 'node:assert/strict';
import test from 'node:test';
import {assessInformation} from '../src/modules/issues/issue-information.js';

const clear={状态:'清晰',说明:'已说明导出任务的实际表现与预期。'};
const ticket={title:'导出报表时出现超时，未返回下载链接',detail:'',hasScreenshots:false};
test('复现条件和影响范围逐条校对来源，同一场景只列可回查的两处说法',()=>{
 const detail='选择端口 A 执行探测，连续三次失败。仅端口 A 异常。',comments='同一批测试中端口 B 也异常。';
 const raw={复现条件:['选择端口 A 执行探测','连续三次失败'],影响范围:['仅端口 A 异常'],
  资料矛盾:[{涉及:'影响范围',同一场景:true,依据一:'仅端口 A 异常',依据二:'端口 B 也异常'}]};
 const report=assessInformation({...ticket,detail,comments},undefined,raw);
 assert.equal(report.复现条件.状态,'已提供');
 assert.match(report.复现条件.说明,/详情.*选择端口 A.*连续三次/);
 assert.equal(report.影响范围.状态,'待核实');
 assert.match(report.资料矛盾[0]!,/影响范围.*详情.*仅端口 A 异常.*评论.*端口 B 也异常/);
 const unseen=assessInformation({...ticket,detail},undefined,{...raw,复现条件:['无依据的触发方式']});
 assert.equal(unseen.复现条件.状态,'待核实');
 assert.equal(unseen.影响范围.状态,'已提供');
 assert.deepEqual(unseen.资料矛盾,[]);
 assert.doesNotMatch(JSON.stringify(unseen),/端口 B|无依据的触发方式/);
});
test('不同环境、不同时间、后续更正和缺少依据均不列为矛盾',()=>{
 const detail='测试环境 09:00 只有 A 异常。';
 const raw={资料矛盾:[{涉及:'影响范围',同一场景:true,依据一:'只有 A 异常',依据二:'B 也异常'}]};
 for(const comments of ['生产环境 B 也异常','10:00 B 也异常','更正：B 也异常','不同批次 B 也异常','无法看清','']){
  const result=assessInformation({...ticket,detail,comments},undefined,raw);
  assert.deepEqual(result.资料矛盾,[]);
 }
});
test('故障时间按原文保留时区，重复时刻或更正说明不提示矛盾',()=>{
 const detail='发生环境：实验室。发生时间：2026-04-12 09:15';
 for(const comments of ['故障时间：09:15','发生时间：2026年4月12日 9:15','故障时间：2026/04/12 09:15:00']){
  const info=assessInformation({...ticket,detail,comments},undefined);
  assert.deepEqual(info.发生时间,{状态:'已提供',说明:'详情 · 2026-04-12 09:15'});
 }
 for(const time of ['2026-04-12 11:02（北京时间）','2026-04-12T11:02:00+08:00']){
  const info=assessInformation({...ticket,detail,comments:'更正，发生时间：'+time},undefined);
  assert.deepEqual(info.发生时间,{状态:'已提供',说明:'评论 · '+time});
 }
});
test('无法验证的占位或敏感文本不得作为复现和范围的证据',()=>{
 const detail='复现条件：未提供。影响范围：未知。工号 abc001。手机号 13900000000';
 const report=assessInformation({...ticket,detail},undefined,{
  复现条件:['复现条件：未提供'],影响范围:['影响范围：未知'],建议补充:['请联系工号 abc001','请联系手机号 13900000000']
 });
 assert.notEqual(report.复现条件.状态,'已提供');
 assert.notEqual(report.影响范围.状态,'已提供');
 assert.doesNotMatch(JSON.stringify(report),/abc001|13900000000/);
});
test('明确字段可独立提取，HTML 展平的相邻字段不串入故障时间',()=>{
 for(const detail of [
  '发生环境为测试环境。故障发生时间为 2026-04-12 09:15。',
  '发生环境：测试环境 发生时间：2026-04-12 09:15 创建时间：2026-04-15 08:30',
  '【发生环境】测试环境 【发生时间】2026-04-12 09:15'
 ]){
  const r=assessInformation({...ticket,detail},undefined);
  assert.deepEqual(r.发生环境,{状态:'已提供',说明:'详情 · 测试环境'});
  assert.deepEqual(r.发生时间,{状态:'已提供',说明:'详情 · 2026-04-12 09:15'});
  assert.equal(r.详情截图.状态,'未提供');
  assert.deepEqual(r.建议补充,[]);
 }
});

test('逐字依据可来自标题、评论和截图，冲突保留两方来源并请求核实',()=>{
 const title='在生产环境导出报表失败',comments='09:15 再次报错';
 const result=assessInformation({...ticket,title,comments},undefined,{发生环境:title,发生时间:comments});
 assert.deepEqual(result.发生环境,{状态:'已提供',说明:'标题 · 生产环境'});
 assert.deepEqual(result.发生时间,{状态:'已提供',说明:'评论 · 09:15'});
 const conflict=assessInformation({...ticket,title,comments,detail:'故障时间：10:42',hasScreenshots:true},
  {status:'已识别 1 张',notes:['清晰度：清晰\n发生环境：集成环境']},{发生环境:title,发生时间:comments});
 assert.equal(conflict.发生环境.状态,'待核实');
 assert.match(conflict.发生环境.说明,/标题.*生产环境.*截图摘要.*集成环境/);
 assert.equal(conflict.发生时间.状态,'待核实');
 assert.match(conflict.发生时间.说明,/详情.*10:42.*评论.*09:15/);
});

test('不推测版本、抓取时间、无关时间、否定表述、错误日期或模型添加的事实',()=>{
 for(const detail of [
  '发生环境：27B。发送版本 V100R027C10B041。发生时间：昨天。',
  '发生环境：未知。发生时间：2026-02-30 09:15',
  '生产环境未复现。报错单创建时间：2026-04-12 09:15。',
  '导出失败，抓取时间：2026-04-12 09:15。提单时间：2026-04-12 09:15',
  '故障时间：25:61。详见附件。',''
 ]){
  const r=assessInformation({...ticket,detail},undefined,{发生环境:'生产环境',发生时间:'2026-04-12 09:15'});
  assert.equal(r.发生环境.状态,'未提供');
  assert.equal(r.发生时间.状态,'未提供');
 }
});

test('标题和详情分开评估，空白、模板、乱码、异常返回和未更新的详情不能冒充清晰',()=>{
 for(const detail of ['','【问题描述】待填写 【复现步骤】 【实际结果】见截图','导出时出现锟斤拷','���']){
  const r=assessInformation({...ticket,detail},undefined,{问题描述:clear,详情文本:clear});
  assert.equal(r.问题描述.状态,'清晰');
  assert.equal(r.详情文本.状态,detail?'不清晰':'未提供');
 }
 for(const raw of [undefined,null,{},[],{问题描述:{状态:'很好'},详情文本:{状态:'清晰',说明:3},建议补充:123}]){
  const r=assessInformation({...ticket,detail:'文字'.repeat(1000)},undefined,raw);
  assert.equal(r.详情文本.状态,'未评估');
  assert.notEqual(r.问题描述.状态,'清晰');
 }
 const stale=assessInformation({...ticket,warnings:['详情未更新'],detail:'发生环境：生产环境'},
  {notes:['清晰度：清晰'],status:'已识别 1 张'},{详情文本:clear});
 assert.equal(stale.发生环境.状态,'待核实');
 assert.equal(stale.详情文本.状态,'未评估');
 assert.equal(stale.详情截图.状态,'未评估');
});

test('截图跳过或失败不消耗摘要，不推断为模糊，已识别不代表清晰',()=>{
 const input={...ticket,hasScreenshots:true};
 const recognized={state:'recognized' as const},failed={state:'failed' as const,reason:'截图下载失败 private-id'};
 const status='已识别 1 张';
 assert.equal(assessInformation(input,undefined).详情截图.状态,'未评估');
 assert.equal(assessInformation(input,{status,notes:['旧摘要中提到清晰度：清晰']}).详情截图.状态,'未评估');
 assert.equal(assessInformation(input,{status:'跳过或失败 1 张',notes:[]}).详情截图.状态,'未识别');
 const missing=assessInformation(input,{status,items:[failed,{state:'skipped'}],notes:[]});
 assert.equal(missing.详情截图.状态,'未识别');
 assert.doesNotMatch(JSON.stringify(missing),/模糊|不清晰|private-id|原图/);
 const mix=assessInformation(input,{status,items:[failed,recognized],notes:['清晰度：清晰\n文字可辨认']});
 assert.equal(mix.详情截图.状态,'无法判断');
 assert.match(mix.详情截图.说明,/图 1 下载失败.*图 2 清晰/);
 const partial=assessInformation(input,{status,items:[recognized,{state:'skipped'},recognized],notes:['清晰度：清晰','清晰度：不清晰']});
 assert.equal(partial.详情截图.状态,'部分清晰');
 assert.match(partial.详情截图.说明,/图 1 清晰.*图 2 已跳过.*图 3 不清晰/);
 for(const value of ['清晰','部分清晰','不清晰','无法判断']){
  const single=assessInformation(input,{status,items:[recognized],notes:['清晰度：'+value]});
  assert.equal(single.详情截图.状态,value);
 }
});

test('补充问题按缺口去重并限量，常规咨询不要求故障材料，拒绝敏感摘录',()=>{
 const ask='请确认故障发生在几点？';
 const r=assessInformation({...ticket,detail:'发生环境：生产环境'},undefined,{建议补充:[ask,ask,'请说明环境','请提供截图']});
 assert.deepEqual(r.建议补充,[ask]);
 const help=assessInformation({title:'故障助手如何配置默认语言？',detail:'',hasScreenshots:false},undefined,{问题描述:clear});
 assert.deepEqual(help.建议补充,[]);
 const bad=assessInformation({...ticket,detail:'发生环境：https://private.example/path'},undefined,{
  问题描述:{状态:'清晰',说明:'token=private-value'},建议补充:['请登录 https://private.example/path']
 });
 assert.doesNotMatch(JSON.stringify(bad),/private|token/);
 const many=assessInformation(ticket,undefined,{建议补充:Array.from({length:8},(_,i)=>'请确认步骤 '+i)});
 assert.equal(many.建议补充.length,4);
});
