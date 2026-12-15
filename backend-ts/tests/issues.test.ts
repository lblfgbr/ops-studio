import {z} from 'zod';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {TaskStore} from '../src/platform/store.js';
import {issueRoutes} from '../src/modules/issues/issues.js';
import {compile,identify,version} from '../src/modules/issues/rules.js';

const sample=`### 1. 故障助手
- **典型关键词**：FM、告警
- [服务](ssh://example.org/org/FaultService.git)
### 2. 光路检测
- **典型关键词**：OTDR
### 3.1 关键词优先级
| P1 | - | - | FM、OTDR |
| P3 | - | - | 告警 |`;
test('按 B、C 字段解析，覆盖转测、指定版本、日期边界和无法识别',()=>{
 const b='MAE-MIE V100R027C10B041',c='MAE-NEM V100R027C00SPC100';
 assert.equal(version(b,c,'27B').branch,'master');
 assert.equal(version('',c,'27B').branch,'br_MAEV100R027C00_release');
 assert.equal(version(b,'','',new Date('2027-06-30T15:59Z')).inDev,true);
 assert.equal(version(b,'','',new Date('2027-06-30T16:00Z')).inDev,false);
 assert.match(version(b,'').stage,/TR4A/);
 assert.equal(version('bad',c).inDev,null);
 assert.equal(version('','').branch,'');
});
test('强词、弱词、英文边界、冲突与无效文档',()=>{
 const kb=compile([sample]);
 assert.equal(identify(kb,{title:'FMEMate 告警'},[]).name,'');
 assert.equal(identify(kb,{title:'FM 告警'},[]).name,'故障助手');
 assert.equal(identify(kb,{title:'OTDR'},['FaultService']).candidates.length,2);
 assert.equal(identify(kb,{title:'OTDR'},['FaultService']).name,'');
 assert.throws(()=>compile(['# 空白']));
});
test('抓取去重、部分失败、文档失效、配置开关及 MR 分页',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS2026121500001',doc=crypto.randomUUID();
 const calls:string[]=[];
 store.db.exec('CREATE TABLE knowledge_files(id TEXT PRIMARY KEY, content BLOB NOT NULL)');
 store.db.prepare('INSERT INTO knowledge_files VALUES (?,?)').run(doc,Buffer.from(sample));
 store.putRecord('kc-document',doc,{name:'业务.md',status:'ready'});
 issueRoutes(app,store,async()=>async(method,params)=>{
  if(method==='initialize')return {};
  const name=String(params.name);calls.push(name);
  const wrap=(v:unknown)=>({content:[{type:'text',text:JSON.stringify(v)}]});
  if(name==='getDtsRelMrList')return wrap({totalRows:2,totalPages:2,result:[{mrUrl:'https://example.org/o/FaultService/-/merge_requests/1'}]});
  if(name==='getCommentList')throw Error('secret');
  return wrap({status:'success',result:{datas:[{dtsBizNo:id,detailDesc:'<p>测试</p><img src="signed">',sProdCNoName:'MAE-MIE V100R027C10'}]}});
 });
 try{
  const save=(payload:object)=>app.inject({url:'/api/issues/settings',method:'PUT',payload});
  assert.equal((await save({enabled:true,documents:[doc],comments:true})).statusCode,200);
  const run=()=>app.inject({url:'/api/issues/fetch',method:'POST',payload:{ids:[id,id,'DTS99999']}});
  const res=await run();
  assert.doesNotMatch(res.body,/secret|signed/);
  assert.equal(res.json().items[0].module.name,'故障助手');
  assert.equal(res.json().errors.length,1);
  assert.equal(res.json().items[0].warnings.length,1);
  assert.equal(calls.filter(n=>n==='getDtsRelMrList').length,2);
  const edit=()=>app.inject({method:'PUT',url:'/api/issues/'+id+'/correction',payload:{raw:'MAE-MIE V100R027C00B041',module:'手动模块'}});
  assert.equal((await edit()).statusCode,200);
  const corrected=(await run()).json().items[0];
  assert.equal(corrected.module.name,'手动模块');
  assert.equal(corrected.automatic.module.name,'故障助手');
  assert.equal(corrected.version.code,'27A');
  const before=calls.length;
  const infer=(overwrite:boolean,ids=[id])=>app.inject({url:'/api/issues/infer',method:'POST',payload:{ids,version:true,module:false,overwrite}});
  assert.equal((await infer(false)).json().items[0].version.code,'27A');
  assert.equal((await infer(true,[id,'DTS00000'])).statusCode,404);
  assert.equal((await infer(false)).json().items[0].version.code,'27A');
  assert.equal((await infer(true)).json().items[0].version.code,'27B');
  assert.equal((await app.inject('/api/issues')).json().items[0].module.name,'手动模块');
  assert.equal(calls.length,before);
  assert.equal((await app.inject({url:'/api/issues/infer',method:'POST',payload:{ids:[id],version:false,module:true,overwrite:true}})).json().items[0].module.name,'故障助手');
  store.deleteRecord('kc-document',doc);
  assert.ok((await app.inject('/api/issues')).json().warning);
  assert.equal((await save({enabled:true,documents:[doc]})).statusCode,400);
  await save({enabled:false,mrs:false});calls.length=0;
  await run();assert.deepEqual(calls,['batchQueryTicket','batchQueryTicket']);
  const list=(await app.inject('/api/issues')).json().items;
  assert.equal(list.length,1);assert.equal(list[0].module.name,'');
  await edit();calls.length=0;
  const remove=()=>app.inject({method:'DELETE',url:'/api/issues/'+id});
  assert.equal((await remove()).statusCode,200);
  assert.equal((await remove()).statusCode,404);
  assert.deepEqual((await app.inject('/api/issues')).json().items,[]);
  assert.equal(calls.length,0);
  assert.equal((await run()).json().items[0].module.name,'');
 }finally{await app.close();store.close();}
});
test('DTS 客户端通过 JSON 和 SSE 读取单据，认证失败不泄露响应内容或覆盖历史',async()=>{
 const {client}=await import('../src/modules/autout/dts.js');
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS2026121500002';
 const original=globalThis.fetch;
 let denied=false;
 const methods:string[]=[];
 globalThis.fetch=async(_url,options)=>{
  if(denied)return new Response('internal secret',{status:403});
  const rpc=z.object({id:z.number(),method:z.string(),params:z.object({name:z.string().optional(),arguments:z.unknown().optional()})}).parse(JSON.parse(String(options?.body)));
  methods.push(rpc.params.name||rpc.method);
  if(rpc.method==='initialize')return Response.json({id:rpc.id,result:{}});
  assert.deepEqual(rpc.params.arguments,{arg0:[id],arg1:['sSolutionDesign'],arg2:true});
  const ticket={dtsBizNo:id,sProdBNoName:'MAE-MIE V100R027C10B041',briefDesc:'测试'};
  const text=JSON.stringify({status:'success',result:{datas:[ticket]}});
  const envelope={id:rpc.id,result:{content:[{type:'text',text}]}};
  return new Response('event: message\r\ndata: '+JSON.stringify(envelope)+'\r\n\r\n',{headers:{'Content-Type':'text/event-stream'}});
 };
 try{
  issueRoutes(app,store,()=>client('test-only'));
  await app.inject({method:'PUT',url:'/api/issues/settings',payload:{mrs:false}});
  const run=()=>app.inject({method:'POST',url:'/api/issues/fetch',payload:{ids:[id]}});
  assert.equal((await run()).json().items[0].version.code,'27B');
  assert.deepEqual(methods,['initialize','batchQueryTicket']);
  denied=true;
  const failed=await run();
  assert.equal(failed.statusCode,424);assert.doesNotMatch(failed.body,/internal secret|test-only/);
  assert.equal((await app.inject('/api/issues')).json().items.length,1);
 }finally{globalThis.fetch=original;await app.close();store.close();}
});

