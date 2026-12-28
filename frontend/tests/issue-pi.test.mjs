import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createIssuePi} from '../src/issue-pi.js';

function fixture(t,enabled=true){
 const dom=new JSDOM('<main><dialog id="ixdialog" open></dialog></main>',{url:'http://localhost/issues.html#/runs'});
 const w=dom.window,d=w.document,root=d.querySelector('main'),dialog=d.querySelector('dialog');
 const sources=[],jobs=new Map();
 let id=0;
 w.setTimeout=fn=>{jobs.set(++id,fn);return id};
 w.clearTimeout=key=>jobs.delete(key);
 const tick=()=>{for(const [key,fn] of [...jobs])if(jobs.delete(key))fn()};
 const drain=()=>{for(let i=0;i<100&&jobs.size;i++)tick();assert.equal(jobs.size,0)};
 if(enabled)w.EventSource=class extends w.EventTarget{
  constructor(url){super();this.url=url;this.last=Number(new URL(url,w.location.href).searchParams.get('after'));sources.push(this)}
  open(){this.onopen()}
  emit(sequence,kind,body,extra={}){
   this.last=sequence;
   const row={sequence,kind,time:'2026-12-18T01:02:03Z',title:kind,body,...extra};
   this.onmessage({data:JSON.stringify(row)});
  }
  close(){this.closed=true}
  end(cursor=this.last){this.dispatchEvent(new w.MessageEvent('end',{data:String(cursor)}))}
 };
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const pi=createIssuePi({root,esc,icon:()=>''});
 const get=selector=>dialog.querySelector(selector);
 const click=key=>get('[data-pi='+key+']').click();
 const mount=(state='分析中',seq='a12345678901',other={})=>{
  const run={seq,state,...other};
  dialog.innerHTML=`<div class="iq-panel"><button data-pi="zoom"></button>
   <div class="iq-scroll"><div class="iq-review-grid">${pi.panel(run,'描述 <img src=x>')}</div></div>
   <button data-pi="back"></button></div>`;
  pi.mount(run);
 };
 t.after(()=>{pi.stop();w.close()});
 return {w,pi,dialog,get,click,mount,sources,jobs,tick,drain};
}

test('执行详情按 Unicode 字符校验根因，完整显示 4000 字并拒绝超长事件',t=>{
 const {get,mount,sources,drain}=fixture(t);
 mount();
 const [source]=sources,cause='因'.repeat(3999)+'𠮷';
 source.open();
 source.emit(1,'result',cause,{title:'定位结果'});
 source.emit(2,'result',cause+'超',{title:'超长结果'});
 drain();
 const text=get('.iq-pi-thread').textContent;
 assert.ok(text.includes(cause));
 assert.doesNotMatch(text,/超/);
});

