import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import Fastify from 'fastify';
import {Models} from '../src/modules/models/models.js';
import {predict} from '../src/modules/issues/ai.js';
import {compile} from '../src/modules/issues/rules.js';
import {TaskStore} from '../src/platform/store.js';
import {experienceRoutes,type Description} from '../src/modules/issues/experience.js';
import {confirmedLessons,experienceDomain} from '../src/modules/issues/experience-recall.js';
import type {ExperienceInput,ExperienceMr,ExperienceNote} from '../src/modules/issues/experience-types.js';

const id='DTS123456',api='/api/issues/experience';
const change=(iid=1):ExperienceMr=>({repo:'org/Net',iid,branch:'master',url:'',merged:true,sha:'a'.repeat(40),file:'src.ts',diff:'--- src.ts\n+++ src.ts\n+ update()'});
const positive:ExperienceNote={kind:'正向',stage:'问题解决',take:true,source:'Net !1',text:'网元查询检查缓存是否有效'};
const negative:ExperienceNote={kind:'负向',stage:'类型判断',take:true,source:'人工修正',text:'查询异常并非一定是性能问题'};
type Row={id:string;status:string;cycle:number;rev:number;revision:string;label:string;group:string;reason:string;busy:boolean;previous:ExperienceNote[];notes:ExperienceNote[];mrs:ExperienceMr[]};
function setup(t:TestContext,initial='开发人员实施修改'){
 const store=new TaskStore(':memory:'),app=Fastify();
 const ticket:Description={id,title:'网元查询',ticket:'缓存未刷新',module:'故障助手',type:'功能单',version:'27B',branch:'master',
  status:initial,code:'',solution:'',corrections:[],working:false};
 const source={ticket,online:true,codehub:true,mrs:[change()],refuse:false,calls:0,inputs:new Array<ExperienceInput>(),pause:Promise.resolve()};
 const tracker=experienceRoutes(app,store,{
  connect:async()=>async()=>({}),details:async()=>source.online?new Map([[id,{}]]):new Map(),
  describe:()=>({...ticket}),changed:()=>{},
  mrs:async()=>{source.calls++;if(!source.codehub)throw Error();return source.mrs;},
  summarize:async(_store,input)=>{
   source.inputs.push(input);await source.pause;
   if(source.refuse)throw Error('internal-secret');
   return {solution:'校验缓存',adoption:'部分采纳',compare:[],notes:[positive,negative]};
  }
 });
 t.after(async()=>{await app.close();store.close();});
 const read=async()=>(await app.inject(api)).json<{items:Row[]}>().items[0]!;
 async function idle(){
  for(let i=0;i<80;i++){
   const row=await read();
   if(!row.busy)return row;
   await tick();
  }
  throw Error('回查未完成');
 }
 const post=(path:string,payload:object)=>app.inject({url:api+path,method:'POST',payload});
 const sync=async(status=ticket.status,one=false)=>{
  ticket.status=status;
  const refresh=await post('/refresh',one?{id}:{});
  assert.equal(refresh.statusCode,200,refresh.body);
  return idle();
 };
 const review=(row:Row,action='confirm',notes=row.notes)=>post('/'+id+'/review',{revision:row.revision,action,...(action==='confirm'?{notes}:{})});
 const recall=(stage:ExperienceNote['stage']='问题解决')=>confirmedLessons(store,{stage,modules:[ticket.module],version:'27B',id:'DTS99999'});
 tracker.local(id);
 return {app,store,ticket,tracker,source,read,idle,post,sync,review,recall};
}

