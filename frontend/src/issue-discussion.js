// Turns reference the execution stream by sequence. Only the task drawer owns
// a stream; expanding a trace or playing it back never contacts the server.
const statuses={running:'正在分析',continued:'分析过程',stopped:'已停止',interrupted:'已打断',answered:'分析过程',planned:'分析过程',failed:'分析失败'};
const stamp=r=>[r.discussion.turn,r.discussion.canSend,r.discussion.canStop,r.plan?.version,r.state].join('/');
const version=r=>r.plan?.version??0;
const editable=r=>!r.superseded&&['排队中','分析中','等待补充','待确认','已暂缓'].includes(r.state)&&r.discussion?.canSend;
const stoppable=r=>editable(r)&&r.discussion.canStop&&['排队中','分析中'].includes(r.state);
const validTurn=t=>Number.isSafeInteger(t?.id)&&t.id>=0&&Object.hasOwn(statuses,t.status)&&
 Number.isSafeInteger(t.start)&&t.start>=0&&(t.end==null||Number.isSafeInteger(t.end));

export function createIssueDiscussion({root,esc,icon,progress,request,submitDiscussion,refreshDiscussion,designs}){
 const win=root.ownerDocument.defaultView,drafts=new Map();
 let current;
 const connected=c=>current===c&&c.s.area.isConnected&&c.s.area.closest('#ixdialog[open]');
 function traceRows(c,turn){
  return c.s.rows.filter(event=>event.sequence>=turn.start&&(turn.end==null||event.sequence<=turn.end));
 }
 function line(event,pending){
  const detail=progress(event);
  if(detail)return '<li class="cd-activity">'+detail+'</li>';
  const error=event.kind==='error';
  const state=error?' class="cd-error"':pending?' class="cd-live" role="status"':'';
  return `<li${state}><span>${error?icon('alert'):pending?'':icon('check')}</span>
   <div><b>${esc(event.kind==='text'?event.body||event.title:event.title)}</b>${event.kind!=='text'&&event.body?'<p>'+esc(event.body)+'</p>':''}</div></li>`;
 }
 // Text events describe the current operation. Its completed record
 // replaces that status in live updates, history and replay alike.
 function visible(events,live){
  return events.filter((e,i)=>e.kind!=='text'||live&&i===events.length-1);
 }
 function lines(events,live){
  return '<ol>'+visible(events,live).map(e=>line(e,e.kind==='text')).join('')+'</ol>';
 }
 function duration(turn){
  const elapsed=Date.parse(turn.endedAt)-Date.parse(turn.startedAt);
  return Number.isFinite(elapsed)&&elapsed>=0?' · '+Math.round(elapsed/1000)+' 秒':'';
 }
 function traceCount(s,turn,events){
  const count=visible(events,turn.status==='running').length;
  const through=Math.min(s.after,turn.end??s.after);
  const partial=events.length<through-turn.start+1;
  return (partial?'仅保留最近的记录'+(count?' · '+count+' 步':''):count+' 步')+duration(turn);
 }
 function trace(c,turn,last){
  // A message can arrive before the first event in this segment.
  if(turn.status==='continued'&&turn.end<turn.start)return '';
  const events=traceRows(c,turn),live=turn.status==='running';
  const stopped=turn.status==='stopped'||turn.status==='interrupted';
  // A blocked correction keeps its draft reply even after later turns clear the diagnostic.
  const draft=turn.status==='failed'&&!!turn.reply;
  return `<section class="cd-trace" data-trace="${turn.id}" data-status="${draft?'draft':turn.status}">
   <details ${last?'open':''} data-trace-body>
    <summary>${icon('spark')}<b>${draft?'分析过程':statuses[turn.status]}</b><small>${traceCount(c.s,turn,events)}</small>${icon('chev')}</summary>
    <div class="cd-events" aria-live="polite">${lines(events,live)}</div>
    ${stopped?'<p class="cd-interrupted">本轮已结束，未生成新方案。</p>':''}
   </details>
   ${live?'':'<button type="button" data-cd="play" '+(events.length?'':'hidden')+'>回放过程</button>'}</section>`;
 }
 function plan(p,previous){
  const entry=(item,kind)=>`<div class="cd-${kind}"><b>V${esc(item.version)}${item.repo?' · '+esc(item.repo):''}</b><p>${esc(item.solution)}</p>
   ${item.files?.length?'<p>文件　'+esc(item.files.join('、'))+'</p>':''}
   ${item.validation?'<p>验证　'+esc(item.validation)+'</p>':''}</div>`;
  return `<section class="cd-plan${p.hasDesign?' sd-card':''}"><div><b>方案 V${esc(p.version)}</b><span>${esc(p.repo)}</span>${p.hasDesign?designs.copy():''}</div>
   <p>${esc(p.solution)}</p>${designs?.chat(p)??''}
   ${previous?`<details data-history="plan-${esc(p.version)}"><summary>对比 V${esc(previous.version)} 和 V${esc(p.version)}</summary>${entry(previous,'old')}${entry(p,'new')}</details>`:''}
  </section>`;
 }
 function endReplay(c){
  if(!c.playing)return;
  const {button,output,events,timer}=c.playing;
  c.s.trackReplay=false;
  win.clearTimeout(timer);c.playing=null;
  output.innerHTML=lines(events,false);
  button.textContent='回放过程';delete button.dataset.playing;
 }
 function play(c,button){
  const card=button.closest('[data-trace]');
  const turn=c.turns.find(t=>String(t.id)===card.dataset.trace);
  if(!turn||turn.status==='running')return;
  const wasPlaying=c.playing?.button===button;
  endReplay(c);
  if(wasPlaying)return;
  const output=card.querySelector('.cd-events'),events=traceRows(c,turn);
  if(!events.length)return;
  c.s.setFollow(false);c.s.trackReplay=true;
  card.querySelector('details').open=true;
  button.dataset.playing='true';button.textContent='结束回放';
  const replay=c.playing={button,output,events};
  output.innerHTML='<ol></ol>';
  let index=0;
  function next(){
   if(!connected(c)||!button.isConnected||index===events.length)return endReplay(c);
   const event=events[index++];
   if(output.firstElementChild.lastElementChild?.classList.contains('cd-live'))output.firstElementChild.lastElementChild.remove();
   output.firstElementChild.insertAdjacentHTML('beforeend',line(event,event.kind==='text'));
   if(c.s.trackReplay)output.lastElementChild.lastElementChild?.scrollIntoView?.({block:'nearest'});
   replay.timer=win.setTimeout(next,900);
  }
  next();
 }
 function render(c){
  const {s,transcript,turns}=c;
  endReplay(c);
  const expanded=new Map([...transcript.querySelectorAll('details')].map(el=>[el.dataset.history||el.parentElement.dataset.trace,el.open]));
  // A plan from before discussion support has no recorded turn of its own.
  const base=turns[0]?.version??version(s.run);
  if(base&&s.run.plan?.version===base)c.initial={...s.run.plan,repo:s.run.repo};
  else if(base&&!c.initial&&s.run.previousPlan?.version===base)c.initial=s.run.previousPlan;
  let previous=base?c.initial:undefined;
  const content=(previous?plan(previous):'')+turns.map((turn,i)=>{
   const message=turn.message?`<div class="cd-own"><small>我${turn.version?' · V'+esc(turn.version):''}</small><p>${esc(turn.message)}</p></div>`:'';
   const reply=turn.reply?`<section class="cd-reply"><b>${icon('spark')}Agent</b><p>${esc(turn.reply)}</p></section>`:'';
   const card=turn.plan?plan(turn.plan,previous):'';
   if(turn.plan)previous=turn.plan;
   return message+trace(c,turn,i===turns.length-1)+reply+card;
  }).join('');
  transcript.innerHTML=content+(c.readError?`<div class="cd-feedback" role="alert">${esc(c.readError)}
   <button type="button" class="kc-btn" data-cd="retry">重新读取</button></div>`:'');
  for(const el of transcript.querySelectorAll('details')){
   const key=el.dataset.history||el.parentElement.dataset.trace;
   if(key&&expanded.has(key))el.open=expanded.get(key);
  }
  designs?.mount(transcript,s.run.seq,()=>{if(s.follow)s.box.scrollTop=s.box.scrollHeight});
  s.transcript(!!turns.length);
  transcript.hidden=!transcript.firstElementChild;
  if(s.view==='output')s.box.scrollTop=s.follow?s.box.scrollHeight:s.top||0;
 }
 function receive(s,row){
  const c=current;
  if(c?.s!==s||!c.ready)return;
  // A fresh connection may start beyond the server's retained window.
  // Recount every affected turn once, then keep appending incrementally.
  if(row.sequence>(s.rows.at(-2)?.sequence??0)+1)return render(c);
  const turn=c.turns.findLast(t=>row.sequence>=t.start&&(t.end==null||row.sequence<=t.end));
  if(!turn)return;
  const card=c.transcript.querySelector('[data-trace="'+turn.id+'"]');
  const button=card.querySelector('[data-cd=play]'),list=card.querySelector('ol');
  if(button)button.hidden=false;
  const playing=button&&c.playing?.button===button;
  if(playing)c.playing.events.push(row);
  else{
   if(list.lastElementChild?.classList.contains('cd-live'))list.lastElementChild.remove();
   if(row.kind!=='text'||turn.status==='running')list.insertAdjacentHTML('beforeend',line(row,row.kind==='text'));
  }
  card.querySelector('small').textContent=traceCount(s,turn,traceRows(c,turn));
  if(s.follow)s.box.scrollTop=s.box.scrollHeight;
 }
 function controls(c){
  const {s,field,composer}=c,r=s.run;
  const busy=stoppable(r),text=field.value.trim(),stop=busy&&!text;
  const action=composer.querySelector('.cd-actions button');
  const waiting=r.state==='等待补充';
  composer.hidden=!editable(r);
  field.parentElement.toggleAttribute('data-busy',busy);
  field.placeholder=s.wide?
   busy?'补充要求或追问，Agent 会接着分析…':waiting?'补充要求，或发送“继续”…':'问问 Agent，或告诉它哪里需要调整…':
   busy?'补充要求或追问…':waiting?'补充要求或发送“继续”…':'追问或调整方案…';
  composer.querySelector('.cd-actions span').textContent=busy?(text?'发送后接着分析':'分析中 · 可随时补充'):'确认前不会修改代码';
  action.dataset.cd=stop?'stop':'send';action.textContent=stop?'停止':'发送';
  action.disabled=!c.ready||c.posting||!editable(r)||!stop&&!text;
  const panel=s.area.closest('.iq-panel');
  for(const button of panel.querySelectorAll('[data-fx=approve],[data-fx=approve-next],[data-fx=hold]')){
   button.disabled=button.hasAttribute('data-plan-blocked')||!canDecide(r);
  }
  const jump=panel.querySelector('[data-cd=jump]');
  if(jump)jump.hidden=!c.turns.length||busy;
 }
 function canDecide(r){
  if(!r.discussion)return true;
  return current?.s.run===r&&current.ready&&!current.posting&&editable(r)&&!r.discussion.canStop;
 }
 async function load(c,refresh=false){
  const id=++c.request;
  c.ready=false;controls(c);
  try{
   if(refresh)await refreshDiscussion(c.s.run);
   if(!connected(c)||id!==c.request)return;
   const run=c.s.run,meta=run.discussion;
   const data=await request('/api/issues/runs/'+encodeURIComponent(run.seq)+'/discussion');
   if(!connected(c)||id!==c.request)return;
   if(data.turn!==meta.turn||data.canSend!==meta.canSend||data.canStop!==meta.canStop){
    c.readError='讨论状态已变更，请重新读取。';
   }else if(!Array.isArray(data.turns)||!data.turns.every(validTurn))throw Error();
   else{
    c.turns=data.turns;c.ready=true;c.readError='';
   }
  }catch{
   if(!connected(c)||id!==c.request)return;
   c.readError='无法读取讨论记录，请稍后重试。';
  }
  render(c);controls(c);
 }
 function mount(s){
  if(!s.run.discussion){stop();s.transcript(false);return}
  if(current?.s!==s){
   stop();
   const doc=root.ownerDocument,composer=doc.createElement('div'),transcript=doc.createElement('div');
   transcript.className='cd-transcript';
   // Restoring a previously open card also fires toggle. Only interrupt
   // following the current turn when the reader opens a card themselves.
   transcript.addEventListener('click',e=>{
    const summary=e.target.closest('.sd-full:not([open])>summary');
    if(!summary)return;
    s.setFollow(false);
    summary.scrollIntoView?.({block:'nearest'});
   });
   composer.className='cd-composer';
   composer.innerHTML=`<div class="cd-box">
    <textarea rows="2" maxlength="4000" aria-label="给 Agent 的消息" enterkeyhint="send" title="Enter 发送，Shift+Enter 换行"></textarea>
    <div class="cd-feedback" role="alert"></div>
    <div class="cd-actions"><span></span><button type="button"></button></div></div>`;
   const field=composer.querySelector('textarea');
   field.value=drafts.get(s.run.seq)||'';
   const c=current={s,transcript,composer,field,turns:[],request:0};
   field.onkeydown=event=>{
    if(event.key!=='Enter'||event.defaultPrevented||event.shiftKey||event.ctrlKey||event.metaKey||
     event.altKey||event.isComposing||event.keyCode===229)return;
    event.preventDefault();
    if(event.repeat||!field.value.trim())return;
    // The same button becomes Stop when the draft is empty.
    composer.querySelector('button[data-cd=send]:enabled')?.click();
   };
   field.oninput=()=>{
    if(field.value)drafts.set(s.run.seq,field.value);else drafts.delete(s.run.seq);
    controls(c);
    // A second line or the send hint can reduce the inline output height.
    if(s.follow)s.box.scrollTop=s.box.scrollHeight;
   };
  }
  const c=current;
  if(!s.box.contains(c.transcript))s.box.append(c.transcript);
  if(editable(s.run))s.area.querySelector('.iq-output-tools').after(c.composer);
  else c.composer.remove();
  if(c.stamp!==stamp(s.run)){
   c.stamp=stamp(s.run);
   void load(c);
  }
  view(s);
 }
 function view(s){
  const c=current;
  if(c?.s!==s)return;
  const context=s.box.querySelector('.iq-pi-context'),history=context.closest('.cd-history');
  if(s.wide&&!history){
   const fold=root.ownerDocument.createElement('details');
   fold.className='cd-history';fold.dataset.history='inputs-discuss';fold.open=!!c.inputs;
   fold.innerHTML='<summary>本次分析输入与截图摘要</summary>';
   context.before(fold);fold.append(context);
   fold.ontoggle=()=>{c.inputs=fold.open};
  }else if(!s.wide&&history)history.replaceWith(context);
  controls(c);
 }
 function focus(s){
  if(current?.s!==s||!editable(s.run))return;
  current.composer.scrollIntoView?.({block:'nearest'});
  current.field.focus({preventScroll:true});
 }
 function stop(){
  if(!current)return;
  endReplay(current);current=null;
 }
 async function send(c,stop){
  const {s,field}=c,run=s.run,message=field.value.trim();
  if(c.posting||!c.ready||!editable(run)||(stop?message||!stoppable(run):!message))return;
  const body={turn:run.discussion.turn,version:version(run)};
  if(!stop)body.message=message;
  const feedback=c.composer.querySelector('.cd-feedback');
  feedback.textContent='';
  endReplay(c);
  c.posting=true;controls(c);
  if(!stop)focus(s);
  try{
   await submitDiscussion(run,stop?'stop':'discussion',body,()=>{
    if(!stop&&field.value.trim()===message){
     field.value='';drafts.delete(run.seq);
    }
    if(!stop)s.setFollow(true);
   });
  }catch(e){
   if(!connected(c))return;
   // The POST may have succeeded. Until a fresh read, the old version
   // cannot be approved, held, or used to start another turn.
   if(e.stale){c.ready=false;c.readError=e.message;render(c)}
   else feedback.textContent=e.message||'未确认操作结果，请核对最新状态。';
  }finally{
   c.posting=false;
   if(connected(c))controls(c);
  }
 }
 root.addEventListener('click',event=>{
  const button=event.target.closest('#ixdialog .iq-panel [data-cd]'),c=current;
  if(!button||!c||!connected(c)||button.disabled)return;
  const {s}=c,key=button.dataset.cd;
  if(key==='play')return play(c,button);
  if(key==='retry')return void load(c,true);
  if(key==='jump'){
   const trace=[...c.transcript.querySelectorAll('.cd-trace')].at(-1);
   if(!trace)return;
   s.setFollow(!!button.dataset.return);
   if(s.follow)return;
   else{
    trace.querySelector('details').open=true;
    s.box.scrollTop+=trace.getBoundingClientRect().top-s.box.getBoundingClientRect().top-8;
    s.top=s.box.scrollTop;button.dataset.return='1';button.textContent='↓ 查看结果';
   }
  }
  if((key==='stop'||key==='send')&&event.detail<2)void send(c,key==='stop');
 });
 return {mount,view,focus,stop,receive,canDecide};
}
