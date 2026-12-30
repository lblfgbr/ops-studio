import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {z} from 'zod';
import {TaskStore} from '../src/platform/store.js';
import {fixEvents} from '../src/modules/issues/fix-events.js';
import {fixRoutes} from '../src/modules/issues/fixes.js';
import {piStream,type PiActivity} from '../src/modules/issues/fix-pi.js';

const plan=JSON.stringify({cause:'空记录',solution:'保留默认值',edits:[{path:'src/A.java',before:'private-source',after:'private-edit'}]});
const assistant={role:'assistant',stopReason:'stop',content:[{type:'thinking',thinking:'private-thought'},{type:'text',text:plan}]};
function fixture(){
 const events:PiActivity[]=[];
 const stream=piStream(event=>events.push(event));
 return {...stream,events,send:(event:unknown)=>stream.line(JSON.stringify(event))};
}

test('Pi 只向进度面板发送受控工具摘要，完整方案只交给方案校验',()=>{
 const {send,events,finish,line}=fixture();
 send({type:'session',cwd:'/private/team'});
 send({type:'agent_start'});
 send({type:'message_end',message:{role:'user',content:'private-ticket'}});
 send({type:'message_update',assistantMessageEvent:{type:'thinking_delta',delta:'private-thought'}});
 send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:plan}});
 send({type:'message_end',message:{...assistant,stopReason:'toolUse'}});
 const read={toolName:'read',toolCallId:'private-tool-id'};
 const grep={toolName:'grep',toolCallId:'b'};
 send({...read,type:'tool_execution_start',args:{path:'./src/core/Demo.java',offset:76,limit:30,other:'private-arg'}});
 send({...grep,type:'tool_execution_start',args:{pattern:'private-pattern'}});
 send({...read,type:'tool_execution_update',partialResult:{content:[{type:'text',text:'private-partial'}]}});
 send({...grep,type:'tool_execution_end',isError:true,result:{content:[{type:'text',text:'private-error'}]}});
 send({...read,type:'tool_execution_end',isError:false,durationMs:8.7,result:{content:[{type:'text',text:'private-contents'}]}});
 line('invalid private-record');
 send({type:'message_end',message:{role:'toolResult',content:plan}});
 assert.equal(finish(),'');
 send({type:'message_start',message:{role:'assistant'}});
 send({type:'message_update',assistantMessageEvent:{type:'thinking_delta',delta:'private-thought'}});
 assert.equal(events.length,4);
 for(const delta of [plan,'private-fragment'])send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta}});
 send({type:'message_end',message:assistant});
 send({type:'agent_end',messages:[assistant],willRetry:false});
 send({type:'agent_settled',aborted:false});
 assert.equal(finish(),plan);
 assert.deepEqual(events.map(e=>e.kind),['text','text','tool','tool','text']);
 assert.equal(events[4]!.body,'正在整理分析结果…');
 assert.match(events[0]!.body,/Demo\.java.*第 76 行/);
 assert.equal(events[2]!.tool,'grep');
 assert.match(events[2]!.body,/未成功/);
 assert.equal(events[3]!.tool,'read');
 assert.match(events[3]!.body,/Demo\.java.*第 76 行.*9 ms/);
 assert.doesNotMatch(JSON.stringify(events),/private|src|edits|空记录|保留默认值/);
});

test('路径、凭据、检索内容和未知工具不会进入进度',()=>{
 const {send,events}=fixture();
 const run=(toolName:string,args:unknown)=>{
  const call={toolName,toolCallId:'id'};
  send({...call,type:'tool_execution_start',args});
  send({...call,type:'tool_execution_end',isError:false,result:{text:'sensitive'}});
 };
 for(const path of ['/home/sensitive.ts','D:\\data\\sensitive.ts','../sensitive.ts','~/.ssh/id_rsa','a/.git/sensitive.ts',
  'a/.env','https://user:sensitive@host/x','token-sensitive.ts','sensitive.pem','sensitive-w12345678.ts','sensitive<script>.js','sensitive\n.cmd',null]){
  run('read',{path,offset:'sensitive'});
 }
 for(const tool of ['ls','find','experience_search'])run(tool,{path:'sensitive',query:'sensitive'});
 const count=events.length;
 for(const tool of ['bash','write','sensitive','constructor','__proto__'])run(tool,{command:'sensitive'});
 assert.equal(events.length,count);
 assert.deepEqual(events.slice(-6).filter(e=>e.kind==='tool').map(e=>e.tool),['ls','find','experience_search']);
 assert.doesNotMatch(JSON.stringify(events),/sensitive|\.env|id_rsa|https:/);
});