test('只在离开开发且同分支 MR 全部合入后总结，确认、忽略和撤回均按草稿版本生效',async t=>{
 const {app,sync,source,review,read,recall}=setup(t);
 assert.equal((await sync()).label,'待流转');
 assert.equal(source.calls,0);
 source.mrs=[change(),{...change(2),merged:false},{...change(3),branch:'release'}];
 assert.equal((await sync('待验证')).label,'待合入');
 assert.equal(source.inputs.length,0);
 source.mrs[1]=change(2);
 const draft=await sync();
 assert.equal(draft.rev,1);assert.equal(draft.group,'draft');
 assert.equal(source.inputs[0]?.mrs.length,2);
 assert.deepEqual(recall(),[]);
 assert.equal((await review(draft,'confirm',[])).statusCode,400);
 assert.equal((await review(draft,'confirm',[{...positive,source:'伪造引用'}])).statusCode,400);
 assert.equal((await review(draft,'confirm',[{...positive,text:'token=secret'}])).statusCode,400);
 assert.equal((await review(draft,'skip')).statusCode,200);
 assert.equal((await review(draft)).statusCode,409);
 const ignored=await sync('验证通过');
 assert.equal(ignored.group,'ignored');
 assert.equal((await review(ignored,'edit')).statusCode,200);
 const row=await read();
 assert.equal((await review(row,'confirm',[{...positive,text:'网元查询先检查缓存'},{...negative,take:false}])).statusCode,200);
 assert.equal(recall()[0]?.notes[0]?.text,'网元查询先检查缓存');
 assert.deepEqual(recall('类型判断'),[]);
 const confirmed=await sync();
 assert.equal(confirmed.group,'confirmed');
 assert.equal(source.inputs.length,1);
 assert.deepEqual((await app.inject(api+'?brief=1')).json().items,[{id,label:'已确认',group:'confirmed'}]);
 assert.equal((await review(confirmed,'edit')).statusCode,200);
 assert.deepEqual(recall(),[]);
});
test('确认前新增合入使旧稿失效，回查中断停用，退回后必须有新合入，撤销后停止',async t=>{
 const {source,sync,review,idle,recall}=setup(t);
 const draft=await sync('待验证');
 source.mrs.push(change(2));
 assert.equal((await review(draft)).statusCode,409);
 const amended=await idle();
 assert.equal(amended.rev,2);assert.equal(amended.previous.length,2);
 assert.equal((await review(amended)).statusCode,200);
 assert.equal(recall('类型判断').length,1);
 source.online=false;
 assert.equal((await sync()).label,'待核实');
 assert.deepEqual(recall(),[]);
 source.online=true;
 assert.equal((await sync()).group,'confirmed');
 const dev=await sync('退回开发');
 assert.equal(dev.label,'已退回');assert.equal(dev.cycle,2);
 assert.deepEqual(recall(),[]);
 assert.equal((await sync('待验证')).label,'待合入');
 source.mrs.push(change(3));
 const next=await sync();
 assert.equal(next.rev,3);
 assert.deepEqual(next.mrs.map(m=>m.iid),[3]);
 assert.equal((await review(next)).statusCode,200);
 assert.equal((await sync('已撤销')).label,'已停止');
 assert.deepEqual(recall(),[]);
});
test('状态未知或初次见单已过开发不推断流转，失败不自动重放，单号回查可恢复',async t=>{
 const {sync,source,ticket}=setup(t,'验证通过');
 assert.equal((await sync()).label,'待核实');
 assert.equal(source.calls,0);
 ticket.code='DTS009';
 assert.equal((await sync('调整中')).label,'待流转');
 ticket.code='';
 assert.equal((await sync('转派')).label,'待核实');
 source.refuse=true;
 const failed=await sync('待验证');
 assert.equal(failed.group,'tracking');assert.doesNotMatch(JSON.stringify(failed),/internal-secret/);
 source.refuse=false;
 await sync();
 assert.equal(source.inputs.length,1);
 assert.equal((await sync('待验证',true)).group,'draft');
 assert.equal(source.inputs.length,2);
});
test('正在生成时本地收到退回，迟到结果不会覆盖新状态或重新创建已删除单据',async t=>{
 const {source,tracker,ticket,idle,post,store}=setup(t);
 function pause(){
  let resolve!:()=>void;
  const promise=new Promise<void>(resume=>{resolve=resume;});
  return {promise,resolve};
 }
 const paused=pause();source.pause=paused.promise;
 ticket.status='待验证';
 await post('/refresh',{});
 assert.equal(source.inputs.length,1);
 ticket.status='退回开发';tracker.local(id);paused.resolve();
 const row=await idle();assert.equal(row.rev,0);assert.equal(row.label,'已退回');
 const wait=pause();source.pause=wait.promise;source.mrs.push(change(2));
 ticket.status='待验证';await post('/refresh',{});
 tracker.remove(id);wait.resolve();await tick();
 assert.equal(store.getRecord(experienceDomain,id),undefined);
});

