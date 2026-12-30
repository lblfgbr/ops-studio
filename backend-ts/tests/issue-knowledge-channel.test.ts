import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import issueKnowledge from '../src/infrastructure/pi-issue-knowledge.js';
import type {PiKnowledgeEnv} from '../src/infrastructure/process.js';
import {withKnowledgeChannel,type KnowledgeSearch} from '../src/modules/issues/knowledge-channel.js';

type Tool=Parameters<Parameters<typeof issueKnowledge>[0]['registerTool']>[0];
function loadTool(env:PiKnowledgeEnv){
 const saved=process.env;
 try{
  process.env={...saved,...env};
  const tools:Tool[]=[];
  issueKnowledge({registerTool:tool=>tools.push(tool)});
  assert.equal(process.env.OPS_ISSUE_KNOWLEDGE_TOKEN,undefined);
  assert.deepEqual(tools.map(t=>t.name),['experience_search']);
  return tools[0]!;
 }finally{process.env=saved;}
}
type Listener=Parameters<NonNullable<Parameters<typeof issueKnowledge>[0]['on']>>[1];
function loadSteering(env:PiKnowledgeEnv){
 const saved=process.env,handlers=new Map<string,Listener>(),tools:Tool[]=[],messages:string[]=[];
 let idle=false,checks=0;
 try{
  process.env={...saved,...env};
  issueKnowledge({
   on:(name,fn)=>handlers.set(name,fn),
   sendUserMessage:(message,options)=>{messages.push(options.deliverAs+':'+message);},
   registerTool:tool=>tools.push(tool)
  });
  for(const key of Object.keys(env))assert.equal(process.env[key],undefined);
 }finally{process.env=saved;}
 function emit(type:string){
  const listener=handlers.get(type);
  assert.ok(listener);
  assert.equal(listener({type},{isIdle:()=>{checks++;return idle;}}),undefined);
 }
 return {emit,tools,messages,checks:()=>checks,setIdle:(value:boolean)=>{idle=value;}};
}
function channel(){
 const publishers:((line:string)=>void)[]=[];
 let closed=0;
 return {publishers,closed:()=>closed,subscribe:(publish:(line:string)=>void)=>{
  publishers.push(publish);
  return ()=>{closed++;};
 }};
}
async function until(done:()=>boolean){
 for(let i=0;i<300;i++){
  if(done())return;
  await delay(10);
 }
 assert.fail('等待本地 Agent 通道超时');
}
const stream=(env:PiKnowledgeEnv,token=env.OPS_ISSUE_KNOWLEDGE_TOKEN,origin?:string)=>fetch(
 'http://127.0.0.1:'+env.OPS_ISSUE_KNOWLEDGE_PORT+'/steer',{
  headers:{Authorization:'Bearer '+token,Connection:'close',...(origin?{Origin:origin}:{})},
  redirect:'error',signal:AbortSignal.timeout(3000)
 });
const request=(env:PiKnowledgeEnv,body:unknown,token=env.OPS_ISSUE_KNOWLEDGE_TOKEN)=>fetch(
 'http://127.0.0.1:'+env.OPS_ISSUE_KNOWLEDGE_PORT+'/search',{
  method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Connection:'close'},
  body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(3000)
 });

test('Pi 检索只接收本单短线索，并发任务不能交换令牌或指定任意资料',async()=>{
 const calls:string[]=[],signal=new AbortController().signal;
 const search:KnowledgeSearch=async query=>{
  calls.push(query);
  return {message:'核对代码',refs:[{name:'资料',service:'模块通用',location:'第二节',excerpt:'来自手册'}]};
 };
 await withKnowledgeChannel(search,signal,async a=>withKnowledgeChannel(search,signal,async b=>{
  assert.ok(a&&b);
  assert.equal(a.OPS_ISSUE_STEER,undefined);
  assert.equal((await stream(a)).status,403);
  assert.notEqual(a.OPS_ISSUE_KNOWLEDGE_PORT,b.OPS_ISSUE_KNOWLEDGE_PORT);
  const tool=loadTool(a);
  const result=await tool.execute('a',{query:'  INIT_508  '});
  assert.match(result.content[0]!.text,/来自手册/);
  assert.doesNotMatch(result.content[0]!.text,/OPS_ISSUE/);
  assert.equal((await request(b,{query:'second'},a.OPS_ISSUE_KNOWLEDGE_TOKEN)).status,403);
  for(const body of [{query:'text',documents:['other']},{query:'   '},{query:'a\nb'},{query:'X'.repeat(161)},{service:'其他'}]){
   assert.equal((await request(a,body)).status,400);
   await tool.execute('b',body);
  }
  assert.equal((await request(a,{query:'X'.repeat(2100)})).status,413);
  assert.deepEqual(calls,['INIT_508']);
 }));
});