test('不采用中断、待重试、工具调用或未完成的模型输出',()=>{
 for(const stopReason of ['aborted','error','length','toolUse','pending']){
  const {send,finish}=fixture();
  send({type:'message_end',message:{...assistant,stopReason}});
  assert.equal(finish(),'');
 }
 const {send,line,finish}=fixture();
 line(plan);
 send({type:'agent_start'});
 send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:plan}});
 assert.equal(finish(),'');
 send({type:'message_end',message:assistant});
 send({type:'agent_end',messages:[assistant],willRetry:true});
 assert.equal(finish(),'');
 send({type:'agent_start'});
 send({type:'agent_end',messages:[{role:'assistant',content:plan}]});
 assert.equal(finish(),plan);
 send({type:'agent_settled',aborted:true});
 assert.equal(finish(),'');
});

test('分类只读取最后一条助手回复的模型和文本，截断信息不会成为修复方案',()=>{
 const {send,finish,completion,events}=fixture();
 send({type:'session',model:'session-model'});
 send({type:'message_update',message:{...assistant,model:'intermediate'}});
 assert.deepEqual(completion(),{});
 send({type:'message_end',message:{...assistant,model:'first'}});
 assert.deepEqual(completion(),{model:'first',finishReason:'stop',content:plan});
 const last={role:'assistant',model:'last',stopReason:'length',content:[
  {type:'thinking',text:'private-thought'},{type:'text',text:'字'.repeat(120000)},
  {type:'toolCall',text:'private-tool'},{type:'text',text:'尾'}
 ]};
 send({type:'agent_end',messages:[assistant,last]});
 send({type:'agent_settled',aborted:false});
 assert.deepEqual(completion(),{model:'last',finishReason:'length',content:'字'.repeat(120000)+'尾'});
 assert.equal(finish(),'');
 assert.deepEqual(events,[]);
 send({type:'message_end',message:{role:'assistant',content:'新回答'}});
 assert.deepEqual(completion(),{content:'新回答'});
});

test('分类不采用错误、工具及用户消息，后续重试、中断或未完成轮次不会残留前一轮回复',()=>{
 const {send,completion,finish,diagnostic}=fixture();
 for(const stopReason of ['error','aborted','toolUse','pending']){
  send({type:'message_end',message:{...assistant,model:'test',stopReason}});
  assert.deepEqual(completion(),{model:'test',finishReason:stopReason});
 }
 for(const next of [
  {type:'message_end',message:{role:'user',content:'private-ticket'}},
  {type:'agent_end',messages:[assistant,{role:'toolResult',content:'private-tool'}]},
  {type:'agent_end',messages:[assistant],willRetry:true},{type:'auto_retry_start'},{type:'agent_end',messages:[assistant],aborted:true},
  {type:'agent_settled',aborted:true},{type:'agent_start'},{type:'turn_start'},
  {type:'message_start',message:assistant},{type:'tool_execution_start',toolName:'unknown'}
 ]){
  send({type:'message_end',message:{...assistant,model:'previous'}});
  send(next);
  assert.deepEqual(completion(),{},next.type);
  assert.equal(finish(),'',next.type);
  assert.deepEqual(diagnostic(),{finishReason:'unknown',finalAnswerChars:0},next.type);
 }
});

test('日志仅统计最后一条回复的文本，停止原因必须在白名单内，截断的合法 JSON 也不采用',()=>{
 const {send,finish,diagnostic}=fixture();
 send({type:'message_end',message:{...assistant,model:'private-model'}});
 assert.deepEqual(diagnostic(),{finishReason:'stop',finalAnswerChars:plan.length});
 send({type:'message_end',message:{...assistant,stopReason:'length',content:[
  {type:'thinking',thinking:'private-thought'},{type:'text',text:plan.slice(0,5)},{type:'text',text:plan.slice(5)}
 ]}});
 assert.deepEqual(diagnostic(),{finishReason:'length',finalAnswerChars:plan.length});
 assert.equal(finish(),'');
 for(const stopReason of ['error','aborted','toolUse','private-reason']){
  send({type:'message_end',message:{...assistant,stopReason,errorMessage:'private-error'}});
  assert.deepEqual(diagnostic(),{finishReason:stopReason==='private-reason'?'unknown':stopReason,finalAnswerChars:0});
  assert.equal(finish(),'');
 }
});

