import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import Fastify from 'fastify';
import {TaskStore} from '../src/platform/store.js';
import {Models} from '../src/modules/models/models.js';
import {predict} from '../src/modules/issues/ai.js';
import {analysisRoutes,historicalMaterials} from '../src/modules/issues/analysis.js';
import {confirmedLessons,experienceDomain,rankLessons} from '../src/modules/issues/experience-recall.js';
import {libraryDomain,reviewSource} from '../src/modules/issues/retrospective-record.js';
import {compile} from '../src/modules/issues/rules.js';

const id='DTS10001',target='DTS10002',moduleName='故障助手';
const scope={id:target,modules:[moduleName],version:'27B',stage:'问题解决' as const};
const base={id,title:'历史记录',module:moduleName,version:'26A',revision:'r1'};
const shared={kind:'正向',stage:'问题解决',take:true,allModules:true};
function fixture(t:TestContext){
 const store=new TaskStore(':memory:');
 t.after(()=>store.close());
 store.putRecord('issue-data',id,{id,title:base.title});
 const automatic=(notes:object[],fields:object={})=>store.putRecord(experienceDomain,id,{
  ...base,group:'confirmed',status:'已关闭',checked:Date.now(),approval:'a1',summary:{notes},...fields});
 const manual=(notes:object[],fields:object={})=>store.putRecord(libraryDomain,id,{
  ...base,source:reviewSource(store,id),notes:notes.map(n=>({kind:'人工补充',stage:'问题解决',scope:'批量查询',...n})),...fields});
 return {store,automatic,manual};
}

test('逐条匹配问题单版本或全部版本，阶段和模块限制必须同时满足',t=>{
 const {store,automatic,manual}=fixture(t);
 const notes=[
  {text:'旧条目'},{text:'仅来源',versionScope:'current'},{text:'本模块通用',versionScope:'all'},
  {text:'跨模块全部版本',allModules:true,versionScope:'all'},
  {text:'跨模块限来源',allModules:true},{text:'不同阶段',versionScope:'all',stage:'类型判断'}
 ];
 automatic([...notes.map(n=>({kind:'正向',stage:'问题解决',take:true,...n})),{...shared,versionScope:'all',take:false,text:'未选'}]);
 manual(notes);
 const selected=(version:string,modules=scope.modules)=>confirmedLessons(store,{...scope,version,modules})
  .map(l=>l.notes.map(n=>n.text.split('（')[0]));
 const original=['旧条目','仅来源','本模块通用','跨模块全部版本','跨模块限来源'];
 const other=['本模块通用','跨模块全部版本'],sharedOnly=['跨模块全部版本'];
 assert.deepEqual(selected('26A'),[original,original]);
 assert.deepEqual(selected('27B'),[other,other]);
 assert.deepEqual(selected('27B',[]),[sharedOnly,sharedOnly]);
 assert.deepEqual(selected('27A',['其它模块']),[sharedOnly,sharedOnly]);
 assert.deepEqual(selected(''),[]);
 assert.deepEqual(confirmedLessons(store,{...scope,id}),[]);
 const hits=rankLessons(confirmedLessons(store,scope),'全部版本');
 assert.deepEqual(hits.map(h=>h.documentId),[id,'RETRO-'+id]);
 assert.ok(hits.every(h=>h.sourceVersion==='26A'&&h.service==='全部业务'&&h.name.includes('来源版本 26A')));
});

