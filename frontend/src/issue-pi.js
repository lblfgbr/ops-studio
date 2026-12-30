import {waitingForLogProduct} from './issue-views.js';
import {createIssueDiscussion} from './issue-discussion.js';
import {agentDisplayText} from './agent-display.js';

// The drawer reads one task's event stream. Replaying the received events never
// opens another stream or sends a task action.
const active=run=>['排队中','分析中','执行中'].includes(run.state);
const analyzing=run=>run.discussion?.canStop||['等待补充','分析中','待确认','已暂缓'].includes(run.state)||run.diagnostic?.code==='ANALYSIS_FAILED'||
 run.state==='排队中'&&(run.message==='等待重新分析'||!run.plan&&!run.iid)||run.review&&!run.plan&&run.step<=1;
const initialView=run=>analyzing(run)?'output':'steps';
const introduction=row=>row.kind==='stage'&&row.title==='Agent 开始只读分析'&&!!row.body;
const timeFormat=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hourCycle:'h23',timeStyle:'medium'});
const clock=time=>Number.isFinite(Date.parse(time))?timeFormat.format(new Date(time)):'';
const expandIcon=wide=>`<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${wide?'M3 12h5v5M8 12l-5 5M17 8h-5V3M12 8l5-5':'M8 3H3v5M3 3l5 5M12 17h5v-5M17 17l-5-5'}"/></svg>`;
function readEvent(data){
 let row;
 try{row=typeof data==='string'?JSON.parse(data):data}catch{return}
 if(!Number.isSafeInteger(row?.sequence)||row.sequence<1||!['stage','tool','text','result','error'].includes(row.kind)||
  typeof row.title!=='string'||row.title.length>120||typeof row.body!=='string'||row.body.length>8000||
  row.body.length>4000&&Array.from(row.body).length>4000||
  typeof row.time!=='string'||!Number.isFinite(Date.parse(row.time))||
  row.tool!==undefined&&(typeof row.tool!=='string'||row.tool.length>32)||
  row.version!==undefined&&(!Number.isSafeInteger(row.version)||row.version<1))return;
 if(row.kind==='stage'||row.kind==='error')return {...row,title:agentDisplayText(row.title),body:agentDisplayText(row.body)};
 return row;
}

