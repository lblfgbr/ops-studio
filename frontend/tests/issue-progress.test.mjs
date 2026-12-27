import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
import {createIssuePi} from '../src/issue-pi.js';

function fixture(t){
 const dom=new JSDOM('<main><dialog id="ixdialog" open></dialog></main>',{url:'http://localhost/issues.html#/runs'});
 const w=dom.window,root=w.document.querySelector('main'),dialog=root.querySelector('dialog');
 const seq='a12345678901',time='2026-12-18T01:02:03Z',sources=[],requests=[];
 let sequence=0,height=300;
 w.matchMedia=()=>({matches:true});
 w.EventSource=class extends w.EventTarget{
  constructor(url){super();this.url=url;sources.push(this)}
  close(){this.closed=true}
  end(){this.dispatchEvent(new w.MessageEvent('end',{data:String(sequence)}))}
  emit(kind,title,body,tool){
   height+=40;
   this.onmessage({data:JSON.stringify({sequence:++sequence,version:1,time,kind,title,body,tool})});
  }
  read(){this.emit('tool','读取 Panel.vue','已读取 Panel.vue · 第 10–20 行 · 11 行 · 15 ms','read')}
 };
 const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
 const request=url=>new Promise(resolve=>requests.push({url,resolve}));
 const pi=createIssuePi({root,request,esc,icon:()=>''});
 const get=selector=>dialog.querySelector(selector);
 const click=key=>get('[data-pi='+key+']').click();
 const box=()=>get('.iq-output');
 const transcript=()=>get('.cd-transcript');
 function mount(state='分析中'){
  const run={seq,state,step:1,review:true,discussion:{turn:1,canSend:true,canStop:state==='分析中'}};
  dialog.innerHTML='<div class="iq-panel"><div class="iq-scroll"><div class="iq-review-grid">'+pi.panel(run)+'</div></div></div>';
  // jsdom does not lay out the drawer. Clamp writes as browsers do, and let
  // each incoming event increase the distance to the end of the transcript.
  let top=0;
  Object.defineProperties(box(),{
   clientHeight:{value:100},scrollHeight:{get:()=>height},
   scrollTop:{get:()=>top,set:value=>{top=Math.max(0,Math.min(value,height-100))}}
  });
  pi.mount(run);
  return sources.at(-1);
 }
 async function load(status='running'){
  const next=requests.shift(),running=status==='running';
  assert.equal(next?.url,'/api/issues/runs/'+seq+'/discussion');
  height+=80;
  next.resolve({turn:1,canSend:true,canStop:running,turns:[{id:1,version:0,start:1,startedAt:time,status,
   ...running?{}:{end:sequence,endedAt:time,reply:'已核对页面入口。'}}]});
  await tick();
 }
 function follow(enabled){
  const button=get('.iq-output-tools [data-pi=follow]');
  assert.equal(button.closest('[hidden]'),null);
  assert.equal(button.getAttribute('aria-pressed'),String(enabled));
  assert.match(button.textContent,enabled?/跟随最新/:/回到最新/);
  if(enabled)assert.equal(box().scrollTop,box().scrollHeight-box().clientHeight);
 }
 t.after(()=>{pi.stop();w.close()});
 return {w,mount,load,follow,get,click,box,transcript,sources,requests};
}