test('事件仅追加一次，按连续的工具记录折叠，同一任务刷新后保留展开状态和查看位置',t=>{
 const {w,click,get,mount,sources}=fixture(t);
 mount();
 const [source]=sources;
 assert.equal(source.url,'/api/issues/runs/a12345678901/events?tail=1&after=0');
 source.open();
 source.onmessage({data:'not JSON'});
 source.emit(1,'stage','目标分支 master',{title:'分析中',version:1});
 source.emit(2,'text','正在读取代码…');
 assert.equal(get('.iq-pi-working').textContent,'正在读取代码…');
 source.emit(3,'tool','已读取 <img src=x>。',{tool:'read'});
 source.emit(3,'tool','重复');
 source.emit(9,'unknown','未知类型');
 source.emit(9,'result','时间异常',{time:'无效'});
 source.emit(9,'result','版本异常',{version:'<script>'});
 assert.equal(get('.iq-pi-working').textContent,'');
 const group=get('.iq-tool-group');
 group.open=true;group.dispatchEvent(new w.Event('toggle'));
 assert.equal(get('[data-pi=follow]').getAttribute('aria-pressed'),'false');
 source.emit(4,'text','正在搜索调用位置…');
 source.emit(5,'tool','已搜索调用位置。',{tool:'grep'});
 assert.match(group.querySelector('.iq-tool-caption').textContent,/读取 1 次，搜索 1 次/);
 assert.match(group.querySelector('time').textContent,/09:02:03/);
 assert.doesNotMatch(get('.iq-pi-thread').textContent,/重复|异常|未知类型/);
 const box=get('.iq-output');
 Object.defineProperty(box,'clientHeight',{value:80});
 box.scrollTop=41;box.dispatchEvent(new w.Event('scroll'));
 mount();
 assert.equal(sources.length,1);
 assert.equal(get('.iq-tool-group'),group);
 assert.ok(group.open);
 assert.equal(get('.iq-output').scrollTop,41);
 source.emit(6,'result','修复 <script>🧰',{title:'建议修改'});
 source.emit(7,'tool','已读取说明。',{tool:'read'});
 assert.equal(get('.iq-pi-thread').querySelectorAll('details').length,2);
 assert.equal(get('img,script'),null);
 click('steps');
 assert.equal(get('.iq-activity').dataset.outputView,'steps');
 assert.match(get('.iq-stage-log').textContent,/V1 · 分析中.*目标分支 master/s);
 click('output');
 click('follow');
 assert.equal(get('[data-pi=follow]').getAttribute('aria-pressed'),'true');
});

test('活动任务断线按游标恢复，终态读完后关闭，调整方案保留历史并从最新序号续读',t=>{
 const {mount,sources,tick,jobs,get}=fixture(t);
 mount();
 const [first]=sources;
 first.emit(2,'stage','进度一',{version:1});
 first.onerror();
 assert.ok(first.closed);
 assert.match(get('.iq-pi-status').textContent,/重连/);
 tick();
 const second=sources[1];
 assert.match(second.url,/after=2$/);
 first.emit(9,'result','过期响应');
 second.emit(2,'stage','重复');
 second.emit(3,'result','方案一',{version:1});
 mount('待确认');
 second.end();
 assert.ok(second.closed);
 assert.equal(get('[data-pi=replay]').hidden,false);
 mount('待确认');
 tick();
 assert.equal(sources.length,2);
 mount('分析中');
 assert.equal(sources.length,3);
 assert.match(sources[2].url,/after=3$/);
 sources[2].emit(4,'result','方案二',{version:2});
 sources[2].emit(5,'error','无法完成分析',{title:'分析失败'});
 assert.match(get('.iq-pi-thread').textContent,/查看 V1 的分析.*方案一.*方案二.*无法完成分析/s);
 assert.equal(get('details[data-version="1"]').open,false);
 assert.doesNotMatch(get('.iq-pi-thread').textContent,/过期响应|重复/);
 assert.equal(jobs.size,0);
});

test('已结束的任务在历史分批传输时断线，从已读游标续传，收到匹配的尾标后才允许回放',t=>{
 const {mount,sources,get,tick,jobs}=fixture(t);
 const show=()=>mount('待确认','a12345678901',{plan:{version:2}});
 show();
 const [first]=sources;
 first.open();
 first.emit(127,'result','第一版',{version:1});
 first.emit(128,'stage','等待确认',{version:1,title:'方案 V1 已生成'});
 first.onerror();
 show();
 assert.equal(get('[data-pi=replay]').hidden,true);
 tick();
 const second=sources[1];
 assert.match(second.url,/after=128$/);
 first.end();
 second.emit(129,'result','第二版',{version:2});
 second.end(130);
 assert.equal(get('[data-pi=replay]').hidden,true);
 second.onerror();
 tick();
 const third=sources[2];
 assert.match(third.url,/after=129$/);
 third.emit(130,'result','最后一条',{version:2});
 third.end();
 third.onerror();
 show();
 assert.ok(third.closed);
 assert.equal(get('[data-pi=replay]').hidden,false);
 assert.match(get('.iq-pi-thread').textContent,/第一版.*第二版.*最后一条/s);
 assert.equal(sources.length,3);
 assert.equal(jobs.size,0);
});

