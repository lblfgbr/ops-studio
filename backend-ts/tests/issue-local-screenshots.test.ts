import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import {z} from 'zod';
import {issueRoutes} from '../src/modules/issues/issues.js';
import {ScreenshotStore} from '../src/modules/issues/screenshot-store.js';
import {Models} from '../src/modules/models/models.js';
import {TaskStore} from '../src/platform/store.js';

const api='/api/issues',title='导出列表失败';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const webp=Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64');
const ticket=z.object({id:z.string(),localRevision:z.number(),screenshotIds:z.array(z.uuidv4()).default([])});

async function fixture(t:TestContext){
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();});
 await app.register(multipart);
 issueRoutes(app,store,async()=>{throw Error('本地单不应连接 DTS');});
 async function upload(fields:object,images:readonly Buffer[],id?:string){
  const data=new FormData();
  data.append('fields',JSON.stringify({title,...fields}));
  for(const image of images){
   const type=image.equals(webp)?'image/webp':'image/png';
   data.append('screenshots',new Blob([new Uint8Array(image)],{type}),'clipboard.'+type.slice(6));
  }
  const body=new Response(data);
  return app.inject({method:id?'PUT':'POST',url:api+'/local'+(id?'/'+id:''),
   headers:{'content-type':body.headers.get('content-type')!},payload:Buffer.from(await body.arrayBuffer())});
 }
 const edit=(id:string,fields:object)=>app.inject({method:'PUT',url:api+'/local/'+id,payload:{title,...fields}});
 const image=(id:string,key:string)=>app.inject(api+'/'+id+'/screenshots/'+key);
 return {app,store,upload,edit,image};
}

test('未启用视觉时保存本地原图，普通 JSON 编辑保留原图，混合编辑按顺序保留和新增',async t=>{
 const {app,upload,edit,image}=await fixture(t);
 const requests:string[]=[];
 t.mock.method(globalThis,'fetch',async(url:string)=>{requests.push(String(url));return new Response(null,{status:403});});
 const detail='复现步骤 <img src="https://example.test/external.png">';
 const created=await upload({detail},[png,webp]);
 assert.equal(created.statusCode,201,created.body);
 const {id,screenshotIds:ids}=ticket.parse(created.json().item);
 assert.equal(ids.length,2);
 assert.equal(created.json().item.detail,detail);
 assert.doesNotMatch(created.body,/iVBORw0|UklGRi|clipboard\./);
 const first=await image(id,ids[0]!);
 assert.equal(first.headers['content-type'],'image/png');
 assert.match(String(first.headers['cache-control']),/no-store/);
 assert.deepEqual(first.rawPayload,png);
 assert.equal((await image(id,ids[1]!)).headers['content-type'],'image/webp');
 const plain=await edit(id,{title:'标题修订',localRevision:1});
 assert.equal(plain.statusCode,200,plain.body);
 assert.deepEqual(plain.json().item.screenshotIds,ids);
 const changed=await upload({localRevision:2,screenshotIds:[ids[1]]},[png],id);
 assert.equal(changed.statusCode,200,changed.body);
 const next=ticket.parse(changed.json().item).screenshotIds;
 assert.equal(next.length,2);
 assert.equal(next[0],ids[1]);
 assert.deepEqual((await image(id,next[0]!)).rawPayload,webp);
 assert.deepEqual((await image(id,next[1]!)).rawPayload,png);
 assert.equal((await image(id,ids[0]!)).statusCode,404);
 const cleared=await edit(id,{localRevision:3,screenshotIds:[]});
 assert.equal(cleared.statusCode,200,cleared.body);
 assert.deepEqual(ticket.parse(cleared.json().item).screenshotIds,[]);
 for(const key of next)assert.equal((await image(id,key)).statusCode,404);
 assert.doesNotMatch((await app.inject(api)).body,/iVBORw0|UklGRi/);
 assert.deepEqual(requests,[]);
});

test('禁止跨单读取和复用，历史分析引用的原图在移除后不能重新挂回当前单',async t=>{
 const {store,upload,edit,image}=await fixture(t);
 const owner=ticket.parse((await upload({},[png])).json().item);
 const other=ticket.parse((await upload({},[webp])).json().item);
 const key=owner.screenshotIds[0]!;
 assert.equal((await image(other.id,key)).statusCode,404);
 const before=store.getRecord('issue-data',other.id);
 const conflict=await upload({localRevision:1,screenshotIds:[key]},[png],other.id);
 assert.equal(conflict.statusCode,409,conflict.body);
 assert.deepEqual(store.getRecord('issue-data',other.id),before);
 store.putRecord('issue-fix-input','run',{id:owner.id});
 new ScreenshotStore(store).capture(owner.id,'run',[key]);
 assert.equal((await edit(owner.id,{localRevision:1,screenshotIds:[]})).statusCode,200);
 assert.deepEqual((await image(owner.id,key)).rawPayload,png);
 assert.equal((await edit(owner.id,{localRevision:2,screenshotIds:[key]})).statusCode,409);
 store.deleteRecord('issue-fix-input','run');
 assert.equal((await image(owner.id,key)).statusCode,404);
});

