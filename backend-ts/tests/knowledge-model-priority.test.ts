import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {strToU8,zipSync} from 'fflate';
import {z} from 'zod';
import {checkInput} from '../src/modules/knowledge/budget.js';
import {KnowledgeCenter} from '../src/modules/knowledge/knowledge.js';
import {TaskStore} from '../src/platform/store.js';

const provider=(model:string,contextWindow=4096,maxOutputTokens=512)=>({
 active:true,model,url:'https://'+model+'.example/v1/chat/completions',key:'sample-'+model,contextWindow,maxOutputTokens
});
const reply=(content:string)=>Response.json({choices:[{message:{content}}]});
const request=z.object({model:z.string(),max_tokens:z.number(),messages:z.array(z.object({content:z.unknown()}))});

function fixture(t:TestContext,respond:(model:string)=>Response){
 const store=new TaskStore(':memory:');
 const service=new KnowledgeCenter(store,async()=>{throw Error('Unexpected Agent call');},async()=>new Float32Array(512));
 t.after(()=>{service.close();store.close();});
 const calls:{url:string;key:string|null;model:string;limit:number;content:unknown}[]=[];
 const mockFetch:typeof fetch=async(url,options)=>{
  const body=request.parse(JSON.parse(String(options?.body)));
  calls.push({url:String(url),key:new Headers(options?.headers).get('Authorization'),model:body.model,
   limit:body.max_tokens,content:body.messages.at(-1)?.content});
  return respond(body.model);
 };
 t.mock.method(globalThis,'fetch',mockFetch);
 return {service,calls};
}

test('知识库文档识别、带图提问和回答按各自优先级切换，下一次提问重新从首选开始',async t=>{
 let visionCalls=0,textCalls=0;
 const {service,calls}=fixture(t,model=>{
  if(model==='vision'){
   visionCalls++;
   if(visionCalls===1)throw new TypeError('fetch failed');
   if(visionCalls===2)return new Response(null,{status:429});
   return reply('首选识别 E100');
  }
  if(model==='vision-alt')return reply(visionCalls===1?'文档错误 E100':'用户截图 E100');
  if(model==='text'&&++textCalls===1)return new Response(null,{status:503});
  return reply(model+' [1]');
 });
 service.models.save({
  text:{...provider('text'),fallbacks:[provider('text-alt',2048,256)]},
  vision:{...provider('vision'),docs:true,images:true,fallbacks:[provider('vision-alt',2048,128)]}
 });
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const slide=zipSync({'ppt/slides/slide1.xml':strToU8('<p:sld/>'),'ppt/media/picture.png':png});
 const doc=await service.upload(Buffer.from(slide),'操作手册.pptx',null);
 assert.equal(doc.sections[0]?.text,'文档错误 E100');
 const ask=()=>service.ask({folderId:null,question:'如何处理 E100？',image:png.toString('base64')});
 const first=await ask();
 assert.equal(first.answer,'text-alt [1]');
 assert.equal(first.sources[0]?.documentId,doc.id);
 assert.equal((await ask()).answer,'text [1]');
 assert.deepEqual(calls.map(c=>c.model),['vision','vision-alt','vision','vision-alt','text','text-alt','vision','text']);
 assert.deepEqual(calls.map(c=>c.limit),[512,128,512,128,512,256,512,512]);
 for(const {url,key,model,content} of calls){
  assert.equal(url,provider(model).url);
  assert.equal(key,'Bearer '+provider(model).key);
  if(model.startsWith('vision'))assert.ok(JSON.stringify(content).includes('data:image/png;base64,'+png.toString('base64')));
  else{
   assert.equal(typeof content,'string');
   assert.doesNotMatch(String(content),/base64|image_url/);
   assert.match(String(content),/文档错误 E100/);
  }
 }
 assert.match(String(calls[5]?.content),/用户截图 E100/);
 assert.match(String(calls[7]?.content),/首选识别 E100/);
});

test('文本模型切换到较小窗口时重新裁剪资料，回答引用与实际发送的资料一致',async t=>{
 const {service,calls}=fixture(t,model=>model==='primary'?new Response(null,{status:503}):reply('备用回答 [1]'));
 const backup=provider('backup',320,64);
 service.models.save({
  text:{...provider('primary'),fallbacks:[backup]},
  vision:{active:false,url:'',model:'',docs:false,images:false}
 });
 for(const letter of ['甲','乙'])await service.upload(Buffer.from('ERR_A123 '+letter.repeat(320)),letter+'.md',null);
 const result=await service.ask({folderId:null,question:'ERR_A123'});
 assert.equal(result.answer,'备用回答 [1]');
 assert.deepEqual(calls.map(c=>c.model),['primary','backup']);
 const prompt=(index:number)=>z.string().parse(calls[index]?.content);
 const sources=(index:number)=>z.object({
  question:z.literal('ERR_A123'),
  sources:z.array(z.object({citation:z.number(),name:z.string(),location:z.string(),text:z.string()}))
 }).parse(JSON.parse(prompt(index).slice(prompt(index).indexOf('{')))).sources;
 const original=sources(0),sent=sources(1);
 assert.equal(original.length,2);
 assert.throws(()=>checkInput(backup,prompt(0)),/上下文窗口不足/);
 checkInput(backup,prompt(1));
 assert.equal(sent.length,1);
 assert.ok(sent[0]!.text.length>0&&sent[0]!.text.length<original[0]!.text.length);
 assert.deepEqual(sent,result.sources.map(({name,location,text},i)=>({citation:i+1,name,location,text})));
});