test('兼容纯文本 JSON，60 万字符上限只计最终文本，超限保留标记字符',()=>{
 const pretty=JSON.stringify(JSON.parse(plan),null,2);
 const plain=fixture();
 for(const line of pretty.split('\n'))plain.line(line);
 assert.equal(plain.finish(),pretty);
 assert.deepEqual(plain.completion(),{content:pretty});
 assert.deepEqual(plain.diagnostic(),{finishReason:'unknown',finalAnswerChars:pretty.length});
 for(const length of [600000,600001,700000]){
  const text='字'.repeat(length);
  const {send,finish,completion,diagnostic}=fixture();
  send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:text}});
  send({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'字'},{type:'text',text:text.slice(1)}]}});
  assert.equal(finish().length,Math.min(600001,length));
  assert.equal(completion().content,finish());
  assert.equal(diagnostic().finalAnswerChars,length);
  const legacy=fixture();
  legacy.line(text);
  assert.equal(legacy.finish(),finish());
  assert.equal(legacy.diagnostic().finalAnswerChars,length);
 }
});

for(const supplement of [false,true])test(supplement?'收到补充要求时忽略旧轮次的长度截断，接续分析并答复':
 '解决任务按最终回复记录格式和停止原因，原始流超限不误判，失败阶段保留只读分析',async t=>{
 const root=await mkdtemp(join(tmpdir(),'issue-plan-log-')),app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();await rm(root,{recursive:true,force:true});});
 store.putRecord('auto-ut-report-config','main',{config:{workspaceRoot:root,username:'w00000001'}});
 const events:Record<string,unknown>[]=[],bad='{"cause":"private-answer"',base='/api/issues/runs';
 let remote='',calls=0;
 fixRoutes(app,store,()=>({title:'private-ticket',context:'private-context'}),async(args,cwd,_timeout,_log,line,input)=>{
  if(args[0]==='git'){
   if(args[1]==='clone'){
    remote=args.at(-2)!;
    await mkdir(join(cwd,'Demo','.git'),{recursive:true});
   }
   return {exitCode:0,output:args[1]==='remote'?remote:args[1]==='branch'?'main':args[1]==='rev-parse'?'a'.repeat(40):''};
  }
  assert.equal(args[0],'pi');
  const first=++calls===1;
  if(supplement&&first){
   const {seq}=store.records<{seq:string}>('issue-fix')[0]!;
   const sent=await app.inject({method:'POST',url:base+'/'+seq+'/discussion',payload:{version:0,turn:1,message:'只解释原因'}});
   assert.equal(sent.statusCode,200);
  }
  if(supplement&&!first)assert.ok(input?.includes('"本轮消息":"只解释原因"'));
  const limited=supplement?first:!first;
  const content=limited?plan:supplement?'{"answer":"计数初始值错误"}':bad;
  line?.('private-stderr',true);
  line?.(JSON.stringify({type:'message_end',message:{...assistant,model:'private-model',stopReason:limited?'length':'stop',content}}),false);
  return {exitCode:0,output:'private-raw',outputChars:10801494,outputTruncated:true};
 },{task:(_category,_id,event)=>events.push(z.record(z.string(),z.unknown()).parse(event))});
 const response=await app.inject({method:'POST',url:base,payload:{items:[{id:'DTS10001',branch:'main',repo:'Demo'}],review:true}});
 assert.equal(response.statusCode,200);
 for(let i=0;i<500&&events.at(-1)?.event!=='finished';i++)await delay(10);
 const commands=events.filter(e=>e.event==='command_end'&&e.tool==='pi');
 if(supplement){
  assert.equal(calls,2);
  assert.partialDeepStrictEqual(commands[1],{finishReason:'stop',label:'Agent 讨论修复方案'});
  assert.equal(commands[1]?.jsonStatus,undefined);
 }else{
  assert.partialDeepStrictEqual(commands[0],{finishReason:'stop',finalAnswerChars:bad.length,outputChars:10801494,truncated:false,
   jsonStatus:'incomplete',jsonErrorOffset:bad.length});
  assert.match(String(events.at(-1)?.reason),/模型输出长度上限/);
 }
 assert.partialDeepStrictEqual(commands[supplement?0:1],{finishReason:'length',finalAnswerChars:plan.length,truncated:false});
 assert.ok(events.filter(e=>e.tool==='git').every(e=>!('finalAnswerChars' in e||'finishReason' in e)));
 assert.partialDeepStrictEqual(events.at(-1),{event:'finished',state:supplement?'等待补充':'失败',stage:'只读分析'});
 assert.doesNotMatch(JSON.stringify(events),/private-|w00000001|空记录|保留默认值|只解释原因|计数初始值错误/);
});

