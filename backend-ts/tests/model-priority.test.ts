import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import {TaskStore} from '../src/platform/store.js';
import {complete,completeWithStatus,Models,modelRoutes,type CompletionDetails} from '../src/modules/models/models.js';

const endpoint=(model:string)=>({active:true,model,url:'https://'+model+'.example/v1/chat/completions',key:'test-'+model});
const primary=endpoint('one'),backup=endpoint('two'),last=endpoint('three');
const vision={...endpoint('vision'),images:true,docs:false};
const chain={...primary,fallbacks:[backup,last]};
const signal=()=>new AbortController().signal;
const reply=(text='OK')=>Response.json({choices:[{message:{content:text}}]});
const failed=(status:number)=>new Response('private diagnostic',{status});
const secretFree=(response:unknown)=>assert.doesNotMatch(JSON.stringify(response),/test-(one|two|three|vision)|"key":/);

test('本机配置接口不返回备选密钥，首选 HTTP 服务不可用时使用下一项独立凭据',async t=>{
 const store=new TaskStore(':memory:'),api=Fastify(),upstream=Fastify();
 t.after(async()=>{await api.close();await upstream.close();store.close();});
 const models=new Models(store,'local'),seen:string[]=[];
 modelRoutes(api,models,body=>models.test(body,signal()));
 upstream.post('/:name/v1/chat/completions',async(req,res)=>{
  seen.push(req.url+' '+req.headers.authorization);
  if(req.url.startsWith('/one/'))return res.code(503).send({message:'private diagnostic'});
  return {choices:[{message:{content:'备用模型的回答'}}]};
 });
 const base=await upstream.listen({host:'127.0.0.1',port:0});
 const local=(item:typeof primary)=>({...item,url:base+'/'+item.model+'/v1/chat/completions'});
 const url='/api/models';
 const result=await api.inject({method:'PUT',url,payload:{
  text:{...local(primary),fallbacks:[local(backup)]},vision:{...vision,fallbacks:[endpoint('three')]}
 }});
 assert.equal(result.statusCode,200);
 secretFree(result.json());
 assert.deepEqual((await api.inject('/api/knowledge/models')).json(),result.json());
 assert.equal((await api.inject({url,headers:{'x-kc-remote':'1'}})).statusCode,403);
 assert.equal(await complete(models.current().text,'test',signal()),'备用模型的回答');
 assert.deepEqual(seen,['/one/v1/chat/completions Bearer test-one','/two/v1/chat/completions Bearer test-two']);
});

test('模型按保存标识而非排序保留密钥，不能跨账号、模型类型或接口地址复用',async t=>{
 const store=new TaskStore(':memory:');
 t.after(()=>store.close());
 const models=new Models(store,'a');
 const initial=models.save({text:chain,vision:{...vision,fallbacks:[endpoint('picture')]}});
 secretFree(initial);
 assert.ok(initial.text.hasKey&&initial.text.fallbacks?.every(p=>p.hasKey));
 assert.ok(initial.vision.fallbacks?.[0]?.hasKey);
 const [one,two,three]=[initial.text,...initial.text.fallbacks??[]].map(({id,url,model})=>({id,url,model,active:true}));
 assert.ok(one&&two&&three);
 const moved=models.save({text:{...three,fallbacks:[one,two]},vision});
 secretFree(moved);
 const saved=new Models(store,'a').current().text;
 assert.deepEqual([saved,...saved.fallbacks??[]].map(p=>p.key),[last.key,primary.key,backup.key]);
 const before=models.current();
 for(const invalid of [
  {...one,url:last.url},{...one,id:randomUUID()},{...one,id:before.vision.id},
  {...one,key:'',url:'https://example.com/?key=123'},
  {...one,contextWindow:100,maxOutputTokens:101},three
 ]){
  assert.throws(()=>models.save({text:{...three,fallbacks:[invalid]},vision}));
  assert.deepEqual(models.current(),before);
 }
 assert.throws(()=>new Models(store,'b').save({text:{...one,fallbacks:[]},vision}));
 const cleared=models.save({text:{...three,fallbacks:[{...one,key:''}]},vision});
 assert.equal(cleared.text.fallbacks?.[0]?.hasKey,false);
 assert.equal(models.current().text.key,last.key);
 assert.equal(models.current().text.fallbacks?.length,1);
 models.save({text:{...three,fallbacks:[]},vision});
 assert.deepEqual(models.current().text.fallbacks,[]);
});

