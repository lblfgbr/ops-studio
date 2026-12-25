import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
import {openModels} from '../src/model-settings.js';

const endpoint=(model,n)=>({
 id:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),active:true,model,
 url:'https://'+model+'.example/v1/chat/completions',hasKey:true,contextWindow:8192,maxOutputTokens:1024
});
const first=endpoint('first',1),second=endpoint('second',2),image=endpoint('image',3);
const settings={
 text:{...first,fallbacks:[second]},
 vision:{...image,docs:true,images:true,fallbacks:[endpoint('image-backup',4)]}
};
async function fixture(t,initial='text',{respond,config=settings}={}){
 const dom=new JSDOM('<dialog class="global-model-dialog"></dialog>',{url:'http://localhost/'});
 const w=dom.window,d=w.document.querySelector('dialog'),writes=[],saved=[];
 t.after(()=>w.close());
 w.HTMLElement.prototype.scrollIntoView=()=>{};
 d.showModal=()=>{d.open=true;};
 d.close=()=>{d.open=false;w.queueMicrotask(()=>d.dispatchEvent(new w.Event('close')));};
 t.mock.method(globalThis,'fetch',async(url,{method,body})=>{
  if(method==='GET')return Response.json(config);
  writes.push({url,method,body:JSON.parse(body)});
  return respond?respond(writes.at(-1)):Response.json(method==='PUT'?config:{ok:true});
 });
 const field=k=>d.querySelector('[data-mfield="'+k+'"]');
 const button=k=>d.querySelector('[data-kmodel="'+k+'"]');
 const click=k=>button(k).click();
 const row=i=>d.querySelector('[data-kmodel="select"][data-index="'+i+'"]');
 const select=i=>row(i).click();
 const input=(k,value)=>{
  const el=field(k);
  if(el.type==='checkbox')el.checked=value;else el.value=value;
  el.dispatchEvent(new w.Event('input',{bubbles:true}));
 };
 const open=()=>openModels(d,(...args)=>saved.push(args),initial);
 await open();
 return {d,input,field,button,click,select,row,open,writes,saved};
}

test('调序与切换模型类型保留独立草稿，保存按当前顺序发送模型标识和各自的 Token 限额',async t=>{
 const {d,input,field,button,click,row,writes,saved}=await fixture(t);
 assert.equal(field('key').type,'password');
 assert.equal(field('key').value,'');
 assert.ok(button('up').disabled);
 click('add');
 assert.equal(field('key').value,'');
 input('url','https://third.example/v1/chat/completions');
 input('model','third');input('contextWindow','4096');input('maxOutputTokens','512');
 click('up');assert.match(row(1).textContent,/third/);
 click('down');assert.match(row(2).textContent,/third/);
 click('first');assert.match(row(0).textContent,/third/);
 assert.ok(button('first').disabled);
 click('vision');input('docs',false);
 assert.equal(field('model').value,'image');
 click('text');
 assert.equal(field('model').value,'third');
 assert.equal(field('maxOutputTokens').value,'512');
 click('save');await tick();
 assert.equal(d.open,false);
 assert.equal(writes.length,1);
 const {method,url,body:{text,vision}}=writes[0];
 assert.deepEqual([method,url],['PUT','/api/models']);
 assert.deepEqual([text.model,text.key,text.contextWindow,text.maxOutputTokens],['third','',4096,512]);
 assert.deepEqual(text.fallbacks.map(p=>p.id),[first.id,second.id]);
 for(const p of text.fallbacks){
  assert.equal(p.key,undefined);
  assert.equal(p.hasKey,undefined);
  assert.equal(p.contextWindow,8192);
  assert.equal(p.fallbacks,undefined);
 }
 assert.deepEqual([vision.id,vision.docs,vision.images],[image.id,false,true]);
 assert.equal(vision.fallbacks[0].id,settings.vision.fallbacks[0].id);
 assert.equal(vision.fallbacks[0].docs,undefined);
 assert.equal(saved.length,1);
});

test('测试连接仅提交当前项，备选用自己的密钥标识，新项显式不继承首选密钥',async t=>{
 const {d,click,input,select,field,writes,saved}=await fixture(t);
 input('key','primary-draft-only');
 select(1);
 assert.equal(field('key').value,'');
 assert.doesNotMatch(d.innerHTML,/primary-draft-only/);
 click('check');await tick();
 const {hasKey,...provider}=second;
 assert.deepEqual(writes,[{method:'POST',url:'/api/models/test',body:{kind:'text',provider}}]);
 click('clear');click('first');
 click('add');
 input('url',first.url);input('model','third');
 click('check');await tick();
 assert.equal(writes[1].body.provider.key,'');
 assert.equal(writes[1].body.provider.id,undefined);
 assert.doesNotMatch(JSON.stringify(writes),/primary-draft-only/);
 select(1);assert.equal(field('key').value,'primary-draft-only');
 click('save');await tick();
 const {text}=writes[2].body;
 assert.deepEqual([text.id,text.key],[second.id,'']);
 assert.deepEqual([text.fallbacks[0].id,text.fallbacks[0].key],[first.id,'primary-draft-only']);
 assert.doesNotMatch(JSON.stringify(saved),/primary-draft-only/);
});