test('本地上传限制单图大小和总张数，伪造图片、超过限额或修订冲突均不部分写入',async t=>{
 const {store,upload,image}=await fixture(t);
 const limit=5*1024*1024,large=Buffer.alloc(limit+1);
 png.copy(large);
 const created=await upload({},[large.subarray(0,limit)]);
 assert.equal(created.statusCode,201,created.body);
 const {id,screenshotIds}=ticket.parse(created.json().item);
 assert.equal((await image(id,screenshotIds[0]!)).rawPayload.length,limit);
 const before=store.getRecord('issue-data',id);
 const replace={localRevision:1,screenshotIds:[],title:'不应保存'};
 for(const [fields,files,code] of [
  [replace,[png,Buffer.from('<svg/>')],400],
  [replace,[large],413],
  [replace,[png,webp,png,webp,png,webp],413],
  [{...replace,screenshotIds},[png,webp,png,webp,png],413],
  [{...replace,localRevision:2},[webp],409]
 ] as const){
  const response=await upload(fields,files,id);
  assert.equal(response.statusCode,code,response.body);
  assert.deepEqual(store.getRecord('issue-data',id),before);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM issue_screenshots').get()?.n,1);
 }
});

async function modelFixture(t:TestContext){
 const f=await fixture(t);
 const text={active:true,url:'https://text.example/v1/chat/completions',model:'text'};
 const vision={...text,url:'https://vision.example/v1/chat/completions',model:'vision',images:true,docs:false};
 const calls:string[]=[],prompts:string[]=[];
 t.mock.method(globalThis,'fetch',async(url:string,options:RequestInit)=>{
  calls.push(String(url));prompts.push(String(options.body));
  if(url===vision.url&&String(options.body).includes('data:image/webp'))return new Response('private-error',{status:500});
  const content=url===vision.url?'工具栏的导出按钮置灰':JSON.stringify({
   分类:'功能单',置信度:'高',理由:'导出失败',分析依据:['标题：导出列表失败'],方案:'核对按钮权限'
  });
  return Response.json({choices:[{message:{content}}]});
 });
 async function enable(){
  new Models(f.store).save({text,vision});
  assert.equal((await f.app.inject({method:'PUT',url:api+'/settings',payload:{text:true,vision:true,category:true}})).statusCode,200);
 }
 const done=(id:string)=>t.waitFor(()=>assert.equal(f.store.getRecord<{job?:{stage:string}}>('issue-data',id)?.job?.stage,'done'));
 return {...f,text,vision,calls,prompts,enable,done};
}

test('保存后才启用视觉，首次重新推断读取本地原图，随后复用摘要',async t=>{
 const {app,upload,image,text,vision,calls,prompts,enable,done}=await modelFixture(t);
 const created=await upload({},[png]);
 assert.equal(created.statusCode,201,created.body);
 const {id,screenshotIds}=ticket.parse(created.json().item);
 assert.deepEqual(calls,[]);
 await enable();
 for(let i=1;i<=2;i++){
  const response=await app.inject({method:'POST',url:api+'/infer',payload:{ids:[id],version:false,module:false,category:true}});
  assert.equal(response.statusCode,200,response.body);
  await done(id);
  assert.equal(calls[i],text.url);
  assert.match(prompts[i]!,/工具栏的导出按钮置灰/);
 }
 assert.deepEqual(calls,[vision.url,text.url,text.url]);
 assert.deepEqual((await image(id,screenshotIds[0]!)).rawPayload,png);
});

test('本地截图按顺序送视觉模型，分类仅接收摘要，识别失败的原图仍可预览',async t=>{
 const {app,upload,image,text,vision,calls,prompts,enable,done}=await modelFixture(t);
 await enable();
 const created=await upload({},[png,webp]);
 assert.equal(created.statusCode,201,created.body);
 const {id,screenshotIds}=ticket.parse(created.json().item);
 await done(id);
 assert.deepEqual(calls,[vision.url,vision.url,text.url]);
 assert.ok(prompts[0]!.includes('data:image/png;base64,'+png.toString('base64')));
 assert.ok(prompts[1]!.includes('data:image/webp;base64,'+webp.toString('base64')));
 assert.match(prompts[2]!,/工具栏的导出按钮置灰/);
 assert.doesNotMatch(prompts[2]!,/image_url|data:image|previewId|screenshotIds|private-error/);
 const list=await app.inject(api);
 assert.doesNotMatch(list.body,/iVBORw0|UklGRi|private-error/);
 assert.partialDeepStrictEqual(list.json().items[0].ai,{category:{result:{分类:'功能单'}},images:{
  notes:['工具栏的导出按钮置灰'],items:[{state:'recognized',previewId:screenshotIds[0]},{state:'failed',previewId:screenshotIds[1]}]
 }});
 assert.deepEqual((await image(id,screenshotIds[1]!)).rawPayload,webp);
});
