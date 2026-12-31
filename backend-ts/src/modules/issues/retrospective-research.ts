import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {checkInput} from '../knowledge/budget.js';
import {Models} from '../models/models.js';
import {evidenceText} from './agent-input.js';
import {experienceText} from './experience-evidence.js';
import type {ExperienceMr} from './experience-types.js';
import type {Run} from './fixes.js';
import type {EmitReview} from './retrospective-activity.js';
import {openReviewCode,reviewPath,reviewSourcePath,type CodeView} from './retrospective-code.js';
import {retrospectiveMaterials,type RetrospectiveMaterialOptions} from './retrospective-materials.js';
import type {RetroContext} from './retrospective-model.js';

const clean=(value:string,length:number)=>evidenceText(experienceText(value,value.length)).slice(0,length).trim();
const term=z.string().trim().min(2).max(80).refine(value=>!/[\r\n]/.test(value)&&clean(value,80)===value);
const view=z.string().regex(/^R[1-9]\d{0,2}$/);
const path=z.string().refine(reviewPath);
// The model can ask for a literal or a bounded source excerpt. It never
// controls a command, executable, URL, revision, or filesystem root.
const query=z.discriminatedUnion('op',[
 z.object({op:z.literal('read'),view,path,line:z.int().min(1).max(10000000)}).strict(),
 z.object({op:z.literal('search'),view,term}).strict(),
 z.object({op:z.literal('log'),term}).strict()
]);
export const inspection=z.object({inspect:z.array(query).min(1).max(4)}).strict();
type Query=z.infer<typeof query>;
export type ResearchOptions=RetrospectiveMaterialOptions&{
 emit?:EmitReview;
 openCode?:typeof openReviewCode|undefined;
 materials?:typeof retrospectiveMaterials|undefined;
 ensureCurrent:()=>void;
};

function originalPlan(store:TaskStore,input:RetroContext){
 if(!input.plan)return;
 const run=store.getRecord<Run>('issue-fix',input.plan.seq);
 if(run?.id!==input.id||run.seq!==input.plan.seq||run.plan?.version!==input.plan.revision)return;
 const values=(list:string[]=[])=>list.slice(0,8).map(item=>clean(item,220)).filter(Boolean);
 return {依据:values(run.plan.evidence),文件:(run.plan.files??[]).slice(0,8).filter(reviewPath),风险:clean(run.plan.risks||'',300),
  验证计划:clean(run.plan.validation||'',300)};
}

// Derive the original location from the unified patch, including renamed files.
// Never use a model-provided line or path for the initial evidence.
function location(diff:string,before:boolean){
 for(const match of diff.matchAll(/^--- ([^\n]+)\n\+\+\+ ([^\n]+)\n@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/gm)){
  const file=match[before?1:2]!;
  if(reviewSourcePath(file))return {path:file,line:Math.max(1,Number(match[before?3:4])-10)};
 }
}
// Search rows have a trusted location prefix and an untrusted source line.
// Never apply the free-text token heuristic to the combined path and line.
function searchRows(content:string){
 return experienceText(content,content.length).split('\n').filter(row=>{
  const match=/^([^:]+):\d+: (.+)$/.exec(row);
  return match&&reviewSourcePath(match[1]!)&&evidenceText(match[2]!)===match[2];
 }).join('\n');
}
function symbols(mrs:ExperienceMr[]){
 const found=new Set<string>();
 for(const mr of mrs)for(const row of mr.diff.split('\n')){
  if(!/^[+-](?![+-])/.test(row))continue;
  for(const match of row.matchAll(/\b[A-Za-z_$][\w$]{4,70}\b/g)){
   if(/[a-z][A-Z]|[A-Z][a-z]/.test(match[0]))found.add(match[0]);
  }
 }
 return [...found].sort((a,b)=>b.length-a.length).slice(0,12);
}