test('保存时定位到另一个标签里的非法备选，修正后可以提交',async t=>{
 const {d,click,select,input,field,writes}=await fixture(t,'vision');
 select(1);input('maxOutputTokens','8192');
 click('text');click('save');await tick();
 assert.equal(writes.length,0);
 assert.equal(field('model').value,'image-backup');
 assert.match(d.querySelector('.km-notice').textContent,/必须小于/);
 input('maxOutputTokens','3072');click('save');await tick();
 assert.equal(writes[0].body.vision.fallbacks[0].maxOutputTokens,3072);
});

test('备选修改地址后须显式更换或清除密钥，检查连接不沿用原密钥',async t=>{
 const {d,click,input,select,writes}=await fixture(t);
 select(1);input('url','https://replacement.example/v1/chat/completions');
 click('check');click('save');await tick();
 assert.equal(writes.length,0);
 assert.match(d.querySelector('.km-notice').textContent,/地址已变更/);
 input('key','replacement-only');
 click('check');await tick();
 assert.equal(writes[0].body.provider.key,'replacement-only');
 assert.equal(writes[0].body.provider.url,'https://replacement.example/v1/chat/completions');
});

test('删除备选可以清空持久化列表，不能删除最后一项',async t=>{
 const {select,click,button,writes}=await fixture(t);
 select(1);click('remove');
 assert.ok(button('remove').disabled);
 click('save');await tick();
 assert.deepEqual(writes[0].body.text.fallbacks,[]);
 assert.equal(writes[0].body.text.id,first.id);
});

test('测试失败不自动切换到另一项，保存失败时保留选择、排序和草稿',async t=>{
 const {d,click,input,field,select,writes,saved}=await fixture(t,'text',{respond:({method})=>
  Response.json({message:method==='POST'?'连接失败':'配置已变更'},{status:method==='POST'?502:400})});
 select(1);click('first');input('model','reordered');
 click('check');click('check');await tick();
 assert.equal(writes.length,1);
 assert.equal(writes[0].body.provider.id,second.id);
 assert.match(d.querySelector('.km-notice').textContent,/连接失败/);
 click('save');click('save');await tick();
 assert.equal(writes.length,2);
 assert.equal(writes[1].body.text.id,second.id);
 assert.equal(saved.length,0);
 assert.ok(d.open);
 assert.equal(field('model').value,'reordered');
 assert.match(d.querySelector('.km-notice').textContent,/配置已变更/);
});

test('切回 Agent 只测试本机，禁用视觉模型不发起测试，取消后不带回草稿',async t=>{
 const {d,input,click,button,field,open,select,writes,saved}=await fixture(t);
 select(1);input('model','<img src=x>');input('key','unsaved-only');
 input('active','off');click('check');await tick();
 assert.deepEqual(writes[0].body,{kind:'pi'});
 click('vision');input('active','off');
 if(button('check'))assert.ok(button('check').disabled);
 click('text');input('active','api');
 assert.equal(d.querySelector('img'),null);
 click('close');await tick();
 assert.equal(d.open,false);assert.equal(saved.length,0);assert.equal(writes.length,1);
 await open();select(1);
 assert.equal(field('model').value,second.model);
 assert.equal(field('key').value,'');
});

test('切回 Agent 保存时保留上次已保存的模型和顺序，未完成的新增项不会被写入',async t=>{
 const {click,input,writes}=await fixture(t);
 click('add');input('key','unfinished-only');
 input('active','off');click('save');await tick();
 const {text}=writes[0].body;
 assert.equal(text.active,false);
 assert.equal(text.id,first.id);
 assert.deepEqual(text.fallbacks.map(p=>p.id),[second.id]);
 assert.doesNotMatch(JSON.stringify(writes),/unfinished-only/);
});

test('切换到 Agent 后仍保存明确的删除和清除密钥操作',async t=>{
 const {click,input,writes,select}=await fixture(t);
 select(1);click('remove');click('clear');
 input('active','off');click('save');await tick();
 const {text}=writes[0].body;
 assert.equal(text.active,false);
 assert.equal(text.key,'');
 assert.deepEqual(text.fallbacks,[]);
});

test('只修改视觉用途时保留已停用的文本备选，不自动启用该接口',async t=>{
 const config={...settings,text:{...first,fallbacks:[{...second,active:false}]}};
 const {click,input,writes}=await fixture(t,'vision',{config});
 input('images',false);
 click('save');await tick();
 const {text,vision}=writes[0].body;
 assert.equal(vision.images,false);
 assert.equal(text.active,true);
 assert.deepEqual(text.fallbacks.map(p=>[p.id,p.active]),[[second.id,false]]);
});
