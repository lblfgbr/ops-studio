import {z} from 'zod';
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify,{type FastifyInstance} from 'fastify';
import {setTimeout as delay} from 'node:timers/promises';
import {FileLogs} from '../src/infrastructure/file-logs.js';
import {Models} from '../src/modules/models/models.js';
import {TaskStore} from '../src/platform/store.js';
import {issueRoutes} from '../src/modules/issues/issues.js';
import {libraryDomain,reviewSource} from '../src/modules/issues/retrospective-record.js';
import {compile,identify,version} from '../src/modules/issues/rules.js';

function gate(){
 let resolve!:()=>void;
 const promise=new Promise<void>(r=>{resolve=r;});
 return {promise,resolve};
}
async function settled(app:FastifyInstance){
 for(let i=0;i<200;i++){
  const items=(await app.inject('/api/issues')).json().items;
  if(items.every((t:{job?:{stage:string}})=>!t.job||['done','failed','interrupted'].includes(t.job.stage)))return items;
  await delay(10);
 }
 throw Error('推断未结束');
}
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
test('目标分支校验修复分支长度，禁止绕过当前任务，已失效历史不锁定问题单',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS12345',seq='aaaaaaaaaaaa';
 issueRoutes(app,store);
 try{
  const update=(branch:string)=>app.inject({method:'PUT',url:'/api/issues/'+id+'/target',payload:{branch}});
  store.putRecord('issue-data',id,{id,b:'',c:''});
  const username='w'+'1'.repeat(99);
  store.putRecord('auto-ut-report-config','main',{config:{username}});
  const longest='x'.repeat(255-username.length-id.length-2);
  assert.equal((await update(longest+'x')).statusCode,409);
  assert.equal((await update(longest)).statusCode,200);
  assert.equal((await update('release/'+longest)).statusCode,200);
  assert.equal((await update('b'.repeat(201))).statusCode,400);
  for(const state of ['失败','UT 失败','已中断','已创建 MR']){
   store.putRecord('issue-fix',seq,{seq,id,state});
   assert.equal((await update('main')).statusCode,409);
  }
  store.putRecord('issue-fix',seq,{seq,id,state:'已中断',superseded:true});
  assert.equal((await update('main')).statusCode,200);
 }finally{await app.close();store.close();}
});
test('手动复盘不把版本推测的分支当作合入要求，保留明确指定的目标和历史方案分支',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='LOCAL000012',seq='aaaaaaaaaaaa';
 t.after(async()=>{await app.close();store.close();});
 issueRoutes(app,store);
 store.putRecord('issue-data',id,{id,b:'27B',c:'',title:'查询超时',source:'local',status:'',detail:'',solution:'',
  comments:'',projects:[],feature:'',manual:{module:'探测',category:'功能问题',raw:''}});
 const base='/api/issues/'+id;
 const read=async()=>{
  const response=await app.inject(base+'/retrospective');
  assert.equal(response.statusCode,200);
  return response.json<{branch:string;plans:{seq:string;branch:string}[]}>();
 };
 const update=async(branch:string|null)=>{
  const response=await app.inject({method:'PUT',url:base+'/target',payload:{branch}});
  assert.equal(response.statusCode,200);
 };
 assert.equal((await read()).branch,'');
 await update('release/27B');
 assert.equal((await read()).branch,'release/27B');
 await update(null);
 store.putRecord('issue-fix',seq,{seq,id,branch:'release/historical',plan:{version:1,cause:'超时',solution:'调整轮询'}});
 const data=await read();
 assert.equal(data.branch,'');
 assert.equal(data.plans[0]?.branch,'release/historical');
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
  assert.equal(res.json().items[0].job.stage,'queued');
  const [finished]=await settled(app);
  assert.equal(finished.module.name,'故障助手');
  assert.partialDeepStrictEqual(store.getRecord('issue-data',id),{recognition:{module:'故障助手'}});
  assert.equal(finished.archivedRecognition,undefined);
  assert.equal(finished.information.详情截图.状态,'未评估');
  assert.match(finished.information.详情截图.说明,/含有截图/);
  assert.equal(res.json().errors.length,1);
  assert.equal(finished.warnings.length,1);
  assert.equal(calls.filter(n=>n==='getDtsRelMrList').length,2);
  const branch='release/27A',target=(value:string|null)=>app.inject({method:'PUT',url:'/api/issues/'+id+'/target',payload:{branch:value}});
  for(const value of ['','--upload-pack=tool','release/../main','release/.hidden','release/a.lock','test/']){
   assert.equal((await target(value)).statusCode,400);
  }
  assert.deepEqual((await target(branch)).json(),{id,targetBranch:branch});
  const edit=()=>app.inject({method:'PUT',url:'/api/issues/'+id+'/correction',payload:{raw:'MAE-MIE V100R027C00B041',module:'手动模块'}});
  assert.equal((await edit()).statusCode,200);
  await run();
  const [corrected]=await settled(app);
  assert.equal(corrected.module.name,'手动模块');
  assert.equal(corrected.automatic.module.name,'故障助手');
  assert.equal(corrected.version.code,'27A');
  assert.equal(corrected.targetBranch,branch);
  const before=calls.length;
  const infer=(overwrite:boolean,ids=[id])=>app.inject({url:'/api/issues/infer',method:'POST',payload:{ids,version:true,module:false,overwrite}});
  assert.equal((await infer(false)).json().items[0].version.code,'27A');
  assert.equal((await infer(true,[id,'DTS00000'])).statusCode,404);
  assert.equal((await infer(false)).json().items[0].version.code,'27A');
  assert.equal((await infer(true)).json().items[0].version.code,'27B');
  assert.equal((await app.inject('/api/issues')).json().items[0].targetBranch,branch);
  assert.deepEqual((await target(null)).json(),{id,targetBranch:null});
  assert.equal((await app.inject('/api/issues')).json().items[0].targetBranch,undefined);
  assert.equal((await app.inject('/api/issues')).json().items[0].module.name,'手动模块');
  assert.equal(calls.length,before);
  assert.equal((await app.inject({url:'/api/issues/infer',method:'POST',payload:{ids:[id],version:false,module:true,overwrite:true}})).json().items[0].module.name,'故障助手');
  store.deleteRecord('kc-document',doc);
  assert.ok((await app.inject('/api/issues')).json().warning);
  assert.equal((await save({enabled:true,documents:[doc]})).statusCode,400);
  await save({enabled:false,mrs:false});calls.length=0;
  await run();assert.deepEqual(calls,['batchQueryTicket']);
  const list=(await app.inject('/api/issues')).json().items;
  assert.equal(list.length,1);assert.equal(list[0].module.name,'');
  await edit();calls.length=0;
  const remove=()=>app.inject({method:'DELETE',url:'/api/issues/'+id});
  assert.equal((await remove()).statusCode,200);
  assert.equal((await remove()).statusCode,404);
  assert.equal((await target(branch)).statusCode,404);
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
  assert.deepEqual(rpc.params.arguments,{arg0:[id],arg1:['sSolutionDesign','dDefectOccurTime'],arg2:true});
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
 const first={dtsBizNo:'DTS10001',briefDesc:'告警',dtsStatus:'DTS009',updateAt:'a',sProdBNoName:'MAE-MIE V100R027C10B041'};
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
  assert.equal((await app.inject({url:'/api/issues/DTS10001/target',method:'PUT',payload:{branch:'patch/test'}})).statusCode,200);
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
  assert.equal(refreshed.items[0].targetBranch,'patch/test');
  mode='empty';assert.deepEqual((await sync()).json().ids,[]);
  assert.equal((await list()).items.length,2);
 }finally{await app.close();store.close();}
});