test('新旧分析事件在阶段、正文和回放均显示 Agent，保留工具路径和原始结论',t=>{
 for(const name of ['Pi','Agent']){
  const {mount,sources,get,click,drain}=fixture(t);
  mount('待确认');
  const [source]=sources;
  source.emit(1,'stage','我会对照问题描述。',{title:name+' 开始只读分析',version:1});
  source.emit(2,'tool','已读取 src/Pi.java',{tool:'read',title:'查看文件'});
  source.emit(3,'result','保留常量 Pi 的初始值。',{title:'定位结果'});
  source.emit(4,'error','请检查 '+(name==='Pi'?'Pi CLI':name)+' 的登录状态',{title:name+' 分析失败'});
  source.end();
  assert.equal(get('[data-pi=output]').textContent,'Agent 执行详情');
  assert.equal(get('.iq-output').getAttribute('aria-label'),'Agent 执行输出');
  assert.match(get('.iq-stage-log').textContent,/Agent 分析失败.*请检查 Agent 的登录状态.*Agent 开始只读分析/s);
  const thread=get('.iq-pi-thread').textContent;
  assert.match(thread,/我会对照问题描述.*src\/Pi.java.*保留常量 Pi 的初始值.*Agent 分析失败.*请检查 Agent 的登录状态/s);
  assert.doesNotMatch(thread,/开始只读分析/);
  click('replay');drain();
  assert.equal(get('.iq-pi-thread').textContent,thread);
  assert.equal(sources.length,1);
 }
});

test('开场和结论取自当前方案，确认修复后默认展示阶段，手动切回 Agent 详情不受轮询影响',t=>{
 const {mount,sources,get,click}=fixture(t);
 const plan={version:1,evidence:['src/Detail.ts · 第 31 行'],files:['src/Detail.ts']},seq='ab1234567890';
 mount('待确认',seq,{plan});
 const [source]=sources;
 source.emit(1,'stage','检查仓库',{title:'核对目标分支',version:1});
 source.emit(2,'stage','我会核对代码。',{title:'Pi 开始只读分析',version:1});
 source.emit(3,'result','列表渲染时丢失了筛选结果。',{title:'定位结果',version:1});
 source.emit(4,'result','保留筛选状态。',{title:'建议修改',version:1});
 source.end();
 assert.match(get('.iq-pi-thread').textContent,/我会核对代码。.*定位到 src\/Detail.ts.*列表渲染.*建议修改.*保留筛选状态/s);
 assert.equal(get('.iq-pi-file').textContent,'src/Detail.ts');
 assert.doesNotMatch(get('.iq-pi-thread').textContent,/核对目标分支|方案 V1/);
 mount('执行中',seq,{plan,step:1});
 assert.equal(get('.iq-activity').dataset.outputView,'steps');
 sources[1].emit(5,'stage','提交代码',{title:'Git 提交',version:1});
 assert.match(get('.iq-stage-log').textContent,/Git 提交/);
 click('output');
 mount('执行中',seq,{plan,step:2});
 assert.equal(get('.iq-activity').dataset.outputView,'output');
 assert.doesNotMatch(get('.iq-pi-thread').textContent,/Git|提交代码/);
 assert.match(get('.iq-pi-thread').textContent,/保留筛选状态/);
});

test('展开和返回恢复主栏位置，正文逐步显示，回放只读内存且可随时结束',t=>{
 const {pi,sources,mount,get,click,drain,jobs}=fixture(t);
 mount();
 const [source]=sources;
 const scroll=get('.iq-scroll');scroll.scrollTop=128;
 click('zoom');
 assert.equal(scroll.scrollTop,0);
 assert.ok(pi.wide('a12345678901'));
 assert.ok(get('[data-pi-wide]'));
 click('back');
 assert.equal(scroll.scrollTop,128);
 assert.ok(!get('[data-pi-wide]'));
 const body='出现 🧰 问题时保留默认值。';
 source.emit(1,'result',body,{title:'建议修改'});
 assert.equal(get('.iq-pi-message p').textContent,'出');
 source.emit(2,'stage','已生成方案');
 drain();
 assert.equal(get('.iq-pi-message p').textContent,body);
 mount('待确认');source.end();
 click('replay');
 assert.match(get('.iq-pi-status').textContent,/回放/);
 assert.equal(get('.iq-pi-message p').textContent,'出');
 click('replay');
 assert.equal(get('.iq-pi-message p').textContent,body);
 assert.equal(jobs.size,0);
 click('replay');drain();
 assert.equal(get('.iq-pi-message p').textContent,body);
 assert.equal(sources.length,1);
});

