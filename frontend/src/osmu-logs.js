export const ranges=['最近 30 分钟','最近 1 小时','最近 2 小时','自定义'];
export const collectionNotice='仅限已获客户书面授权的采集。系统在后台自动确认授权并下载日志包。';
const status={downloaded:'已采集',running:'采集中',authorization:'待确认',queued:'等待中',skipped:'已跳过',failed:'失败'};
const active=job=>job.status==='queued'||job.status==='running';
const removable=job=>job.status==='finished'||job.status==='interrupted';
const jobsUrl='/api/osmu/jobs';

async function request(url,options={cache:'no-store'}){
 const response=await fetch(url,options);
 if(!response.ok){
  const body=await response.json().catch(()=>({}));
  throw Error(body.message||(options.method==='DELETE'?'无法删除采集记录，请刷新页面核对':'无法读取采集状态，请刷新页面核对任务'));
 }
 if(response.status!==204)return response.json();
}

// Relative presets follow the same Beijing wall clock as DTS, even on a remote desktop.
// A custom time is already on the management plane's clock. Do not shift its zone.
export function collectionRange(range,start,end,now=Date.now()){
 if(range===3){
  const read=value=>value.slice(0,19).replace('T',' ')+(value.length===16?':00':'');
  if(!start||!end||read(start)>=read(end))throw Error('请核对采集时间，结束时间应晚于开始时间');
  return {start:read(start),end:read(end)};
 }
 const time=minutes=>new Date(now+(480-minutes)*60000).toISOString().slice(0,19).replace('T',' ');
 return {start:time([30,60,120][range]),end:time(0)};
}

function renderJob(job,open){
 const esc=window.escapeHtml;
 const count=state=>job.items.filter(item=>item.state===state).length;
 const state=active(job)?'进行中':job.status==='interrupted'?'已中断':'已结束';
 const row=(item,index)=>{
  const file=item.state==='downloaded';
  const size=file&&item.size?' · '+Math.max(1,Math.round(item.size/1024)).toLocaleString()+' KB':'';
  return `<div class="os-service"><code>${esc(item.service)}</code>
   <span class="os-tag ${esc(item.state)}">${status[item.state]}</span><small>${esc(item.message)}${size}</small>
   ${file?`<a class="os-button" href="${jobsUrl}/${encodeURIComponent(job.id)}/files/${index}">下载日志包</a>`:''}</div>`;
 };
 return `<section class="os-job"><div class="os-job-head"><div><strong>${esc(job.environment)} · ${job.items.length} 个服务</strong>
  <time>${esc(job.start)} — ${esc(job.end)}</time></div>
  <div class="os-line"><span class="os-tag ${active(job)?'running':job.status==='interrupted'?'failed':''}">${state}</span>
   <small>已采集 ${count('downloaded')}　跳过 ${count('skipped')}　失败 ${count('failed')}</small>
   <button class="os-button" data-os-toggle="${esc(job.id)}" aria-expanded="${open}">${open?'收起明细':'查看明细'}</button>
   ${removable(job)?`<button class="os-button" data-os-delete="${esc(job.id)}" ${deleting?'disabled':''}>${deleting===job.id?'删除中…':'删除记录'}</button>`:''}</div></div>
  ${open?'<div>'+job.items.map(row).join('')+'</div>':''}</section>`;
}

function layout(){
 return `<form class="panel" id="os-form"><div class="os-title"><h2>新建采集</h2><span class="os-tag">OSMU 运行日志</span></div>
  <div class="os-fields">
   <label>容器环境<select name="env" required disabled><option value="">正在读取环境…</option></select><small>使用环境中已配置的管理面账号</small></label>
   <label>服务名称 / Pod 关键字<input name="names" placeholder="输入一个或多个服务名称" required><small>支持自定义，多个名称用逗号或空格分隔。没有日志的服务将自动跳过。</small></label>
   <div class="os-time"><b>采集时间</b>
    <div class="os-chips">${ranges.map((name,i)=>`<button type="button" data-os-range="${i}" aria-pressed="${i===1}">${name}</button>`).join('')}</div>
    <div data-os-custom class="os-line" hidden><label>开始时间<input type="datetime-local" name="start" step="1"></label><label>结束时间<input type="datetime-local" name="end" step="1"></label></div>
    <small>请按 OSMU 管理面时间选择采集范围。最近时段按北京时间计算。</small></div>
  </div>
  <div class="os-error" role="alert"></div>
  <div class="os-actions"><small>${collectionNotice}</small><button type="submit" class="button primary" disabled>开始采集</button></div>
 </form>
 <section class="panel"><div class="os-title"><h2>采集记录</h2><small>每个服务单独保存日志包</small></div>
  <div class="os-error" data-os-read-error role="alert"></div>
  <div class="os-error" data-os-delete-error role="alert"></div>
  <div data-os-list aria-live="polite"><div class="os-empty">正在读取采集记录…</div></div>
 </section>`;
}

