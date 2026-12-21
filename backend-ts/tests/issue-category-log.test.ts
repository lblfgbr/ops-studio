import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import type {LogSink} from '../src/infrastructure/file-logs.js';
import {predict} from '../src/modules/issues/ai.js';

const text={active:true,model:'text-alias',key:'private-key',url:'https://internal.example/v1/chat/completions',maxOutputTokens:512};
const cfg={text:true,vision:false,category:true,enabled:false,active:'',comments:false,mrs:false};
const ticket={id:'DTS12345',title:'未公开的单据',status:'',severity:'',feature:'',detail:'',solution:'',comments:'',projects:[],b:'',c:''};
const valid={分类:'功能单',置信度:'高',理由:'无法展示',分析依据:['标题：无法展示'],方案:'补充缺失内容'};
const run=(logs:LogSink,provider=text)=>predict(ticket,cfg,undefined,{text:provider,vision:{...text,images:false,docs:false}},
 'test',new AbortController().signal,{module:false,category:true,log:{logs,source:'infer',batch:'b1'}});
function capture(){
 const entries:unknown[]=[];
 const logs:LogSink={task:(area,file,event)=>entries.push({area,file,event})};
 return {entries,logs};
}

test('首次格式失败即记录脱敏的原始排版和网关元数据，成功纠正不写正文或追加调用',async t=>{
 const {entries,logs}=capture();
 const first='  \n{"分类":"功能单",\n"理由":"未公开的单据"内部"","方案":"private-key"}\t';
 let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{
  const content=++calls===1?first:JSON.stringify(valid);
  return Response.json({model:'Qwen/Qwen3-32B',usage:{completion_tokens:42},choices:[{finish_reason:'stop',message:{content,reasoning_content:'内部推理'}}]});
 });
 const ai=await run(logs);
 assert.equal(ai.category?.result?.分类,'功能单');
 assert.equal(calls,2);
 assert.equal(entries.length,1);
 assert.partialDeepStrictEqual(entries[0],{area:'issues',file:'classification',event:{
  id:ticket.id,batch:'b1',source:'infer',attempt:1,phase:'initial',failure:'json',format:'json',
  provider:'text',requestedModel:text.model,model:'Qwen/Qwen3-32B',status:200,finishReason:'stop',outputLimit:512,outputUsed:42,
  response:first.replace('未公开的单据','******').replace('内部','**').replace(text.key,'***********'),
  responseChars:first.length,logTruncated:false
 }});
 assert.doesNotMatch(JSON.stringify(entries),/未公开|内部|private|无法展示/);
});

test('区分网关截断和日志截断，隐藏思考、签名、地址、凭据、自由文本和不可信元数据',async t=>{
 const {entries,logs}=capture();
 const secrets=['{"password":"123456","account":"tester"}','Bearer secret-value','Cookie: session=private',
  'http://admin:passwd@10.0.1.2/path?signature=signed','账号 李明 a12345678','abc@example.com','数据回显'];
 const long='<think>{"分类":"性能单"}</think>【分类开始】\n分类：功能单\n理由：'+secrets.join('\n')+'长'.repeat(18000)+'\n方案：尾部';
 let calls=0;
 t.mock.method(globalThis,'fetch',async()=>++calls===1?
  Response.json({model:'sk-12345678',choices:[{finish_reason:'length',message:{content:null,reasoning_content:'private'}}]}):
  Response.json({model:text.key,choices:[{finish_reason:'private',message:{content:long}}]}));
 assert.equal((await run(logs)).category?.result,null);
 assert.equal(calls,2);
 assert.equal(entries.length,2);
 assert.partialDeepStrictEqual(entries[0],{event:{phase:'initial',failure:'output_limit',finishReason:'length',response:null,model:'[REDACTED]',logTruncated:false}});
 assert.partialDeepStrictEqual(entries[1],{event:{phase:'correction',format:'compact',attempt:2,finishReason:null,model:'[REDACTED]',logTruncated:true,responseChars:long.length}});
 const saved=JSON.stringify(entries);
 assert.doesNotMatch(saved,/性能单|think|private|secret|123456|10\.0|passwd|admin|李明|签名|signed|example|账号|回显|尾部/);
 assert.match(saved,/【分类开始】.*功能单.*….*方案：\*\*/);
 assert.ok(saved.length<19000);
});