test('切换任务、关闭、替换抽屉和离开页面均停止旧流、动画、回放及重连',async t=>{
 const {w,dialog,click,mount,sources,get,jobs,tick}=fixture(t);
 mount('待确认');
 sources[0].emit(1,'result','方案一');
 sources[0].end();
 click('replay');
 mount('执行中','a12345678902');
 assert.equal(jobs.size,0);
 sources[0].emit(2,'result','迟到的消息');
 assert.doesNotMatch(get('.iq-pi-thread').textContent,/方案一|迟到/);
 sources[1].emit(1,'result','执行记录');
 dialog.open=false;await Promise.resolve();
 assert.ok(sources[1].closed);
 assert.equal(jobs.size,0);
 dialog.open=true;mount();
 sources[2].onerror();
 dialog.innerHTML='<p>切换到问题详情</p>';await Promise.resolve();
 tick();assert.equal(sources.length,3);
 mount();
 w.dispatchEvent(new w.Event('pagehide'));
 assert.ok(sources[3].closed);
});

test('旧任务空流及浏览器不支持 EventSource 时使用已有状态和方案，不生成假进度',t=>{
 for(const enabled of [true,false]){
  const {get,mount,sources,jobs}=fixture(t,enabled);
  mount('待确认','b12345678901',{plan:{version:2,cause:'已定位',solution:'保留原分支 <img>'}});
  if(enabled){
   sources[0].open();sources[0].end();
   assert.match(get('.iq-pi-thread').textContent,/没有保存 Agent 输出/);
  }
  assert.match(get('.iq-pi-thread').textContent,/待确认.*已保存的方案 V2.*保留原分支/s);
  assert.equal(get('img,.iq-tool-group'),null);
  assert.equal(get('[data-pi=replay]').hidden,true);
  assert.equal(jobs.size,0);
 }
});

test('两次轮询间已完成调整，前后均待确认时仍从原游标获取新版结果',t=>{
 const {mount,sources,get}=fixture(t),seq='a12345678901';
 mount('待确认',seq,{plan:{version:1}});
 sources[0].emit(1,'result','方案一',{version:1});
 mount('待确认',seq,{plan:{version:2}});
 assert.ok(sources[0].closed);
 sources[0].end();
 assert.equal(get('[data-pi=replay]').hidden,true);
 assert.match(sources[1].url,/after=1$/);
 sources[1].emit(2,'result','方案二',{version:2});
 sources[1].end();
 mount('已暂缓',seq,{plan:{version:2}});
 assert.match(sources[2].url,/after=2$/);
 sources[2].emit(3,'stage','暂缓原因',{version:2,title:'已暂缓'});
 sources[2].end();
 assert.match(get('.iq-stage-log').textContent,/已暂缓/);
 assert.match(get('.iq-pi-thread').textContent,/方案一.*方案二/s);
});

const settled=()=>new Promise(resolve=>setImmediate(resolve));
const event=(sequence,body)=>({sequence,body,title:'定位结果',kind:'result',time:'2026-12-18T01:02:03Z'});
const progress=(events,more=false,ended=false)=>Response.json({events,more,ended});
const missing=url=>Response.json({statusCode:404,error:'Not Found',message:'Route GET:'+url+' not found'},{status:404});

