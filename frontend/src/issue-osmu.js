import {incidentWindows} from './issue-time.js';
import {isLocalIssue} from './issue-id.js';
import {ranges,collectionRange,collectionNotice,osmuQueueHint} from './osmu-logs.js';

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
  const repositoryMode=data=>Array.isArray(data.osmuServices)?
   (node.closest('.fxitem')?.querySelector('[name=repo]')?'single':'all'):undefined;
  function syncScope(body,data){
   const link=data.environmentLink??ticket.environmentLink;
   const key=JSON.stringify([link?.state,link?.type,link?.id,link?.name,link?.match]);
   if(key!==linkKey){
    linkKey=key;
    delete fields.osmuEnv;
   }
   scope=JSON.stringify([body.branch,[...body.repositories].sort(),data.moduleName,data.version,repositoryMode(data),data.osmuServices??data.available,
    ticket.title,ticket.detail,ticket.occurredAt,linkKey]);
   if(tasks.get(body.id)?.scope!==scope)tasks.delete(body.id);
   return link;
  }
  function defaults(body,data){
   syncScope(body,data);
   const task=tasks.get(body.id);
   if(task)Object.assign(fields,task.fields);
   // Knowledge filters are independent of the services derived from repositories.
   if(repositoryMode(data))return data.services||[];
   return task?.services??data.available;
  }
  function forget(){
   tasks.delete(ticket.id);
   update?.();
  }
  function attach(body,data,environments,clear,logMarkup){
   const box=node.querySelector('.ia-osmu'),status=node.querySelector('[data-log-status]');
   const gateway=node.querySelector('[data-gateway]'),source=node.querySelector('[data-evidence=logSource]');
   const background=data.backgroundOsmu===true;
   const repositoryScope=repositoryMode(data);
   const services=repositoryScope?data.osmuServices:body.materials.services;
   const field=(name,label,items)=>`<label>${label}${select(items,fields[name],'data-evidence="'+name+'"')}</label>`;
   if(!gateway)fields.logSource='osmu';
   // The service-specific preview may have a newer association than the ticket list.
   const link=syncScope(body,data);
   const linked=link?.state==='matched'&&link.type==='CONTAINER'&&environments.find(e=>e.id===link.id);
   fields.osmuEnv??=linked?String(linked.id):'';
   if(!environments.some(e=>String(e.id)===fields.osmuEnv))fields.osmuEnv='';
   box.innerHTML=`${repositoryScope&&services.length?`<p data-log-services><b>采集服务</b>　${esc(services.join('、'))}<br>取自本次分析的模块关联仓库，仓库名自动转为小写。</p>`:''}
   <p data-collect-note role="status"></p>
   <p>${linked?'关联环境 · '+esc(linked.name):'请选择本次采集使用的容器环境。'}</p>
   <div class="ia-line ia-log">
    ${field('osmuEnv','容器环境',[['','请选择环境'],...environments.map(e=>[String(e.id),e.name])])}
    ${field('osmuTime','时间段',ranges.map(v=>[v,v]))}
    <button type="button" class="kc-btn" data-osmu-collect>立即采集</button>
   </div>
   <div data-custom>
    <p class="ia-incident" role="status"></p>
    ${candidates.length>1?`<div class="ia-line ia-log">${field('osmuCandidate','故障时间',[['','请选择单据中的时间'],...candidates.map(c=>[c.from+'/'+c.to,c.label+' · '+c.time])])}</div>`:''}
    <div class="ia-line ia-log ia-times"><label>开始时间<input type="datetime-local" step="1" data-evidence="osmuFrom"></label><label>结束时间<input type="datetime-local" step="1" data-evidence="osmuTo"></label></div>
   </div>
   <p>${osmuQueueHint}<br>已有摘要会直接使用。自定义时段按管理面时间，最近时段按北京时间。${collectionNotice}分析只使用脱敏摘要。</p>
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
   const note=box.querySelector('[data-collect-note]');
   let attempt,receipt,outcome,missing;
   function jobState(value){
    if(collect.dataset.osmuState===value)return;
    collect.dataset.osmuState=value;
    collect.dispatchEvent(new node.ownerDocument.defaultView.Event('osmustatechange',{bubbles:true}));
   }
   update=()=>{
    attempt=receipt=outcome=undefined;
    jobState('');
    collect.removeAttribute('aria-busy');
    if(gateway){
     box.hidden=fields.logSource!=='osmu';
     gateway.hidden=!box.hidden;
    }
    const custom=fields.osmuTime==='自定义',date=chosen();
    const start=precise(fields.osmuFrom),end=precise(fields.osmuTo),valid=start&&end&&start<end;
    box.querySelector('[data-custom]').hidden=!custom;
    box.querySelector('.ia-incident').textContent=date?date.source+' · '+date.label+' '+date.time+
     (start!==date.from||end!==date.to?'，采集范围已手动修改。':date.range?'，沿用原时段，可修改。':'，前后各取 1 小时，可修改。'):
     valid?'将按手动填写的时间段采集。':candidates.length?'单据中有多个时间，请选择发生时间或手动填写起止时间。':'未识别到明确的发生时间，请填写起止时间或选择最近时段。';
    alert.textContent=!environments.length?'未读取到可用的容器环境，可跳过日志继续分析。':
     custom&&start&&end&&!valid?'结束时间须晚于开始时间。':'';
    missing=!environments.length?'unavailable':!services.length?(repositoryScope?'repositories':'services'):
     services.length>80?'limit':!fields.osmuEnv?'environment':
     !body.branch?'branch':custom&&!valid?'time':'';
    const reason={unavailable:'没有可用的容器环境',services:'未选择服务',environment:'未选择容器环境',
     repositories:'本次分析范围内没有模块关联仓库',limit:'采集服务超过 80 个',
     branch:'未填写目标分支',time:start&&end?'结束时间须晚于开始时间':'未设置完整采集时段'}[missing];
    collect.disabled=!!missing;
    if(missing)collect.title=reason;
    else collect.removeAttribute('title');
    note.textContent=missing?(missing==='branch'?reason:reason+'，直接生成方案将跳过日志。'):
     background?'点击「生成修复方案」后，后台将依次采集 '+services.length+' 个服务的日志，再自动分析。可在「解决任务」查看进度。代码和日志分别保存在任务目录的 code/ 和 logs/ 下。':
     '点击「生成修复方案」时，从 OSMU 自动采集'+(repositoryScope?'以上 ':'上方勾选的 ')+services.length+' 个服务的日志。也可提前采集。';
    collect.textContent='立即采集';
    progress([]);
    if(!repositoryScope&&!services.length)status.textContent='请先勾选上方服务';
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

   const open=()=>box.isConnected&&(box.closest('dialog')?.open??true);
   const current=task=>open()&&tasks.get(ticket.id)===task;
   async function observe(task){
    const {target,selection}=task;
    const done=()=>{
     delete node.dataset.logPending;
     collect.removeAttribute('aria-busy');
     collect.disabled=false;collect.textContent='重新采集';
     note.textContent=body.materials.logId?'已完成采集，本次分析将使用下方可用的摘要。':'未获取摘要，生成方案时不会自动重采。';
    };
    outcome={logSkip:'unknown'};
    node.dataset.logPending='';collect.disabled=true;collect.setAttribute('aria-busy','true');
    note.textContent='正在提交采集任务。';
    status.textContent='正在提交采集任务…';collect.textContent='正在提交…';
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
      // Only refer to a validated terminal job. The server derives each service's outcome.
      if(job.status==='interrupted'||job.status==='finished'){
       outcome={osmuJobId:job.id};
       jobState(job.status);
      }
      if(job.status==='interrupted'){status.textContent='采集已中断，可继续分析';break;}
      if(job.status==='finished'){
       const ready=job.items.filter(item=>item.state==='downloaded'&&item.summary).length;
       if(!ready){status.textContent='没有可用摘要，可继续分析';break;}
       note.textContent='已完成采集，正在获取脱敏摘要。';
       status.textContent=collect.textContent='正在获取摘要…';
       if(!task.summary){
        task.summaryAt=Date.now();
        task.summary=request(api+'/osmu/summary','POST',{...target,jobId:job.id});
       }
       const {logId,log}=await task.summary;
       if(!current(task))return;
       body.materials.logId=logId;
       receipt={logId,jobId:job.id,target,at:task.summaryAt};
       node.querySelector('[data-summary]').innerHTML=logMarkup(log,false);
       status.textContent='已获取 '+ready+' / '+services.length+' 个服务摘要 · 15 分钟内有效';
       break;
      }
      if(!['queued','running'].includes(job.status))throw Error('无法确认采集进度，请核对采集记录。');
      const completed=job.items.filter(item=>['downloaded','failed','skipped'].includes(item.state)).length;
      const waiting=job.status==='queued';
      note.textContent=waiting?'任务排队中，轮到后自动开始。':'正在从 OSMU 采集日志。';
      status.textContent=waiting?'排队中':'正在采集服务日志…';
      collect.textContent=waiting?'排队中':'采集中 '+completed+' / '+services.length;
      jobState(job.status);
      await new Promise(resolve=>node.ownerDocument.defaultView.setTimeout(resolve,1000));
      if(!current(task))return;
      job=await request('/api/osmu/jobs/'+encodeURIComponent(job.id));
     }
    }catch(e){
     if(!current(task))return;
     if(!outcome.osmuJobId)jobState('');
     alert.textContent=e.message;status.textContent='未获取摘要，可继续分析';
    }finally{
     if(current(task)){done();tasks.delete(ticket.id);}
    }
   }
   function options(automatic){
    const selection={environmentId:Number(fields.osmuEnv),...collectionRange(ranges.indexOf(fields.osmuTime),precise(fields.osmuFrom),precise(fields.osmuTo))};
    const inferred=automatic&&linked?.id===selection.environmentId&&
     (!!repositoryScope||JSON.stringify(services)===JSON.stringify(data.available));
    return {selection,...(inferred?{autoCollect:true}:{})};
   }
   function start(automatic){
    if(!open()||collect.disabled||box.hidden||tasks.has(ticket.id))return;
    if(!automatic)clear();
    const settings=options(automatic);
    // The server derives service names again and verifies the current module.
    const target={...body,materials:{services:body.materials.services},...(repositoryScope?{repositoryScope}:{})};
    const task={scope,services,target,selection:settings.selection,fields:{...fields},started:request(api+'/osmu','POST',{...target,...settings})};
    tasks.set(ticket.id,task);
    attempt=observe(task);
    return attempt;
   }
   collect.onclick=()=>start(false);
   const task=tasks.get(ticket.id);
   if(task&&task.scope===scope&&task.selection.environmentId===Number(fields.osmuEnv)&&JSON.stringify(task.services)===JSON.stringify(services)){
    attempt=observe(task);
   }else tasks.delete(ticket.id);
   // Long batches can outlive the 15-minute receipt. Re-read only the
   // finished local job, with the original ticket and repository scope.
   async function renew(){
    if(!receipt||body.materials.logId!==receipt.logId||Date.now()-receipt.at<14*60_000)return;
    const prior=receipt,{target,jobId}=prior;
    const valid=()=>open()&&receipt===prior&&body.materials.logId===prior.logId;
    try{
     const {logId}=await request(api+'/osmu/summary','POST',{...target,jobId});
     if(!valid())return;
     body.materials.logId=logId;
     receipt={target,jobId,logId,at:Date.now()};
    }catch(e){
     if(!valid())return;
     delete body.materials.logId;
     note.textContent='摘要已失效，生成方案时不会自动重采。';
     node.querySelector('[data-summary]').replaceChildren();
     alert.textContent=e.message;status.textContent='未获取摘要，可继续分析';
    }
   }
   // A failed attempt or a deliberately removed summary counts too.
   // Only a new scope or an explicit retry starts another job.
   function removed(){
    outcome={logSkip:'removed'};
    note.textContent='摘要已移除。如需使用日志，请先重新采集。';
    collect.textContent='重新采集';
   }
   function result(){
    if(background){
     const pending=tasks.get(ticket.id);
     // observe() validates the response before publishing latest. An accepted
     // manual job belongs to the run even while its next progress GET is pending.
     if(pending?.latest&&current(pending))return {osmu:{jobId:pending.latest.id}};
     if(!attempt&&!outcome&&!missing&&!box.hidden)return {osmu:options(true)};
    }
    return outcome||(missing&&missing!=='branch'?{logSkip:missing}:undefined);
   }
   return {
    background,renew,removed,repositoryScope,result,
    collect(){
     const work=background?undefined:attempt||(!outcome&&!body.materials.logId&&start(true));
     return {work,started:tasks.get(ticket.id)?.started};
    },
    submitted:()=>tasks.delete(ticket.id)
   };
  }
  return {defaults,forget,attach,pending:()=>tasks.has(ticket.id)};
 };
}
