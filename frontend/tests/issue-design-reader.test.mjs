import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
import {createDesignReader} from '../src/issue-design-reader.js';

const seq='ad1234567890';
const plan={version:1,repo:'Service',baseSha:'a'.repeat(40),hasDesign:true};
const snapshot={...plan,seq,solution:'改动摘要',cause:'定位',risks:'影响范围',validation:'核对原单',evidence:[],
 design:{scope:'服务端受影响'},files:[{path:'src/test.js',kind:'code',hunks:[{oldStart:1,newStart:1,edits:[1],lines:['-old','+changed']}]}]};
function fixture(t,request){
 const {window:w}=new JSDOM('<dialog open></dialog>');
 t.after(()=>w.close());
 const root=w.document.querySelector('dialog');
 const get=selector=>root.querySelector(selector);
 const reader=createDesignReader({request,esc:v=>String(v??''),icon:()=>''});
 return {reader,root,get,w};
}

test('仓库、版本、基线或任务不符时保留摘要，手动重试获取正确差异',async t=>{
 const replies=[{repo:'Website'},{version:2},{baseSha:'b'.repeat(40)},{seq:'ffffffffffff'},{}];
 const {reader,root,get}=fixture(t,async url=>{
  assert.equal(url,'/api/issues/runs/'+seq+'/plans/1/design');
  return {...snapshot,...replies.shift()};
 });
 root.innerHTML=reader.slot(plan,'main')+'<article data-design-fallback hidden>原有摘要</article>';
 reader.mount(root,seq);
 for(let i=0;i<4;i++){
  await settle();
  assert.ok(get('[role=alert]'));
  assert.equal(get('[data-design-fallback]').hidden,false);
  assert.doesNotMatch(root.textContent,/changed/);
  get('button').click();
 }
 await settle();
 assert.match(root.textContent,/changed/);
 assert.equal(get('[data-design-fallback]').hidden,true);
 assert.equal(replies.length,0);
});

test('只在打开历史时读取，主视图和对话共用同一份快照，旧版本摘要不补造差异',async t=>{
 let calls=0;
 const {reader,root,get,w}=fixture(t,async()=>{calls++;return snapshot});
 assert.equal(reader.slot({...plan,hasDesign:false},'main'),'');
 root.innerHTML='<section class="sd-card">'+reader.copy()+reader.chat(plan)+'</section>';
 reader.mount(root,seq);
 assert.equal(calls,0);
 const details=get('details');
 details.open=true;
 details.dispatchEvent(new w.Event('toggle'));
 await settle();
 assert.equal(calls,1);
 root.insertAdjacentHTML('beforeend',reader.slot(plan,'main'));
 reader.mount(root,seq);
 await settle();
 assert.equal(calls,1);
 assert.equal(root.querySelectorAll('.sd-doc').length,2);
 get('.sd-full [data-sd-mode]').click();
 assert.ok(get('.sd-full .sc-after'));
 assert.equal(get('[data-place=main] .sc-after'),null);
});

test('切换任务后旧请求返回，不能替换新版本或跨任务复用代码',async t=>{
 const pending=Promise.withResolvers();
 const other='bbbbbbbbbbbb';
 const {reader,root}=fixture(t,url=>url.includes(seq)?pending.promise:Promise.resolve({...snapshot,seq:other,files:[]}));
 for(const id of [seq,other]){
  root.innerHTML=reader.slot(plan,'main');
  reader.mount(root,id);
 }
 await settle();
 pending.resolve(snapshot);
 await settle();
 assert.match(root.textContent,/本版未保存代码差异/);
 assert.doesNotMatch(root.textContent,/changed/);
});