test('后端确实缺少执行详情接口时展示任务的最新步骤，保留已生成的方案且不再重试',async t=>{
 const {w,mount,get,sources,jobs}=fixture(t),seq='e377f73b4727',urls=[];
 w.fetch=async url=>{urls.push(url);return missing(url)};
 mount('分析中',seq,{message:'Pi 定位并生成修改'});
 sources[0].readyState=2;sources[0].onerror();
 await settled();
 assert.equal(sources[0].closed,true);
 assert.deepEqual(urls,['/api/issues/runs/'+seq+'/progress?after=0',sources[0].url]);
 const thread=()=>get('.iq-pi-thread').textContent;
 assert.match(thread(),/Agent 定位并生成修改.*当前后端缺少执行详情接口.*等所有任务结束/);
 assert.equal(get('.iq-pi-status').textContent,'仅显示任务状态');
 mount('分析中',seq,{message:'Pi 修正返回格式 <img>'});
 assert.match(thread(),/Agent 修正返回格式 <img>/);
 assert.equal(get('img'),null);
 mount('待确认',seq,{message:'已生成',plan:{version:1,cause:'原因',solution:'修改建议'}});
 assert.match(thread(),/已保存的方案 V1.*修改建议/);
 assert.equal(get('[data-pi=replay]').hidden,true);
 assert.equal(sources.length,1);
 assert.equal(jobs.size,0);
 assert.equal(urls.length,2);
});

test('任务不存在、代理 404 或只有轮询接口缺失时，不提示更新后端',async t=>{
 for(const kind of ['task','proxy','stream']){
  const {w,mount,get,sources,tick}=fixture(t),calls=[];
  w.fetch=async url=>{
   calls.push(url);
   if(kind==='proxy')return new Response('Not Found',{status:404});
   if(kind==='task')return Response.json({message:'解决任务记录不存在，请刷新后重试'},{status:404});
   return url.includes('/progress?')?missing(url):new Response('',{headers:{'content-type':'text/event-stream'}});
  };
  mount();
  sources[0].readyState=2;sources[0].onerror();
  await settled();
  assert.equal(calls.length,kind==='stream'?2:1);
  assert.doesNotMatch(get('.iq-pi-thread').textContent,/缺少执行详情接口/);
  tick();sources[1].open();
  sources[1].emit(1,'tool','恢复读取',{tool:'read'});
  assert.match(get('.iq-pi-thread').textContent,/恢复读取/);
 }
});

test('事件流断开后按游标补读，分页去重，读到终态才允许回放',async t=>{
 const {w,mount,get,sources,tick,click,drain,jobs}=fixture(t),urls=[];
 const pages=[progress([event(3,'重复'),event(4,'补读一')],true),progress([event(5,'补读二')]),progress([],false,true)];
 w.fetch=async(url,options)=>{urls.push([url,options.cache,options.method]);return pages.shift()};
 mount();
 sources[0].emit(3,'tool','文件 A',{tool:'read'});
 sources[0].onerror();tick();
 sources[1].readyState=2;sources[1].onerror();
 await settled();
 sources[1].emit(9,'result','迟到的输出');
 tick();await settled();
 mount('待确认');
 assert.equal(get('[data-pi=replay]').hidden,true);
 tick();await settled();
 assert.equal(get('[data-pi=replay]').hidden,false);
 assert.deepEqual(urls,[3,4,5].map(n=>['/api/issues/runs/a12345678901/progress?after='+n,'no-store','GET']));
 const text=get('.iq-pi-thread').textContent;
 assert.match(text,/文件 A.*补读一.*补读二/s);
 assert.doesNotMatch(text,/重复|迟到/);
 click('replay');drain();
 assert.equal(get('.iq-pi-thread').textContent,text);
 assert.equal(urls.length,3);
 assert.equal(jobs.size,0);
});