test('跨版本经验进入首轮和补查快照，撤回范围后复核失败，普通文档仍按目标版本隔离',async t=>{
 const {store,automatic,manual}=fixture(t);
 const app=Fastify(),signal=new AbortController().signal;
 t.after(()=>app.close());
 const ticket={title:'queryQueue',moduleName,versionCode:'27B'};
 const item={id:target,branch:'master',repositories:['Query']};
 const api=analysisRoutes(app,store,()=>ticket,signal);
 const doc='f32954b3-98d7-498b-a3d8-8e68740b4ca9';
 store.putRecord('kc-document',doc,{id:doc,name:'26A.md',folderId:null,status:'ready',updatedAt:'now',sections:[]});
 store.putRecord('issue-analysis-links',moduleName,{moduleName,scopes:[{service:'',repositories:[],documents:[doc],folders:[]}]});
 const auto={...shared,text:'queryQueue 检查超时',versionScope:'all'};
 automatic([auto,{...shared,text:'cacheTier 原版本限定'}]);
 const supplement={text:'cacheTier 先验证缓存',versionScope:'all'};
 manual([supplement,{text:'queryQueue 仅限原版本'}]);
 const plan=api.prepare(ticket,item),snapshot=await api.collect(plan);
 assert.deepEqual(plan.documents(),[]);
 assert.deepEqual(snapshot.knowledge.map(k=>k.excerpt),[auto.text]);
 const search=api.followUp(plan,snapshot,()=>{})!;
 const next=await search('cacheTier',signal);
 assert.match(next.message,/核对来源版本.*差异.*不得直接套用/);
 assert.equal(next.refs.length,1);
 assert.match(next.refs[0]!.name,/RETRO-DTS10001.*来源版本 26A/);
 assert.deepEqual(snapshot.knowledge.map(k=>k.sourceVersion),['26A','26A']);
 api.checkEvidence(snapshot);
 api.checkRevision(snapshot,item.repositories);
 assert.equal(historicalMaterials(store,id,snapshot).knowledge.length,0);
 const legacy=structuredClone(snapshot);
 delete legacy.knowledge[0]!.sourceVersion;
 assert.throws(()=>api.checkEvidence(legacy),/撤回/);
 const sameRelease={...legacy,version:base.version,knowledge:legacy.knowledge.slice(0,1)};
 api.checkEvidence(sameRelease);
 assert.equal(historicalMaterials(store,target,sameRelease).knowledge.length,1);
 manual([{...supplement,versionScope:'current'}]);
 assert.throws(()=>api.checkRevision(snapshot,item.repositories),/撤回/);
 assert.deepEqual(historicalMaterials(store,target,snapshot).knowledge.map(k=>k.documentId),[id]);
 automatic([auto],{approval:'a2'});
 assert.deepEqual(plan.lessons(),[]);
 assert.deepEqual(historicalMaterials(store,target,snapshot).knowledge,[]);
 assert.throws(()=>api.checkEvidence(snapshot),/撤回/);
});

test('跨版本模块和类型识别分别注明来源与差异核对要求，无目标版本不引用经验',async t=>{
 const {store,automatic,manual}=fixture(t);
 const text={active:true,url:'https://test.example/v1/chat/completions',model:'text'};
 const models=new Models(store);
 models.save({text,vision:{...text,active:false,docs:false,images:false}});
 manual([{stage:'模块识别',allModules:true,versionScope:'all',text:'查询失败核实所属模块'}]);
 automatic([{...shared,stage:'类型判断',versionScope:'all',text:'查询失败核实分类依据'},
  {...shared,versionScope:'all',text:'查询失败专用修复步骤'}]);
 const prompts:string[]=[];
 const mock:typeof fetch=async(_url,options)=>{
  prompts.push(String(options?.body));
  const result=prompts.length%2?{业务:moduleName,置信度:'高',判断依据:['标题包含查询失败']}:
   {分类:'功能单',置信度:'高',理由:'查询结果错误',分析依据:['标题包含查询失败'],方案:'检查结果'};
  return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
 };
 t.mock.method(globalThis,'fetch',mock);
 const kb=compile(['### 1. 故障助手\n- **典型关键词**：网元查询']);
 const cfg={enabled:true,active:'27B',text:true,category:true,vision:false,mrs:false,comments:false};
 const run=(b:string)=>predict({id:target,status:'开发人员实施修改',title:'查询失败',feature:'',detail:'',solution:'',
  severity:'',comments:'',projects:[],b,c:''},cfg,kb,models.current(),'stamp',new AbortController().signal,
  {module:true,category:true},{},undefined,store);
 const ai=await run('MAE V100R027C10B041');
 assert.match(prompts[0]!,/核实所属模块/);
 assert.doesNotMatch(prompts[0]!,/核实分类依据/);
 assert.match(prompts[1]!,/核实分类依据/);
 assert.doesNotMatch(prompts[1]!,/核实所属模块/);
 assert.doesNotMatch(prompts.join(''),/专用修复步骤/);
 for(const prompt of prompts)assert.match(prompt,/来源版本 26A.*核对来源版本.*差异.*不得直接套用/);
 assert.ok(ai.business?.sources.some(s=>s.includes('RETRO-'+id)&&s.includes('26A')));
 assert.ok(ai.category?.sources.some(s=>s.includes(id)&&s.includes('26A')));
 await run('');
 assert.equal(prompts.length,4);
 assert.doesNotMatch(prompts.slice(2).join(''),/核实所属模块|核实分类依据|来源版本 26A/);
});
