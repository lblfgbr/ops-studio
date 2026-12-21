import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {test,type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {z} from 'zod';
import {issueRoutes} from '../src/modules/issues/issues.js';
import {ScreenshotStore} from '../src/modules/issues/screenshot-store.js';
import {Models} from '../src/modules/models/models.js';
import {TaskStore} from '../src/platform/store.js';

const id='DTS2026121600012',base='/api/issues',path=base+'/experience';
const wrap=(result:unknown)=>({content:[{text:JSON.stringify({status:'success',result})}]});
const items=z.object({items:z.array(z.object({
 id:z.literal(id),busy:z.boolean(),status:z.string(),label:z.string(),module:z.string(),branch:z.string(),
 version:z.string(),ticket:z.string(),notes:z.array(z.unknown()),mrs:z.array(z.unknown())
}))});

async function fixture(t:TestContext){
 const app=Fastify(),store=new TaskStore(':memory:');
 const spawn=t.mock.method(childProcess,'spawn',()=>{throw Error('本测试不应启动 CodeHub 或模型进程');});
 syncBuiltinESMExports();
 t.after(async()=>{
  try{await app.close();store.close();assert.equal(spawn.mock.callCount(),0);}
  finally{spawn.mock.restore();syncBuiltinESMExports();}
 });
 const remote={dtsBizNo:id,dtsStatus:'DTS009',dtsStatusName:'开发人员实施修改',briefDesc:'告警缺失',
  detailDesc:'告警展示不完整',sProdBNoName:'MAE-MIE V100R027C10B041',currentHandler:'developer'};
 const state={todo:true,remote};
 const calls:string[]=[];
 issueRoutes(app,store,async()=>async(method,params)=>{
  if(method==='initialize')return {};
  const args=z.record(z.string(),z.unknown()).parse(params.arguments);
  calls.push(String(params.name));
  switch(params.name){
   case 'getUserInfo':return wrap({displayName:'测试用户'});
   case 'listByVersionAndHead':{
    assert.equal(args.arg4,'myTodos');
    const datas=state.todo?[remote]:[];
    return wrap({datas,total:datas.length});
   }
   case 'batchQueryTicket':
    assert.deepEqual(args.arg0,[id]);
    return wrap({datas:[remote]});
   case 'getDtsRelMrList':
    assert.deepEqual(args,{arg0:id,arg1:50,arg2:1});
    return wrap({totalRows:0,totalPages:0,result:[]});
   default:throw Error('未预期的 DTS 调用');
  }
 });
 async function post(url:string,payload:object={}){
  const response=await app.inject({method:'POST',url,payload});
  assert.equal(response.statusCode,200,response.body);
 }
 async function absent(){
  await delay(0);
  for(const route of [path,path+'?brief=1'])assert.deepEqual((await app.inject(route)).json().items,[]);
  assert.equal((await app.inject(base)).json().items[0].experience,undefined);
 }
 async function entry(){
  for(let i=0;i<100;i++){
   const [row]=items.parse((await app.inject(path)).json()).items;
   if(row&&!row.busy)return row;
   await delay(5);
  }
  throw Error('问题单经验回查未完成');
 }
 // Disable recognition supplements. Experience must still verify merged changes independently.
 assert.equal((await app.inject({url:base+'/settings',method:'PUT',payload:{mrs:false}})).statusCode,200);
 await post(base+'/sync');
 await absent();
 assert.equal((await app.inject({url:base+'/'+id+'/correction',method:'PUT',payload:{raw:'',module:'故障助手',category:'功能单'}})).statusCode,200);
 assert.equal((await app.inject({url:base+'/'+id+'/target',method:'PUT',payload:{branch:'patch/27B'}})).statusCode,200);
 assert.ok(!calls.includes('getDtsRelMrList'));
 calls.length=0;
 return {app,store,state,calls,entry,absent,post};
}

test('转出我的待处理后按单号跟踪，保留人工修正，仅实际关闭后进入经验并核实 MR',async t=>{
 const {app,state,calls,entry,absent,post}=await fixture(t);
 state.todo=false;
 Object.assign(state.remote,{dtsStatus:'DTS010',dtsStatusName:'挂起',currentHandler:'other'});
 await post(base+'/sync');
 await absent();
 assert.equal((await app.inject(base)).json().items[0].status,'挂起');
 assert.deepEqual(calls,['getUserInfo','listByVersionAndHead','batchQueryTicket']);
 calls.length=0;
 Object.assign(state.remote,{dtsStatus:'DTS011',dtsStatusName:'待验证',detailDesc:'补充了最终修复的范围'});
 await post(path+'/refresh',{id});
 await absent();
 assert.deepEqual(calls,['batchQueryTicket']);
 calls.length=0;
 Object.assign(state.remote,{dtsStatus:'UNKNOWN_CLOSED_CODE',dtsStatusName:'已关闭'});
 await post(path+'/refresh',{id});
 const waiting=await entry();
 assert.deepEqual(calls,['batchQueryTicket','getDtsRelMrList']);
 assert.deepEqual(waiting,{id,busy:false,status:'已关闭',label:'待合入',branch:'patch/27B',module:'故障助手',version:'27B',
  ticket:'补充了最终修复的范围',mrs:[],notes:[]});
 const list=(await app.inject(base)).json();
 assert.deepEqual(list.todos.ids,[]);
 assert.equal(list.items[0].experience,'待合入');
 assert.equal(list.items[0].status,'已关闭');
 assert.equal(list.items[0].manual.category,'功能单');
});

test('定时回查仅改正文时清除旧初判，保留已完成识别的截图编号、摘要和原图',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 const {app,store,state,post,absent}=await fixture(t);
 const text={active:true,url:'https://text.example/v1/chat/completions',model:'text'};
 new Models(store).save({text,vision:{...text,model:'vision',images:true,docs:false}});
 const payload={text:true,vision:true,mrs:false};
 assert.equal((await app.inject({method:'PUT',url:base+'/settings',payload})).statusCode,200);
 const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
 const tag='<img src="data:image/png;base64,'+png+'">';
 const summary='告警列表缺少最近一条记录';
 const answer={分类:'功能单',置信度:'高',理由:'告警展示不完整',分析依据:['详细描述'],方案:'检查告警查询'};
 const model=t.mock.method(globalThis,'fetch',async(_url:string,options:RequestInit)=>{
  const content=String(options.body).includes('image_url')?summary:JSON.stringify(answer);
  return Response.json({choices:[{message:{content}}]});
 });
 state.remote.detailDesc+=tag;
 await post(base+'/fetch',{ids:[id]});
 const ticket=async()=>(await app.inject(base)).json().items[0];
 let before=await ticket();
 for(let i=0;i<100&&before.job.stage!=='done';i++){await delay(5);before=await ticket();}
 assert.equal(before.job.stage,'done');
 assert.ok(before.ai.category.result.信息初判);
 assert.deepEqual(before.ai.images.notes,[summary]);
 assert.equal(before.ai.images.status,'已识别 1 张');
 const key=z.uuidv4().parse(before.ai.images.items[0].previewId);
 state.remote.detailDesc='补充说明，仅最近一条告警缺失'+tag;
 t.mock.timers.tick(5*60_000);
 await absent();
 const after=await ticket();
 assert.equal(after.detail,'补充说明，仅最近一条告警缺失');
 assert.equal(after.hasScreenshots,true);
 assert.deepEqual(after.job,before.job);
 assert.equal(after.ai.category.result.信息初判,undefined);
 assert.deepEqual(after.ai.images,before.ai.images);
 assert.equal(model.mock.callCount(),2);
 const image=await app.inject(base+'/'+id+'/screenshots/'+key);
 assert.equal(image.statusCode,200);
 assert.deepEqual(image.rawPayload,Buffer.from(png,'base64'));
});