test('只推送和同时启用检索的会话隔离，单连接只向所在会话传递完整消息',async()=>{
 const a=channel(),b=channel(),signal=new AbortController().signal;
 const search:KnowledgeSearch=async query=>({message:query,refs:[]});
 await withKnowledgeChannel(undefined,signal,async first=>withKnowledgeChannel(search,signal,async second=>{
  assert.ok(first&&second);
  assert.equal(first.OPS_ISSUE_STEER,'only');
  assert.equal(second.OPS_ISSUE_STEER,'both');
  assert.equal((await request(first,{query:'not-allowed'})).status,403);
  assert.equal((await stream(first,second.OPS_ISSUE_KNOWLEDGE_TOKEN)).status,403);
  assert.equal((await stream(first,undefined,'https://example.invalid')).status,403);
  const left=loadSteering(first),right=loadSteering(second);
  assert.deepEqual(left.tools.map(t=>t.name),['report_progress']);
  assert.deepEqual(right.tools.map(t=>t.name),['report_progress','experience_search']);
  const input={file:'Count.java',line:21,summary:'列表按条请求，上一条返回才查询下一条。'};
  const result=await left.tools[0]!.execute('r',input);
  assert.match(result.content[0]!.text,/已接收/);
  assert.doesNotMatch(JSON.stringify(result),/列表|Count/);
  assert.match((await left.tools[0]!.execute('r',{...input,summary:'未经筛选的 token'})).content[0]!.text,/未采用/);
  left.emit('agent_start');right.emit('agent_start');
  await until(()=>a.publishers.length===1&&b.publishers.length===1);
  assert.equal((await stream(first)).status,409);
  const line='第一行\n"第二行"\\测试🙂';
  a.publishers[0]!(line);a.publishers[0]!('追加');
  b.publishers[0]!('另一任务');
  await until(()=>left.messages.length===2&&right.messages.length===1);
  assert.deepEqual(left.messages,['steer:'+line,'steer:追加']);
  assert.deepEqual(right.messages,['steer:另一任务']);
  assert.match((await right.tools[1]!.execute('t',{query:'lookup'})).content[0]!.text,/lookup/);
  left.emit('agent_end');
  await until(()=>a.closed()===1);
  left.emit('agent_start');
  await until(()=>a.publishers.length===2);
  a.publishers[0]!('旧连接');a.publishers[1]!('新连接');
  await until(()=>left.messages.length===3);
  assert.equal(left.messages.at(-1),'steer:新连接');
  left.emit('session_shutdown');
  await until(()=>a.closed()===2);
  assert.equal(b.closed(),0);
 },b.subscribe),a.subscribe);
 assert.equal(a.closed(),2);
 assert.equal(b.closed(),1);
});

test('空闲 Agent 不接受推送，取消任务会立即退订并忽略迟到消息',async()=>{
 const controller=new AbortController(),feed=channel();
 await withKnowledgeChannel(undefined,controller.signal,async env=>{
  assert.ok(env);
  const pi=loadSteering(env);
  pi.setIdle(true);
  pi.emit('agent_start');
  await until(()=>pi.checks()===1);
  controller.abort();
  assert.equal(feed.closed(),1);
  pi.setIdle(false);
  feed.publishers[0]!('已取消');
  await assert.rejects(stream(env));
  assert.deepEqual(pi.messages,[]);
  pi.emit('session_shutdown');
 },publish=>{
  const unsubscribe=feed.subscribe(publish);
  publish('连接时已在排队的消息');
  return unsubscribe;
 });
 assert.equal(feed.closed(),1);
});

