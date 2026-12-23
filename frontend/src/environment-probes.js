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

function channelKeys(button){
 const names=button.parentElement.dataset.kind==='build'?['ssh']:Object.keys(channels);
 return names.map(name=>button.dataset.probeOpen+'/'+name);
}

function stateOf(row){
 return row?.state??(records?'unavailable':'loading');
}

const displayLabels={...labels,unavailable:'读取失败',loading:'读取中'};

function update(button){
 const keys=channelKeys(button),rows=keys.map(current),states=rows.map(stateOf);
 const failed=states.filter(state=>state==='paused').length;
 const active=['paused','unavailable','loading','running','pending'].find(value=>states.includes(value));
 const state=active??(states.includes('healthy')&&!rows.some(row=>row?.requiresHttps)?'healthy':'unconfigured');
 const label=failed?failed+' 项异常':displayLabels[state];
 button.dataset.state=state;
 button.disabled=!rows.some(Boolean);
 button.textContent=label;
 button.title=keys.map((id,i)=>channels[id.split('/')[1]]+' · '+displayLabels[states[i]]).join('，');
 button.setAttribute('aria-label',label+'，查看探测详情。'+button.title);
}

function paint(){
 if(!table?.isConnected)return;
 // A paused web login can take precedence over an active SSH probe in the summary.
 const blocked=new Set();
 for(const button of table.querySelectorAll('[data-probe-open]')){
  update(button);
  if(current(button.dataset.probeOpen+'/ssh')?.state==='running')
   blocked.add(button.closest('.environment-row').querySelector('[data-test-environment]'));
 }
 if(blocked.size)blocked.add(document.querySelector('[data-test-all]'));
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
 const running=Array.from(table.querySelectorAll('[data-probe-open]')).some(button=>
  channelKeys(button).some(id=>!posting.has(id)&&records?.get(id)?.state==='running'));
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
 for(const line of pop?.querySelectorAll('[data-el-key]')??[]){
  const id=line.dataset.elKey,previous=checking.get(id),row=records.get(id);
  line.querySelector('[role=status]').textContent=previous&&row&&row.state!=='running'&&
   row.lastCheckedAt===previous.lastCheckedAt?previous.notice:'';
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
 if(anchor.disabled||!anchor.isConnected)return close();
 for(const line of pop.querySelectorAll('[data-el-key]')){
  const row=current(line.dataset.elKey),state=stateOf(row);
  line.dataset.state=state;
  line.querySelector('.el-status').textContent=state==='paused'?'失败 · 已暂停':displayLabels[state];
  const time=line.querySelector('time');
  if(row?.lastCheckedAt){
   time.dateTime=row.lastCheckedAt;
   time.textContent='上次探测　'+format(row.lastCheckedAt);
  }else{
   time.removeAttribute('datetime');
   time.textContent='';
  }
  const reason=line.querySelector('.el-reason');
  reason.hidden=state!=='paused'&&!row?.requiresHttps;
  reason.textContent=reason.hidden?'':row.message;
  const button=line.querySelector('[data-env-probe]');
  button.textContent=state==='running'?'探测中…':'重新探测';
  button.hidden=!row?.configured||!!row.requiresHttps||state==='unconfigured';
  button.disabled=button.hidden||state==='running'||legacyBusy(row);
 }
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
 pop.innerHTML='<header><strong id="env-probe-label"></strong><button type="button" aria-label="关闭" data-probe-close>×</button></header>';
 pop.querySelector('strong').textContent=anchor.closest('.environment-row').querySelector('strong').textContent+' · 探测详情';
 for(const id of channelKeys(button)){
  const line=document.createElement('div'),label=channels[id.split('/')[1]];
  line.className='el-line';
  line.dataset.elKey=id;
  line.innerHTML='<div><b>'+label+'</b><span class="el-status" aria-live="polite"></span><time></time></div>'+
   '<button type="button" aria-label="重新探测'+label+'" data-env-probe></button>'+
   '<div class="el-reason"></div><div role="status"></div>';
  line.querySelector('button').dataset.envProbe=id;
  pop.append(line);
 }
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
 action.closest('[data-el-key]').querySelector('[role=status]').textContent='';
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
  const button=document.createElement('button');
  button.type='button';
  button.dataset.probeOpen=slot.dataset.envProbes;
  button.setAttribute('aria-haspopup','dialog');
  button.setAttribute('aria-expanded','false');
  slot.append(button);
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
