import {z} from 'zod';
import {evidenceText} from './agent-input.js';
import {publicSummary} from './fix-events.js';
import type {TaskStore} from '../../platform/store.js';
import type {DesignFile} from './fix-design-diff.js';
import type {Run} from './fixes.js';

export const designInstructions=[
 '完整方案另给 design 中文详细设计（SDD），按本次实际代码和单据填写，调整方案时重新核对全部章节。solution 仅作摘要。design 不含源码、补丁、日志、链接、凭据或内部推理，代码仅放 edits。区分事实、假设与待确认项，推演和验收只写预期。',
 'verification 核对根因及反证，options 比较可行方案并说明选择与范围。rules 描述业务条件，scenarios 逐项推演正常、拒绝和异常等实际组合。steps 按调用顺序列明输入、状态变化、返回或停止位置，flow 用中文描述控制流。exceptions 覆盖相关异常、并发和兼容边界。checks 写可复现的操作和可观测的断言，含原单、反例与回归。写清发布前核查、上线观察与回退条件。',
 'changes 逐条对应 edits，edit 为从 1 开始的修改序号，tests 为关联 checks 的序号数组（从 1 开始）。写到具体方法或配置键，说明修改前的行为和缺陷、插入点、变更后的逻辑、接口约束和如何证明修复，包括测试及文档改动。不得编造符号或行号。表格用字符串数组，每项简明具体，场景和用例各最多 24 行。无关项可留空。'
];
export const designExample={
 boundary:'待确认的条件或矛盾',verification:[['待核查','如何验证','对方案的影响']],
 options:[['方案','解决范围','取舍依据']],scope:'影响范围与不变部分',
 rules:[['场景','适用条件','条件不满足时']],scenarios:[['场景','输入状态','预期分支','理由和可观测结果']],
 steps:['调用步骤'],flow:'控制流与退出条件',exceptions:[['边界','处理方式','须避免的后果']],
 checks:[['用例名称','准备与操作','预期结果']],
 changes:[{edit:1,title:'改动目的',symbol:'类与方法或配置键',where:'具体改动位置与逻辑',old:'原行为与问题',rule:'实现与接口约束',verify:'验证方式',tests:[1]}],
 release:'发布前检查',monitor:'上线观察',rollback:'回退条件、操作和复验'
};

// Design is explanatory metadata. It must not change the signed edit protocol,
// introduce executable fields or force regeneration of an otherwise valid patch.
const hidden=/```|<\/?(?:think|thinking|analysis|reasoning)\b|^(?:diff --git |@@ |--- |\+\+\+ )|\b(?:edits|before|after|session[ _-]?(?:key|id|token)|passphrase|api[ _-]?key|signature|password|secret|token|authorization|cookie)[\\"']*\s*[:=：]/im;
const description=z.string().transform(value=>{
 if(value.length>8000||hidden.test(value))return '详情已隐藏';
 const text=publicSummary(evidenceText(value)).trim();
 return text.length>1200?Array.from(text).slice(0,1199).join('')+'…':text;
}).catch('');
const row=z.tuple([description,description,description]);
const table=z.array(row.catch(['待补充','',''])).transform(items=>items.slice(0,24)).catch([]);
const reference=z.union([z.int(),z.string().regex(/^\d+$/).transform(Number)]).catch(0);
const caseRef=z.preprocess(value=>typeof value==='string'?value.replace(/^T/i,''):value,reference);
const change=z.object({
 edit:reference,title:description,symbol:description,where:description,old:description,
 rule:description,verify:description,tests:z.array(caseRef).catch([])
}).partial();
// Keep placeholders for malformed checks. Filtering them would shift T02 to
// T01 and silently associate a change with a different acceptance criterion.
export const designSchema=z.object({
 boundary:description,verification:table,options:table,scope:description,rules:table,
 scenarios:z.array(z.tuple([description,description,description,description]).catch(['','','','']))
  .transform(items=>items.filter(([scene,state])=>scene&&state).slice(0,24)).catch([]),
 steps:z.array(description).transform(items=>items.slice(0,24)).catch([]),flow:description,exceptions:table,
 checks:table,changes:z.array(change.catch({})).catch([]),release:description,monitor:description,rollback:description
}).partial();

export function normalizeDesign(input:z.infer<typeof designSchema>={},count:number){
 const checks=input.checks??[],seen=new Set<number>();
 const changes=(input.changes??[]).flatMap(item=>{
  const {edit,title='',symbol='',where='',old='',rule='',verify=''}=item;
  if(!edit||edit<1||edit>count||seen.has(edit))return [];
  seen.add(edit);
  const tests=[...new Set(item.tests?.filter(n=>n>0&&n<=checks.length))];
  return [{edit,title,symbol,where,old,rule,verify,tests}];
 });
 return {
  boundary:input.boundary??'',verification:input.verification??[],options:input.options??[],scope:input.scope??'',
  rules:input.rules??[],scenarios:input.scenarios??[],steps:input.steps??[],flow:input.flow??'',
  exceptions:input.exceptions??[],checks,changes,release:input.release??'',monitor:input.monitor??'',rollback:input.rollback??''
 };
}

type Snapshot=Omit<NonNullable<Run['plan']>,'files'|'hasDesign'>&{
 seq:string;repo:string;design:ReturnType<typeof normalizeDesign>;files:DesignFile[];
};

// The draft is replaceable and is deleted on completion. Keep immutable,
// sanitized review snapshots separately, out of polling, replay and chat.
export function designSnapshots(store:TaskStore){
 store.db.exec(`CREATE TABLE IF NOT EXISTS issue_fix_designs(
  domain TEXT NOT NULL DEFAULT 'issue-fix' CHECK(domain='issue-fix'),
  run TEXT NOT NULL,version INTEGER NOT NULL,payload TEXT NOT NULL,
  PRIMARY KEY(run,version),
  FOREIGN KEY(domain,run) REFERENCES domain_records(domain,id) ON DELETE CASCADE
 ) STRICT`);
 const insert=store.db.prepare('INSERT INTO issue_fix_designs(run,version,payload) VALUES(?,?,?)');
 const select=store.db.prepare('SELECT payload FROM issue_fix_designs WHERE run=? AND version=?');
 function write(item:Snapshot){
  insert.run(item.seq,item.version,JSON.stringify(item));
 }
 function read(seq:string,version:number):Snapshot|undefined{
  const row=select.get(seq,version);
  return typeof row?.payload==='string'?JSON.parse(row.payload):undefined;
 }
 return {write,read};
}