test('接口失败只保留状态和已知的配置名，独立复核证据失败可单独定位',async t=>{
 const {entries,logs}=capture();
 const responses=[new Response('private-service-body',{status:403}),Response.json({model:'gateway',choices:[{message:{content:'  '}}]}),
  ...[{...valid,分类:'其它'},{...valid,分析依据:['截图：private-evidence']}].map(o=>Response.json({choices:[{message:{content:JSON.stringify(o)}}]}))];
 let calls=0;
 t.mock.method(globalThis,'fetch',async()=>responses[calls++]);
 for(let i=0;i<2;i++)assert.equal((await run(logs)).category?.result,null);
 const ai=await run(logs);
 assert.equal(ai.category?.result?.分类,'其它');
 assert.equal(ai.category?.result?.置信度,'低');
 assert.equal(calls,4);
 assert.equal(entries.length,3);
 assert.partialDeepStrictEqual(entries[0],{event:{status:403,model:null,requestedModel:text.model,response:null,failure:'upstream'}});
 assert.partialDeepStrictEqual(entries[1],{event:{status:200,model:'gateway',response:'  ',failure:'upstream'}});
 assert.partialDeepStrictEqual(entries[2],{event:{phase:'review',failure:'evidence',model:null}});
 assert.doesNotMatch(JSON.stringify(entries),/private/);
});

test('单次正常分类不写日志，日志写入异常不阻断原有的纠正流程',async t=>{
 const {entries,logs}=capture();
 let calls=0,writes=0;
 t.mock.method(globalThis,'fetch',async()=>{
  const content=++calls===2?'{"分类":"未知"}':JSON.stringify(valid);
  return Response.json({choices:[{message:{content}}]});
 });
 assert.equal((await run(logs)).category?.result?.分类,'功能单');
 assert.equal(entries.length,0);
 const result=await run({task:()=>{writes++;throw Error('private-log-failure');}});
 assert.equal(result.category?.result?.分类,'功能单');
 assert.equal(calls,3);
 assert.equal(writes,1);
});

test('分段回复仅保留脱敏文本，模型名不得回显凭据',async t=>{
 const {entries,logs}=capture();
 const previous=process.env.CATEGORY_TEST_API_KEY;
 t.after(()=>{if(previous===undefined)delete process.env.CATEGORY_TEST_API_KEY;else process.env.CATEGORY_TEST_API_KEY=previous;});
 process.env.CATEGORY_TEST_API_KEY='private-credential';
 const content=[{type:'text',text:'{"分类":'},{type:'reasoning',text:'规格单'},{type:'output_text',text:'"易用性"}'}];
 t.mock.method(globalThis,'fetch',async()=>Response.json({
  model:'eyJhbGciOiJIUzI1NiJ9.e30.abc_123',choices:[{message:{role:'assistant',content}}]
 }));
 await run(logs,{...text,model:'private-credential'});
 assert.equal(entries.length,1);
 assert.partialDeepStrictEqual(entries[0],{event:{segmented:true,response:'{"分类":"易用性"}',requestedModel:'[REDACTED]',model:'[REDACTED]'}});
});

test('Agent 分类从同一进程获得实际模型，只取最终回答，不混入标准错误和上下文',{skip:process.platform==='win32'},async t=>{
 const {entries,logs}=capture();
 const dir=await mkdtemp(join(tmpdir(),'category-pi-')),path=process.env.PATH;
 t.after(async()=>{if(path===undefined)delete process.env.PATH;else process.env.PATH=path;await rm(dir,{recursive:true,force:true});});
 await writeFile(join(dir,'pi'),`#!/usr/bin/env node
 if(!process.argv.join(' ').includes('--mode json'))process.exit(1);
 const retry=require('node:fs').readFileSync(0,'utf8').includes('【分类开始】');
 console.log(JSON.stringify({type:'message_end',message:{role:'user',content:'性能单'}}));
 console.log(JSON.stringify({type:'message_end',message:{role:'assistant',model:'agent-model',stopReason:retry?'stop':'length',
  content:[{type:'thinking',text:'易用性'},{type:'text',text:retry?'{"分类":"功能单"':'长'.repeat(120001)}]}}));
 console.error(JSON.stringify({type:'message_end',message:{role:'assistant',model:'wrong',content:'规格单'}}));
`,{mode:0o755});
 process.env.PATH=dir+':'+path;
 const ai=await run(logs,{...text,active:false});
 assert.equal(ai.category?.result,null);
 assert.equal(entries.length,2);
 assert.partialDeepStrictEqual(entries[0],{event:{failure:'output_limit',finishReason:'length',logTruncated:true,responseChars:120001}});
 assert.partialDeepStrictEqual(entries[1],{event:{
  provider:'pi',requestedModel:null,model:'agent-model',finishReason:'stop',response:'{"分类":"功能单"'
 }});
});