test('唯一强词也调用模型，仅使用规则与单据证据，分类独立重跑且列表只读',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:'),doc=crypto.randomUUID(),id='DTS12345';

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
  const content=body.includes('image_url')?'截图信息':invalid?'bad':JSON.stringify(body.includes('模块规则')?
   {业务:'光路检测',置信度:'中',判断依据:['截图']}:{分类:'功能单',置信度:'高',理由:'异常',分析依据:['截图'],方案:'定位'});
  return Response.json({choices:[{message:{content}}]});
 };
 try{
  const post=(path:string,payload:object)=>app.inject({method:'POST',url:'/api/issues/'+path,payload});
  await app.inject({method:'PUT',url:'/api/issues/settings',payload:{text:true,vision:true,enabled:true,mrs:false,documents:[doc]}});
  const result=await post('fetch',{ids:[id]});
  assert.doesNotMatch(result.body,/api-secret|signed|知识末尾/);
  assert.equal(result.json().items[0].job.stage,'queued');
  assert.match(result.json().items[0].fixBlocked,/等待/);
  const [ready]=await settled(app);
  assert.equal(ready.module.name,'光路检测');
  const recognition={module:'光路检测',category:'功能单'};
  assert.partialDeepStrictEqual(store.getRecord('issue-data',id),{recognition});
  assert.equal(ready.recognition,undefined);
  assert.equal(ready.archivedRecognition,undefined);
  assert.equal(ready.fixBlocked,'');
  assert.equal(requests.length,4);
  assert.doesNotMatch(requests[2]!,/知识末尾|ssh:|example.org|signed/);
  assert.match(requests[2]!,/FaultService/);
  assert.doesNotMatch(requests[3]!,/知识末尾|FaultService|唯一强匹配/);
  assert.match(requests[2]!,/唯一强匹配/);
  assert.match(requests[2]!,/截图信息/);
  assert.ok(ready.ai.business.sources.includes('截图摘要'));
  assert.ok(ready.ai.category.sources.includes('截图摘要'));
  assert.match(requests[3]!,/截图信息/);
  assert.equal((await app.inject('/api/issues')).json().items[0].ai.category.result.分类,'功能单');
  await post('infer',{ids:[id],version:true,module:false});
  assert.equal(requests.length,4);
  const reviseDocument=(text:string)=>store.db.prepare('UPDATE knowledge_files SET content=? WHERE id=?').run(Buffer.from(text),doc);
  reviseDocument(sample+'\n更新后的排障正文');
  const unchanged=(await app.inject('/api/issues')).json();
  assert.equal(unchanged.recognitionStamp,ready.ai.business.signature);
  assert.deepEqual(unchanged.items[0].ai,ready.ai);
  reviseDocument(sample.replaceAll('OTDR','OTDR2'));
  const changed=(await app.inject('/api/issues')).json();
  assert.notEqual(changed.recognitionStamp,unchanged.recognitionStamp);
  assert.equal(changed.items[0].ai.business,undefined);
  assert.equal(changed.items[0].archivedRecognition,undefined);
  assert.deepEqual(changed.items[0].ai.category,ready.ai.category);
  assert.ok(changed.items[0].review);
  reviseDocument(sample);
  invalid=true;
  await post('infer',{ids:[id],version:false,module:false,category:true});
  const [item]=await settled(app);
  assert.equal(requests.length,6);
  assert.match(item.ai.category.error,/格式/);
  assert.partialDeepStrictEqual(store.getRecord('issue-data',id),{recognition});
  assert.equal(item.review,true);
  const run=await post('runs',{items:[{id,repo:'Demo',branch:'main'}]});
  assert.equal(run.statusCode,409);
  assert.match(run.body,/分类/);
  store.putRecord('issue-data',id,{...store.getRecord<object>('issue-data',id),handled:true});
  await app.inject({method:'PUT',url:'/api/issues/settings',payload:{enabled:false,text:false,mrs:false}});
  const refetched=await post('fetch',{ids:[id]});
  const archived=refetched.json().items[0];
  assert.deepEqual(archived.archivedRecognition,recognition);
  assert.equal(archived.module.name,'');
  assert.equal(archived.ai.category,undefined);
  assert.ok(archived.fixBlocked);
  assert.deepEqual((await app.inject('/api/issues')).json().items[0].archivedRecognition,recognition);
  assert.equal(store.records('issue-fix').length,0);
  assert.equal(item.module.name,'光路检测');
 }finally{globalThis.fetch=original;await app.close();store.close();}
});

