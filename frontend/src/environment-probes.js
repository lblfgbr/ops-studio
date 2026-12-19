const api='/api/environment-probes';
const channels={ssh:'后台 SSH',business:'业务面',management:'管理面'};
const labels={healthy:'正常',paused:'失败',pending:'待探测',running:'探测中',unconfigured:'未配置'};
const key=row=>row.environmentId+'/'+row.channel;
const valid=row=>Number.isSafeInteger(row?.environmentId)&&row.environmentId>0&&
 Object.hasOwn(channels,row.channel)&&Object.hasOwn(labels,row.state)&&typeof row.configured==='boolean'&&
 typeof row.message==='string'&&(row.lastCheckedAt===null||
  (typeof row.lastCheckedAt==='string'&&Number.isFinite(Date.parse(row.lastCheckedAt))));
const format=at=>at?new Date(at).toLocaleString('zh-CN',{hour12:false}):'—';

// A layout redraw replaces the table, but must never replay an in-flight login.
const posting=new Map();
// Preserve a completed manual check if the immediate list refresh fails.
const confirmed=new Map();
const checking=new Map();
let table,records,revision=0,timer,anchor,pop;

function current(id){
 return posting.get(id)??checking.get(id)??records?.get(id);
}

function update(button){
 const row=current(button.dataset.probeOpen);
 const state=row?.state??(records?'unavailable':'loading');
 const label=row?labels[state]:records?'读取失败':'读取中';
 const at=row?.lastCheckedAt;
 button.dataset.state=state;
 button.disabled=!row||(state==='unconfigured'&&!row.requiresHttps);
 button.title=button.dataset.label+' · '+label+(at?' · '+format(at):'')+
  (button.disabled?'':'，点击查看详情');
 button.setAttribute('aria-label',button.title);
 button.querySelector('.env-probe-state').textContent=label;
 let time=button.querySelector('time');
 if(!at){time?.remove();return;}
 if(!time){
  time=document.createElement('time');
  button.append(time);
 }
 const date=new Date(at);
 time.dateTime=at;
 time.textContent=date.toTimeString().slice(0,5);
}

function paint(){
 if(!table?.isConnected)return;
 table.querySelectorAll('[data-probe-open]').forEach(update);
 // Keep the legacy architecture test separate from a running SSH probe.
 const running=table.querySelectorAll('[data-channel="ssh"][data-state="running"]');
 const blocked=new Set();
 for(const cell of running){
  blocked.add(cell.closest('.environment-row').querySelector('[data-test-environment]'));
 }
 if(running.length)blocked.add(document.querySelector('[data-test-all]'));
 for(const button of document.querySelectorAll('[data-probe-blocked]')){
  if(!blocked.has(button)){
   button.disabled=false;
   delete button.dataset.probeBlocked;
  }
 }
 for(const button of blocked){
  if(button&&!button.disabled){
   button.dataset.probeBlocked='';
   button.disabled=true;
  }
 }
 if(pop)details();
}

function schedule(){
 clearTimeout(timer);
 if(!table?.isConnected||document.hidden)return;
 const running=Array.from(table.querySelectorAll('[data-probe-open]')).some(button=>{
  const id=button.dataset.probeOpen;
  return !posting.has(id)&&records?.get(id)?.state==='running';
 });
 timer=setTimeout(refresh,running?3000:60000);
}