test('经验回查只在资料变化时清除旧初判，换图释放单据截图但保留任务快照',async t=>{
 const {app,store,state,post,absent}=await fixture(t);
 const screenshots=new ScreenshotStore(store);
 const previews=[1,2].map(n=>({id:randomUUID(),mime:'image/png' as const,data:Buffer.from([n])}));
 const images={status:'已识别 2 张',notes:['旧截图一','旧截图二'],items:previews.map(p=>({state:'recognized',previewId:p.id}))};
 const result={分类:'功能单',信息初判:{问题描述:{状态:'清晰',说明:'旧判断'}}};
 const detail=state.remote.detailDesc;
 state.remote.detailDesc=detail+'<img src="/one"><img src="/two">';
 const cached={...store.getRecord<Record<string,unknown>>('issue-data',id),hasScreenshots:true,ai:{category:{result},images}};
 store.putRecord('issue-data',id,cached);
 screenshots.replace(id,previews);
 const snapshot={detail,images:{items:images.items.slice(0,1)}};
 store.putRecord('issue-fix-input','history',snapshot);
 screenshots.capture(id,'history',[previews[0]!.id]);
 async function refresh(){
  await post(path+'/refresh',{id});
  await absent();
  return store.getRecord<typeof cached>('issue-data',id)!;
 }
 Object.assign(state.remote,{dtsStatus:'DTS011',dtsStatusName:'待验证'});
 assert.deepEqual((await refresh()).ai,cached.ai);
 state.remote.briefDesc='告警列表展示缺失';
 const renamed=await refresh();
 assert.deepEqual(renamed.ai.category.result,{分类:'功能单'});
 assert.deepEqual(renamed.ai.images,images);
 assert.deepEqual(screenshots.read(id,previews[1]!.id)?.data,previews[1]!.data);
 store.putRecord('issue-data',id,{...renamed,ai:cached.ai});
 state.remote.detailDesc=detail+'<img src="/replacement"><img src="/two">';
 const changed=await refresh();
 assert.equal(changed.hasScreenshots,true);
 assert.equal(changed.ai.images,undefined);
 assert.equal(changed.ai.category.result.信息初判,undefined);
 assert.equal(screenshots.read(id,previews[1]!.id),undefined);
 assert.deepEqual(store.getRecord('issue-fix-input','history'),snapshot);
 assert.deepEqual(screenshots.read(id,previews[0]!.id)?.data,previews[0]!.data);
 assert.equal((await app.inject(base)).json().items[0].information.详情截图.状态,'未评估');
 state.remote.detailDesc=detail;
 assert.equal((await refresh()).hasScreenshots,false);
 const current=(await app.inject(base)).json().items[0];
 assert.equal(current.information.详情截图.状态,'未提供');
 assert.equal(current.manual.category,'功能单');
 assert.equal(current.manual.module,'故障助手');
 assert.equal(current.targetBranch,'patch/27B');
});