test('事件按任务独立限量保存，重启中断时可从游标恢复且不会重跑 Pi',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'issue-pi-')),filename=join(dir,'events.db');
 const seq='000000000001',other='000000000002';
 const db=new TaskStore(filename);
 try{
  for(const id of [seq,other])db.putRecord('issue-fix',id,{
   seq:id,id:'DTS12345',state:id===seq?'分析中':'待确认',step:1,attempt:1,
   created:new Date().toISOString(),review:true,plan:{version:1}
  });
  const events=fixEvents(db);
  for(let i=0;i<520;i++)events.append(seq,2,{kind:'tool',tool:'read',title:'读取相关代码',body:'已读取 Demo.java'});
  events.append(other,1,{kind:'result',title:'定位结果',body:'token=private-value'});
  assert.equal(events.after(seq,0)[0]?.sequence,9);
  assert.equal(events.after(other,0)[0]?.sequence,1);
  assert.doesNotMatch(JSON.stringify(events.after(other,0)),/private-value|Demo\.java/);
 }finally{db.close();}
 const store=new TaskStore(filename),app=Fastify();
 t.after(async()=>{await app.close();store.close();await rm(dir,{recursive:true,force:true});});
 let calls=0;
 fixRoutes(app,store,()=>{throw Error('不应读取单据');},async()=>{calls++;return {exitCode:0,output:''};});
 const replay=await app.inject('/api/issues/runs/'+seq+'/events?after=519');
 assert.deepEqual([...replay.body.matchAll(/^id: (\d+)$/gm)].map(m=>m[1]),['520','521']);
 assert.match(replay.body,/Demo\.java/);
 assert.match(replay.body,/"kind":"error"/);assert.match(replay.body,/已中断/);
 assert.doesNotMatch(replay.body,/"version":1|定位结果/);
 const history='/api/issues/runs/'+seq+'/events?tail=1';
 const origin=await app.listen({host:'127.0.0.1',port:0});
 const response=await fetch(origin+history,{signal:AbortSignal.timeout(15000),headers:{Connection:'close'}});
 const full=await response.text();
 assert.equal([...full.matchAll(/^id: /gm)].length,512);
 assert.equal([...full.matchAll(/^event: end$/gm)].length,1);
 assert.ok(full.endsWith('event: end\ndata: 521\n\n'));
 assert.equal((await app.inject(history+'&after=521')).body,'event: end\ndata: 521\n\n');
 assert.equal((await app.inject('/api/issues/runs/'+other+'/events?tail=1&after=1')).body,'event: end\ndata: 1\n\n');
 assert.equal(calls,0);
});

