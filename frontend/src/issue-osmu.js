import {incidentWindows} from './issue-time.js';
import {isLocalIssue} from './issue-id.js';
import {ranges,collectionRange,collectionNotice} from './osmu-logs.js';

const steps={queued:'等待采集',running:'采集中',authorization:'等待授权',skipped:'已跳过',failed:'采集失败',downloaded:'已采集'};
const precise=value=>value.length===16?value+':00':value.slice(0,19);

// Keep only pending acquisitions, never credentials or raw logs. Reopening the
// same ticket can resume the GET loop, including while the first POST is in flight.
export function createIssueOsmu({api,request,esc,select}){
 const tasks=new Map();
 return function forTicket(ticket,node){
  const candidates=incidentWindows(ticket.title,ticket.detail,ticket.occurredAt,isLocalIssue(ticket));
  const initial=candidates.length===1?candidates[0]:null;
  const fields={logSource:'osmu',osmuTime:'自定义',osmuFrom:initial?.from||'',osmuTo:initial?.to||''};
  let scope,linkKey,update;
  function syncScope(body,data){
   const link=data.environmentLink??ticket.environmentLink;
   const key=JSON.stringify([link?.state,link?.type,link?.id,link?.name,link?.match]);
   if(key!==linkKey){
    linkKey=key;
    delete fields.osmuEnv;
   }
   scope=JSON.stringify([body.branch,[...body.repositories].sort(),data.moduleName,data.version,data.available,
    ticket.title,ticket.detail,ticket.occurredAt,linkKey]);
   if(tasks.get(body.id)?.scope!==scope)tasks.delete(body.id);
   return link;
  }
  function defaults(body,data){
   syncScope(body,data);
   const task=tasks.get(body.id);
   if(!task)return data.available;
   Object.assign(fields,task.fields);
   return task.services;
  }
  function forget(){
   tasks.delete(ticket.id);
   update?.();
  }
  function attach(body,data,environments,clear,logMarkup){
   const box=node.querySelector('.ia-osmu'),status=node.querySelector('[data-log-status]');
   const gateway=node.querySelector('[data-gateway]'),source=node.querySelector('[data-evidence=logSource]');
   const {services}=body.materials;
   const field=(name,label,items)=>`<label>${label}${select(items,fields[name],'data-evidence="'+name+'"')}</label>`;
   if(!gateway)fields.logSource='osmu';
   // The service-specific preview may have a newer association than the ticket list.
   const link=syncScope(body,data);
   const linked=link?.state==='matched'&&link.type==='CONTAINER'&&environments.find(e=>e.id===link.id);
   fields.osmuEnv??=linked?String(linked.id):'';
   if(!environments.some(e=>String(e.id)===fields.osmuEnv))fields.osmuEnv='';
   box.innerHTML=`<p>${linked?'关联环境 · '+esc(linked.name):'请选择本次采集使用的容器环境。'}</p>
   <div class="ia-line ia-log">
    ${field('osmuEnv','容器环境',[['','请选择环境'],...environments.map(e=>[String(e.id),e.name])])}
    ${field('osmuTime','时间段',ranges.map(v=>[v,v]))}
    <button type="button" class="kc-btn" data-osmu-collect>按服务列表采集</button>
   </div>
   <div data-custom>
    <p class="ia-incident" role="status"></p>
    ${candidates.length>1?`<div class="ia-line ia-log">${field('osmuCandidate','故障时间',[['','请选择单据中的时间'],...candidates.map(c=>[c.from+'/'+c.to,c.label+' · '+c.time])])}</div>`:''}
    <div class="ia-line ia-log ia-times"><label>开始时间<input type="datetime-local" step="1" data-evidence="osmuFrom"></label><label>结束时间<input type="datetime-local" step="1" data-evidence="osmuTo"></label></div>
   </div>
   <p>按管理面时间采集。最近时段按北京时间计算。${collectionNotice}分析只使用脱敏摘要。</p>
   <div role="alert"></div><div data-progress aria-live="polite"></div>`;
   const collect=box.querySelector('[data-osmu-collect]'),alert=box.querySelector('[role=alert]');
   const input=name=>box.querySelector('[data-evidence='+name+']');
   const showTime=()=>{
    input('osmuFrom').value=fields.osmuFrom;input('osmuTo').value=fields.osmuTo;
   };
   showTime();
   const chosen=()=>initial||candidates.find(c=>c.from+'/'+c.to===fields.osmuCandidate);
   function progress(items){
    box.querySelector('[data-progress]').innerHTML=items.map(item=>
     `<div class="ia-step" data-state="${item.state}"><b>${esc(item.service)}</b><span>${steps[item.state]}</span>${item.message?'<small>'+esc(item.message)+'</small>':''}</div>`).join('');
   }
   update=()=>{
    box.hidden=fields.logSource!=='osmu';
    if(gateway)gateway.hidden=!box.hidden;
    const custom=fields.osmuTime==='自定义',date=chosen();
    const start=precise(fields.osmuFrom),end=precise(fields.osmuTo),valid=start&&end&&start<end;
    box.querySelector('[data-custom]').hidden=!custom;
    box.querySelector('.ia-incident').textContent=date?date.source+' · '+date.label+' '+date.time+
     (start!==date.from||end!==date.to?'，采集范围已手动修改。':date.range?'，沿用原时段，可修改。':'，前后各取 1 小时，可修改。'):
     valid?'将按手动填写的时间段采集。':candidates.length?'单据中有多个时间，请选择发生时间或手动填写起止时间。':'未识别到明确的发生时间，请填写起止时间或选择最近时段。';
    alert.textContent=!environments.length?'未读取到可用的容器环境，可跳过日志继续分析。':
     custom&&start&&end&&!valid?'结束时间须晚于开始时间。':'';
    collect.disabled=!fields.osmuEnv||!services.length||!body.branch||custom&&!valid;
    collect.textContent='按服务列表采集';
    progress(services.map(service=>({service,state:'queued'})));
    if(!services.length)status.textContent='请先勾选上方服务';
   };
   function change(el){
    const name=el.dataset.evidence;
    if(!name||fields[name]===el.value)return;
    fields[name]=el.value;
    if(name==='osmuCandidate'){
     const date=chosen();
     fields.osmuFrom=date?.from||'';fields.osmuTo=date?.to||'';showTime();
    }
    clear();
   }
   if(source){source.value=fields.logSource;source.onchange=()=>change(source);}
   box.onchange=e=>change(e.target);
   box.oninput=e=>{if(e.target.type==='datetime-local')change(e.target);};
   update();

   const current=task=>box.isConnected&&(box.closest('dialog')?.open??true)&&tasks.get(ticket.id)===task;
   async function observe(task){
    const {target,selection}=task;
    const done=()=>{delete node.dataset.logPending;collect.disabled=false;collect.textContent='按服务列表采集';};
    node.dataset.logPending='';collect.disabled=true;
    status.textContent='正在采集服务日志…';collect.textContent='采集中…';
    try{
     const {job:started}=await task.started;
     let job=task.latest||started;
     while(current(task)){
      if(!job.id||job.id!==started.id||job.environmentId!==selection.environmentId||job.start!==selection.start||job.end!==selection.end||
       job.items.length!==services.length||job.items.some((item,i)=>item.service!==services[i]||!Object.hasOwn(steps,item.state))){
       throw Error('采集范围已变化，请核对后重新采集。');
      }
      task.latest=job;
      progress(job.items);
      if(job.status==='interrupted'){status.textContent='采集已中断，可继续分析';break;}
      if(job.status==='finished'){
       const ready=job.items.filter(item=>item.state==='downloaded'&&item.summary).length;
       if(!ready){status.textContent='没有可用摘要，可继续分析';break;}
       status.textContent='正在获取脱敏摘要…';
       task.summary??=request(api+'/osmu/summary','POST',{...target,jobId:job.id});
       const {logId,log}=await task.summary;
       if(!current(task))return;
       body.materials.logId=logId;
       node.querySelector('[data-summary]').innerHTML=logMarkup(log,false);
       status.textContent='已获取 '+ready+' / '+services.length+' 个服务摘要 · 15 分钟内有效';
       break;
      }
      if(!['queued','running'].includes(job.status))throw Error('无法确认采集进度，请核对采集记录。');
      const completed=job.items.filter(item=>['downloaded','failed','skipped'].includes(item.state)).length;
      collect.textContent='采集中 '+completed+' / '+services.length;
      await new Promise(resolve=>node.ownerDocument.defaultView.setTimeout(resolve,1000));
      if(!current(task))return;
      job=await request('/api/osmu/jobs/'+encodeURIComponent(job.id));
     }
    }catch(e){
     if(!current(task))return;
     alert.textContent=e.message;status.textContent='未获取摘要，可继续分析';
    }finally{
     if(current(task)){done();tasks.delete(ticket.id);}
    }
   }
   collect.onclick=()=>{
    if(collect.disabled||box.hidden||tasks.has(ticket.id))return;
    clear();
    if(collect.disabled)return;
    const selection={environmentId:Number(fields.osmuEnv),...collectionRange(ranges.indexOf(fields.osmuTime),precise(fields.osmuFrom),precise(fields.osmuTo))};
    const target={...body,materials:{services}};
    const task={scope,services,target,selection,fields:{...fields},started:request(api+'/osmu','POST',{...target,selection})};
    tasks.set(ticket.id,task);void observe(task);
   };
   const task=tasks.get(ticket.id);
   if(task&&task.scope===scope&&task.selection.environmentId===Number(fields.osmuEnv)&&JSON.stringify(task.services)===JSON.stringify(services)){
    void observe(task);
   }else tasks.delete(ticket.id);
  }
  return {defaults,forget,attach,pending:()=>tasks.has(ticket.id)};
 };
}