test('旧格式配置保留主密钥、已保存的备选和调用顺序，连接测试仅访问正在测试的模型',async t=>{
 const store=new TaskStore(':memory:');
 t.after(()=>store.close());
 store.putRecord('global-models','a',{text:primary,vision});
 const models=new Models(store,'a');
 const {text}=models.publicSettings();
 const old={active:true,url:text.url,model:text.model};
 assert.ok(text.id);
 const result=models.save({text:{...old,id:text.id,fallbacks:[backup]},vision});
 models.save({text:old,vision});
 const saved=models.current().text;
 assert.equal(saved.key,primary.key);
 assert.equal(saved.fallbacks?.[0]?.key,backup.key);
 const calls:string[]=[];
 const fetcher:typeof fetch=async(url,options)=>{
  calls.push(String(url));
  const key=new Headers(options?.headers).get('Authorization');
  assert.equal(key,'Bearer '+(url===primary.url?primary.key:backup.key));
  return url===primary.url?failed(503):reply();
 };
 t.mock.method(globalThis,'fetch',fetcher);
 const selected={...backup,id:result.text.fallbacks?.[0]?.id,key:undefined};
 assert.deepEqual(await models.test({kind:'text',provider:selected},signal()),{ok:true});
 await assert.rejects(models.test({kind:'text',provider:old},signal()),/模型调用失败/);
 await assert.rejects(models.test({kind:'text',provider:{...selected,url:primary.url}},signal()),/地址已变更/);
 assert.deepEqual(calls,[backup.url,primary.url]);
});

test('网络异常、HTTP 408、429 和服务故障逐项切换，禁用项不参与，成功即停止',async t=>{
 const calls:string[]=[];
 const fetcher:typeof fetch=async url=>{
  calls.push(String(url));
  if(calls.length===1)throw new TypeError('failed to fetch');
  if(calls.length===2)return failed(408);
  if(calls.length===3)return failed(429);
  if(calls.length===4)return failed(503);
  return reply();
 };
 t.mock.method(globalThis,'fetch',fetcher);
 const fourth=endpoint('four'),fifth=endpoint('five');
 const group={...primary,fallbacks:[{...endpoint('disabled'),active:false},backup,last,fourth,fifth,endpoint('unused')]};
 const details:CompletionDetails={content:'old',model:'old',status:500};
 assert.equal(await complete(group,'hello',signal(),undefined,undefined,details),'OK');
 assert.deepEqual(calls,[primary,backup,last,fourth,fifth].map(p=>p.url));
 assert.deepEqual(details,{status:200,content:'OK',providerIndex:5});
 assert.equal(await complete(group,'hello',signal()),'OK');
 assert.equal(calls.at(-1),primary.url);
});

test('调用方取消立即终止，单次超时和断流可以切换，所有候选共用原超时预算',async t=>{
 const parent=new AbortController(),budgets:number[]=[];
 t.mock.method(AbortSignal,'timeout',(ms:number)=>{
  budgets.push(ms);
  return budgets.length===1?AbortSignal.abort(new DOMException('timeout','TimeoutError')):signal();
 });
 const calls:string[]=[];
 const fetcher:typeof fetch=async(url,options)=>{
  calls.push(String(url));
  options?.signal?.throwIfAborted();
  if(calls.length===2)return new Response(new ReadableStream({start(c){c.error(new TypeError('network'));}}));
  if(calls.length===4){parent.abort();throw Error('cancelled');}
  return reply();
 };
 t.mock.method(globalThis,'fetch',fetcher);
 assert.equal(await complete(chain,'q',signal()),'OK');
 assert.deepEqual(calls,[primary.url,backup.url,last.url]);
 assert.ok(budgets[0]&&budgets[0]<=40000&&budgets[2]&&budgets[2]<=120000);
 await assert.rejects(complete(chain,'q',parent.signal));
 await assert.rejects(complete(chain,'q',parent.signal));
 assert.equal(calls.length,4);
});

test('调用参数或认证错误、重定向、内容问题及截断不向下游转发，未启用时零调用',async t=>{
 let response=()=>reply();
 const calls:string[]=[];
 const fetcher:typeof fetch=async url=>{calls.push(String(url));return response();};
 t.mock.method(globalThis,'fetch',fetcher);
 await assert.rejects(complete({...chain,active:false},'q',signal()),/未启用/);
 await assert.rejects(complete({...chain,contextWindow:1},'q',signal()),/窗口不足/);
 assert.equal(calls.length,0);
 for(const failure of [302,400,401,403,404,413,422]){
  response=()=>failed(failure);
  await assert.rejects(complete(chain,'q',signal()),/模型调用失败/);
 }
 for(const invalid of [()=>new Response('bad JSON'),()=>reply(''),()=>new Response('x'.repeat(2*1024*1024+1))]){
  response=invalid;
  await assert.rejects(complete(chain,'q',signal()),/模型调用失败/);
 }
 response=()=>Response.json({choices:[{finish_reason:'length',message:{content:'partial'}}]});
 assert.deepEqual(await completeWithStatus(chain,'q',signal()),{content:'partial',truncated:true});
 assert.equal(calls.length,11);
 assert.ok(calls.every(url=>url===primary.url));
});

test('全部不可用时每项仅尝试一次，错误及诊断不包含上游正文、密钥或上一项的状态',async t=>{
 const calls:string[]=[];
 const fetcher:typeof fetch=async url=>{
  calls.push(String(url));
  if(url===last.url)throw Error('private diagnostic');
  return failed(502);
 };
 t.mock.method(globalThis,'fetch',fetcher);
 const details:CompletionDetails={};
 await assert.rejects(completeWithStatus(chain,'q',signal(),undefined,undefined,details),
  {statusCode:502,message:'模型调用失败，请检查接口地址、模型 ID 和密钥'});
 assert.deepEqual(calls,[primary.url,backup.url,last.url]);
 assert.deepEqual(details,{providerIndex:2});
});