test('经验回查忽略已知签名轮换，资源路径或业务参数变更仍释放原图和摘要',async t=>{
 const {store,state,post,absent}=await fixture(t);
 const screenshots=new ScreenshotStore(store);
 const detail=state.remote.detailDesc;
 const legacy=(n:number,file='a')=>'/download?fileId='+file+'&amp;Signature=s'+n+'&amp;Expires='+n+'&amp;AccessKeyId=k'+n;
 const signed=(provider:string,n:number,file='a.png')=>'/files/'+file+'?'+
  ['Signature','Credential','Date','Expires','Security-Token'].map(k=>'X-'+provider+'-'+k+'=v'+n).join('&amp;');
 async function refresh(url:string,attr:string){
  state.remote.detailDesc=detail+'<img '+attr+'="'+url+'">';
  await post(path+'/refresh',{id});
  await absent();
 }
 async function compare(first:string,second:string,keep:boolean,attr='src'){
  await refresh(first,attr);
  const preview={id:randomUUID(),mime:'image/png' as const,data:Buffer.from([1])};
  const images={status:'已识别 1 张',notes:['截图摘要'],items:[{state:'recognized',previewId:preview.id}]};
  const cached={...store.getRecord<Record<string,unknown>>('issue-data',id),ai:{images}};
  store.putRecord('issue-data',id,cached);
  screenshots.replace(id,[preview]);
  await refresh(second,attr);
  assert.deepEqual(store.getRecord<typeof cached>('issue-data',id)?.ai.images,keep?images:undefined);
  assert.deepEqual(screenshots.read(id,preview.id)?.data,keep?preview.data:undefined);
 }
 await compare(legacy(1),legacy(2),true);
 await compare('/pic.png?Signature=a&Expires=1','/pic.png?Signature=b&Expires=2',true);
 await compare(signed('Amz',1),signed('Amz',2),true,'data-src');
 await compare(signed('Obs',1),signed('Obs',2),true,'data-original');
 await compare(legacy(1),legacy(2,'b'),false);
 await compare(signed('Obs',1),signed('Obs',2,'b.png'),false);
 await compare(signed('Amz',1)+'&amp;versionId=1',signed('Amz',2)+'&amp;versionId=2',false);
 await compare('/image.png?Signature=one','/image.png?Signature=two',false);
 await compare('/file.png?token=a&Signature=s&Expires=1','/file.png?token=b&Signature=s&Expires=1',false);
 await compare('/download?Signature=one&Expires=1','/download?Signature=two&Expires=2',false);
});