test('进度轮询按游标读取与 SSE 一致的脱敏事件，终态读完才结束，不跨任务或重跑分析',async t=>{
 const store=new TaskStore(':memory:'),app=Fastify(),seq='123456789abc',other='123456789def';
 t.after(async()=>{await app.close();store.close();});
 let calls=0;
 fixRoutes(app,store,()=>{calls++;throw Error('不应重新读取单据');},async()=>{calls++;return {exitCode:0,output:''};});
 const events=fixEvents(store),base='/api/issues/runs/'+seq;
 const run={seq,id:'DTS12345',state:'分析中',note:'private-input'};
 store.putRecord('issue-fix',seq,run);
 store.putRecord('issue-fix',other,{seq:other,id:'DTS12346',state:'待确认'});
 events.append(other,1,{kind:'stage',title:'另一任务',body:'不应出现'});
 async function page(after:number){
  const response=await app.inject(base+'/progress?after='+after);
  assert.equal(response.statusCode,200);
  assert.equal(response.headers['cache-control'],'no-store');
  assert.doesNotMatch(response.body,/private-|另一任务|不应出现/);
  return response.json<{events:ReturnType<typeof events.after>;more:boolean;ended:boolean}>();
 }
 assert.deepEqual(await page(0),{events:[],more:false,ended:false});
 events.append(seq,1,{kind:'stage',title:'Pi 开始只读分析',body:'正在分析'});
 for(let n=2;n<=128;n++)events.append(seq,1,{kind:'tool',tool:'read',title:'读取代码',body:'文件 '+n});
 const first=await page(0);
 assert.equal(first.events.length,128);
 assert.equal(first.events[0]?.title,'Agent 开始只读分析');
 assert.deepEqual(first,{events:events.after(seq,0),more:false,ended:false});
 assert.deepEqual(await page(128),{events:[],more:false,ended:false});
 events.append(seq,1,{kind:'result',title:'定位结果',body:'token=private-value'});
 assert.deepEqual(await page(0),{...first,more:true});
 const last=await page(128);
 assert.deepEqual(last.events.map(row=>row.sequence),[129]);
 assert.equal(last.ended,false);
 assert.equal(last.more,false);
 const done={...run,state:'待确认'};
 store.putRecord('issue-fix',seq,done);
 assert.deepEqual(await page(0),{...first,more:true});
 assert.deepEqual(await page(128),{...last,ended:true});
 assert.deepEqual(await page(129),{events:[],more:false,ended:true});
 const stream=await app.inject(base+'/events?after=127');
 const rows=[...stream.body.matchAll(/^data: (.+)$/gm)].map(match=>JSON.parse(match[1]!));
 assert.deepEqual(rows,[first.events[127],...last.events]);
 assert.deepEqual(store.getRecord('issue-fix',seq),done);
 assert.equal(calls,0);
});

test('进度轮询拒绝非法任务号、无效游标及不存在的任务',async t=>{
 const store=new TaskStore(':memory:'),app=Fastify(),seq='123456789abc';
 t.after(async()=>{await app.close();store.close();});
 fixRoutes(app,store,()=>{throw Error('不应读取单据');});
 store.putRecord('issue-fix',seq,{seq,state:'排队中'});
 const read=(id:string,after:string)=>app.inject('/api/issues/runs/'+id+'/progress?after='+after);
 for(const cursor of ['-1','1.5','abc','9007199254740992','1&after=2'])
  assert.equal((await read(seq,cursor)).statusCode,400,cursor);
 assert.equal((await read('bad-id','0')).statusCode,400);
 assert.equal((await read('123456789def','0')).statusCode,404);
});

test('Agent 历史任务只映射平台状态和诊断，保留工具标识、要求与方案原文',async t=>{
 const store=new TaskStore(':memory:'),app=Fastify(),seq='000000000001';
 t.after(async()=>{await app.close();store.close();});
 const original={id:'DTS12345',seq,state:'待确认',message:'Pi 修正返回格式',note:'Pi 分析 Pi.java',
  diagnostic:{tool:'pi',operation:'Pi 定位并生成修改',reason:'Pi 未输出修复方案，请检查 Pi CLI 的登录状态和默认模型'}};
 store.putRecord('issue-fix',seq,original);
 fixRoutes(app,store,()=>{throw Error('不应读取单据');});
 const events=fixEvents(store);
 events.append(seq,1,{kind:'stage',title:'Pi 开始只读分析',body:'正在分析'});
 events.append(seq,1,{kind:'result',title:'方案',body:'Pi 模块依赖 api/pi 和 Pi.java'});
 const run=(await app.inject('/api/issues/runs')).json().runs[0];
 assert.equal(run.message,'Agent 修正返回格式');
 assert.equal(run.note,original.note);
 assert.deepEqual(run.diagnostic,{tool:'pi',operation:'Agent 定位并生成修改',reason:'Agent 未输出修复方案，请检查 Agent 的登录状态和默认模型'});
 const stream=(await app.inject('/api/issues/runs/'+seq+'/events')).body;
 assert.match(stream,/Agent 开始只读分析/);assert.match(stream,/Pi 模块依赖 api\/pi 和 Pi\.java/);
 assert.deepEqual(store.getRecord('issue-fix',seq),original);
});