test('分类首轮 JSON 不完整时立即记录实际模型和脱敏结构，不把模型原文写入单据',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS12345';
 const root=await mkdtemp(join(tmpdir(),'issue-classification-'));
 t.after(async()=>{await app.close();store.close();await rm(root,{recursive:true,force:true});});
 const file=join(root,'issues','classification.jsonl');
 const text={active:true,url:'https://text.example/v1/chat/completions',model:'category-alias',key:'private-api-key'};
 new Models(store).save({text,vision:{...text,active:false,images:false,docs:false}});
 const row={dtsBizNo:id,briefDesc:'内部单据标题',detailDesc:'内部详细材料'};
 issueRoutes(app,store,async()=>async(method,params)=>{
  if(method==='initialize')return {};
  assert.equal(params.name,'batchQueryTicket');
  return {content:[{text:JSON.stringify({status:'success',result:{datas:[row]}})}]};
 },new FileLogs(root));
 const model='gateway-category-v2';
 const content='{"分类":"功能单","理由":"客户隐私说明","分析依据":["private-evidence"],"方案":"private-api-key';
 let calls=0,beforeRetry:string|undefined;
 t.mock.method(globalThis,'fetch',async()=>{
  // If the policy allows a retry, the first reply must already be on disk.
  if(++calls===2)beforeRetry=existsSync(file)?readFileSync(file,'utf8'):'';
  return Response.json({model,choices:[{message:{content,reasoning_content:'private-reasoning'}}]});
 });
 const settings={text:true,category:true,enabled:false,mrs:false};
 assert.equal((await app.inject({method:'PUT',url:'/api/issues/settings',payload:settings})).statusCode,200);
 const queued=await app.inject({method:'POST',url:'/api/issues/fetch',payload:{ids:[id]}});
 assert.equal(queued.statusCode,200);
 const batch=z.uuid().parse(queued.json().items[0].job.batch);
 const [failed]=await settled(app);
 assert.equal(failed.job.stage,'failed');
 const log=readFileSync(file,'utf8');
 const first=(beforeRetry??log).split('\n').filter(Boolean).map(line=>JSON.parse(line)).find(e=>e.attempt===1&&e.response);
 assert.ok(first,'首次模型回复应在纠正前写入分类日志');
 assert.deepEqual([first.id,first.batch,first.phase,first.model,first.requestedModel],[id,batch,'initial',model,text.model]);
 assert.match(first.response,/\{.*分类.*:.*理由.*:.*分析依据.*:.*\[/s);
 const privateReply=/客户隐私说明|private-evidence|private-api-key|private-reasoning/;
 assert.doesNotMatch(log,privateReply);
 assert.doesNotMatch(log,/内部单据标题|内部详细材料|text\.example/);
 assert.doesNotMatch(JSON.stringify([failed,store.getRecord('issue-data',id)]),privateReply);
});

test('两次分类失败仅提示错误字段，单独重试类型时复用两张截图并保留多项方案',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS12345';
 t.after(async()=>{await app.close();store.close();});
 const text={active:true,url:'https://text.example/v1/chat/completions',model:'text'};
 const vision={...text,url:'https://vision.example/v1/chat/completions',model:'vision',images:true,docs:false};
 new Models(store).save({text,vision});
 const row={dtsBizNo:id,briefDesc:'授权过期',detailDesc:'<img src="/one.png"><img src="/two.png">'};
 let details=0,downloads=0,scans=0;
 issueRoutes(app,store,async()=>async(method,params)=>{
  if(method==='initialize')return {};
  assert.equal(params.name,'batchQueryTicket');
  details++;
  return {content:[{text:JSON.stringify({status:'success',result:{datas:[row]}})}]};
 });
 const prompts:string[]=[];
 const answer={分类:'功能单',置信度:'高',理由:'授权校验有误',分析依据:['标题：授权过期'],方案:['核对授权','补充用例']};
 const png=Buffer.from('89504e470d0a1a0a','hex');
 const mock:typeof fetch=async(url,options)=>{
  if(!options?.body){downloads++;return new Response(png);}
  const reply=(content:string)=>Response.json({choices:[{message:{content}}]});
  if(String(url)===vision.url)return reply('授权提示图'+(++scans));
  assert.equal(String(url),text.url);
  prompts.push(String(options.body));
  return reply(JSON.stringify(prompts.length<=2?{...answer,分类:'private-invalid-label',方案:'核对授权'}:answer));
 };
 t.mock.method(globalThis,'fetch',mock);
 const post=(path:string,payload:object)=>app.inject({method:'POST',url:'/api/issues/'+path,payload});
 const settings={text:true,vision:true,category:true,enabled:false,mrs:false};
 assert.equal((await app.inject({method:'PUT',url:'/api/issues/settings',payload:settings})).statusCode,200);
 assert.equal((await post('fetch',{ids:[id]})).statusCode,200);
 const [failed]=await settled(app);
 assert.equal(prompts.length,2);
 assert.equal(failed.job.stage,'failed');
 assert.equal(failed.ai.category.result,null);
 assert.match(failed.ai.category.error,/分类/);
 assert.doesNotMatch(JSON.stringify([failed,store.getRecord('issue-data',id)]),/private-invalid-label/);
 assert.deepEqual(failed.ai.images.notes,['授权提示图1','授权提示图2']);
 assert.equal(failed.ai.images.items.length,2);
 for(const item of failed.ai.images.items){
  const preview=await app.inject('/api/issues/'+id+'/screenshots/'+item.previewId);
  assert.equal(preview.statusCode,200);
  assert.deepEqual(preview.rawPayload,png);
 }
 assert.equal((await post('infer',{ids:[id],version:false,module:false,category:true})).statusCode,200);
 const [retried]=await settled(app);
 assert.equal(retried.job.stage,'done');
 assert.deepEqual([details,downloads,scans,prompts.length],[1,2,2,3]);
 assert.deepEqual(retried.ai.images,failed.ai.images);
 for(const note of failed.ai.images.notes)assert.ok(prompts[2]!.includes(note));
 assert.equal(retried.ai.category.error,'');
 assert.equal(retried.ai.category.result.分类,'功能单');
 assert.match(retried.ai.category.result.方案,/核对授权[\s\S]*补充用例/);
});