export function createIssuePi(options){
 const {root,esc,icon}=options;
 // New tool records carry concrete locations or counts. Keep older, generic
 // actions in their original expandable group when replaying saved runs.
 function progress(row){
  if(row.kind!=='tool')return '';
  if(row.tool==='report_progress')return `<div class="iq-finding"><b>${esc(row.title)}</b><p>${esc(row.body)}</p></div>`;
  if(!/^(读取 |匹配到 |找到 |搜索(?:当前工作区|指定范围| )|查找(?:当前工作区|指定范围)|查看(?:当前|测试|指定)目录|补查已确认经验)/.test(row.title))return '';
  const prefix='已'+row.title+' · ';
  const body=row.body.startsWith(prefix)?row.body.slice(prefix.length):row.body;
  return `<div class="iq-fact">${icon(row.tool==='read'?'file':row.tool==='ls'?'folder':'search')}<b>${esc(row.title)}</b>
   <time>${clock(row.time)}</time>${body?'<p>'+esc(body)+'</p>':''}</div>`;
 }
 const discussion=createIssueDiscussion({...options,progress});
 const win=root.ownerDocument.defaultView;
 let current;
 const wide=seq=>current?.run.seq===seq&&!!current.wide;
 const find=()=>root.querySelector('#ixdialog[open] .iq-activity[data-pi-id]');
 function panel(run){
  const open=wide(run.seq),view=initialView(run);
  return `<section class="iq-activity" data-output-view="${view}" data-pi-id="${esc(run.seq)}">
   <div class="iq-output-bar">
    <button type="button" data-pi="output" aria-pressed="${view==='output'}">${icon('spark')}Agent 执行详情</button>
    <button type="button" data-pi="steps" aria-pressed="${view==='steps'}">阶段记录</button>
    <button type="button" data-pi="expand" aria-expanded="${open}">${expandIcon(open)}${open?'收起':'展开'}</button>
   </div>
   <div class="iq-stream">
    <div class="iq-output" role="log" aria-live="off" aria-label="Agent 执行输出" tabindex="0">
     <div class="iq-pi-context">正在读取分析输入…</div>
     <div class="iq-pi-thread"></div><div class="iq-pi-working" role="status"></div>
    </div>
    <div class="iq-output-tools">
     <span class="iq-pi-status"></span>
     <button type="button" data-pi="replay" hidden>回放输出</button>
     <button type="button" data-pi="follow" aria-pressed="false"></button>
    </div>
   </div>
   <div class="iq-stage-log"></div></section>`;
 }
 function syncScroll(s){
  if(!s.follow||s.view!=='output')return;
  s.box.scrollTop=s.box.scrollHeight;
  s.top=s.box.scrollTop;
 }
 function follow(s,value){
  s.follow=value;
  s.trackReplay=false;
  if(value){
   syncScroll(s);
   const jump=s.area.closest('.iq-panel')?.querySelector('[data-cd=jump][data-return]');
   if(jump){delete jump.dataset.return;jump.textContent='↑ 本轮过程'}
  }
  s.top=s.box.scrollTop;
  followButton(s);
 }
 function followButton(s){
  const button=s.area.querySelector('[data-pi=follow]');
  button.hidden=!s.conversation.length&&!s.run.discussion;
  button.setAttribute('aria-pressed',String(s.follow));
  button.textContent=s.follow?'✓ 跟随最新':'↓ 回到最新';
 }
 function showView(s){
  s.area.dataset.outputView=s.view;
  for(const tab of s.area.querySelectorAll('.iq-output-bar [aria-pressed]'))tab.setAttribute('aria-pressed',String(tab.dataset.pi===s.view));
  if(s.follow)syncScroll(s);
  else if(s.view==='output')s.box.scrollTop=s.top||0;
 }
 function elapsed(s){
  const label=s.area.closest('.iq-panel')?.querySelector('[data-pi-elapsed]');
  if(!label||!active(s.run)||!s.stageAt)return;
  const seconds=Math.max(0,Math.floor((Date.now()-s.stageAt)/1000));
  label.textContent='本步已用 '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
 }
 function controls(s){
  const {run,area,conversation:rows,replaying}=s;
  const live=replaying||active(run)&&!s.ended&&analyzing(run);
  const complete=run.plan&&run.plan.version===s.version&&(!analyzing(run)||!active(run));
  const status=waitingForLogProduct(run)?'待选择日志产品':run.osmu?.pending?'等待日志':replaying?'回放中':s.missing?'仅显示任务状态':s.unavailable?'实时输出不可用':s.ended&&!rows.length?'无输出记录':
   complete?'分析完成':s.retry?'正在重连':!rows.length&&!s.ended?'读取中':run.state;
  area.querySelector('.iq-pi-status').innerHTML=(status==='分析完成'?icon('check'):'')+esc(status);
  area.querySelector('.iq-stream').classList.toggle('streaming',live&&!s.unavailable);
  const replay=area.querySelector('[data-pi=replay]');
  replay.hidden=!!run.discussion||!s.ended||!rows.length||active(run);
  replay.textContent=replaying?'结束回放':'回放输出';
  followButton(s);
  if(!rows.length&&!replaying){
   if(run.osmu?.pending)s.working.textContent='Agent 尚未开始分析。多个产品的日志将分别保存，分析仅使用所选产品的日志资料。';
   else if(s.ended||s.unavailable){
    s.working.textContent='';
    const message=s.unavailable?'无法读取实时输出。':'该任务没有保存 Agent 输出。';
    const content=s.missing?`<strong>${esc(agentDisplayText(run.message||run.state))}</strong><p>当前后端缺少执行详情接口。请等所有任务结束后，更新并重启 Ops Studio。</p>`:
     `<p>${message}当前状态为${esc(run.state)}。</p>`;
    s.thread.innerHTML=`<div class="iq-pi-message">${content}</div>`+
     (run.plan&&!active(run)?`<div class="iq-pi-message"><strong>已保存的方案 V${esc(run.plan.version)}</strong><p>${esc(run.plan.cause)}</p><p>${esc(run.plan.solution)}</p></div>`:'');
   }else s.working.textContent=s.retry?'连接中断，正在重新读取…':s.stage||'正在读取任务记录…';
  }
 }
 function stages(s){
  const {run,log}=s;
  const entries=s.rows.filter(row=>row.kind==='stage'||row.kind==='error').reverse();
  const row=({time,title,body,version,kind},i)=>`<li class="${kind==='error'?'error':i?'':active(run)?'live':'latest'}">
   <time>${clock(time)}</time><div><b>${version&&!title.includes('V'+version)?'V'+version+' · ':''}${esc(title)}</b>${body?'<p>'+esc(body)+'</p>':''}</div></li>`;
  const earlier=log.querySelector('details')?.open,top=log.scrollTop;
  const fallback=`<li><time></time><div><b>当前状态</b><p>${esc(run.state)}</p></div></li>`+
   (run.created?row({time:run.created,title:'创建任务'},1):'');
  log.innerHTML=`<h3>${icon('clock')}任务动态</h3><ol>${entries.length?entries.slice(0,6).map(row).join(''):fallback}</ol>
   ${entries.length>6?`<details ${earlier?'open':''}><summary>更早的记录（${entries.length-6}）</summary><ol>${entries.slice(6).map((item,i)=>row(item,i+6)).join('')}</ol></details>`:''}`;
  log.scrollTop=top;
 }
 function tool(s,row){
  const detail=progress(row);
  if(detail){
   s.group=null;
   s.thread.insertAdjacentHTML('beforeend',detail);
   return;
  }
  if(!s.group){
   s.thread.insertAdjacentHTML('beforeend',`<details class="iq-tool-group" data-tools="${row.sequence}">
    <summary>${icon(row.tool==='read'?'file':'search')}<span class="iq-tool-caption"></span>${icon('chev')}</summary>
    <div class="iq-tool-list"></div></details>`);
   s.group={node:s.thread.lastElementChild,counts:new Map()};
  }
  const {node,counts}=s.group;
  const label=row.tool==='read'?'读取':['find','grep'].includes(row.tool)?'搜索':row.tool==='ls'?'查看目录':row.tool==='experience_search'?'查阅经验':'工具调用';
  counts.set(label,(counts.get(label)||0)+1);
  node.querySelector('.iq-tool-caption').textContent=[...counts].map(([name,n])=>name+' '+n+' 次').join('，');
  node.querySelector('.iq-tool-list').insertAdjacentHTML('beforeend',`<div class="iq-tool-line">
   <div>${row.tool?'<code>'+esc(row.tool)+'</code>':''}${esc(row.title)}<time>${clock(row.time)}</time></div>
   <p>${esc(row.body)}</p></div>`);
 }
 // Reveal only text already received. Stage changes never have to wait for
 // a paragraph to finish. A failure interrupts the animation immediately.
 function finishText(s){
  for(const text of s.reveals){
   win.clearTimeout(text.timer);
   text.node.textContent=text.body;
  }
  s.reveals.clear();
 }
 function archive(s){
  const children=[...s.thread.children].filter(el=>!el.hasAttribute('data-version'));
  if(!children.length)return;
  s.thread.insertAdjacentHTML('beforeend',`<details class="iq-tool-group" data-version="${s.version}">
   <summary>${icon('clock')}查看 V${s.version} 的分析${icon('chev')}</summary><div class="iq-tool-list"></div></details>`);
  s.thread.lastElementChild.querySelector('.iq-tool-list').append(...children);
 }
 function evidence(s){
  const plan=s.run.plan;
  if(!plan||plan.version!==s.version)return;
  const result=s.thread.querySelector(':scope > [data-location]');
  if(result&&plan.evidence?.[0]){
   result.removeAttribute('data-location');
   result.insertAdjacentHTML('beforebegin','<div class="iq-pi-break">定位到 <code>'+esc(plan.evidence[0])+'</code></div>');
  }
  const suggestion=s.thread.querySelector(':scope > [data-plan-files]');
  if(suggestion&&plan.files?.length){
   suggestion.removeAttribute('data-plan-files');
   suggestion.insertAdjacentHTML('afterend',`<details class="iq-tool-group">
    <summary>${icon('file')}拟修改 ${plan.files.length} 个文件${icon('chev')}</summary>
    <div class="iq-tool-list">${plan.files.map(file=>'<code class="iq-pi-file">'+esc(file)+'</code>').join('')}</div></details>`);
  }
 }
 function append(s,row,animate){
  if(row.kind==='error')finishText(s);
  s.working.textContent='';
  if(row.version&&row.version!==s.version){
   if(s.version)archive(s);
   s.version=row.version;s.group=null;
  }
  if(row.kind==='text'){
   s.working.textContent=row.body||row.title;
  }else if(row.kind==='tool')tool(s,row);
  else{
   s.group=null;
   const result=row.kind==='result'&&row.title==='定位结果';
   const suggestion=row.kind==='result'&&row.title==='建议修改';
   const heading=result||introduction(row)?'':row.title;
   s.thread.insertAdjacentHTML('beforeend',`<div class="iq-pi-message${row.kind==='error'?' iq-pi-error':''}" ${result?'data-location':suggestion?'data-plan-files':''}>
    ${heading?'<strong>'+esc(heading)+'</strong>':''}<p></p></div>`);
   const node=s.thread.lastElementChild.querySelector('p');
   if(result||suggestion)evidence(s);
   if(!animate||row.kind==='error'||win.matchMedia?.('(prefers-reduced-motion: reduce)').matches)node.textContent=row.body;
   else{
    const letters=Array.from(row.body),step=Math.ceil(letters.length/40);
    const text={node,body:row.body};
    s.reveals.add(text);
    const reveal=()=>{
     node.append(letters.splice(0,step).join(''));syncScroll(s);
     if(letters.length)text.timer=win.setTimeout(reveal,25);
     else s.reveals.delete(text);
    };
    reveal();
   }
  }
  syncScroll(s);
 }
 // When turns arrive after the first SSE batch, keep just one copy in the
 // DOM. The event cache remains available for tasks without a transcript.
 function transcript(s,shown){
  if(s.thread.hidden===shown)return;
  finishText(s);s.thread.replaceChildren();s.working.textContent='';
  s.thread.hidden=s.working.hidden=shown;s.group=null;
  if(!shown){
   s.version=null;
   for(const row of s.conversation)append(s,row,false);
  }
 }
 function replay(s,start){
  win.clearTimeout(s.playTimer);finishText(s);
  s.replaying=start;
  if(start){
   s.previous={thread:s.thread,top:s.box.scrollTop,follow:s.follow,group:s.group,version:s.version};
   const empty=s.thread.cloneNode(false);
   s.thread.replaceWith(empty);s.thread=empty;s.version=null;s.group=null;s.follow=true;
   let index=0;
   const next=()=>{
    const row=s.conversation[index++];
    if(!row)return replay(s,false);
    append(s,row,true);
    s.playTimer=win.setTimeout(next,row.kind==='result'||introduction(row)?1200:Math.max(70,Math.min(650,10000/s.conversation.length)));
   };
   next();
  }else{
   const {thread,top,follow,group,version}=s.previous;
   s.thread.replaceWith(thread);Object.assign(s,{thread,group,version,follow,previous:null});
   s.working.textContent='';s.box.scrollTop=top;
  }
  controls(s);
 }
 const path=s=>'/api/issues/runs/'+encodeURIComponent(s.run.seq);
 const streamUrl=s=>path(s)+'/events?tail=1&after='+s.after;
 function disconnect(s){
  win.clearTimeout(s.watch);win.clearTimeout(s.retry);s.retry=null;
  s.source?.close();s.source=null;
 }
 function ready(s){
  if(s.unavailable&&!s.conversation.length)s.thread.replaceChildren();
  s.unavailable=false;
 }
 function receive(s,row){
  if(row.sequence<=s.after)return;
  s.after=row.sequence;s.rows.push(row);s.failures=0;
  discussion.receive(s,row);
  if(row.kind==='stage'){
   s.stage=row.title;s.stageAt=Date.parse(row.time);
   elapsed(s);
  }
  const taskFailure=row.kind==='error'&&!analyzing(s.run);
  if(!taskFailure&&(row.kind!=='stage'||introduction(row))){
   s.conversation.push(row);
   if(!s.thread.hidden)append(s,row,active(s.run)&&analyzing(s.run));
   else if(row.version)s.version=row.version;
  }else s.working.textContent='';
 }
 function complete(s){
  disconnect(s);
  s.ended=true;s.working.textContent='';controls(s);
 }
 function retry(s){
  if(s.failures>=3){
   s.unavailable=true;
   if(!active(s.run)){controls(s);return}
  }
  s.retry=win.setTimeout(()=>{
   s.retry=null;
   if(current===s&&s.area===find())connect(s);
  },Math.min(10000,1000*2**s.failures++));
  controls(s);
 }
 // EventSource hides HTTP status. Older servers can have SSE without the
 // new progress endpoint. Only Fastify's missing *events route* confirms
 // that the backend lacks execution details, not a missing task or proxy 404.
 async function missingRoute(response,url){
  if(response.status!==404)return false;
  const data=await response.json();
  return data?.statusCode===404&&data.message==='Route GET:'+url+' not found';
 }
 function poll(s){
  disconnect(s);
  if(!win.fetch||s.streamOnly){s.unavailable=true;controls(s);return}
  let timer,request;
  const reader=s.source={close(){win.clearTimeout(timer);request?.abort()}};
  async function read(){
   const controller=request=new win.AbortController();
   const options={method:'GET',cache:'no-store',signal:controller.signal};
   const url=path(s)+'/progress?after='+s.after;
   timer=win.setTimeout(()=>controller.abort(),10000);
   try{
    const response=await win.fetch(url,options);
    if(s.source!==reader)return;
    if(!response.ok){
     if(await missingRoute(response,url)&&s.source===reader){
      const stream=streamUrl(s);
      const probe=await win.fetch(stream,options);
      const missing=await missingRoute(probe,stream);
      if(s.source!==reader)return;
      if(missing){
       disconnect(s);s.missing=true;s.unavailable=true;controls(s);return;
      }
      if(probe.ok&&probe.headers.get('content-type')?.startsWith('text/event-stream'))s.streamOnly=true;
     }
     throw Error('progress');
    }
    const page=await response.json();
    if(s.source!==reader)return;
    if(!Array.isArray(page?.events)||page.events.length>128||typeof page.more!=='boolean'||
     typeof page.ended!=='boolean'||page.more&&page.ended)throw Error('page');
    const rows=page.events.map(readEvent);
    if(rows.some(row=>!row)||page.more&&!(rows.at(-1)?.sequence>s.after))throw Error('events');
    win.clearTimeout(timer);
    ready(s);s.failures=0;
    for(const row of rows)receive(s,row);
    if(rows.some(row=>row.kind==='stage'||row.kind==='error'))stages(s);
    if(page.ended){complete(s);return}
    controls(s);
    timer=win.setTimeout(read,page.more?0:2000);
   }catch{
    if(s.source!==reader)return;
    disconnect(s);retry(s);
   }
  }
  void read();
 }
 function watch(s,source){
  if(!win.fetch||s.streamOnly)return;
  win.clearTimeout(s.watch);
  s.watch=win.setTimeout(()=>{if(s.source===source)poll(s)},6000);
 }
 function connect(s){
  if(!win.EventSource)return poll(s);
  let source,opened=false;
  try{source=s.source=new win.EventSource(streamUrl(s))}
  catch{return poll(s)}
  // A buffering proxy may forward the headers but never deliver a first row.
  watch(s,source);
  source.onopen=()=>{
   if(s.source!==source)return;
   // The cursor may already be caught up. A running command can be quiet
   // for minutes without producing a new tool or stage event.
   if(s.after&&active(s.run))win.clearTimeout(s.watch);
   opened=true;ready(s);controls(s);
  };
  source.onmessage=e=>{
   if(s.source!==source)return;
   const row=readEvent(e.data);
   if(!row||row.sequence<=s.after)return;
   opened=true;
   if(active(s.run))win.clearTimeout(s.watch);
   else watch(s,source);
   ready(s);receive(s,row);
   if(row.kind==='stage'||row.kind==='error')stages(s);
   controls(s);
  };
  // Earlier revisions can have their own completion rows. Only the server
  // knows when every batch has drained, including an empty history.
  source.addEventListener('end',e=>{
   if(s.source===source&&e.data===String(s.after))complete(s);
  });
  source.onerror=()=>{
   if(s.source!==source)return;
   const closed=source.readyState===2;
   if(!s.streamOnly&&(closed&&!opened||s.failures>=2))return poll(s);
   disconnect(s);retry(s);
  };
 }
 function stop(){
  if(!current)return;
  const s=current;current=null;discussion.stop();
  observer.disconnect();resize?.disconnect();disconnect(s);
  win.clearInterval(s.clock);win.clearTimeout(s.playTimer);finishText(s);
 }
 // Changes to the pane width, composer height or async content can move
 // the bottom without a stream event. Programmatic scrolling never pauses.
 const resize=win.ResizeObserver&&new win.ResizeObserver(()=>{
  if(current)syncScroll(current);
 });
 const observer=new win.MutationObserver(()=>{
  if(current&&(!current.area.isConnected||!current.area.closest('#ixdialog[open]')))stop();
 });
 win.addEventListener('pagehide',stop);
 function mount(run){
  const area=find();
  if(!area||area.dataset.piId!==run.seq)return stop();
  if(current?.run.seq!==run.seq)stop();
  const s=current??={run,rows:[],conversation:[],after:0,failures:0,follow:true,view:initialView(run),wide:false,reveals:new Set(),
   setFollow:value=>follow(s,value),transcript:shown=>transcript(s,shown)};
  const turnChanged=run.discussion?.turn!==s.run.discussion?.turn;
  const changed=turnChanged||run.discussion?.canStop!==s.run.discussion?.canStop||run.state!==s.run.state||run.plan?.version!==s.run.plan?.version;
  if(changed&&s.replaying)replay(s,false);
  if(changed)finishText(s);
  if(initialView(s.run)!==initialView(run))s.view=initialView(run);
  // A revision can finish between list reads. Discard the previous reader
  // even if its final page is still in flight when a newer plan appears.
  const newer=run.plan?.version!==s.run.plan?.version&&
   (active(run)||run.plan?.version>(s.rows.at(-1)?.version??0));
  // An inline addition advances the turn in the same running analysis.
  // The server keeps the event sequence and stream open across messages.
  const continuing=turnChanged&&s.run.discussion?.canStop&&run.discussion?.canStop;
  if(changed&&(turnChanged&&!continuing||!active(s.run)||s.ended&&active(run)||newer)){
   disconnect(s);s.failures=0;
   if(!s.conversation.length)s.thread.replaceChildren();
   s.ended=false;s.unavailable=!!s.missing;s.stage='';
  }
  // Reuse the current thread, including open groups and any partially revealed
  // body, when polling replaces the drawer around it.
  if(s.area&&s.area!==area){
   area.querySelector('.iq-pi-thread').replaceWith(s.thread);
   area.querySelector('.iq-pi-working').replaceWith(s.working);
   area.querySelector('.iq-stage-log').replaceWith(s.log);
  }
  Object.assign(s,{area,run,box:area.querySelector('.iq-output'),thread:area.querySelector('.iq-pi-thread'),
   working:area.querySelector('.iq-pi-working'),log:area.querySelector('.iq-stage-log')});
  area.closest('.iq-review-grid')?.toggleAttribute('data-pi-wide',s.wide);
  discussion.mount(s);evidence(s);stages(s);controls(s);showView(s);
  if(resize){
   resize.disconnect();
   resize.observe(s.box);
   for(const child of s.box.children)resize.observe(child);
  }
  win.clearInterval(s.clock);
  if(active(run)&&area.closest('.iq-panel')?.querySelector('[data-pi-elapsed]')){
   elapsed(s);
   s.clock=win.setInterval(()=>elapsed(s),1000);
  }
  observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['open']});
  if(changed&&!active(run)&&s.source?.addEventListener)watch(s,s.source);
  if(!s.source&&!s.retry&&!s.ended&&!s.missing)connect(s);
 }
 root.addEventListener('toggle',e=>{
  const s=current;
  if(!s||!e.target.matches?.('.iq-tool-group[open]')||!s.thread.contains(e.target))return;
  follow(s,false);
 },true);
 function pause(e){
  const s=current;
  if(s?.view==='output'&&s.box.contains(e.target)&&(s.follow||s.trackReplay))follow(s,false);
 }
 // A wheel at the end of the document (or before it overflows) produces
 // no scroll event. Record the intent before the next update arrives.
 root.addEventListener('wheel',e=>{
  if(e.deltaY&&!e.ctrlKey)pause(e);
 },{passive:true,capture:true});
 root.addEventListener('keydown',e=>{
  if(!e.defaultPrevented&&['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key)&&e.target===current?.box)pause(e);
 });
 root.addEventListener('pointerdown',e=>{
  if(e.target===current?.box&&e.clientX>=current.box.getBoundingClientRect().right-14)pause(e);
 },true);
 root.addEventListener('scroll',e=>{
  const s=current;
  if(!s||e.target!==s.box||!s.box.clientHeight)return;
  const top=s.box.scrollTop;
  // Also catch a scrollbar drag or keyboard scroll that started outside
  // the log. A reflow at the same position isn't a request to pause.
  if(s.follow&&top<s.top&&s.box.scrollHeight-s.box.clientHeight-top>4)follow(s,false);
  s.top=top;
 },true);
 root.addEventListener('click',e=>{
  const button=e.target.closest('#ixdialog .iq-panel [data-pi],#ixdialog [data-cd=open]'),s=current;
  if(!button||!s||s.area!==find())return;
  const key=button.dataset.pi,{area}=s;
  if(button.dataset.cd==='open'){
   s.view='output';follow(s,true);
   discussion.view(s);showView(s);controls(s);
   area.scrollIntoView?.({block:'nearest'});
   discussion.focus(s);
   return;
  }
  if(key==='follow')return follow(s,true);
  if(key==='replay'){
   if(!active(s.run)&&s.ended&&s.conversation.length)replay(s,!s.replaying);
   return;
  }
  const grid=area.closest('.iq-review-grid'),scroll=area.closest('.iq-scroll');
  if(key==='expand'||key==='zoom'||key==='back'){
   s.wide=key==='zoom'||key==='expand'&&!s.wide;
   if(key==='zoom')s.view='output';
   if(s.wide)s.previousTop=scroll.scrollTop;
   controls(s);
   grid.toggleAttribute('data-pi-wide',s.wide);
   scroll.scrollTop=s.wide?0:s.previousTop||0;
   const expand=area.querySelector('[data-pi=expand]');
   expand.setAttribute('aria-expanded',String(s.wide));
   expand.innerHTML=expandIcon(s.wide)+(s.wide?'收起':'展开');
   expand.focus({preventScroll:true});
  }else s.view=key;
  discussion.view(s);showView(s);
 });
 return {panel,mount,stop,wide,canDecide:discussion.canDecide};
}