async function refresh(){
 clearTimeout(timer);
 if(!table?.isConnected||document.hidden)return;
 const request=++revision;
 try{
  const response=await fetch(api,{cache:'no-store',signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error();
  const {items}=await response.json();
  if(request!==revision)return;
  if(!Array.isArray(items)||!items.every(valid))throw Error();
  records=new Map(items.map(row=>[key(row),row]));
 }catch{
  if(request!==revision)return;
  records=new Map(confirmed);
 }
 confirmed.clear();
 if(pop){
  const id=anchor.dataset.probeOpen,previous=checking.get(id),row=records.get(id);
  if(previous&&row&&row.state!=='running'&&row.lastCheckedAt===previous.lastCheckedAt)
   pop.querySelector('[role=status]').textContent=previous.notice;
  else pop.querySelector('[role=status]').textContent='';
 }
 checking.clear();
 paint();
 schedule();
}

async function probe(id){
 const row=current(id);
 if(!row?.configured||row.requiresHttps||!['healthy','pending','paused'].includes(row.state)||legacyBusy(row))return;
 confirmed.delete(id);
 posting.set(id,{...row,state:'running'});
 revision++;
 pop.querySelector('[data-probe-close]').focus({preventScroll:true});
 paint();
 let error='',result;
 try{
  const response=await fetch(api+'/'+id+'/probe',{method:'POST'});
  if(response.ok){
   const updated=await response.json();
   if(!valid(updated)||key(updated)!==id||!['healthy','paused'].includes(updated.state))throw Error();
   result=updated;
  }else{
   error=response.status===409?'该连接正在探测或状态已变化，请稍后查看。':
    response.status===400?'请先补全登录配置，并核对 HTTPS 地址。':'探测未完成，请核对最新状态。';
  }
 }catch{
  error='未收到探测结果，请核对最新状态。';
 }finally{
  posting.delete(id);
  if(!table?.isConnected)return;
  if(result){
   confirmed.set(id,result);
   records?.set(id,result);
  }else checking.set(id,{...row,state:'running',notice:error});
  // Only re-read the list, including any other accounts paused by this check.
  // If the response was lost, keep the busy state until the read settles.
  paint();
  await refresh();
 }
}

function close(restore=false){
 if(!pop)return;
 anchor.setAttribute('aria-expanded','false');
 pop.remove();
 pop=undefined;
 if(restore&&anchor.isConnected)anchor.focus({preventScroll:true});
 anchor=undefined;
}

function position(){
 if(!pop)return;
 if(!anchor.isConnected)return close();
 const a=anchor.getBoundingClientRect(),h=pop.offsetHeight;
 pop.style.left=Math.max(12,Math.min(innerWidth-pop.offsetWidth-12,a.left+a.width/2-pop.offsetWidth/2))+'px';
 pop.style.top=Math.max(12,Math.min(innerHeight-h-12,a.bottom+8+h>innerHeight-12?a.top-h-8:a.bottom+8))+'px';
}

function legacyBusy(row){
 const test=table.querySelector('[data-test-environment="db-'+row.environmentId+'"]');
 return row.channel==='ssh'&&test?.disabled&&!test.hasAttribute('data-probe-blocked');
}

function details(){
 const row=current(anchor.dataset.probeOpen);
 if(!row||anchor.disabled)return close();
 pop.querySelector('.env-probe-time').textContent='上次探测　'+format(row.lastCheckedAt);
 const reason=pop.querySelector('.env-probe-error');
 reason.hidden=row.state!=='paused'&&!row.requiresHttps;
 reason.textContent=reason.hidden?'':row.message;
 const footer=pop.querySelector('footer');
 footer.dataset.state=row.state;
 footer.querySelector('.env-probe-state').textContent=row.state==='paused'?'失败 · 已暂停':labels[row.state];
 const button=pop.querySelector('[data-env-probe]');
 button.textContent=row.state==='running'?'探测中…':'重新探测';
 button.disabled=row.state==='running'||!row.configured||!!row.requiresHttps||legacyBusy(row);
 position();
}

function show(button){
 if(anchor===button)return close(true);
 close();
 anchor=button;
 anchor.setAttribute('aria-expanded','true');
 pop=document.createElement('div');
 pop.className='env-probe-pop';
 pop.setAttribute('role','dialog');
 pop.setAttribute('aria-labelledby','env-probe-label');
 pop.innerHTML='<header><strong id="env-probe-label"></strong><button type="button" aria-label="关闭" data-probe-close>×</button></header>'+
  '<div class="env-probe-time"></div><div class="env-probe-error"></div><div role="status"></div>'+
  '<footer><span class="env-probe-state" aria-live="polite"></span><button type="button" class="button primary small" data-env-probe></button></footer>';
 pop.querySelector('strong').textContent=anchor.closest('.environment-row').querySelector('strong').textContent+' · '+anchor.dataset.label;
 pop.querySelector('[data-env-probe]').dataset.envProbe=anchor.dataset.probeOpen;
 document.body.append(pop);
 details();
 pop?.querySelector('[data-probe-close]').focus({preventScroll:true});
}

function click(event){
 const button=event.target.closest?.('[data-probe-open]');
 if(button&&!button.disabled&&table?.contains(button))return show(button);
 if(!pop)return;
 if(!pop.contains(event.target))return close();
 if(event.target.closest('[data-probe-close]'))return close(true);
 const action=event.target.closest('[data-env-probe]');
 if(!action||action.disabled)return;
 pop.querySelector('[role=status]').textContent='';
 void probe(action.dataset.envProbe);
}

export function mountEnvironmentProbes(){
 const next=document.querySelector('[data-env-probes]')?.closest('.environment-table');
 if(next===table)return;
 close();
 clearTimeout(timer);
 revision++;
 table=next;
 records=undefined;
 confirmed.clear();
 if(!table)checking.clear();
 if(!table)return;
 for(const slot of table.querySelectorAll('[data-env-probes]')){
  for(const [channel,label] of Object.entries(channels)){
   if(slot.dataset.kind==='build'&&channel!=='ssh')continue;
   const button=document.createElement('button');
   button.type='button';
   button.dataset.channel=channel;
   button.dataset.label=label;
   button.dataset.probeOpen=slot.dataset.envProbes+'/'+channel;
   button.setAttribute('aria-haspopup','dialog');
   button.setAttribute('aria-expanded','false');
   button.innerHTML='<span class="env-probe-state"></span>';
   slot.append(button);
  }
 }
 paint();
 void refresh();
}

window.addEventListener('resize',position);
window.addEventListener('scroll',position,true);
document.addEventListener('click',click);
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&pop){event.preventDefault();close(true);}
});
document.addEventListener('focusin',event=>{
 if(pop&&!pop.contains(event.target)&&event.target!==anchor)close();
});
document.addEventListener('visibilitychange',()=>{
 if(document.hidden)clearTimeout(timer);
 else void refresh();
});