test('截图下载失败时拦截自动解决，重新推断不重复下载，重新抓取恢复后保留人工模块',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS67890';
 const text={active:true,url:'https://example.org/v1/chat/completions',model:'text'};
 new Models(store).save({text,vision:{...text,model:'vision',images:true,docs:false}});
 issueRoutes(app,store,async()=>async()=>({content:[{text:JSON.stringify({status:'success',result:{datas:[
  {dtsBizNo:id,briefDesc:'查询耗时超标',detailDesc:'<img src="/demo.png">'}
 ]}})}]}));
 const original=globalThis.fetch;
 let downloads=0;
 globalThis.fetch=async(_,options)=>{
  if(!options?.body)return ++downloads===1?new Response('denied',{status:403}):new Response(Buffer.from('89504e470d0a1a0a','hex'));
  const content=String(options.body).includes('image_url')?'查询耗时 90 秒':JSON.stringify({
   分类:'性能单',置信度:'高',理由:'查询耗时超标',分析依据:['标题中明确说明查询耗时超标'],方案:'核对各阶段耗时'
  });
  return Response.json({choices:[{message:{content}}]});
 };
 try{
  const post=(path:string,payload:object)=>app.inject({method:'POST',url:'/api/issues/'+path,payload});
  await app.inject({method:'PUT',url:'/api/issues/settings',payload:{text:true,vision:true,mrs:false}});
  await post('fetch',{ids:[id]});
  const [failed]=await settled(app);
  assert.equal(failed.ai.category.result.置信度,'低');
  assert.equal(failed.ai.category.result.信息初判.详情截图.状态,'未识别');
  assert.equal(failed.review,true);
  await app.inject({method:'PUT',url:'/api/issues/'+id+'/correction',payload:{raw:'',module:'查询服务'}});
  await post('infer',{ids:[id],version:false,module:false,category:true});
  const [cached]=await settled(app);
  assert.equal(downloads,1);
  assert.match(cached.fixBlocked,/复核/);
  const rejected=await post('runs',{items:[{id,repo:'Demo',branch:'main'}],review:true});
  assert.equal(rejected.statusCode,409);
  assert.match(rejected.body,/复核/);
  assert.equal(store.records('issue-fix').length,0);
  await post('fetch',{ids:[id],selectedOnly:true});
  const [recovered]=await settled(app);
  assert.equal(downloads,2);
  assert.equal(recovered.module.name,'查询服务');
  assert.ok(recovered.ai.category.sources.includes('截图摘要'));
  assert.equal(recovered.ai.category.result.置信度,'高');
  assert.equal(recovered.ai.category.result.信息初判.详情截图.状态,'未评估');
  assert.equal(recovered.fixBlocked,'');
 }finally{globalThis.fetch=original;await app.close();store.close();}
});