test('不支持事件流、构造失败、等待连接或首条记录超时时均只读补取，不并发轮询',async t=>{
 for(const kind of ['missing','denied','pending','silent']){
  const {w,mount,sources,get,tick,jobs}=fixture(t,kind!=='missing');
  if(kind==='denied')w.EventSource=class{constructor(){throw Error('blocked')}};
  let calls=0;
  w.fetch=async()=>{calls++;return progress([event(1,'实际记录')],false,true)};
  mount('待确认');
  if(kind==='silent')sources[0].open();
  if(sources.length){tick();assert.ok(sources[0].closed)}
  mount('待确认');
  await settled();
  assert.match(get('.iq-pi-thread').textContent,/实际记录/);
  assert.equal(calls,1);
  assert.equal(jobs.size,0);
 }
});

test('关闭和切换任务取消轮询请求，忽略过期响应并清除定时器',async t=>{
 const {w,mount,get,dialog,jobs}=fixture(t,false),requests=[];
 w.fetch=(url,{signal})=>new Promise(resolve=>requests.push({url,signal,resolve}));
 mount();
 mount('分析中','b12345678901');
 assert.equal(requests.length,2);
 assert.ok(requests[0].signal.aborted);
 requests[0].resolve(progress([event(1,'前一任务')]));
 await settled();
 assert.doesNotMatch(get('.iq-pi-thread').textContent,/前一任务/);
 dialog.open=false;await settled();
 assert.ok(requests[1].signal.aborted);
 requests[1].resolve(progress([event(1,'已关闭')]));
 await settled();
 assert.equal(jobs.size,0);
 assert.doesNotMatch(get('.iq-pi-thread').textContent,/已关闭/);
});

test('旧后端仅支持 SSE 时不反复探测，追平游标的正常静默不会中断订阅',async t=>{
 const {w,mount,get,sources,tick,jobs}=fixture(t),urls=[];
 w.fetch=async url=>{
  urls.push(url);
  return url.includes('/progress?')?missing(url):new Response('',{headers:{'content-type':'text/event-stream; charset=utf-8'}});
 };
 mount();
 sources[0].readyState=2;sources[0].onerror();
 await settled();tick();
 sources[1].open();tick();
 assert.equal(urls.length,2);
 assert.ok(!sources[1].closed);
 sources[1].emit(1,'tool','文件 A',{tool:'read'});
 sources[1].onerror();tick();
 sources[2].open();tick();
 assert.equal(jobs.size,0);
 assert.ok(!sources[2].closed);
 assert.equal(urls.length,2);
 assert.match(sources[2].url,/after=1$/);
 assert.equal(get('.iq-pi-status').textContent,'分析中');
});

test('先收到结束游标，下一次列表刷新已经跨到新方案时，仍续读新版本',t=>{
 const {mount,sources,get}=fixture(t);
 mount();
 sources[0].emit(1,'result','初版',{version:1});
 sources[0].end();
 mount('待确认','a12345678901',{plan:{version:2}});
 assert.match(sources[1].url,/after=1$/);
 assert.equal(get('[data-pi=replay]').hidden,true);
 sources[1].emit(2,'result','第二版',{version:2});
 sources[1].end();
 assert.match(get('.iq-pi-thread').textContent,/初版.*第二版/s);
 assert.equal(get('[data-pi=replay]').hidden,false);
});

test('列表先更新到新方案时，旧轮询的终态响应不能结束新版读取',async t=>{
 const {w,mount,get,tick}=fixture(t,false),requests=[];
 w.fetch=(url,{signal})=>new Promise(resolve=>requests.push({url,signal,resolve}));
 mount();
 requests[0].resolve(progress([{...event(3,'初版'),version:1}]));
 await settled();tick();
 mount('待确认','a12345678901',{plan:{version:2}});
 assert.ok(requests[1].signal.aborted);
 assert.match(requests[2].url,/after=3$/);
 requests[1].resolve(progress([],false,true));await settled();
 assert.equal(get('[data-pi=replay]').hidden,true);
 requests[2].resolve(progress([{...event(4,'第二版'),version:2}],false,true));
 await settled();
 assert.match(get('.iq-pi-thread').textContent,/初版.*第二版/s);
 assert.equal(get('[data-pi=replay]').hidden,false);
});
