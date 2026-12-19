import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import Fastify from 'fastify';
import {z} from 'zod';
import {issueRoutes} from '../src/modules/issues/issues.js';
import {TaskStore} from '../src/platform/store.js';

const base='/api/issues',id='DTS10001';
const wrap=(value:unknown)=>({content:[{text:JSON.stringify(value)}]});
const response=(result:object)=>wrap({status:'success',result});
const results=z.object({items:z.array(z.object({id:z.string(),occurredAt:z.string().optional()})),errors:z.array(z.unknown()).optional()});

async function fixture(t:TestContext){
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();});
 const state={list:[{dtsBizNo:id,updateAt:'1'}] as Record<string,unknown>[],details:[] as Record<string,unknown>[],mode:''};
 const fields:string[][]=[];
 issueRoutes(app,store,async()=>async(method,params)=>{
  if(method==='initialize')return {};
  if(params.name==='getUserInfo')return response({});
  if(params.name==='listByVersionAndHead')return response({datas:state.list,total:state.list.length});
  assert.equal(params.name,'batchQueryTicket');
  const {arg1}=z.object({arg1:z.array(z.string())}).parse(params.arguments);
  fields.push(arg1);
  if(state.mode==='offline')throw Error('network');
  if(state.mode==='denied')return wrap({status:'failed',message:'无权限访问字段 dDefectOccurTime'});
  if(state.mode==='other')return wrap({status:'failed',message:'unknown field sSolutionDesign'});
  if(arg1.includes('dDefectOccurTime')){
   if(state.mode==='legacy')return wrap({status:'failed',message:'字段 dDefectOccurTime 不存在'});
   if(state.mode==='tool')return {isError:true,content:[{text:'Unsupported field: dDefectOccurTime'}]};
  }
  return response({datas:state.details});
 });
 assert.equal((await app.inject({method:'PUT',url:base+'/settings',payload:{mrs:false}})).statusCode,200);
 const post=(path:string,payload:object={})=>app.inject({method:'POST',url:base+path,payload});
 return {state,fields,post,
  fetch:async(ids=[id])=>results.parse((await post('/fetch',{ids})).json()),
  current:async()=>results.parse((await app.inject(base)).json()).items[0]?.occurredAt};
}

test('仅转换 DTS 发生时间，严格校验日期、时区和精度，不取创建或修改时间',async t=>{
 const {state,fetch}=await fixture(t);
 const ms=Date.parse('2028-02-29T16:05:06Z'),expected='2028-03-01 00:05:06';
 const samples:[unknown,string?][]=[
  [ms+999,expected],[String(ms),expected],[ms/1000,expected],[String(ms/1000),expected],
  ['2028-02-29T16:05:06.123Z',expected],['2028-02-29T17:05:06+01:00',expected],['2028-02-29T11:05:06-0500',expected],
  ['2028-02-29T16:05Z','2028-03-01 00:05:00'],['2028-03-01 00:05:06',expected],['2028/3/1 0:05','2028-03-01 00:05:00'],
  [undefined],[null],['2028-02-29'],['12:00'],['2026-02-29 12:00'],['2026-02-29T12:00:00Z'],
  ['2026-04-30 24:00:00'],['2026-03-01T12:30:45+26:00'],['12345678901'],['2026-04-30 12:59:30 extra']
 ];
 const ids=samples.map((_,i)=>'DTS'+(10001+i));
 state.details=samples.map(([dDefectOccurTime],i)=>({dtsBizNo:ids[i],dDefectOccurTime,createAt:ms,updateAt:ms}));
 const result=await fetch(ids);
 assert.deepEqual(result.errors,[]);
 assert.deepEqual(result.items.map(row=>row.occurredAt),samples.map(([,time])=>time));
});

test('手动抓取和待处理同步缺少时间时保留历史，明确返回 null 时清除',async t=>{
 const {state,fetch,current,post}=await fixture(t);
 const initial='2026-05-02 12:00:00';
 state.details=[{dtsBizNo:id,dDefectOccurTime:initial}];
 await fetch();
 state.details=[{dtsBizNo:id}];
 assert.equal((await fetch()).items[0]?.occurredAt,initial);
 state.mode='offline';
 assert.equal((await post('/sync')).json<{partial:number}>().partial,1);
 assert.equal(await current(),initial);
 state.mode='';
 await post('/sync');
 assert.equal(await current(),initial);
 state.list=[{dtsBizNo:id,updateAt:'1',dDefectOccurTime:null}];
 await post('/sync');
 assert.equal(await current(),undefined);
 state.list=[{dtsBizNo:id,updateAt:'2',dDefectOccurTime:initial}];
 await post('/sync');
 assert.equal(await current(),initial);
 state.details=[{dtsBizNo:id,dDefectOccurTime:null}];
 await fetch();
 assert.equal(await current(),undefined);
});

test('仅明确拒绝扩展字段时使用原查询，其他失败和空结果不重试',async t=>{
 const {state,fields,fetch}=await fixture(t);
 const args=['sSolutionDesign','dDefectOccurTime'];
 state.details=[{dtsBizNo:id}];
 for(const mode of ['legacy','tool']){
  fields.length=0;
  state.mode=mode;
  assert.equal((await fetch()).items[0]?.id,id);
  assert.deepEqual(fields,[args,['sSolutionDesign']]);
 }
 state.details=[];
 for(const mode of ['offline','denied','other','']){
  fields.length=0;
  state.mode=mode;
  assert.equal((await fetch()).errors?.length,1);
  assert.deepEqual(fields,[args]);
 }
});