test('抓取立即返回，最多两单并行，分步保存，删除与人工修改优先，重复同步不重跑',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:'),doc=crypto.randomUUID();
 const text={active:true,url:'https://text.example/v1/chat/completions',model:'test'};
 new Models(store).save({text,vision:{...text,active:false,images:false,docs:false}});
 store.db.exec('CREATE TABLE knowledge_files(id TEXT PRIMARY KEY, content BLOB NOT NULL)');
 store.db.prepare('INSERT INTO knowledge_files VALUES (?,?)').run(doc,Buffer.from(sample));
 store.putRecord('kc-document',doc,{name:'业务.md',status:'ready'});
 const ids=['DTS10001','DTS10002','DTS10003','DTS10004'];
 const datas=ids.map(dtsBizNo=>({dtsBizNo,updateAt:'1',briefDesc:'FM',sProdBNoName:'MAE-MIE V100R027C10B041'}));
 let batches=0,started=0;
 const modules=gate(),categories=gate();
 issueRoutes(app,store,async()=>async(_,params)=>{
  if(params.name==='batchQueryTicket')batches++;
  return {content:[{text:JSON.stringify({status:'success',result:{datas,total:ids.length}})}]};
 });
 const original=globalThis.fetch;
 globalThis.fetch=async(_,options)=>{
  const body=String(options?.body),business=body.includes('模块规则');
  if(business){started++;await modules.promise;}else await categories.promise;
  if(body.includes(ids[3]!)||!business&&body.includes(ids[2]!))throw Error('forced failure');
  return Response.json({choices:[{message:{content:JSON.stringify(business?
   {业务:'故障助手',置信度:'高',判断依据:['FM']}:{分类:'功能单',置信度:'高',理由:'异常',分析依据:['异常'],方案:'定位'})}}]});
 };
 try{
  await app.inject({method:'PUT',url:'/api/issues/settings',payload:{text:true,enabled:true,mrs:false,documents:[doc]}});
  const sync=()=>app.inject({method:'POST',url:'/api/issues/sync'});
  const list=async()=>(await app.inject('/api/issues')).json().items;
  assert.equal((await sync()).json().added,4);
  await delay(25);
  assert.equal(started,2);
  assert.equal((await list())[0].version.code,'27B');
  assert.equal((await list()).filter((t:{job:{stage:string}})=>t.job.stage==='queued').length,2);
  assert.equal((await sync()).json().updated,0);
  assert.equal(batches,1);
  assert.equal((await app.inject({method:'DELETE',url:'/api/issues/'+ids[1]})).statusCode,200);
  const edit=(module:string)=>app.inject({method:'PUT',url:'/api/issues/'+ids[0]+'/correction',payload:{raw:'',module}});
  await edit('手动');
  modules.resolve();
  await delay(25);
  const current=store.getRecord<{job:{stage:string};ai:{business:{result:{业务:string}}}}>('issue-data',ids[0]!);
  assert.equal(current?.job.stage,'category');
  assert.equal(current.ai.business.result.业务,'故障助手');
  categories.resolve();
  const items=await settled(app);
  assert.equal(items.length,3);
  assert.equal(store.getRecord('issue-data',ids[1]!),undefined);
  assert.equal(items.find((t:{id:string})=>t.id===ids[0]).module.name,'手动');
  assert.equal(items.find((t:{id:string})=>t.id===ids[3]).job.stage,'failed');
  const partial=items.find((t:{id:string})=>t.id===ids[2]);
  assert.equal(partial.job.stage,'failed');
  assert.equal(partial.module.name,'故障助手');
  assert.ok(partial.fixBlocked);
  await app.inject({method:'PUT',url:'/api/issues/'+ids[2]+'/correction',payload:{raw:'',module:'',category:'功能单'}});
  assert.equal((await list()).find((t:{id:string})=>t.id===ids[2]).fixBlocked,'');
  const retry=gate();
  const success=globalThis.fetch;
  globalThis.fetch=async(...args)=>{await retry.promise;return success(...args);};
  const rerun=()=>app.inject({method:'POST',url:'/api/issues/infer',payload:{ids:[ids[0]],module:true,version:false,overwrite:true}});
  assert.equal((await rerun()).json().queued,true);
  assert.equal((await rerun()).statusCode,409);
  await edit('新修正');retry.resolve();
  assert.equal((await settled(app)).find((t:{id:string})=>t.id===ids[0]).module.name,'新修正');
 }finally{modules.resolve();categories.resolve();globalThis.fetch=original;await app.close();store.close();}
});

test('服务重启将未完成任务标为中断，不自动重放，未变化轮询只返回标记',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS99999';
 store.putRecord('issue-data',id,{id,b:'',c:'',title:'',feature:'',solution:'',detail:'',projects:[],warnings:[],job:{batch:'previous',stage:'queued',module:true,category:true}});
 let connects=0;
 issueRoutes(app,store,async()=>{connects++;throw Error();});
 try{
  const result=(await app.inject('/api/issues')).json();
  assert.equal(result.items[0].job.stage,'interrupted');
  assert.equal(result.items[0].review,true);
  assert.deepEqual((await app.inject('/api/issues?since='+result.revision)).json(),{unchanged:true});
  await app.inject({method:'DELETE',url:'/api/issues/'+id});
  assert.deepEqual((await app.inject('/api/issues?since='+result.revision)).json().items,[]);
  assert.equal(connects,0);
 }finally{await app.close();store.close();}
});