test('Pi 退出或任务取消会关闭检索，工具失败不泄露错误原文',async()=>{
 const controller=new AbortController();
 let tool:Tool|undefined;
 const search:KnowledgeSearch=async()=>{throw Error('secret');};
 await withKnowledgeChannel(search,controller.signal,async env=>{
  assert.ok(env);
  tool=loadTool(env);
  const result=await tool.execute('t',{query:'lookup'});
  assert.match(result.content[0]!.text,/不可用/);
  assert.doesNotMatch(JSON.stringify(result),/secret/);
  controller.abort();
  await assert.rejects(request(env,{query:'retry'}));
 });
 assert.ok(tool);
 assert.match((await tool.execute('late',{query:'late'})).content[0]!.text,/不可用/);
 await assert.rejects(withKnowledgeChannel(search,controller.signal,async()=>assert.fail()),{name:'AbortError'});
 await withKnowledgeChannel(undefined,new AbortController().signal,async env=>assert.equal(env,undefined));
});

test('只向当前 Pi 会话开放已选 Skill 的文件清单，支持分段续读，不得访问其他路径或经验',async()=>{
 const id='demo',name='docs/样例.md',body='a'.repeat(4999)+'𠮷段落';
 await withKnowledgeChannel(undefined,new AbortController().signal,async env=>{
  assert.ok(env);
  assert.equal(env.OPS_ISSUE_SKILLS,'only');
  assert.equal((await request(env,{query:'test'})).status,403);
  const client=loadSteering(env);
  assert.deepEqual(client.tools.map(t=>t.name),['skill_reference']);
  const read=async(data:unknown)=>(await client.tools[0]!.execute('r',data)).content[0]!.text;
  const part=JSON.parse(await read({id,name}));
  assert.equal(part.nextOffset,4999);
  assert.deepEqual(JSON.parse(await read({id,name,offset:part.nextOffset})),{text:'𠮷段落'});
  for(const data of [{id:'other',name},{id,name:'../'+name},{id,name,offset:-1},{id,name,version:'1.0'}]){
   assert.match(await read(data),/无法读取/);
  }
 },undefined,[{id,name,body}]);
});

test('Skill 脚本只能用本轮编号及清单中的脚本名，严格检查参数、内容和次数',async()=>{
 const id='bbd0b475-e97c-44c3-ad12-75a9f7501716',name='scripts/demo.py',args=['a b','$(echo literal)'];
 const sample={id,name,args};
 let runs=0;
 await withKnowledgeChannel(undefined,new AbortController().signal,async env=>{
  assert.ok(env);
  const client=loadSteering(env);
  assert.deepEqual(client.tools.map(t=>t.name),['skill_reference','skill_script']);
  const script=client.tools[1]!;
  const call=(value:unknown)=>script.execute('t',value);
  for(const change of [{id:'code-review-skill'},{id:'5069e762-8510-442f-8a2c-9128495115b3'},{version:'1.1'},
   {root:'/home'},{logs:'/etc'},{command:'bad'},{name:'scripts/../demo.py'},{name:'scripts/missing.py'},
   {name:'scripts/README.md'},{args:[1]},{args:['\0']},{args:Array(33).fill('')},{args:['z'.repeat(1025)]}]){
   assert.match((await call({...sample,...change})).content[0]!.text,/未能运行/);
  }
  assert.equal(runs,0);
  const reply=await call(sample);
  assert.deepEqual(reply.details,{scriptOk:true});
  assert.equal(JSON.parse(reply.content[0]!.text).output.length,32768);
  for(let i=1;i<12;i++)await call(sample);
  assert.match((await call(sample)).content[0]!.text,/未能运行/);
  assert.equal(runs,12);
 },undefined,[{id,name,body:'test'},{id,name:'scripts/README.md',body:'read'}],async data=>{
  assert.deepEqual(data,sample);
  runs++;
  return {ok:true,output:'\n'.repeat(32768)};
 });
});

test('取消 Pi 会话时等待容器停止，拒绝并发执行并清除私有通道',async()=>{
 const id='bbd0b475-e97c-44c3-ad12-75a9f7501716',name='scripts/check.sh';
 let runs=0,stopped=false;
 const controller=new AbortController();
 await withKnowledgeChannel(undefined,controller.signal,async env=>{
  assert.ok(env);
  const script=loadSteering(env).tools[1]!;
  const params={id,name,args:[]};
  const pending=script.execute('first',params);
  await until(()=>runs===1);
  assert.match((await script.execute('parallel',params)).content[0]!.text,/未能运行/);
  controller.abort();
  await pending;
 },undefined,[{id,name,body:''}],async(_input,signal)=>{
  runs++;
  await new Promise<void>(done=>signal.addEventListener('abort',()=>done(),{once:true}));
  await delay(5);
  stopped=true;
  return {ok:false,output:''};
 });
 assert.equal(runs,1);
 assert.equal(stopped,true);
});
