import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test,{type TestContext} from 'node:test';
import type {LogSink} from '../src/infrastructure/file-logs.js';
import {categorySignature,legacySignature,predict,recognizeScreenshots,signature} from '../src/modules/issues/ai.js';
import {compile} from '../src/modules/issues/rules.js';

const endpoint=(model:string,maxOutputTokens=512)=>({
 active:true,model,key:'fixture-'+model,url:'https://'+model+'.example/v1/chat/completions',maxOutputTokens
});
const first=endpoint('primary'),second=endpoint('backup',1024),third=endpoint('third');
const vision={...endpoint('vision'),docs:true,images:true};
const providers={text:{...first,fallbacks:[second]},vision};
const cfg={text:true,vision:true,category:true,enabled:true,active:'',comments:false,mrs:false};
const ticket={id:'LOCAL000001',title:'归档任务失败',status:'',severity:'',feature:'',detail:'',solution:'',comments:'',projects:[],b:'',c:''};
const kind={分类:'功能单',置信度:'高',理由:'归档失败',分析依据:['标题：归档任务失败'],方案:'核对归档逻辑'};
const kb=compile(['### 1. 归档服务\n- **典型关键词**：归档任务']);
const reply=(result:unknown,model='gateway-alias')=>Response.json({
 model,choices:[{message:{content:typeof result==='string'?result:JSON.stringify(result)}}]
});
const failure=(status=503)=>new Response('private-error',{status});
function fixture(t:TestContext,responses:Response[]){
 const entries:unknown[]=[],calls:string[]=[];
 const logs:LogSink={task:(_area,_file,event)=>entries.push(event)};
 const mock:typeof fetch=async url=>{
  calls.push(String(url));
  return responses.shift()??failure();
 };
 t.mock.method(globalThis,'fetch',mock);
 const run=(module=false)=>predict(ticket,cfg,kb,providers,'test',new AbortController().signal,
  {module,category:true,log:{logs,source:'infer',batch:'batch'}});
 return {calls,entries,run};
}

test('识别签名包含可用备选模型和顺序，兼容旧配置且不随密钥变化',()=>{
 const old={text:first,vision};
 const {text,category,comments,mrs,enabled}=cfg;
 const digest=(settings:object)=>createHash('sha256').update(JSON.stringify([
  settings,first.active,first.model,first.url,vision.active,vision.images,vision.model,vision.url,undefined
 ])).digest('hex');
 const stamp=signature(cfg,old);
 assert.equal(stamp,digest({text,vision:cfg.vision,category,comments,mrs,enabled}));
 assert.equal(legacySignature(cfg,old,undefined,''),digest(cfg));
 assert.equal(signature(cfg,{...old,text:{...first,fallbacks:[]}}),stamp);
 assert.equal(signature(cfg,{...old,text:{...first,fallbacks:[{...second,active:false}]}}),stamp);
 assert.notEqual(signature(cfg,providers),stamp);
 assert.equal(signature(cfg,providers),signature(cfg,{...old,text:{...first,fallbacks:[{...second,key:'changed'}]}}));
 assert.notEqual(categorySignature(cfg,{...old,text:{...first,fallbacks:[second,third]}}),
  categorySignature(cfg,{...old,text:{...first,fallbacks:[third,second]}}));
 assert.notEqual(signature(cfg,{...old,vision:{...vision,fallbacks:[second]}}),stamp);
});

test('模块和分类分开从首选开始，识别记录只使用实际配置的模型名',async t=>{
 const {run,calls,entries}=fixture(t,[failure(),reply({业务:'归档服务',置信度:'高',判断依据:['标题：归档任务']}),reply(kind)]);
 const ai=await run(true);
 assert.deepEqual(calls,[first.url,second.url,first.url]);
 assert.equal(ai.business?.model,second.model);
 assert.equal(ai.business?.result?.业务,'归档服务');
 assert.equal(ai.category?.model,first.model);
 assert.equal(ai.category?.result?.分类,kind.分类);
 assert.doesNotMatch(JSON.stringify(ai),/fixture-|gateway-alias|private-error|\.example/);
 assert.deepEqual(entries,[]);
});

test('备选分类格式错误沿用一次纠正，纠正成功后记录结果实际来源',async t=>{
 const {run,entries,calls}=fixture(t,[failure(),reply('{"分类":',second.key),reply(kind)]);
 const ai=await run();
 assert.deepEqual(calls,[first.url,second.url,first.url]);
 assert.equal(ai.category?.model,first.model);
 assert.equal(ai.category?.result?.分类,kind.分类);
 assert.equal(entries.length,1);
 assert.partialDeepStrictEqual(entries[0],{
  requestedModel:second.model,outputLimit:second.maxOutputTokens,phase:'initial',model:'[REDACTED]',status:200
 });
});

test('复核失败日志使用实际配置且清除凭据，保留初判来源',async t=>{
 const {run,entries,calls}=fixture(t,[failure(429),reply({...kind,分类:'其它'}),failure(),reply('格式不正确',first.key)]);
 const ai=await run();
 assert.deepEqual(calls,[first.url,second.url,first.url,second.url]);
 assert.equal(ai.category?.model,second.model);
 assert.equal(ai.category?.result?.分类,'其它');
 assert.equal(ai.category.result.置信度,'低');
 assert.equal(entries.length,1);
 assert.partialDeepStrictEqual(entries[0],{
  requestedModel:second.model,outputLimit:second.maxOutputTokens,phase:'review',model:'[REDACTED]',status:200
 });
 assert.doesNotMatch(JSON.stringify(entries),/fixture-|private-error|格式不正确|\.example/);
});

test('独立复核失败不把复核用的模型记作初判模型，全部不可用时记录末次失败',async t=>{
 const {run,entries}=fixture(t,[failure(),reply({...kind,分类:'其它'}),failure(403),failure(),failure(502)]);
 const reviewed=await run();
 assert.equal(reviewed.category?.model,second.model);
 assert.equal(reviewed.category?.result?.分类,'其它');
 const failed=await run();
 assert.equal(failed.category?.model,second.model);
 assert.equal(failed.category?.result,null);
 assert.equal(entries.length,2);
 assert.partialDeepStrictEqual(entries[0],{requestedModel:first.model,phase:'review',status:403});
 assert.partialDeepStrictEqual(entries[1],{requestedModel:second.model,phase:'initial',status:502,response:null});
 assert.doesNotMatch(JSON.stringify(entries),/fixture-|private-error/);
});

test('同一问题单的截图可由不同视觉模型识别，保留各自来源且不重复下载',async t=>{
 const png=Buffer.from('89504e470d0a1a0a','hex'),img=()=>new Response(png);
 const {calls}=fixture(t,[img(),img(),failure(),reply('第一张'),reply('第二张')]);
 const urls=['/a','/b'].map(path=>'https://dts-szv.clouddragon.huawei.com'+path);
 const html=urls.map(url=>'<img src="'+url+'">').join('');
 const result=await recognizeScreenshots(html,ticket,{...vision,fallbacks:[second]},new AbortController().signal);
 assert.deepEqual(calls,[...urls,vision.url,second.url,vision.url]);
 assert.deepEqual(result.notes,['第一张','第二张']);
 assert.equal(result.model,second.model+'、'+vision.model);
});