test('批量删除仅作用于已确认的本地单号，缺失时整批保留，重新抓取不恢复已删除记录',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:');
 const ids=['DTS11111','DTS22222','DTS33333'];
 let calls=0;
 issueRoutes(app,store,async()=>async()=>{
  calls++;
  return {content:[{text:JSON.stringify({status:'success',result:{datas:ids.map(dtsBizNo=>({dtsBizNo}))}})}]};
 });
 const post=(path:string,values:string[])=>app.inject({url:'/api/issues/'+path,method:'POST',payload:{ids:values,...(path==='fetch'?{selectedOnly:true}:{})}});
 try{
  await app.inject({method:'PUT',url:'/api/issues/settings',payload:{mrs:false}});
  await app.inject({method:'POST',url:'/api/issues/fetch',payload:{ids}});
  const before=calls;
  assert.equal((await post('remove',[ids[0]!,'DTS00000'])).statusCode,404);
  assert.equal(store.records('issue-data').length,3);
  assert.deepEqual((await post('remove',[ids[0]!,ids[1]!,ids[0]!])).json().ids,ids.slice(0,2));
  assert.equal((await post('fetch',ids)).statusCode,404);
  assert.equal(calls,before);
  assert.deepEqual(store.records<{id:string}>('issue-data').map(t=>t.id),ids.slice(2));
  assert.equal((await post('fetch',ids.slice(2))).statusCode,200);
 }finally{await app.close();store.close();}
});

test('手动确认问题类型独立于模型结果，兼容只提交模块和版本的旧客户端',async()=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS76543';
 issueRoutes(app,store);
 store.putRecord('issue-data',id,{id,b:'MAE-MIE V100R027C10B041',c:'',title:'探测',feature:'',detail:'',solution:'',comments:'',projects:[],warnings:[]});
 const correct=(category?:string)=>app.inject({method:'PUT',url:'/api/issues/'+id+'/correction',payload:{raw:'',module:'光路检测',category}});
 const read=async()=>(await app.inject('/api/issues')).json().items[0];
 try{
  assert.equal((await correct('功能单')).statusCode,200);
  assert.equal((await read()).manual.category,'功能单');
  assert.equal((await read()).ai.category,undefined);
  assert.equal((await read()).fixBlocked,'');
  await correct();
  assert.equal((await read()).manual.category,'功能单');
  await correct('未知类别');
  assert.equal((await read()).manual.category,'功能单');
  await correct('');
  assert.ok((await read()).fixBlocked);
 }finally{await app.close();store.close()}
});