test('阶段发现只展示已成功读取的行和经校验的事实，拒绝越界、敏感、重复和未完成的报告',()=>{
 const {send,events,finish}=fixture();
 const read={toolName:'read',toolCallId:'read-1'};
 const report={toolName:'report_progress',toolCallId:'report-1'};
 const fact={file:'Panel.vue',line:84,summary:'页面将选中的 100 个网元合并为一次请求。'};
 const publish=(args:unknown,isError=false)=>{
  send({...report,type:'tool_execution_start',args});
  send({...report,type:'tool_execution_end',isError,result:{content:'private-detail'}});
 };
 send({...read,type:'tool_execution_start',args:{path:'src/Panel.vue',offset:83,limit:100}});
 publish(fact);
 send({...read,type:'tool_execution_end',isError:false,result:{content:[{type:'text',text:'private-line\nprivate-line'}]}});
 send({type:'turn_start'});
 for(const extra of [{file:'Other.java'},{file:'src/Panel.vue'},{line:82},{line:85},{line:'84'},{raw:'private'},
  {summary:'正在检查 token'},{summary:'测试账号为张三'}, {summary:'输出一段代码\n第二行'},{summary:'密钥用于此请求。'},
  {summary:'访问 https://example.test'},{summary:'地址是 127.0.0.1'},{summary:'手机号为13812345678'},
  {summary:'用户验 证 码为 1234。'},{summary:'检索词是用户信息。'},{summary:'当前用户为 138 0000 0000。'}])publish({...fact,...extra});
 publish(fact,true);
 send({...report,type:'tool_execution_end',isError:false});
 send({...report,type:'tool_execution_start',args:fact});
 send({type:'auto_retry_start'});
 send({...report,type:'tool_execution_end',isError:false});
 assert.equal(events.length,2);
 publish(fact);
 publish(fact);
 assert.deepEqual(events.slice(2),[{kind:'tool',tool:'report_progress',title:'阶段发现 · Panel.vue:84',body:fact.summary}]);
 for(let i=1;i<=6;i++)publish({...fact,summary:'该批次最多请求 '+i+' 个网元。'});
 assert.equal(events.length,7);
 assert.equal(finish(),'');
 send({type:'agent_start'});
 publish(fact);
 assert.equal(events.length,7);
 send({type:'message_end',message:assistant});
 assert.equal(finish(),plan);
 assert.doesNotMatch(JSON.stringify(events),/private|src|token|密码|张三|13812345678/);
});

test('查阅解压日志仅汇报工具状态，不记录文件名、查询词和命中行，也不计入源码引用',()=>{
 const events:PiActivity[]=[],reads:unknown[]=[];
 const stream=piStream(event=>events.push(event),undefined,path=>reads.push(path),
  path=>typeof path==='string'&&path.startsWith('../log-input-'));
 for(const toolName of ['ls','find','grep','read']){
  const args={path:'../log-input-id/service/private.java',pattern:'raw-query'};
  const call={toolName,toolCallId:'t'};
  stream.line(JSON.stringify({...call,type:'tool_execution_start',args}));
  stream.line(JSON.stringify({...call,type:'tool_execution_end',isError:false,
   result:{content:[{type:'text',text:'private.java:12: secret-line'}]}}));
 }
 assert.equal(events.length,8);
 assert.match(JSON.stringify(events),/服务日志查询完成/);
 assert.doesNotMatch(JSON.stringify(events),/private|secret-line|raw-query/);
 assert.deepEqual(reads,[]);
});

test('Skill 包读取及脚本调用只显示状态，不计入代码读取或暴露工具数据',()=>{
 const events:PiActivity[]=[];
 const stream=piStream(event=>events.push(event),undefined,()=>assert.fail('不应写入代码范围'),undefined,()=>true);
 for(const toolName of ['read','grep','skill_script']){
  const tool={toolName,toolCallId:'call'};
  stream.line(JSON.stringify({...tool,type:'tool_execution_start',args:{path:'/private/rules.json',args:['private-token']}}));
  stream.line(JSON.stringify({...tool,type:'tool_execution_end',isError:false,result:{
   content:[{type:'text',text:'private-output'}],details:{scriptOk:true}
  }}));
 }
 assert.equal(events.length,6);
 assert.equal(events.at(-1)?.body,'脚本运行完成');
 assert.doesNotMatch(JSON.stringify(events),/private|rules/);
});