test('识图期间回查，签名轮换或修改正文继续下载，换图后旧任务不得将截图写回新详情',async t=>{
 const {app,store,state,post,absent}=await fixture(t);
 const settings={text:true,vision:true,enabled:false,category:false,mrs:false};
 assert.equal((await app.inject({method:'PUT',url:base+'/settings',payload:settings})).statusCode,200);
 let start!:(signal:AbortSignal)=>void,finish!:(response:Response)=>void;
 const started=new Promise<AbortSignal>(resolve=>{start=resolve;});
 const response=new Promise<Response>(resolve=>{finish=resolve;});
 t.mock.method(globalThis,'fetch',async(_url:string,options:RequestInit)=>{
  start(options.signal!);
  return response;
 });
 state.remote.detailDesc='<img src="/a.png?Signature=first&amp;Expires=1">';
 await post(base+'/fetch',{ids:[id]});
 const signal=await started;
 state.remote.detailDesc='<img src="/a.png?Signature=second&amp;Expires=2">';
 await post(path+'/refresh',{id});
 await absent();
 assert.equal(signal.aborted,false);
 state.remote.detailDesc='补充操作步骤'+state.remote.detailDesc;
 await post(path+'/refresh',{id});
 await absent();
 assert.equal(signal.aborted,false);
 assert.equal((await app.inject(base)).json().items[0].detail,'补充操作步骤');
 state.remote.detailDesc='<img src="/b.png?Signature=third&amp;Expires=3">';
 await post(path+'/refresh',{id});
 await absent();
 finish(new Response(Buffer.from('89504e470d0a1a0a','hex')));
 await delay(0);
 assert.equal(signal.aborted,true);
 const ticket=(await app.inject(base)).json().items[0];
 assert.equal(ticket.job.stage,'interrupted');
 assert.equal(ticket.ai.images,undefined);
 assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM issue_screenshots').get()?.n,0);
});

test('开发中和撤销不读取 MR，撤销停止批量回查，删除本地单据同时移除跟踪与纠正记录',async t=>{
 const {app,store,state,calls,post,absent}=await fixture(t);
 await post(path+'/refresh',{id});
 await absent();
 Object.assign(state.remote,{dtsStatus:'DTS012',dtsStatusName:'已撤销'});
 await post(path+'/refresh',{id});
 await absent();
 await post(path+'/refresh');
 await absent();
 assert.deepEqual(calls,['batchQueryTicket','batchQueryTicket']);
 assert.equal((await app.inject({method:'DELETE',url:base+'/'+id})).statusCode,200);
 assert.deepEqual((await app.inject(path)).json().items,[]);
 for(const domain of ['issue-data','issue-experience','issue-corrections'])assert.equal(store.getRecord(domain,id),undefined);
});