test('内嵌截图只交给视觉模型，按单号读取原图并保留识别失败的原图，重抓后释放旧图',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS12345';
 const text={active:true,url:'https://text.example/v1/chat/completions',model:'text'};
 new Models(store).save({text,vision:{...text,url:'https://vision.example/v1/chat/completions',images:true,docs:false}});
 const first='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
 const second='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL+MwoAAAAASUVORK5CYII=';
 const tag=(data:string)=>'<img src="data:image/png;base64,'+data+'">';
 // A wrapped data URI can exceed both of the old input cutoffs.
 let detailDesc='<p>图前</p>'+tag(first.slice(0,12)+' '.repeat(1000100)+first.slice(12))+tag('bad!')+tag(second)+'<p>图后</p>';
 let detailUnavailable=false;
 issueRoutes(app,store,async()=>async(_,params)=>{
  const row={dtsBizNo:id,briefDesc:'停止探测'};
  if(detailUnavailable&&params.name==='batchQueryTicket')throw Error('详情暂不可用');
  const datas=params.name==='listByVersionAndHead'?[row]:[{...row,detailDesc}];
  return {content:[{text:JSON.stringify({status:'success',result:{datas}})}]};
 });
 const vision:string[]=[],prompts:string[]=[];
 t.mock.method(globalThis,'fetch',async(url:string,options:RequestInit)=>{
  const body=String(options.body);
  if(url==='https://vision.example/v1/chat/completions'){
   vision.push(JSON.parse(body).messages[0].content[1].image_url.url);
   if(vision.length===2)return new Response('private-model-error',{status:500});
   return Response.json({choices:[{message:{content:'可见刷新按钮'}}]});
  }
  assert.equal(url,text.url);
  prompts.push(body);
  const content=JSON.stringify({分类:'功能单',置信度:'高',理由:'缺少操作',分析依据:['标题中要求停止探测'],方案:'增加停止按钮'});
  return Response.json({choices:[{message:{content}}]});
 });
 const get=(key:string,ticket=id)=>app.inject('/api/issues/'+ticket+'/screenshots/'+key);
 const post=(path:string,body:object)=>app.inject({method:'POST',url:'/api/issues/'+path,payload:body});
 try{
  await app.inject({method:'PUT',url:'/api/issues/settings',payload:{text:true,vision:true,mrs:false}});
  assert.equal((await post('fetch',{ids:[id]})).statusCode,200);
  const [result]=await settled(app);
  assert.match(result.detail,/图前.*图后/);
  assert.deepEqual(vision,[first,second].map(s=>'data:image/png;base64,'+s));
  assert.equal(prompts.length,1);assert.match(prompts[0]!,/可见刷新按钮/);
  assert.doesNotMatch(prompts[0]!,/previewId|data:image|iVBOR/);
  assert.doesNotMatch(JSON.stringify(result),/data:image|iVBOR|private-model-error|bad!/);
  const {items,status,notes}=result.ai.images;
  assert.equal(status,'已识别 1 张 · 识别失败 1 张 · 已跳过 1 张');
  assert.deepEqual(notes,['可见刷新按钮']);
  assert.equal(items[0].state,'recognized');
  assert.equal(items[1].state,'skipped');assert.match(items[1].reason,/Base64/);assert.equal(items[1].previewId,undefined);
  assert.equal(items[2].state,'failed');assert.match(items[2].reason,/视觉模型/);
  const key=items[0].previewId;
  const img=await get(key);
  assert.equal(img.statusCode,200);
  assert.equal(img.headers['content-type'],'image/png');
  assert.equal(img.headers['x-content-type-options'],'nosniff');
  assert.equal(img.headers['cross-origin-resource-policy'],'same-origin');
  assert.match(String(img.headers['cache-control']),/no-store/);
  assert.deepEqual(img.rawPayload,Buffer.from(first,'base64'));
  assert.deepEqual((await get(items[2].previewId)).rawPayload,Buffer.from(second,'base64'));
  assert.equal((await get(key,'DTS98765')).statusCode,404);
  assert.equal((await get('untrusted')).statusCode,404);
  await post('infer',{ids:[id],version:false,module:false,category:true});
  const [cached]=await settled(app);
  assert.deepEqual(cached.ai.images,result.ai.images);
  assert.equal(vision.length,2);assert.equal((await get(key)).statusCode,200);
  detailUnavailable=true;
  assert.equal((await post('sync',{})).json().partial,1);
  const [partial]=await settled(app);
  assert.equal(partial.detail,result.detail);
  assert.deepEqual(partial.ai.images,result.ai.images);
  assert.equal(partial.ai.category.result.信息初判.详情截图.状态,'未评估');
  assert.match(partial.ai.category.result.信息初判.详情文本.说明,/详情未更新/);
  assert.equal((await get(key)).statusCode,200);
  detailUnavailable=false;
  detailDesc=tag(second);
  await post('fetch',{ids:[id]});
  const [fresh]=await settled(app);
  assert.equal((await get(key)).statusCode,404);
  assert.equal((await get(items[2].previewId)).statusCode,404);
  const next=fresh.ai.images.items[0].previewId;
  assert.equal((await get(next)).statusCode,200);
  assert.equal((await app.inject({method:'DELETE',url:'/api/issues/'+id})).statusCode,200);
  assert.equal((await get(next)).statusCode,404);
  detailDesc='<p>仅文字</p>';
  await post('fetch',{ids:[id]});
  const [noImage]=await settled(app);
  assert.equal(noImage.hasScreenshots,false);
  assert.equal(noImage.ai.images.status,'无截图');
  assert.deepEqual(noImage.ai.images.items,[]);
  assert.equal(vision.length,3);
 }finally{await app.close();store.close();}
});

test('旧归档仅从本单识别记录和已有结构化依据恢复标签，保留复盘签名且不复用失效模型',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();});
 const fixture={b:'',c:'',title:'故障诊断',detail:'',feature:'',comments:'',projects:[],updated:'',status:'已关闭',statusCode:''};
 const ai={business:{signature:'旧配置',result:{业务:'故障助手'}},category:{signature:'旧配置',result:{分类:'性能单'}}};
 const seed=(id:string,fields:object={})=>store.putRecord('issue-data',id,{...fixture,id,handled:true,...fields});
 seed('DTS11111',{ai});
 seed('DTS22222',{ai,handled:false});
 seed('DTS33333',{ai:{business:{result:{业务:'无法确定'}},category:{result:{分类:'未知类型'}}}});
 seed('DTS44444');
 seed('DTS55555');
 const source=reviewSource(store,'DTS11111');
 store.putRecord(libraryDomain,'DTS11111',{id:'DTS11111',source,module:'另一个模块',notes:[]});
 store.putRecord('issue-experience','DTS33333',{id:'DTS33333',status:'已关闭',code:'',module:'光路检测',type:'同步单'});
 store.putRecord(libraryDomain,'DTS44444',{id:'DTS44444',source:reviewSource(store,'DTS44444'),module:'告警服务',notes:[]});
 store.putRecord(libraryDomain,'DTS55555',{id:'DTS55555',source:'已失效',module:'失效模块',notes:[]});
 issueRoutes(app,store,async()=>assert.fail('恢复历史标签不访问 DTS'));
 const rows=(await app.inject('/api/issues')).json().items;
 const item=(id:string)=>rows.find((row:{id:string})=>row.id===id);
 assert.deepEqual(item('DTS11111').archivedRecognition,{module:'故障助手',category:'性能单'});
 assert.equal(item('DTS22222').archivedRecognition,undefined);
 assert.deepEqual(item('DTS33333').archivedRecognition,{module:'光路检测',category:'同步单'});
 assert.deepEqual(item('DTS44444').archivedRecognition,{module:'告警服务'});
 assert.equal(item('DTS55555').archivedRecognition,undefined);
 for(const row of rows){
  assert.equal(row.module.name,'');
  assert.equal(row.ai.category,undefined);
  assert.equal(row.recognition,undefined);
  assert.ok(row.fixBlocked);
 }
 assert.equal(reviewSource(store,'DTS11111'),source);
 assert.partialDeepStrictEqual(store.getRecord('issue-data','DTS11111'),{ai,recognition:{module:'故障助手',category:'性能单'}});
 assert.deepEqual(store.getRecord('issue-data','DTS22222'),{...fixture,id:'DTS22222',handled:false,ai});
});

