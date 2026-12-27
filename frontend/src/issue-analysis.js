import {createIssueOsmu} from './issue-osmu.js';
import {createLogUpload} from './issue-log-upload.js';

const api='/api/issues/analysis';
const capabilities=[
 ['repository','仓内知识','逐仓读取','核对目标分支后','从每个分析仓的 AGENTS.md 查找相关业务文档。缺少入口时仍检查该仓的代码和测试。'],
 ['knowledge','知识中心','自动检索','已关联补充资料时','按服务和版本补充跨仓规范、现场手册和历史案例。仓内文档无需重复上传。'],
 ['logs','服务日志','自动采集','仅本次分析','点击“生成修复方案”时，按本次分析的模块关联仓库名转小写采集服务日志，或上传本地日志。分析只使用统计摘要。']
];
const checked=active=>active?'checked':'';
const button=(action,label,style='',attrs='')=>`<button type="button" class="kc-btn ${style}" data-ia="${action}" ${attrs}>${label}</button>`;
const selected=(el,selector)=>[...el.querySelectorAll(selector+':checked')].map(n=>n.value);
const emptyScope=()=>({service:'',repositories:[],documents:[],folders:[]});

export function createAnalysis({root,context,esc,request,icon}){
 const location=root.ownerDocument.defaultView.location;
 const active=()=>['#/runs/analysis','#/runs/preview'].includes(location.hash);
 const previewing=()=>location.hash==='#/runs/preview';
 const controls=new WeakMap();
 const preparing=new WeakMap();
 const choices=(values,current)=>values.map(([id,label])=>`<option value="${esc(id)}" ${id===current?'selected':''}>${esc(label)}</option>`).join('');
 let settings,ticketId='',moduleName='';
 const page=()=>'<div class="kc-panel ia" id="ia-panel" role="region" aria-label="分析能力">正在读取分析设置…</div>';
 const select=(values,current,attrs)=>`<select ${attrs}>${choices(values,current)}</select>`;
 const osmuFor=createIssueOsmu({api,request,esc,select});
 async function show(){
  const panel=root.querySelector('#ia-panel');
  if(!panel)return;
  if(previewing()){
   const {rows}=context();
   if(!rows.length){panel.textContent='暂无本地单据。';return;}
   panel.innerHTML=`<div class="ia-line"><h2>预览分析资料</h2>${button('settings','返回分析能力','quiet')}</div>
    ${select(rows.map(t=>[t.id,t.id+' · '+t.title]),ticketId,'aria-label="选择分析问题单" id="ia-ticket"')}
    <p>按单据已保存的模块与目标分支预览，不创建任务。仓内资料在拉取并校验分支后读取。</p><div data-material></div>`;
   const picker=panel.querySelector('#ia-ticket');
   picker.onchange=()=>{
    ticketId=picker.value;
    const t=rows.find(row=>row.id===ticketId);
    mount(panel.querySelector('[data-material]'),t,true);
   };
   picker.onchange();return;
  }
  try{
   const result=await request(api);
   if(!panel.isConnected)return;
   settings=result;
   const {cards}=context();
   panel.innerHTML=`<h2>分析能力</h2><p>只在分析问题时使用。调整设置不会触发重新识别或改变已有方案。</p>
   ${capabilities.map(([key,title,mode,when,description])=>`<section class="ia-cap">
    <div><strong>${title}</strong><span>${mode}</span><small>${when}</small></div>
    <p>${description}${key==='logs'&&!result.logConfigured?' 未配置远端日志源时可上传本地日志。':''}</p>
    <label><input type="checkbox" data-provider="${key}" ${checked(result.options[key])}>${key==='logs'?'允许按单获取':'启用'}</label></section>`).join('')}
   <div class="ia-line ia-choose"><strong>模块资料</strong>
    ${cards.length?select(cards.map(c=>[c.name,c.name+' · '+c.repos.length+' 个关联仓']),moduleName,'id="ia-module" aria-label="选择业务模块"')+button('sources','查看与关联资料'):'请先在识别配置中保存模块映射。'}</div>
   <div class="ia-line ia-actions"><span role="status"></span>${button('preview','预览分析资料')}${button('save','保存能力设置','primary','disabled')}</div>`;
   panel.onchange=()=>{
    panel.querySelector('[data-ia=save]').disabled=capabilities.every(([key])=>panel.querySelector('[data-provider='+key+']').checked===settings.options[key]);
    panel.querySelector('[role=status]').textContent='';
   };
  }catch(e){panel.innerHTML=esc(e.message)+' '+button('reload','重试');}
 }
 async function sources(){
  const d=root.querySelector('#ixdialog');
  moduleName=root.querySelector('#ia-module').value;
  const card=context().cards.find(c=>c.name===moduleName);
  const name=moduleName;
  d.innerHTML=`<div class="ia ia-sources"><div class="ia-line"><h2 id="ixhead">${esc(name)} · 分析资料</h2>${button('close','关闭','quiet')}</div>
   <h3>仓内知识</h3><p>分析时逐仓读取目标分支的 AGENTS.md，按问题查阅其中的链接。</p>
   ${card.repos.map(repo=>`<div class="ia-line ia-repo"><b>${esc(repo)}</b><small>${settings.options.repository?'待分析时检查':'已停用'}</small></div>`).join('')||'<p>尚未关联仓库，分析时可手动指定。</p>'}
   <div id="ia-library">正在读取知识中心…</div><div role="status"></div></div>`;
  d.oncancel=null;d.showModal();
  const library=d.querySelector('#ia-library');
  const data=await request('/api/knowledge');
  if(!library.isConnected)return;
  const folders=data.folders,docs=data.documents.filter(doc=>doc.status==='ready');
  const path=id=>{
   const names=[],seen=new Set();
   while(id&&!seen.has(id)){
    seen.add(id);
    const folder=folders.find(f=>f.id===id);
    if(!folder)break;
    names.unshift(folder.name);id=folder.parentId;
   }
   return names.join(' / ');
  };
  const scoped=settings.bindings.find(m=>m.moduleName===name)?.scopes||[];
  const scopes=[scoped.find(s=>!s.service)||emptyScope(),...scoped.filter(s=>s.service)];
  const scope=(s,first=false)=>`<details class="ia-scope" ${first?'open':''}>
   <summary>${esc(s.service||'模块通用')}<small>${esc(s.repositories.join('、'))}</small></summary>
   ${first?'':`<div class="ia-line"><label>服务 <input data-name maxlength="100" placeholder="服务名称" value="${esc(s.service)}"></label>${button('remove','移除服务','quiet')}</div>
    <div class="ia-line">关联仓库 ${card.repos.map(repo=>`<label><input type="checkbox" data-repo value="${esc(repo)}" ${checked(s.repositories.includes(repo))}>${esc(repo)}</label>`).join('')}</div>`}
   <input class="ia-filter" type="search" placeholder="搜索目录或文档" aria-label="搜索目录或文档">
   <div class="ia-items">${folders.map(f=>`<label><input type="checkbox" data-folder value="${esc(f.id)}" ${checked(s.folders.includes(f.id))}>关联整个目录 · ${esc(path(f.id))}</label>`).join('')}
    ${docs.map(doc=>`<div><label><input type="checkbox" data-doc value="${esc(doc.id)}" ${checked(s.documents.includes(doc.id))}>${esc(doc.name)} <small>${esc(path(doc.folderId))}</small></label>${button('read','预览','quiet')}</div>`).join('')||'<p>知识中心暂无可用文档。</p>'}</div></details>`;
  library.innerHTML=`<details class="ia-extra"><summary>知识中心 · 服务与补充资料</summary>
   <p>模块通用资料对该模块的所有仓库生效。每个服务可关联多个仓库，用于筛选知识中心资料。自动采集使用模块关联仓库名。名称或目录带有 27A、27B 等版本的资料仅在对应版本使用。</p>
   <div class="ia-scopes">${scopes.map((s,i)=>scope(s,i===0)).join('')}</div>
   ${card.repos.length?button('add','＋ 添加服务','quiet'):''}</details>
   <div class="ia-line ia-actions">${button('bind','保存补充资料','primary','disabled')}</div>`;
  const save=library.querySelector('[data-ia=bind]');
  library.onchange=()=>{save.disabled=false;};
  library.oninput=e=>{
   if(!e.target.matches('.ia-filter'))return;
   const term=e.target.value.trim().toLowerCase();
   for(const item of e.target.nextElementSibling.children)item.hidden=!item.textContent.toLowerCase().includes(term);
  };
  library.querySelector('[data-ia=add]')?.addEventListener('click',()=>{
   library.querySelector('.ia-scopes').insertAdjacentHTML('beforeend',scope(emptyScope()));
   const last=library.querySelector('.ia-scope:last-child');
   last.open=true;last.querySelector('[data-name]').focus();save.disabled=false;
  });
 }
 function knowledgeMarkup({knowledgeStatus,knowledge=[]}){
  return `<div class="ia-line"><b>知识中心</b><span>${esc(knowledgeStatus)}</span></div>
   ${knowledge.map(d=>`<details><summary>${esc(d.name)} · ${esc(d.location)} <small>${esc(d.service)}</small></summary><p>${esc(d.excerpt)}</p></details>`).join('')}`;
 }
 function markup(data,branch,availableRepos=[],scope='',snapshot=false,collect=false,upload=false){
  const {services=[],log,available=[]}=data;
  const separate=(collect||upload)&&Array.isArray(data.osmuServices);
  // Keep the gateway in the source preview and on servers without local uploads.
  const gateway=!snapshot&&!upload&&data.canFetch;
  const rows=snapshot?data.repositories:!data.repositoryEnabled?[]:availableRepos.filter(r=>!scope||scope===r).map(repository=>{
   const prior=data.previous?.find(r=>r.repository===repository);
   return prior?{...prior,summary:'上次分析 · '+prior.summary}:{repository,summary:'待校验分支后读取 AGENTS.md',refs:[]};
  });
  return `<div class="ia-line"><strong>${snapshot?'本次分析资料':'分析资料'}</strong><span>${esc(data.moduleName)} · ${esc(data.version||'版本待确认')}</span></div>
   <div class="ia-line"><b>仓内知识 <small>目标分支 · ${esc(branch||'待填写')}</small></b>
    ${availableRepos.length>1&&!snapshot?select([['','全部关联仓'],...availableRepos.map(r=>[r,'仅 '+r])],scope,'data-scope aria-label="预览范围"'):''}
    <small>${data.repositoryEnabled?rows.length?rows.length+' 个仓':'请先指定代码仓':'已停用'}</small></div>
   ${rows.map(r=>{
    const summary=`${esc(r.repository)} <small title="${esc(r.revision||'')}">${r.revision?esc(r.revision.slice(0,9))+' · ':''}${esc(r.summary)}</small>`;
    const note=!snapshot&&r.revision?'<p>仅供参考。新任务会重新校验分支并读取资料。</p>':'';
    if(!r.refs.length)return `<div class="ia-status">${summary}${note}</div>`;
    return `<details><summary>${summary}</summary>${note}
     ${r.refs.map(ref=>`<p><b>${esc(ref.location)}</b>　${esc(ref.excerpt)}</p>`).join('')}</details>`;
   }).join('')}
   ${rows.length>1?'<p>分析范围覆盖上列仓库，修复只改一个仓。涉及多仓联改时需拆分。</p>':''}
   ${snapshot?`<div class="ia-line"><b>关联服务</b>${esc(services.join('、')||'仅模块通用')}</div>`:
   `<div class="ia-line"><b>补充资料</b><small>${separate?'仅筛选知识中心资料':'按服务筛选知识中心和日志'}</small></div>
    <div class="ia-line ia-services">${available.map(s=>`<label><input type="checkbox" data-service value="${esc(s)}" ${checked(services.includes(s))}>${esc(s)}</label>`).join('')||'未关联服务，仅检索模块通用资料。'}</div>`}
   <div data-knowledge-preview>${knowledgeMarkup(data)}</div>
   <div class="ia-line"><b>服务日志</b><span data-log-status role="status">${upload?'':esc(data.logStatus)}</span>
    ${collect&&gateway?`<label>日志来源${select([['osmu','OSMU'],['gateway','日志网关']],'osmu','data-evidence="logSource"')}</label>`:''}</div>
   ${upload?`<div class="ia-log-modes" role="group" aria-label="如何提供服务日志">
    <button type="button" data-log-mode="osmu" aria-pressed="true">自动采集</button>
    <button type="button" data-log-mode="upload" aria-pressed="false">上传本地日志</button></div>
    <div class="ia-upload" hidden></div>`:''}
   ${collect||upload?'<div class="ia-osmu"></div>':''}
   ${gateway&&(services.length||collect)?`<div class="ia-line ia-log" data-gateway>
     <label>环境${select([['集成环境','集成环境'],['测试环境','测试环境']],log?.environment,'data-env')}</label>
     <label>服务${select(services.map(s=>[s,s]),log?.service,'data-log-service')}</label>
     <label>时间范围${select([5,15].map(v=>[v,'故障前后 '+v+' 分钟']),log?.minutes,'data-window')}</label>
     ${button('fetch',log?'重新获取':'获取日志','',services.length?'':'disabled')}</div>`:''}
   <div data-summary>${log?logMarkup(log,snapshot):''}</div>`;
 }
 function logMarkup(log,snapshot){
  if(log.source==='upload')return `<p>本地日志 · 已处理 ${esc(log.files)} 个文件${log.skipped?'，跳过 '+esc(log.skipped)+' 个文件':''}<br>${esc(log.summary)}</p>`;
  const time=log.source==='osmu'?'OSMU · '+log.start+' 至 '+log.end:'故障前后 '+log.minutes+' 分钟';
  return `<p>${esc(log.service)} · ${esc(log.environment)} · ${esc(time)}<br>${esc(log.summary)}</p>${snapshot?'':button('clear','移除摘要','quiet')}`;
 }
 const snapshot=(data,branch)=>data?`<details class="ia ia-snapshot"><summary>本次分析资料 · ${data.repositories.length} 个仓 · ${data.knowledge.length} 条补充资料${data.log?' · 含日志摘要':''}</summary>${markup(data,branch,[],'',true)}</details>`:'';
 function mount(node,t,preview=false,environments){
  const form=node.closest('.fxitem');
  const repos=context().moduleRepos(t).map(r=>r.name);
  let version=0,scope='',timer;
  const state={mode:'osmu'},osmu=form&&!preview?osmuFor(t,node):null;
  const upload=osmu&&createLogUpload({api,request,esc,icon});
  controls.set(node,state);
  const reset=()=>{
   if(state.body)osmu?.forget();
   delete node.dataset.logPending;node.removeAttribute('aria-busy');
   const single=form?.querySelector('[name=repo]');
   const branch=form?form.querySelector('[name=branch]').value.trim():context().targetFor(t).branch;
   const repositories=single?[single.value.trim()].filter(Boolean):scope?[scope]:repos;
   state.body={id:t.id,branch,repositories};
  };
  const current=i=>node.isConnected&&controls.get(node)===state&&version===i;
  function reload(focus){
   clearTimeout(timer);timer=undefined;
   state.osmu=state.gateway=state.upload=state.uploadId=undefined;
   upload?.clearReceipt();
   state.loading=load(focus);
   return state.loading;
  }
  async function load(focus){
   const i=++version;
   delete node.dataset.logPending;
   if(!t.module?.name||t.module.name==='无法确定'){node.removeAttribute('aria-busy');node.textContent='业务模块待复核，暂不检索知识或获取日志。';return;}
   const {body}=state;
   if(osmu?.pending())node.dataset.logPending='';
   node.setAttribute('aria-busy','true');
   node.innerHTML='正在预览分析资料…';
   try{
    let data=await request(api+'/preview','POST',body);
    if(!current(i))return;
    if(osmu&&data.canCollect&&!body.materials){
     const services=osmu.defaults(body,data);
     body.materials={services};
     // An older server may use the entire selection for both knowledge and logs.
     if(JSON.stringify(data.services)!==JSON.stringify(services)){
      data=await request(api+'/preview','POST',body);
      if(!current(i))return;
     }
    }
    const collect=!!(osmu&&data.canCollect);
    const local=!!(upload&&data.canUpload);
    if(local)body.materials??={services:data.services||[]};
    const items=collect?await environments(i>1):[];
    if(!current(i))return;
    delete node.dataset.logPending;
    node.innerHTML=markup(data,body.branch,preview?repos:body.repositories,scope,false,collect,local);
    if(collect)state.osmu=osmu.attach(body,data,items,clear,logMarkup);
    else osmu?.forget();
    if(local){
     state.upload=upload;
     const box=node.querySelector('.ia-upload');
     upload.attach(box);
     box.addEventListener('logselectionchange',()=>{state.uploadId=undefined;});
     if(!collect)node.querySelector('.ia-osmu').innerHTML='<p>没有可用的容器环境，直接生成方案将跳过日志。也可以上传本地日志。</p>';
     showMode();
    }else state.mode='osmu';
    if(!preview)node.querySelector('[data-scope]')?.remove();
    if(focus)node.querySelectorAll('[data-service]').forEach(el=>{if(el.value===focus)el.focus({preventScroll:true});});
   }catch(e){
    if(!current(i))return;
    delete node.dataset.logPending;
    node.innerHTML=esc(e.message)+' '+button('retry','重试');
   }
   finally{if(current(i))node.removeAttribute('aria-busy');}
  }
  state.reset=({environmentChanged=false}={})=>{
   // A different environment invalidates the log receipt, but the knowledge filter still applies.
   const services=environmentChanged&&state.body.materials?.services;
   clearTimeout(timer);version++;reset();
   if(services)state.body.materials={services};
   node.setAttribute('aria-busy','true');
   node.textContent='分析范围已更新';
   timer=setTimeout(()=>{if(current(version))void reload();},300);
  };
  // A submit can beat the debounced branch/repository preview.
  state.ready=()=>timer?reload():state.loading;
  function showMode(){
   const local=state.mode==='upload';
   for(const btn of node.querySelectorAll('[data-log-mode]'))btn.setAttribute('aria-pressed',String(btn.dataset.logMode===state.mode));
   node.querySelector('.ia-osmu').hidden=local;
   node.querySelector('.ia-upload').hidden=!local;
   node.querySelector('[data-log-status]').hidden=local;
   node.querySelector('[data-summary]').hidden=local;
  }
  // The manual collection can finish while the upload tab is selected. Keep
  // its receipt separate, so toggling back never starts a duplicate job.
  state.submitUpload=async()=>{
   const i=version,box=node.querySelector('.ia-upload');
   state.uploadId=undefined;
   try{
    const {logId}=await upload.submit(state.body);
    if(!current(i))return false;
    state.uploadId=logId;
    return true;
   }catch{
    if(current(i))box.scrollIntoView?.({block:'center'});
    return false;
   }
  };
  function clear(){
   delete node.dataset.logPending;
   state.gateway=undefined;
   version++;
   if(state.body.materials)delete state.body.materials.logId;
   node.querySelector('[data-summary]').replaceChildren();
   const fetch=node.querySelector('[data-ia=fetch]');
   if(fetch){fetch.disabled=!selected(node,'[data-service]').length;fetch.textContent='获取日志';}
   node.querySelector('[data-log-status]').textContent=state.upload?'':'未获取';
   osmu?.forget();
  }
  // Replacing the collector here would discard a running job or its receipt.
  async function refreshKnowledge(services){
   const {body}=state,slot=node.querySelector('[data-knowledge-preview]');
   body.materials.services=services;
   state.uploadId=undefined;
   const active=()=>slot.isConnected&&body.materials.services===services;
   slot.textContent='正在预览分析资料…';
   try{
    const data=await request(api+'/preview','POST',{...body,materials:{services}});
    if(active())slot.innerHTML=knowledgeMarkup(data);
   }catch(error){if(active())slot.textContent=error.message;}
  }
  node.onchange=e=>{
   if(e.target.matches('[data-scope]')){scope=e.target.value;reset();void reload();}
   else if(e.target.matches('[data-service]')){
    const services=selected(node,'[data-service]');
    if(state.osmu?.repositoryScope){
     state.loading=refreshKnowledge(services);
     return;
    }
    osmu?.forget();
    state.body.materials={services};
    void reload(e.target.value);
   }else if(e.target.closest('[data-gateway]'))clear();
  };
  node.onclick=e=>{
   const mode=e.target.closest('[data-log-mode]')?.dataset.logMode;
   if(mode&&state.upload&&mode!==state.mode){
    state.mode=mode;
    showMode();
    return;
   }
   const btn=e.target.closest('[data-ia]');
   if(!btn)return;
   if(btn.dataset.ia==='retry')return reload();
   if(btn.dataset.ia==='clear'){
    clear();
    if(!node.querySelector('.ia-osmu')?.hidden)state.osmu?.removed();
    return;
   }
   if(btn.dataset.ia!=='fetch')return;
   clear();
   state.gateway=fetchLogs(btn);
  };
  async function fetchLogs(btn){
   const status=node.querySelector('[data-log-status]');
   const i=++version;
   state.body.materials={services:selected(node,'[data-service]')};
   const selection={service:node.querySelector('[data-log-service]').value,environment:node.querySelector('[data-env]').value,minutes:Number(node.querySelector('[data-window]').value)};
   node.dataset.logPending='';status.textContent='正在获取日志摘要…';btn.disabled=true;
   try{
    const {log,logId}=await request(api+'/logs','POST',{...state.body,selection});
    if(!current(i))return;
    state.body.materials.logId=logId;
    status.textContent='已获取摘要 · 15 分钟内有效';
    node.querySelector('[data-summary]').innerHTML=logMarkup(log,false);btn.textContent='重新获取';
   }catch(error){if(current(i))status.textContent=error.message;}
   finally{if(current(i)){delete node.dataset.logPending;btn.disabled=false;}}
  }
  reset();
  return reload();
 }
 function refresh(section,options){controls.get(section.querySelector('[data-material]'))?.reset(options);}
 function choice(section){
  const state=controls.get(section.querySelector('[data-material]'));
  const selected=state?.body.materials;
  if(!state?.upload&&!state?.osmu?.background)return selected;
  if(state.mode==='upload')return {services:selected.services,...(state.uploadId?{logId:state.uploadId}:{})};
  if(selected.logId)return selected;
  // The server derives service names from the submitted repository scope.
  return {...selected,...(state.osmu?.result()||{logSkip:'unavailable'})};
 }
 function submitted(form){
  for(const node of form.querySelectorAll('[data-material]')){
   const state=controls.get(node);
   if(state?.mode==='osmu'&&state.osmu?.background)state.osmu.submitted();
  }
 }
 async function prepare(form,targets){
  const items=[...form.querySelectorAll('.fxitem')];
  let environments;
  // Share the initial lookup across tickets, but recheck availability on a new preview.
  const list=refresh=>{
   if(refresh||!environments)environments=request('/api/osmu/environments').then(result=>result.items).catch(()=>[]);
   return environments;
  };
  async function next(){
   while(form.isConnected&&items.length){
    const section=items.shift(),ticket=targets.find(t=>t.id===section.dataset.id);
    await mount(section.querySelector('[data-material]'),ticket,false,list);
   }
  }
  const ready=Promise.all([next(),next()]);
  preparing.set(form,ready);
  try{await ready;}finally{preparing.delete(form);}
 }
 function collectForPlan(form,onCollect){
  const pending=preparing.get(form);
  const nodes=[...form.querySelectorAll('[data-material]')];
  if(!pending&&!form.querySelector('.ia-osmu,[data-log-pending],[data-material][aria-busy]')&&
    !nodes.some(node=>controls.get(node)?.mode==='upload'))return;
  return collect();
  async function collect(){
   await pending;
   await Promise.all(nodes.map(node=>controls.get(node)?.ready()));
   const open=()=>form.isConnected&&(form.closest('dialog')?.open??true);
   if(!open())return false;
   const inProgress=node=>node.hasAttribute('data-log-pending');
   const local=nodes.filter(node=>controls.get(node)?.mode==='upload');
   if(local.some(node=>!controls.get(node).upload?.validate()))return false;
   const automatic=nodes.filter(node=>controls.get(node)?.mode!=='upload');
   // Reuse manual acquisitions even if their ticket has since switched to
   // uploads. Local files always have their own receipt.
   const ordered=automatic.length?[...nodes.filter(inProgress),...automatic.filter(node=>!inProgress(node))]:[];
   const notify=()=>{
    if(!results.length||!open()||!onCollect)return;
    const count=state=>form.querySelectorAll('[data-osmu-state="'+state+'"]').length;
    onCollect('osmu',{running:count('running'),queued:count('queued')});
   };
   const results=[];
   form.addEventListener('osmustatechange',notify);
   try{
    for(const node of ordered){
     if(!open())return false;
     const state=controls.get(node);
     if(state?.osmu?.background&&state.mode==='upload')continue;
     const {work,started}=state?.gateway?{work:state.gateway}:state?.osmu?.collect()??{};
     // A background run only needs the validated ID from a manual start.
     // Older servers still require all observers to finish before submission.
     if(state?.osmu?.background&&!state.gateway){
      if(started)await started.catch(()=>{});
      continue;
     }
     if(!inProgress(node))continue;
     if(!results.length)node.scrollIntoView?.({block:'nearest'});
     results.push(work);
     notify();
     // Keep POSTs in order. Only the server schedules execution across both
     // entry points. Each observer handles its own rejection and summary.
     if(started)await started.catch(()=>{});
    }
    await Promise.all(results);
   }finally{
    form.removeEventListener('osmustatechange',notify);
   }
   // Upload after slow OSMU jobs so that a receipt is still valid at submission.
   for(const node of local){
    if(!open())return false;
    onCollect?.('upload');
    if(!await controls.get(node).submitUpload())return false;
   }
   if(open())await Promise.all(automatic.map(node=>controls.get(node)?.osmu?.renew()));
  }
 }
 root.addEventListener('input',e=>{
  if(e.target.matches('.fxitem [name=branch],.fxitem [name=repo]'))refresh(e.target.closest('.fxitem'));
 });
 root.addEventListener('click',async e=>{
  const btn=e.target.closest('[data-ia]');
  if(!btn||btn.closest('[data-material]'))return;
  const action=btn.dataset.ia,panel=root.querySelector('#ia-panel'),d=root.querySelector('#ixdialog');
  if(action==='settings'||action==='preview'){location.hash=action==='preview'?'#/runs/preview':'#/runs/analysis';return;}
  if(action==='reload')return show();
  if(action==='close')return d.close();
  const message=()=>root.querySelector('dialog[open] .ia-sources [role=status]')||panel?.querySelector('[role=status]');
  btn.disabled=true;
  try{
   if(action==='sources')await sources();
   if(action==='save'){
    const body=Object.fromEntries([...panel.querySelectorAll('[data-provider]')].map(n=>[n.dataset.provider,n.checked]));
    settings=await request(api,'PUT',body);
    panel.querySelector('[role=status]').textContent='能力设置已保存';
   }
   if(action==='read'){
    const item=btn.parentNode;
    if(item.querySelector('p'))item.querySelector('p').remove();
    else{
     const doc=await request('/api/knowledge/documents/'+encodeURIComponent(item.querySelector('[data-doc]').value));
     if(doc.status!=='ready')throw Error('文档已不可用');
     const p=item.ownerDocument.createElement('p');p.textContent=doc.sections[0]?.text.slice(0,360)||'无正文';item.append(p);
    }
   }
   if(action==='remove'){btn.closest('.ia-scope').remove();d.querySelector('[data-ia=bind]').disabled=false;}
   if(action==='bind'){
    const scopes=[...d.querySelectorAll('.ia-scope')].map(n=>({service:n.querySelector('[data-name]')?.value.trim()||'',
     repositories:selected(n,'[data-repo]'),folders:selected(n,'[data-folder]'),documents:selected(n,'[data-doc]')}));
    if(scopes.slice(1).some(s=>!s.service||!s.repositories.length)||new Set(scopes.map(s=>s.service)).size!==scopes.length)throw Error('请填写不重复的服务名称，并为每个服务至少关联一个仓库。');
    settings=await request(api+'/bindings','PUT',{moduleName,scopes});
    d.close();panel.querySelector('[role=status]').textContent='已保存 '+moduleName+' 的补充资料';
   }
  }catch(error){
   if(action==='sources')d.querySelector('#ia-library')?.replaceChildren();
   const status=message();if(status)status.textContent=error.message;
  }finally{
   btn.disabled=action==='save'&&capabilities.every(([key])=>panel.querySelector('[data-provider='+key+']').checked===settings.options[key]);
  }
 });
 return {page,show,active,prepare,collectForPlan,refresh,choice,submitted,snapshot};
}