let current,posting=false,deleting;
export function mountOsmuLogs(){
 const root=document.querySelector('.os-logs');
 if(!root){
  current?.stop();
  current=undefined;
  return;
 }
 // Other workspace data loads can redraw the shell. Keep the active form and one poller.
 if(current){
  if(root!==current.root)root.replaceWith(current.root);
  return;
 }
 root.innerHTML=layout();
 const form=root.querySelector('#os-form'),env=form.elements.env,submit=form.querySelector('[type=submit]');
 const error=form.querySelector('[role=alert]'),readError=root.querySelector('[data-os-read-error]');
 const deleteError=root.querySelector('[data-os-delete-error]');
 const list=root.querySelector('[data-os-list]'),open=new Set(),removed=new Set();
 let range=1,jobs=[],timer,ready=false,revision=0,lastHtml;
 current={root,stop:()=>clearTimeout(timer),refresh};
 function draw(){
  const busy=jobs.some(active);
  submit.disabled=posting||busy||env.disabled||!ready;
  submit.textContent=posting?'正在提交…':busy?'采集中…':'开始采集';
  const html=jobs.map(job=>renderJob(job,open.has(job.id))).join('')||'<div class="os-empty">暂无采集记录</div>';
  if(lastHtml!==html){
   list.innerHTML=html;
   lastHtml=html;
  }
 }
 async function refresh(){
  const requestId=++revision;
  clearTimeout(timer);
  try{
   const {items}=await request(jobsUrl);
   if(!root.isConnected||requestId!==revision)return;
   // A concurrent history read may have started before a confirmed delete.
   jobs=items.filter(job=>!removed.has(job.id));
   if(!ready&&jobs.length)open.add(jobs[0].id);
   ready=true;
   readError.textContent='';
   draw();
   if(jobs.some(active))timer=setTimeout(poll,1800);
  }catch(e){
   if(!root.isConnected||requestId!==revision)return;
   ready=false;
   readError.textContent=e.message+'，请刷新页面核对采集记录';
   draw();
  }
 }
 async function poll(){
  const requestId=revision,target=jobs.find(active);
  if(!target||!root.isConnected)return;
  try{
   const job=await request(jobsUrl+'/'+encodeURIComponent(target.id));
   if(!root.isConnected||requestId!==revision)return;
   // Deleting an earlier row can change the active record's index during the GET.
   Object.assign(target,job);
   readError.textContent='';
   draw();
  }catch{
   if(!root.isConnected||requestId!==revision)return;
   readError.textContent='暂时无法读取进度，稍后将再次查询。';
  }
  if(jobs.some(active))timer=setTimeout(poll,readError.textContent?5000:1800);
 }
 async function remove(id){
  const job=jobs.find(item=>item.id===id);
  if(deleting||!job||!removable(job))return;
  const message=`确定删除这条采集记录吗？\n${job.environment} · ${job.items.length} 个服务\n${job.start} — ${job.end}\n\nOps Studio 保存的本地日志包将一并删除，无法恢复。OSMU 管理面的历史任务不受影响。`;
  if(!await window.studioConfirm(message)||deleting||!root.isConnected)return;
  deleting=id;
  deleteError.textContent='';
  draw();
  try{
   await request(jobsUrl+'/'+encodeURIComponent(id),{method:'DELETE',redirect:'error'});
   removed.add(id);
   open.delete(id);
   jobs=jobs.filter(item=>item.id!==id);
   window.showToast('采集记录已删除');
  }catch(e){
   const message=e.message||'删除结果未知，请刷新页面核对采集记录';
   if(root.isConnected)deleteError.textContent=message;
   else window.showToast(message);
  }finally{
   deleting=undefined;
   if(root.isConnected)draw();
   else if(current)void current.refresh();
  }
 }
 root.addEventListener('click',e=>{
  const button=e.target.closest('button');
  if(!button)return;
  const {osToggle:id,osRange,osDelete}=button.dataset;
  if(osDelete)return void remove(osDelete);
  if(id){
   if(open.has(id))open.delete(id);else open.add(id);
   draw();
  }
  if(osRange!==undefined){
   range=Number(osRange);
   for(const b of form.querySelectorAll('[data-os-range]'))b.setAttribute('aria-pressed',String(b===button));
   form.querySelector('[data-os-custom]').hidden=range!==3;
   error.textContent='';
  }
 });
 form.addEventListener('input',()=>{error.textContent='';});
 form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(submit.disabled||posting)return;
  error.textContent='';
  const services=[...new Set(form.elements.names.value.split(/[,，\s]+/).filter(Boolean))];
  if(!services.length||services.length>80)return error.textContent='请填写 1 至 80 个服务名称';
  if(services.some(s=>!/^[a-zA-Z0-9\u3400-\u9fff][a-zA-Z0-9\u3400-\u9fff._-]{0,127}$/.test(s)))
   return error.textContent='服务名最长 128 个字符，以中文、字母或数字开头，可包含点、下划线和短横线';
  let times;
  try{times=collectionRange(range,form.elements.start.value,form.elements.end.value);}
  catch(e){error.textContent=e.message;return;}
  posting=true;
  draw();
  try{
   const job=await request(jobsUrl,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({environmentId:Number(env.value),services,...times})});
   if(!root.isConnected)return;
   jobs.unshift(job);
   open.clear();
   open.add(job.id);
   if(active(job))timer=setTimeout(poll,1000);
  }catch(e){
   error.textContent=e.message;
   if(root.isConnected)await refresh();
  }finally{
   posting=false;
   if(root.isConnected)draw();
   else if(current)void current.refresh();
  }
 });
 void request('/api/osmu/environments').then(({items})=>{
  if(!root.isConnected)return;
  env.replaceChildren(...items.map(item=>new Option(item.name+' · '+item.url,String(item.id))));
  env.disabled=!items.length;
  if(!items.length)env.add(new Option('请先配置容器环境的 HTTPS 管理面地址和账号',''));
  if(ready)draw();
 }).catch(e=>{
  env.replaceChildren(new Option('未读取到容器环境',''));
  error.textContent=e.message;
 });
 void refresh();
}