// Only locations and counts may leave the request. In particular, never put
// raw excerpts, a model's free-form query or an absolute path in the activity.
type Materials=Awaited<ReturnType<typeof retrospectiveMaterials>>;
const logRows=z.array(z.object({text:z.string(),service:z.string().optional(),file:z.string().optional(),line:z.int().positive().optional()}));
const name=(value?:string)=>value&&!value.includes('/')&&reviewPath(value)?value:'';
function keyword(term:string){
 const symbol=/^[A-Za-z_][A-Za-z_$]{1,39}$/.test(term)&&!/(?:pwd|passphrase|bearer|auth|login|username|apikey|keyid|sessionid|gh[pousr]_)/i.test(term);
 return (symbol||/^(?:错误|失败|异常|超时|连接等待|连接池|未释放)$/.test(term))&&name(term)?term:'（检索词已隐藏）';
}
function logActivity(emit:EmitReview,data:Materials,rows:z.infer<typeof logRows>,term?:string,skip=''){
 const scope=data.logScope,product=name(scope?.product);
 const title=term?'检索日志中的 '+keyword(term):'检索'+(product?' '+product+' 的':'')+'原始日志';
 const count=rows.length?'返回 '+rows.length+' 条脱敏摘录':'未取得可用摘录';
 const summary=[term?'AI 补查':'系统预读',scope&&scope.services+' 个服务，'+scope.files+' 份文件',skip||count].filter(Boolean);
 const locations=new Map<string,number[]>();
 for(const row of rows){
  const file=name(row.file);
  if(!file||!row.line)continue;
  const key=[name(row.service),file].filter(Boolean).join(' / ');
  const lines=locations.get(key)??[];
  lines.push(row.line);locations.set(key,lines);
 }
 const detail=[scope&&'来源  原任务 OSMU 归档'+(product?' · '+product:''),term&&'查询词  '+keyword(term),
  ...Array.from(locations,([file,lines])=>file+'   第 '+lines.join('、')+' 行'),
  scope?.partial&&'部分文件不可用或超出读取限制。',!rows.length&&(skip||'没有可用摘录，不能据此排除相关问题。')];
 emit('日志',title,summary.join(' · '),detail.filter(Boolean).join('\n'),term?'search':'document');
}
function materialActivity(emit:EmitReview,data:Materials){
 for(const skill of data.skills){
  const label=name(skill.title),source=data.defaultSkills?'当前默认配置':'原任务快照';
  const refs=skill.references.map(f=>f.name).filter(reviewPath);
  emit('Skill',label?'加载「'+label+'」':'加载 Skill',source+' · v'+skill.version,
   ['已读取 SKILL.md 和 '+skill.references.length+' 份参考资料',...refs].join('\n'),'book');
 }
 if(!data.skills.length)emit('Skill','未加载 Skill','本轮没有可用的已选 Skill');
 if(data.search||data.logs.length)logActivity(emit,data,data.logs);
 else emit('日志','未读取原始日志','原任务日志不可用，或当前采集范围无法核对','仅可使用已保留且仍然可用的摘要。','document');
}
function codeActivity(emit:EmitReview,repo:CodeView,mr:ExperienceMr|undefined,q:Exclude<Query,{op:'log'}>,text:string,initial:boolean,skip:string){
 const source=repo.source,project=source?.name??mr?.repo;
 const sha=source?.sha??(repo.side==='before'?mr?.baseSha:mr?.headSha)?.slice(0,12);
 const version=repo.side==='task'?'原任务基线':(mr?'MR !'+mr.iid+' ':'')+(repo.side==='before'?'修复前':'修复后');
 const scope=[initial?'系统预读':'AI 补查',version,sha&&/^[a-f0-9]{12}$/.test(sha)?sha:''].filter(Boolean);
 const detail=[project&&reviewPath(project)?project:''];
 let outcome=skip||'未取得可用摘录';
 if(q.op==='read'){
  const file=reviewSourcePath(q.path)?q.path:'';
  const lines=[...text.matchAll(/^(\d+): /gm)].map(m=>m[1]);
  if(text)outcome=lines.length?'第 '+lines[0]+(lines.length>1?'–'+lines.at(-1):'')+' 行':'从第 '+q.line+' 行起';
  detail.push(file,'请求起始行  '+q.line,lines.length?'返回行号  '+lines.join('、'):outcome);
  emit('代码','读取 '+(file.split('/').at(-1)||'代码文件'),[...scope,outcome].join(' · '),detail.filter(Boolean).join('\n'),'code');
 }else{
  const found=[...text.matchAll(/^([^:\n]+):(\d+): .+/gm)].filter(m=>reviewSourcePath(m[1]!));
  if(found.length)outcome='返回 '+found.length+' 个位置';
  detail.push('查询词  '+keyword(q.term));
  if(source?.limited)detail.push('此版本仅在已知文件内搜索。');
  detail.push(...found.map(m=>m[1]+'   第 '+m[2]+' 行'));
  if(!found.length)detail.push(skip||'没有可用摘录，不能据此排除其他调用位置。');
  emit('代码','搜索 '+keyword(q.term),[...scope,outcome].join(' · '),detail.filter(Boolean).join('\n'),'search');
 }
}
export type Research=Awaited<ReturnType<typeof openResearch>>;
export async function openResearch(store:TaskStore,input:RetroContext,mrs:ExperienceMr[],signal:AbortSignal,options:ResearchOptions){
 const plan=originalPlan(store,input);
 const provider=new Models(store).current().text;
 const words=symbols(mrs);
 const {materials=retrospectiveMaterials,openCode=openReviewCode,ensureCurrent,emit,...settings}=options;
 const data=await materials(store,input,signal,{...settings,clues:[...words,...(settings.clues??[])]});
 function check(){
  signal.throwIfAborted();
  if(JSON.stringify(new Models(store).current().text)!==JSON.stringify(provider))
   throw Error('复盘期间模型配置已变化，请核对后重新复盘');
  ensureCurrent();
  data.check();
 }
 check();
 if(emit)materialActivity(emit,data);
 const code=await openCode(store,input.id,input.plan?.seq,mrs,signal);
 try{
  check();
  if(!code.views.length)emit?.('代码','未读取代码仓','没有可核实的代码版本');
  const notes=[...data.notes,...code.notes];
  const entries:{id:string;label:string;content:unknown}[]=[];
  // Keep raw excerpts in this request only. A generated narrative must not
  // carry verbatim log lines or long source/Skill passages into the draft.
  const excerpts=new Set<string>();
  function remember(text:string,min=32){
   for(const line of text.split('\n')){
    const value=line.replace(/^(?:[^:]+:)?\d+: /,'').trim().replace(/\s+/g,' ');
    if(value.length<min)continue;
    if(value.length<=48)excerpts.add(value);
    else for(let n=0;n+32<=value.length;n+=16)excerpts.add(value.slice(n,n+32));
   }
  }
  for(const skill of data.skills){
   remember(skill.body);
   for(const ref of skill.references)remember(ref.body);
  }
  for(const row of data.logs)remember(row.text,18);
  function checkOutput(values:string[]){
   const body=values.map(s=>s.replace(/\s+/g,' ')).join('\n');
   for(const excerpt of excerpts)if(body.includes(excerpt))throw Error('复盘结论含日志或资料原文，请重新复盘');
  }
  const add=(label:string,content:unknown)=>entries.push({id:'E'+(entries.length+1),label,content});
  if(plan?.依据.length||plan?.文件.length)add('原任务的分析依据与验证计划（非实测结果）',plan);
  const skillLabels=data.skills.map(s=>'Skill '+s.title+' v'+s.version+'（'+s.origin+'）');
  data.skills.forEach((skill,i)=>add(skillLabels[i]!,skill));
  if(data.logs.length)add('原任务服务日志摘录',data.logs);
  const consulted=new Set<string>();
  const seen=new Set<string>();
  const requests:{query:Query;result:string}[]=[];
  let remaining=24000;
  async function inspect(q:Query,initial=false){
   signal.throwIfAborted();
   const key=JSON.stringify(q);
   if(seen.has(key))return;
   seen.add(key);
   let content='',label='原任务日志检索',skip=remaining<200?'摘录额度已用尽，未执行查询':'';
   const limit=Math.min(initial?1800:3000,remaining);
   let text='';
   if(q.op==='log'){
    if(!data.search)throw Error('复盘请求的日志不在当前任务可读范围内');
    if(data.logScope?.exhausted())skip='日志查询次数已用尽，未执行查询';
    if(!skip)content=data.search(q.term);
    const rows=content?logRows.parse(JSON.parse(content)):[];
    for(const row of rows)remember(row.text,18);
    text=clean(content,limit);
    if(emit)logActivity(emit,data,rows,q.term,skip);
   }else{
    const repo=code.views.find(v=>v.id===q.view);
    if(!repo)throw Error('复盘请求的资料不在当前任务可读范围内');
    label=repo.label+(q.op==='read'?' · '+q.path+' 由第 '+q.line+' 行起':' · 代码搜索');
    if(repo.source?.exhausted())skip='代码读取额度已用尽，未执行查询';
    if(!skip)content=q.op==='read'?await repo.read(q.path,q.line):await repo.search(q.term);
    signal.throwIfAborted();
    text=q.op==='search'?searchRows(content).slice(0,limit):clean(content,limit);
    if(emit){
     const mr=repo.mr?mrs[Number(repo.mr.slice(1))-1]:undefined;
     if(!skip&&!text&&repo.source?.exhausted())skip='代码读取额度已用尽，未取得可用摘录';
     codeActivity(emit,repo,mr,q,text,initial,skip);
    }
    if(content){
     consulted.add(repo.label);
     remember(content);
    }
   }
   signal.throwIfAborted();
   if(text){
    remaining-=text.length;
    add(label,text);
   }
   if(!initial)requests.push({query:q,result:text?'E'+entries.length:'没有可用摘录，不能由此断定不存在'});
  }
  // Seed both sides of the change so a one-turn answer still sees context.
  // Leave at least half the budget for the model to follow calls and logs.
  const seeds:Query[]=[],tasks:Query[]=[];
  for(const repo of code.views){
   const mr=repo.mr?mrs[Number(repo.mr.slice(1))-1]:undefined;
   const at=mr?location(mr.diff,repo.side==='before'):undefined;
   if(at)seeds.push({op:'read',view:repo.id,...at});
   else if(repo.side==='task'){
    const file=plan?.文件.find(reviewSourcePath);
    if(words[0])tasks.push({op:'search',view:repo.id,term:words[0]});
    else if(file)tasks.push({op:'read',view:repo.id,path:file,line:1});
   }
  }
  // Reserve space for MR versions even if the original task had many repos.
  for(const q of [...tasks.slice(0,1),...seeds,...tasks.slice(1)].slice(0,6))await inspect(q,true);
  const context={可查代码版本:code.views.map(({id,label,side,mr})=>({id,label,side,mr})),
   可检索日志:!!data.search,资料范围:notes,补充资料:entries,已查请求:requests};
  // Shrink supplemental excerpts first. Preserve the question, original MR
  // quotes and all evidence IDs so an omitted source can never be cited.
  function fit(system:string,input:object){
   if(!provider.active||!provider.contextWindow)return input;
   const note='受模型上下文限制，补充资料仅提供部分摘录';
   for(const limit of [Infinity,1200,500,160]){
    const payload=limit===Infinity?input:{...input,补充资料:entries.map(row=>{
     const text=typeof row.content==='string'?row.content:JSON.stringify(row.content);
     return text.length>limit?{...row,content:text.slice(0,limit)+'…'}:row;
    })};
    try{checkInput(provider,system+'\n'+JSON.stringify(payload));return payload;}
    catch{if(!notes.includes(note))notes.push(note);}
   }
   throw Error('复盘材料超过模型上下文窗口，请增大窗口、减少最大输出 Token 或分批复盘 MR');
  }
  function cite(ids:string[]){
   return ids.map(id=>{
    const row=entries.find(e=>e.id===id);
    if(!row)throw Error('模型引用了未读取的复盘资料，请重新复盘');
    return id+' · '+row.label;
   });
  }
  function summary(){
   const logs=data.logs.length||requests.some(r=>r.query.op==='log'&&r.result.startsWith('E'));
   const parts=[
    consulted.size?'已查阅 '+[...consulted].slice(0,4).join('、')+(consulted.size>4?' 等 '+consulted.size+' 个代码版本':''):
     code.views.length?'未取得可用代码摘录':'',
    logs?'已提供原任务日志摘录':'',
    ...skillLabels,...notes
   ];
   return clean(parts.filter(Boolean).map(part=>part.replace(/。$/,'')).join('。'),640);
  }
  return {context,check,checkOutput,fit,inspect,cite,summary,emit,canInspect:()=>remaining>=200&&(!!data.search||code.views.length>0),close:code.close};
 }catch(error){await code.close();throw error;}
}