test('工具事件先于讨论到达也只展示最后一条进行中的提示，完成后保留读取结果和阶段发现',async t=>{
 const {mount,load,follow,transcript,get}=fixture(t);
 const source=mount();
 source.emit('text','读取 Panel.vue','正在读取 Panel.vue…');
 source.read();
 source.emit('text','搜索','正在搜索调用位置…');
 source.emit('text','整理','正在整理阶段发现…');
 await load();
 assert.ok(get('.iq-output-tools:not([hidden]) + .cd-composer:not([hidden])'));
 assert.equal(transcript().hidden,false);
 assert.equal(get('.iq-pi-thread').hidden,true);
 assert.equal(get('.iq-pi-thread').childElementCount,0);
 assert.equal(transcript().querySelectorAll('.iq-fact').length,1);
 assert.match(transcript().querySelector('.iq-fact').textContent,/读取 Panel\.vue.*第 10–20 行.*11 行.*15 ms/s);
 assert.doesNotMatch(transcript().querySelector('.iq-fact').textContent,/已读取 Panel\.vue/);
 assert.match(transcript().textContent,/正在整理阶段发现/);
 assert.doesNotMatch(transcript().textContent,/正在读取|正在搜索/);
 source.emit('tool','阶段发现 · Panel.vue:17','入口只发出一次请求，参数含 <img src=x>。','report_progress');
 assert.match(transcript().querySelector('.iq-finding').textContent,/阶段发现 · Panel\.vue:17.*入口只发出一次请求.*<img src=x>/s);
 assert.equal(get('img'),null);
 assert.doesNotMatch(transcript().textContent,/正在整理阶段发现/);
 source.emit('text','读取 Panel.vue','正在读取 Panel.vue…');
 assert.match(transcript().textContent,/正在读取 Panel\.vue/);
 source.read();
 assert.doesNotMatch(transcript().textContent,/正在读取/);
 assert.equal(transcript().querySelectorAll('.iq-fact').length,2);
 assert.equal(transcript().querySelectorAll('.iq-finding').length,1);
 follow(true);
});

test('滚轮立即暂停跟随，刷新、展开和切换阶段保留位置，回到最新后收起仍跟随',async t=>{
 const {w,mount,load,follow,get,click,box,transcript,sources,requests}=fixture(t);
 const source=mount();
 await load();
 source.read();follow(true);
 const wheel=options=>transcript().dispatchEvent(new w.WheelEvent('wheel',{bubbles:true,deltaY:-90,...options}));
 wheel({ctrlKey:true});follow(true);
 wheel();follow(false);
 const top=box().scrollTop;
 source.read();
 assert.equal(box().scrollTop,top);
 box().scrollTop=57;box().dispatchEvent(new w.Event('scroll'));
 mount();
 assert.equal(sources.length,1);
 assert.equal(requests.length,0);
 assert.equal(box().scrollTop,57);follow(false);
 click('expand');
 assert.ok(get('[data-pi-wide]'));
 click('steps');
 assert.equal(get('.iq-activity').dataset.outputView,'steps');
 source.read();
 click('output');
 assert.equal(get('.iq-activity').dataset.outputView,'output');
 assert.equal(box().scrollTop,57);follow(false);
 click('follow');follow(true);
 click('expand');
 assert.equal(get('[data-pi-wide]'),null);
 source.read();follow(true);
 click('follow');follow(true);
});

test('等待补充时保留暂停位置，迟到的讨论记录不重复渲染工具或把旧提示留作当前进度',async t=>{
 const {w,mount,load,follow,get,click,box,transcript,sources}=fixture(t);
 const source=mount();
 source.read();
 await load();
 assert.match(get('.iq-pi-status').textContent,/分析中/);
 box().dispatchEvent(new w.WheelEvent('wheel',{bubbles:true,deltaY:-80}));
 box().scrollTop=43;box().dispatchEvent(new w.Event('scroll'));
 follow(false);
 source.emit('text','整理','正在整理分析结果…');
 mount('等待补充');
 source.end();
 await load('answered');
 assert.equal(sources.length,1);
 assert.match(get('.iq-pi-status').textContent,/等待补充/);
 assert.match(transcript().textContent,/已核对页面入口/);
 assert.doesNotMatch(transcript().textContent,/正在整理分析结果/);
 assert.equal(transcript().querySelectorAll('.iq-fact').length,1);
 assert.equal(box().scrollTop,43);follow(false);
 click('follow');follow(true);
});

test('直接打开已结束的讨论，历史流先结束时仍默认跟随最后一条答复',async t=>{
 const {mount,load,follow,transcript}=fixture(t);
 const source=mount('等待补充');
 source.read();source.end();
 await load('answered');
 assert.match(transcript().textContent,/读取 Panel\.vue.*已核对页面入口/s);
 follow(true);
});
