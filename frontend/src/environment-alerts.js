const api='/api/environment-probes';
const channels={ssh:'后台 · SSH',management:'前台 · 管理面',business:'前台 · 业务面'};
const routes={BUILD:'build',CONTAINER:'container',VM:'vm'};
const key=row=>row.environmentId+'/'+row.channel;
const alertRow=row=>row.state==='paused'||row.requiresHttps;

function entry(row,busy){
 const esc=window.escapeHtml;
 const checked=row.lastCheckedAt?new Date(row.lastCheckedAt).toLocaleString('zh-CN',{hour12:false}):'尚未探测';
 const retry=row.configured!==false&&!row.requiresHttps&&row.state==='paused';
 return `<div class="ep-row">
  <div class="ep-line"><strong>${esc(row.environmentName)}</strong><span class="ep-channel">${channels[row.channel]}</span></div>
  <div class="ep-reason">${esc(row.message)}</div><div class="ep-note">上次探测　${esc(checked)}</div>
  <div class="ep-foot"><a class="ep-link" href="#/environments/${routes[row.type]}">去配置</a>
   ${retry?`<button class="ep-confirm" data-ep-retry="${key(row)}" type="button" ${busy?'disabled':''}>${busy===key(row)?'复测中…':'处理并复测'}</button>`:''}</div></div>`;
}

const valid=row=>Number.isSafeInteger(row?.environmentId)&&row.environmentId>0&&
 Object.hasOwn(channels,row.channel)&&Object.hasOwn(routes,row.type);
let current,posting;
export function mountEnvironmentAlerts(){
 const search=document.querySelector('.pr-home-head #pr-search')?.closest('.pr-search');
 if(!search){
  current?.stop();
  current=undefined;
  return;
 }
 // The search field redraws the home page on each keystroke. Keep its new
 // instance, but reuse the existing alerts, request and timer.
 if(search.closest('.ep-actions'))return;
 const actions=document.createElement('div');
 actions.className='ep-actions';
 search.before(actions);actions.append(search);
 if(current){actions.append(current.root);return;}
 const root=document.createElement('div');
 root.className='ep-alerts';
 actions.append(root);
 root.innerHTML=`<button type="button" class="ep-trigger" aria-expanded="false" aria-controls="ep-panel">
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 6-3 7-3 9h18c0-2-3-3-3-9M10 21a3 3 0 0 0 4 0"/></svg>
  <span class="ep-label">环境告警</span><span class="ep-count" hidden></span></button>
  <section hidden id="ep-panel" class="ep-panel" aria-label="环境告警">
   <div class="ep-line"><strong class="ep-title">环境告警</strong><button class="ep-close" type="button" aria-label="关闭环境告警">×</button></div>
   <div class="ep-note">异常连接已暂停探测。复测成功后恢复每小时探测。</div>
   <div class="ep-result" role="status"></div><div class="ep-list"></div>
  </section>`;
 const button=root.querySelector('.ep-trigger'),panel=root.querySelector('.ep-panel'),count=button.querySelector('.ep-count');
 const result=root.querySelector('.ep-result'),list=root.querySelector('.ep-list'),close=root.querySelector('.ep-close');
 let rows=[],error='',ready=false,revision=0,reading=false,lastHtml,lastRead=0;
 function render(){
  count.hidden=!rows.length&&!error;
  count.textContent=rows.length||'!';
  button.setAttribute('aria-label','环境告警，'+(error?'读取失败':ready?rows.length+' 条待处理':'读取中'));
  const html=rows.map(row=>entry(row,posting||error)).join('')||
   '<div class="ep-row">'+(error?'':ready?'暂无待处理的环境告警':'正在读取告警…')+'</div>';
  if(lastHtml!==html){list.innerHTML=html;lastHtml=html;}
 }
 async function refresh(){
  if(document.hidden||posting||reading||!root.isConnected)return;
  const request=++revision;
  reading=true;
  try{
   const response=await fetch(api,{cache:'no-store'});
   if(!response.ok)throw Error();
   const data=await response.json();
   if(request!==revision)return;
   if(!Array.isArray(data.items)||!data.items.every(valid))throw Error();
   rows=data.items.filter(alertRow);
   lastRead=Date.now();
   if(error)result.textContent='';
   ready=true;error='';
  }catch{
   if(request!==revision)return;
   error='环境告警读取失败，请稍后重新打开。';
   result.textContent=error;
  }finally{
   reading=false;
   if(request===revision)render();
  }
 }
 async function retry(row){
  if(posting||error)return;
  posting=key(row);revision++;result.textContent='';render();
  try{
   const response=await fetch(api+'/'+posting+'/retry',{method:'POST'});
   if(!response.ok){
    result.textContent=response.status===409?'其他探测正在进行或状态已变化，请核对后稍后再试。':
     response.status===400?'请先补全登录配置，并核对 HTTPS 地址。':'复测未完成，请核对最新状态。';
    return;
   }
   const updated=await response.json();
   if(!valid(updated)||key(updated)!==posting||!['healthy','paused'].includes(updated.state))throw Error();
   rows=rows.map(item=>key(item)===posting?updated:item).filter(alertRow);
   result.textContent=updated.environmentName+(updated.state==='healthy'?'复测通过，已恢复每小时探测。':'复测失败，自动探测仍暂停。');
  }catch{
   result.textContent='无法确认复测结果，请稍后核对最新状态。';
  }finally{
   posting=undefined;
   if(current?.root!==root)void current?.refresh();
   else{
    render();
    if(!panel.hidden)close.focus({preventScroll:true});
   }
  }
 }
 function toggle(open){
  panel.style.setProperty('--ep-top',button.getBoundingClientRect().bottom+8+'px');
  button.setAttribute('aria-expanded',String(open));panel.hidden=!open;
  if(open&&(error||Date.now()-lastRead>15000))void refresh();
 }
 button.onclick=()=>toggle(panel.hidden);
 close.onclick=()=>{toggle(false);button.focus()};
 root.onkeydown=e=>{if(e.key==='Escape'&&!panel.hidden){e.stopPropagation();toggle(false);button.focus()}};
 root.onclick=e=>{
  const target=e.target.closest('[data-ep-retry]');
  if(!target||target.disabled)return;
  const row=rows.find(r=>key(r)===target.dataset.epRetry);
  if(row)void retry(row);
 };
 function dismiss(e){if(!panel.hidden&&!root.contains(e.target))toggle(false);}
 document.addEventListener('click',dismiss,true);
 document.addEventListener('visibilitychange',refresh);
 const timer=setInterval(refresh,60000);
 current={root,refresh,stop(){
  clearInterval(timer);revision++;
  document.removeEventListener('click',dismiss,true);
  document.removeEventListener('visibilitychange',refresh);
 }};
 render();
 void refresh();
}