test('回查 MR 失败也记录 DTS 进度，旧关联暂时消失或补齐合入 SHA 不会跨轮使用',async t=>{
 const {sync,source,review,tracker,read,recall}=setup(t);
 source.codehub=false;
 const failed=await sync('待验证');
 assert.equal(failed.label,'待核实');assert.equal(failed.status,'待验证');
 assert.equal((await sync('开发人员实施修改')).cycle,2);
 source.codehub=true;
 const draft=await sync('待验证');
 assert.equal((await review(draft)).statusCode,200);
 const approval=recall()[0]?.revision;
 tracker.remove(id);
 assert.equal((await read()).group,'confirmed');
 assert.equal((await sync('验证通过')).group,'confirmed');
 assert.equal(recall()[0]?.revision,approval);
 source.mrs=[];assert.equal((await sync()).label,'待合入');
 assert.equal((await sync('退回开发')).cycle,3);
 source.mrs=[{...change(),sha:'b'.repeat(40)}];
 assert.equal((await sync('待验证')).label,'待合入');
 assert.equal(source.inputs.length,1);
});

test('识别的两个阶段独立选用已确认经验，隔离解决细节、自身、未勾选内容和其它版本',async t=>{
 const store=new TaskStore(':memory:');
 t.after(()=>store.close());
 const text={active:true,url:'https://test.example/v1/chat/completions',model:'text'};
 const models=new Models(store);models.save({text,vision:{...text,active:false,docs:false,images:false}});
 const prompts:string[]=[];
 const mock:typeof fetch=async(_url,options)=>{
  prompts.push(String(options?.body));
  const result=prompts.length===1?{业务:'故障助手',置信度:'高',判断依据:['标题提到网元查询']}:
   {分类:'功能单',置信度:'高',理由:'结果有误',分析依据:['标题包含查询'],方案:'检查结果'};
  return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
 };
 t.mock.method(globalThis,'fetch',mock);
 const sample={title:'网元查询',module:'故障助手',version:'27B',approval:'one',group:'confirmed',checked:Date.now()};
 const module={...positive,stage:'模块识别',text:'关联经验甲'},category={...negative,text:'关联经验乙'};
 const seed=(key:string,tag:string,version:string)=>store.putRecord(experienceDomain,key,{...sample,id:key,version,
  summary:{notes:[module,category].map(n=>({...n,text:tag}))}});
 store.putRecord(experienceDomain,'DTS55555',{...sample,id:'DTS55555',summary:{notes:[module,category,
  {...positive,text:'修复细节'}, {...module,take:false,text:'没有勾选'}]}});
 seed(id,'本单历史','27B');seed('DTS99999','过期版本','26B');
 const kb=compile(['### 1. 故障助手\n- **典型关键词**：网元查询']);
 const cfg={enabled:true,active:'27B',text:true,category:true,vision:false,mrs:false,comments:false};
 const input={id,status:'开发人员实施修改',title:'故障助手网元查询',detail:'',solution:'',feature:'',comments:'',severity:'',
  b:'MAE-MIE V100R027C10B041',c:'',projects:[]};
 const ai=await predict(input,cfg,kb,models.current(),'stamp',new AbortController().signal,{module:true,category:true},{},undefined,store);
 assert.equal(prompts.length,2);
 assert.match(prompts[0]!,/关联经验甲/);assert.doesNotMatch(prompts[0]!,/关联经验乙/);
 assert.match(prompts[1]!,/关联经验乙/);assert.doesNotMatch(prompts[1]!,/关联经验甲/);
 assert.doesNotMatch(prompts.join(''),/本单历史|过期版本|修复细节|没有勾选/);
 assert.ok(ai.category?.sources.some(s=>s.includes('DTS55555')));
});
