import assert from 'node:assert/strict';
import test from 'node:test';
import {incidentWindows} from '../src/issue-time.js';

test('取问题发生时间，忽略建单、更新时间和单号',()=>{
 const [a]=incidentWindows('DTS202604080012 2026-01-01 10:20','提交时间 2026-04-08 08:45','2026-04-08 00:15:03');
 assert.equal(a.from,'2026-04-07T23:15:03');assert.equal(a.to,'2026-04-08T01:15:03');
 assert.equal(a.source,'DTS 字段');
 assert.deepEqual(incidentWindows('DTS202604080012','【创建时间】2026-04-08 08:50　更新时间：2026-04-08 16:00'),[]);
});
test('本地填写的发生时间沿用管理面时区，不标为来自 DTS',()=>{
 const [a]=incidentWindows('测试失败','发生时间 2026-12-24 08:45','2026-12-24 08:45:00',true);
 assert.equal(a.source,'本地填写');
 assert.equal(a.from,'2026-12-24T07:45:00');
 assert.equal(a.to,'2026-12-24T09:45:00');
});
test('时间点使用管理面的本地时间，支持中文和常用标点',()=>{
 for(const v of ['2024年2月29日14：35','2024/2/29 14:35:00','2024.02.29 14:35:00.123','2024-02-29T14:35']){
  const [a]=incidentWindows('','【问题发生时间】：'+v);
  assert.equal(a.from,'2024-02-29T13:35:00');assert.equal(a.to,'2024-02-29T15:35:00');
  assert.equal(a.range,false);
 }
});
test('日志时间段、跨天日期与秒级精度按原值带入',()=>{
 const [a]=incidentWindows('复现时间：2026-12-31 23:59:50—2027-01-01 00:01:12','');
 assert.equal(a.range,true);assert.equal(a.from,'2026-12-31T23:59:50');assert.equal(a.to,'2027-01-01T00:01:12');
 const [b]=incidentWindows('','【日志时间段】2026年12月15日 10:00 ～ 10:30');
 assert.equal(b.from,'2026-12-15T10:00:00');assert.equal(b.to,'2026-12-15T10:30:00');
});
test('重复时间只出现一次，不同候选保留原始来源',()=>{
 const list=incidentWindows('报错时间 2026/12/15 10:00','故障时间：2026-12-15 10:00　【复现时间】2026-12-15 12:00:00','2026-12-15 10:00:00');
 assert.equal(list.length,2);
 assert.deepEqual(list.map(v=>v.source),['DTS 字段','问题描述']);
});
test('日期缺失、不合法、截断、反向和时区不明确的时间不能用于默认采集',()=>{
 for(const value of ['12:50','2026-01-01','2026-02-29 12:00','2026-03-04 25:05','2026-03-04 15:60','2026-03-04 16:00:70','2026-03-04T01:00:01Z','2026-03-04 14:00+07:00','2026-03-04 14:00 至','2026-03-04 14:00 - 13:59','2026-03-04 14:00 至 14:00','2026-03-04 14:00 到 25:00']){
  assert.deepEqual(incidentWindows('','故障时间：'+value),[],value);
 }
});
test('同一处列出的多个发生时间分别生成候选，不能默选第一个',()=>{
 const list=incidentWindows('','故障发生于 2026-12-15 14:35、15:50 或者 2026-12-16 00:02');
 assert.deepEqual(list.map(x=>x.from),['2026-12-15T13:35:00','2026-12-15T14:50:00','2026-12-15T23:02:00']);
 assert.deepEqual(incidentWindows('','问题发生在昨天下午，创建时间 2026-12-15 14:35'),[]);
 assert.deepEqual(incidentWindows('','复现时间 2026-12-15 10:10 或 27:55'),[]);
});