test('我的待处理按 Token 分页去重，缓存未变单据，失败保持旧快照，转出保留记录和修正',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:');
 const first={dtsBizNo:'DTS10001',briefDesc:'告警',updateAt:'a',sProdBNoName:'MAE-MIE V100R027C10B041'};
 const second={...first,dtsBizNo:'DTS10002'};
 let mode='pages',details=0;
 const pages:number[]=[];
 issueRoutes(app,store,async()=>async(method,params)=>{
  if(method==='initialize')return {};
  const args=z.record(z.string(),z.unknown()).parse(params.arguments);
  const wrap=(result:object)=>({content:[{text:JSON.stringify({status:'success',result})}]});
  if(params.name==='getUserInfo')return wrap({displayName:'测试用户'});
  if(params.name==='listByVersionAndHead'){
   assert.equal(args.arg4,'myTodos');assert.equal(args.arg1,200);
   const page=Number(args.arg0);pages.push(page);
   if(mode==='empty')return wrap({datas:[],total:0});
   if(mode==='single')return wrap({datas:[{...first,updateAt:'b'}],total:1});
   if(mode==='error'&&page===2)throw Error('sensitive');
   return wrap({datas:page===1?[first,first]:[second],total:'3'});
  }
  assert.equal(params.name,'batchQueryTicket');
  details++;
  if(mode==='single')throw Error('sensitive');
  return wrap({datas:[first,second]});
 });
 try{
  await app.inject({url:'/api/issues/settings',method:'PUT',payload:{mrs:false}});
  const sync=()=>app.inject({url:'/api/issues/sync',method:'POST'});
  const list=async()=>(await app.inject('/api/issues')).json();
  const snapshot=(await sync()).json();
  assert.deepEqual(pages,[1,2]);assert.equal(snapshot.account,'测试用户');
  assert.deepEqual(snapshot.ids,['DTS10001','DTS10002']);assert.equal(snapshot.added,2);
  assert.equal((await sync()).json().updated,0);assert.equal(details,1);
  await app.inject({url:'/api/issues/DTS10001/correction',method:'PUT',payload:{raw:'',module:'人工修正'}});
  const before=await list();
  mode='error';
  const failed=await sync();
  assert.equal(failed.statusCode,424);assert.doesNotMatch(failed.body,/sensitive/);
  assert.deepEqual(await list(),before);
  mode='single';
  assert.equal((await sync()).json().partial,1);
  const refreshed=await list();
  assert.deepEqual(refreshed.todos.ids,['DTS10001']);
  assert.equal(refreshed.items.length,2);
  assert.equal(refreshed.items[0].module.name,'人工修正');
  assert.equal(refreshed.items[0].version.code,'27B');
  mode='empty';assert.deepEqual((await sync()).json().ids,[]);
  assert.equal((await list()).items.length,2);
 }finally{await app.close();store.close();}
});