test('Agent 默认模型兼容旧识别记录，保留问题单内容和签名输入',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS12345';
 t.after(async()=>{await app.close();store.close();});
 issueRoutes(app,store);
 store.putRecord('issue-settings','main',{text:true,category:true});
 assert.equal((await app.inject('/api/issues/settings')).json().modelNames.text,'Agent');
 const signature=(await app.inject('/api/issues')).json().legacyRecognitionStamp;
 const ticket={id,b:'',c:'',title:'Pi CLI 故障',detail:'',feature:'',comments:'',updated:'',projects:[],
  ai:{category:{signature,model:'Pi CLI',result:null,error:'',sources:[]}}};
 store.putRecord('issue-data',id,ticket);
 const view=(await app.inject('/api/issues')).json().items[0];
 assert.equal(view.ai.category.model,'Agent');assert.equal(view.title,ticket.title);
 assert.deepEqual(store.getRecord('issue-data',id),ticket);
});

test('启用截图识别时先读完本单签名图再调用模型，分段回复进入摘要，关闭模块和分类也可预览',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:'),id='DTS16440';
 t.after(async()=>{await app.close();store.close();});
 const provider={active:true,url:'https://model.example/v1/chat/completions',model:'vision'};
 const models=new Models(store);
 models.save({text:{...provider,active:false},vision:{...provider,images:true,docs:false}});
 const order:string[]=[],inputs:string[]=[];
 const host='s3-kp-szv-gen.hics.huawei.com';
 const pngs=[
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL+MwoAAAAASUVORK5CYII='
 ];
 const detailDesc='<img src="http://'+host+':80/one?Signature=private%2B1%3D&amp;Expires=1">'+
  '<img src="http://'+host+'/two?Signature=private%2B2%3D&amp;Expires=2">';
 issueRoutes(app,store,async()=>async(method,params)=>{
  if(method==='initialize')return {};
  const args=z.record(z.string(),z.unknown()).parse(params.arguments);
  if(params.name==='batchQueryTicket'){
   assert.equal(args.arg2,true);
   return {content:[{text:JSON.stringify({status:'success',result:{datas:[{dtsBizNo:id,briefDesc:'检查截图',detailDesc}]}})}]};
  }
  order.push(String(params.name));
  return {content:[{text:JSON.stringify({status:'success',result:{datas:[]}})}]};
 });
 const mock:typeof fetch=async(input,options)=>{
  if(!options?.body){
   const url=new URL(String(input));
   order.push(url.pathname);
   assert.equal(url.protocol,'http:');
   assert.equal(url.host,host);
   assert.equal(options?.redirect,'manual');
   const headers=new Headers(options?.headers);
   assert.equal(headers.has('authorization'),false);
   assert.equal(headers.has('cookie'),false);
   const n=url.pathname==='/one'?1:2;
   assert.equal(url.search,'?Signature=private%2B'+n+'%3D&Expires='+n);
   return new Response(Buffer.from(pngs[n-1]!,'base64'));
  }
  order.push('model');
  assert.equal(String(input),provider.url);
  inputs.push(JSON.parse(String(options.body)).messages[0].content[1].image_url.url);
  assert.doesNotMatch(String(options.body),/Signature|private|s3-kp-szv-gen/);
  const content=[{type:'text',text:'清晰度：'},{type:'reasoning',text:'private'},{text:'清晰'}];
  return Response.json({choices:[{message:{content}}]});
 };
 t.mock.method(globalThis,'fetch',mock);
 const fetchTicket=async(comments:boolean)=>{
  const payload={text:true,vision:true,enabled:false,category:false,mrs:false,comments};
  assert.equal((await app.inject({method:'PUT',url:'/api/issues/settings',payload})).statusCode,200);
  assert.equal((await app.inject({method:'POST',url:'/api/issues/fetch',payload:{ids:[id]}})).statusCode,200);
  const [result]=await settled(app);
  assert.doesNotMatch(JSON.stringify(result),/private|Signature|base64|s3-kp-szv-gen/);
  assert.equal(result.ai.images.items.length,2);
  for(const [i,item] of result.ai.images.items.entries()){
   const response=await app.inject('/api/issues/'+id+'/screenshots/'+item.previewId);
   assert.equal(response.statusCode,200);
   assert.equal(response.headers['content-type'],'image/png');
   assert.deepEqual(response.rawPayload,Buffer.from(pngs[i]!,'base64'));
  }
  return result.ai.images;
 };
 const first=await fetchTicket(false);
 assert.equal(first.status,'已识别 2 张');
 assert.deepEqual(first.notes,['清晰度：清晰','清晰度：清晰']);
 assert.deepEqual(inputs,pngs.map(png=>'data:image/png;base64,'+png));
 assert.deepEqual(order,['/one','/two','model','model']);
 order.length=0;
 models.save({text:{...provider,active:false},vision:{...provider,active:false,images:false,docs:false}});
 const second=await fetchTicket(true);
 assert.deepEqual(order,['/one','/two','getCommentList']);
 assert.deepEqual(second.notes,[]);
 assert.match(second.items[0].reason,/视觉模型未启用/);
});