test('唯一强词也调用模型，注入全文和截图摘要，分类独立重跑且列表只读',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:'),doc=crypto.randomUUID(),id='DTS12345';
 const {Models}=await import('../src/modules/models/models.js');
 const text={active:true,url:'https://text.example/v1/chat/completions',model:'example',key:'api-secret'};
 new Models(store).save({text,vision:{...text,model:'vision',images:true,docs:true}});
 store.db.exec('CREATE TABLE knowledge_files(id TEXT PRIMARY KEY, content BLOB NOT NULL)');
 store.db.prepare('INSERT INTO knowledge_files VALUES (?,?)').run(doc,Buffer.from(sample+'\n知识末尾'));
 store.putRecord('kc-document',doc,{name:'业务.md',status:'ready'});
 issueRoutes(app,store,async()=>async()=>({content:[{text:JSON.stringify({status:'success',result:{datas:[
  {dtsBizNo:id,briefDesc:'FM',detailDesc:'<img src="/shot?signed"><img src="https://other.example/x">'}
 ]}})}]}));
 const original=globalThis.fetch,requests:string[]=[];
 let invalid=false;
 globalThis.fetch=async(url,options)=>{
  if(!options?.body){requests.push(String(url));return new Response(Buffer.from('89504e470d0a1a0a','hex'));}
  const body=String(options.body);requests.push(body);
  const content=body.includes('image_url')?'截图信息':invalid?'bad':JSON.stringify(body.includes('<knowledge>')?
   {业务:'光路检测',置信度:'中',判断依据:['截图']}:{分类:'功能单',置信度:'高',理由:'异常',分析依据:['截图'],方案:'定位'});
  return Response.json({choices:[{message:{content}}]});
 };
 try{
  const post=(path:string,payload:object)=>app.inject({method:'POST',url:'/api/issues/'+path,payload});
  await app.inject({method:'PUT',url:'/api/issues/settings',payload:{text:true,vision:true,enabled:true,mrs:false,documents:[doc]}});
  const result=await post('fetch',{ids:[id]});
  assert.doesNotMatch(result.body,/api-secret|signed|知识末尾/);
  assert.equal(result.json().items[0].module.name,'光路检测');
  assert.equal(requests.length,4);
  assert.match(requests[2]!,/知识末尾/);
  assert.match(requests[2]!,/唯一强匹配/);
  assert.match(requests[3]!,/截图信息/);
  assert.equal((await app.inject('/api/issues')).json().items[0].ai.category.result.分类,'功能单');
  await post('infer',{ids:[id],version:true,module:false});
  assert.equal(requests.length,4);
  invalid=true;
  await post('infer',{ids:[id],version:false,module:false,category:true});
  const item=(await app.inject('/api/issues')).json().items[0];
  assert.equal(requests.length,6);
  assert.match(item.ai.category.error,/格式/);
  assert.equal(item.review,true);
  assert.equal(item.module.name,'光路检测');
 }finally{globalThis.fetch=original;await app.close();store.close();}
});
