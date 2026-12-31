import {localVersion} from '../../shared/issue-version.ts';
import {icon,safe} from './issue-retrospective-controls.js';
import {showActivity} from './issue-retrospective-activity.js';

const button=(key,label,glyph='',css='btn',attrs='')=>`<button type="button" data-act="${key}" class="${css}" ${attrs}>${icon(glyph)}${label}</button>`;

const sourcePattern=/^https?:\/\/(?:codehub(?:-[a-z]+){0,2}|[a-z0-9-]+\.codehub)\.huawei\.com\/([a-z0-9][\w.-]*(?:\/[a-z0-9][\w.-]*)+?)\/(?:-\/)?merge_requests\/([1-9]\d{0,11})(?:\/diffs)?\/?(?:[?#][^\s]*)?$/i;
const kindIcon={'补充排查规则':'rules','补充知识':'book','改善检索':'search','保留待核实项':'help'};
const summary=plan=>[plan?.cause,plan?.solution].filter(Boolean).join('\n')||'仅总结提供的修复材料，无法判断原分析是否有误。';
const edited=f=>f.text!==f.draft;
const singleLine=(text,max)=>text.trim().length>=2&&text.trim().length<=max&&!/[\r\n\t]/.test(text.trim());

const compact=value=>value.trim().replace(/\s+/g,' ');
const sensitive=value=>/(?:密码|令牌|token|password)\s*[:=：]/i.test(value);

// Only retain in-flight work and unsaved source material for this page.
// Never persist MR links or free text in browser storage.
const reviews=new WeakMap();
openRetrospective.forget=(id,doc=document)=>reviews.get(doc)?.delete(id);
export function openRetrospective(ticket,{lastStep=false,onFinish,onLibrary,onStatus,seq,host=document.body}={}){
 const doc=host.ownerDocument,win=doc.defaultView;
 if(doc.getElementById('iq-retrospective'))return;
 if(!reviews.has(doc))reviews.set(doc,new Map());
 const jobs=reviews.get(doc),saved=jobs.get(ticket.id);
 const sameTask=seq===undefined||seq===(saved?.running?.body.seq??saved?.form?.plan);
 const session=saved&&sameTask?saved:{};
 const dialog=doc.createElement('dialog');
 dialog.id='iq-retrospective';
 dialog.setAttribute('aria-label','AI 复盘');
 dialog.innerHTML=`<div class="frame" tabindex="-1">
  <div class="bar"><div class="between">
   <div class="row crumb">${button('close','返回问题单','left','link rv-back')}<i></i><b id="trail">AI 复盘</b></div>
   <div id="navBack" class="actions"></div>
  </div></div>
  <main>
   <div class="between intro"><div><h1>${safe(ticket.title)}</h1><div class="meta" id="meta"></div></div></div>
   <div id="notice" role="alert"></div><fieldset id="content"></fieldset>
  </main>
  <div role="status" aria-live="polite" id="toast" class="toast" hidden></div>
 </div>`;
 host.append(dialog);
 const get=key=>dialog.querySelector('#'+key);
 const control=key=>dialog.querySelector('[data-act="'+key+'"]');
 const api='/api/issues/'+encodeURIComponent(ticket.id)+'/retrospective';
 const manual={symptom:'',method:'',boundary:'',stage:'问题解决',business:'module',versionScope:'current'};
 let state,record,task=seq,rows=[],index=0,proof=false,mode='',timer,busy=false,sourceForm,initial;
 const visible=()=>rows.filter(f=>!f.duplicate);
 const available=()=>state?.stale?[]:rows.filter(f=>!f.pending);
 const selected=()=>available().filter(f=>f.take);
 const unsaved=()=>rows.some(edited);
 const selectionChanged=()=>rows.some((f,i)=>f.take!==record.findings[i].take);
 const replayed=()=>record?.replay&&!selectionChanged()&&!state.stale;
 const sourceChanged=()=>sourceForm&&Object.keys(initial).some(k=>sourceForm[k]!==initial[k]);
 const customStarted=()=>!!(manual.symptom.trim()||manual.method.trim()||manual.boundary.trim());
 const knownModule=()=>state.module==='无法确定'?'':state.module;
 const moduleName=()=>knownModule()||'模块待确认';
 const businessName=(business,module)=>business==='all'?'全部业务':module?'仅限'+module:'指定模块';
 const businessOptions=note=>`<option value="module">${safe(businessName('module',knownModule()))}</option>
    <option value="all" ${note.business==='all'?'selected':''}>全部业务</option>`;
 const versionField=(note,i)=>`<div data-vrow="${note===manual?'':rows.indexOf(note)}"><label>适用版本
    <select data-vscope ${note===manual?'id="versionScope"':'aria-label="第 '+(i+1)+' 条建议的适用版本"'}>
     <option value="current">仅问题单版本</option><option value="all" ${note.versionScope==='all'?'selected':''}>全部版本</option>
    </select></label></div>`;
 function experienceScope(){
  const chosen=selected();
  // The manual form is required only when no suggestions are selected.
  if(customStarted()||!chosen.length)chosen.push(manual);
  const count=chosen.filter(n=>n.business==='all').length,all=count===chosen.length;
  const module=knownModule()||(all?state.savedScope?.module||'':scopeForm.experienceModule.trim());
  const label=count&&!all?'其中 '+count+' 条适用全部业务':businessName(all?'all':'module',module);
  const versions=chosen.filter(n=>n.versionScope==='all').length;
  const versionLabel=versions===chosen.length?'全部版本':versions?'其中 '+versions+' 条适用全部版本':'';
  return {all,module,label,versionLabel};
 }
 const scopeForm={experienceModule:'',experienceVersion:''};
 const scopeChanged=()=>state&&(
  manual.business==='all'||rows.some(f=>f.take&&f.business==='all')||
  manual.versionScope==='all'||rows.some(f=>f.versionScope==='all')||
  !knownModule()&&scopeForm.experienceModule!==(state.savedScope?.module||'')||
  !state.version&&scopeForm.experienceVersion!==(state.savedScope?.version||''));
 const versionCode=()=>state.version||localVersion(scopeForm.experienceVersion).code;
 const versionName=()=>state.version||'版本待确认';
 const sourceTitle=()=>record.mrs.length?(record.manual?'修复 MR + 正确方案':'修复 MR'):'正确方案 · 人工提供';
 const wheel='<span class="rv-wheel" aria-hidden="true"></span>';
 let handle,poll,waitingForNotes=false;
 const stamp=t=>new Date(t).toLocaleString('sv-SE',{hour12:false});
 const lastFailure=()=>session.failure||state.lastFailure;
 function progress(archived=false){
  const run=archived?record?.activity:session.running;
  if(!run)return;
  screen(archived?'history':'working');
  const {urls,manual,rootCause,seq}=archived?{...record,urls:record.mrs.map(m=>m.url)}:run.body;
  const p=archived?record.plan:run.plan??state.plans.find(row=>row.seq===seq);
  get('meta').insertAdjacentHTML('beforeend','<span id="rvStarted">'+icon('again')+
   (archived?'报告生成于 '+stamp(record.created):'本次开始于 '+stamp(run.start))+'</span>');
  get('retroBranch').innerHTML=icon('branch')+safe(p?.branch||(archived&&record.branch)||state.branch||'未指定分支');
  const field=(label,value)=>value?'<div class="mini">'+label+'</div><p class="usertext">'+safe(value)+'</p>':'';
  get('content').innerHTML=`<section class="panel">
   <div class="rv-state">
    ${archived?icon('check'):wheel}
    <div><div class="row"><h2 role="status">${archived?'本轮执行记录':'正在生成复盘'}</h2><span class="rv-time" id="elapsed"></span></div>
     <p class="rv-caption">${waitingForNotes?'复盘完成后即可确认或补充经验。':''}完成后自动显示结果。返回问题单后，点击「复盘中」可随时查看进度。</p></div>
    <div class="actions">${archived?button('report','返回复盘结果','left'):button('source','返回材料','left')}</div>
   </div>
   <div class="compare rv-inputs">
    <article><h3>${icon('spark')}原分析</h3>
     ${p?'<div class="mini">任务 #'+safe(p.seq)+' · V'+safe(p.revision)+'</div>'+field('原因判断',p.cause)+field('建议方案',p.solution):'<p>未选择原方案，将根据实际修复材料提炼经验。</p>'}
    </article>
    <article><h3>${icon('document')}本次提交的材料</h3>
     ${urls.length?'<div class="mini">修复 MR</div>'+urls.map(url=>{const match=sourcePattern.exec(url);if(!match)return '';const [,repo,no]=match;return '<span class="tag">'+safe(repo)+' !'+safe(no)+'</span>';}).join(''):''}
     ${field('问题根因',rootCause)}${field('正确方案',manual)}
    </article>
   </div>
  </section>`;
  const elapsed=get('elapsed');
  const append=showActivity(get('content').querySelector('section.panel'),run,archived);
  const duration=end=>Math.max(0,Math.floor((end-run.start)/1000))+' 秒';
  if(archived){
   elapsed.textContent='用时 '+duration(Date.parse(record.created));
   return;
  }
  const update=()=>{elapsed.textContent='已用 '+duration(Date.now());};
  run.update=()=>{
   get('rvStarted').innerHTML=icon('again')+'本次开始于 '+stamp(run.start);
   append(run.events);
  };
  update();handle=win.setInterval(update,1000);
 }
 function sourceStatus(){
  const note=get('rvNote'),action=get('rvAction');
  if(session.running){
   note.innerHTML=`<div class="rv-note" role="status">${wheel}<span>复盘中，修改材料不影响本次复盘。</span>${button('progress','查看进度','next','link')}</div>`;
   action.innerHTML=button('close','返回问题单','','btn primary');
  }else if(lastFailure()){
   const failed=lastFailure();
   note.innerHTML='<div class="rv-note rv-error" role="alert">'+stamp(failed.start)+' 发起的复盘失败。'+
    (session.error?'材料已保留。':'')+safe(failed.reason)+'</div>';
   action.innerHTML=(record?button('report','查看上次复盘','','quiet'):'')+button('generate','重新复盘','again','btn primary');
  }else if(record){
   note.innerHTML=`<div class="rv-note" role="status">${icon('check')}<span>复盘已完成，结果基于上次提交的材料。</span>${button('report','查看复盘','next','link')}</div>`;
   action.innerHTML=button('report','查看复盘','','quiet')+button('generate','重新复盘','again','btn primary');
  }else{
   note.replaceChildren();
   action.innerHTML=button('manual','直接填写经验','','quiet')+button('generate','开始复盘','spark','btn primary');
  }
 }
 function showResult(data){
  if(!dialog.open||!dialog.isConnected)return;
  if(data){
   task=waitingForNotes&&seq!==undefined?seq:data.record.plan?.seq??'';
   adopt(data);
   if(session.form)sourceForm=session.form;
  }
  // Completion may update the banner, but never replace fields being edited.
  if(mode==='source')sourceStatus();
  else if(!data)source();
  else if(waitingForNotes)finalStep();
  else report();
  waitingForNotes=false;
 }
 const current=run=>jobs.get(ticket.id)===session&&session.running===run;
 function finishReview(run,data,error='',failure){
  if(!current(run))return;
  win.clearTimeout(run.poll);
  session.running=null;
  session.error=error;
  session.failure=data?null:failure||{start:run.start,reason:error};
  session.previous=run.base.record?.created;
  if(data&&Object.keys(run.submitted).every(key=>run.submitted[key]===session.form[key])){
   session.form=null;
   jobs.delete(ticket.id);
  }
  onStatus?.(data?'done':'failed');
  const receive=session.receive;
  session.receive=null;
  receive?.(data);
 }
 // Only the initial action sends a POST. A single watcher survives dialog
 // changes and reads incremental metadata scoped to this generation.
 function watch(run){
  run.poll=win.setTimeout(async()=>{
   if(!current(run))return;
   const query='?seq='+encodeURIComponent(run.body.seq);
   let data;
   try{
    if(run.incremental){
     const cursor=run.id?'&id='+encodeURIComponent(run.id)+'&after='+run.events.length:'';
     const page=await send('/progress'+query+cursor,'GET');
     if(!current(run))return;
     const next=page.reviewing;
     if(next&&(!run.id||next.id===run.id)&&next.after===run.events.length){
      run.id=next.id;run.start=next.start;
      if(next.events.length){run.events.push(...next.events);run.update?.();}
     }
     if(page.busy||!run.id){run.failures=0;return watch(run);}
    }
    data=await send(query,'GET');
    run.failures=0;
   }catch(e){
    if(!current(run))return;
    if(e.status===404){
     // During a rolling upgrade an older server can still finish the POST.
     if(!run.id)return;
     if(run.incremental){run.incremental=false;return watch(run);}
     return finishReview(run,null,e.message);
    }
    ++run.failures;
    return watch(run);
   }
   if(!current(run))return;
   if(data.busy&&(!data.reviewing||data.reviewing.id===run.id))return watch(run);
   // Edits and replays change the draft revision but retain its generation ID.
   if((data.record?.activity?.id??data.record?.revision)===run.id&&(data.record.plan?.seq??'')===run.body.seq)
    return finishReview(run,data);
   const failed=data.lastFailure?.id===run.id?data.lastFailure:null;
   finishReview(run,null,failed?.reason||'本次未生成新结果，请核对材料后重试。',failed);
  },run.failures?Math.min(30000,3000*run.failures):run.incremental?1000:3000);
 }
 async function startReview(body,repeat,restored){
  if(session.running)return;
  // A direct rerun uses the saved inputs, not any edits in the materials form.
  const submitted=repeat?initial:{...sourceForm};
  // The other tab submitted its own inputs. Keep this tab's unsaved edits separate.
  if(restored&&session.form?.plan===body.seq)sourceForm=session.form;
  const run={body,start:Date.now(),events:[],...restored,base:state,submitted,failures:0,
   incremental:!restored||Array.isArray(restored.events)};
  session.running=run;
  session.form=sourceForm;
  session.error='';session.failure=null;
  session.receive=showResult;
  jobs.set(ticket.id,session);
  progress();onStatus?.('working');
  watch(run);
  if(restored)return;
  let data;
  try{
   data=await send('','POST',body);
   if(!data.record||data.record.revision===body.revision)throw Error('没有收到新的复盘结果，请重新打开核对。');
  }catch(e){
   // The POST response can be lost while the server is still generating.
   if(run.id&&(!e.status||e.status>=500))return;
   return finishReview(run,null,e.message||'生成失败，请检查修复材料。');
  }
  finishReview(run,data);
 }
 function tell(message,temporary=true){
  clearTimeout(timer);
  const toast=get('toast');
  toast.textContent=message;toast.hidden=!message;
  if(temporary&&message)timer=setTimeout(()=>{toast.hidden=true},2700);
 }
 function screen(name){
  if(session.running)session.running.update=null;
  win.clearInterval(handle);mode=name;dialog.scrollTop=0;
  get('trail').textContent=['finish','complete'].includes(mode)?'经验确认':'AI 复盘';
  get('notice').replaceChildren();
  get('meta').innerHTML=`<span>${icon('ticket')}${safe(ticket.id)}</span><span>${safe(moduleName())} · ${safe(versionName())}</span>
   <span id="retroBranch">${icon('branch')}${safe(record?.branch||state.plans.find(p=>p.seq===task)?.branch||state.branch||'未指定分支')}</span>`+
   (mode==='report'?`<span>${icon(record.mrs.length?'merge':'document')}${sourceTitle()}</span>`:'');
  get('navBack').innerHTML=mode==='finish'?button('previous',record?'返回复盘':'返回材料','left'):
   mode==='complete'?button('again','返回核对','left'):mode==='report'?button('source','修改材料','edit')+button('rerun','重新复盘','again','btn primary'):'';
  tell('');
 }
 function confirmation(message,accept,fn){
  if(dialog.querySelector('.prompt[open]'))return;
  const pop=doc.createElement('dialog');
  pop.className='prompt';
  pop.innerHTML=`<p>${safe(message)}</p><div class="actions">${button('no','取消')}${button('yes',accept,'','btn primary')}</div>`;
  dialog.append(pop);pop.onclose=()=>pop.remove();
  pop.querySelector('[data-act=no]').onclick=()=>pop.close();
  pop.querySelector('[data-act=yes]').onclick=()=>{pop.close();fn();};
  pop.showModal();
 }
 function leave(library=false){
  const go=()=>{
   if(!library&&sourceChanged()&&!session.running&&mode!=='complete'&&
      !sensitive(sourceForm.rootCause+sourceForm.solution)&&sourceForm.links.length<=10244){
    session.form=sourceForm;
    jobs.set(ticket.id,session);
   }
   if(session.receive===showResult){session.receive=null;if(session.running)session.running.update=null;}
   if(saved?.receive===load)saved.receive=null;
   win.clearInterval(handle);win.clearTimeout(poll);
   dialog.close();dialog.remove();
   if(library){
    if(state.approval)onLibrary?.(ticket.id);else onLibrary?.();
   }
  };
  if(mode!=='complete'&&(customStarted()||scopeChanged()||selectionChanged()||unsaved()||
     library&&(selected().length||sourceChanged()))){
   return confirmation(library?'本次尚未确认的内容不会录入。离开将放弃这些修改。':'返回将放弃尚未保存的经验修改。',
    library?'离开并查看':'放弃修改',go);
  }
  go();
 }
 async function send(path,method,body){
  const options={method};
  if(body){options.headers={'Content-Type':'application/json'};options.body=JSON.stringify(body);}
  const response=await win.fetch(api+path,options);
  const data=await response.json().catch(()=>null);
  if(!response.ok||!data)throw Object.assign(Error(data?.message||'无法读取复盘结果，请重新加载。'),{status:response.status});
  return data;
 }
 async function request(path,method,body,message){
  if(busy)return;
  busy=true;
  get('content').disabled=true;control('close').disabled=method!=='GET';
  get('navBack').inert=true;get('requestError')?.remove();
  tell(message,false);
  try{
   const data=await send(path,method,body);
   if(dialog.open&&dialog.isConnected)return data;
  }catch(e){
   let node=get('finishError')||get('error');
   if(!node){
    node=doc.createElement('div');node.id='requestError';node.className='invalid';
    get('notice').append(node);
   }
   node.textContent=e.message||'请求失败，请稍后重试。';
   node.scrollIntoView?.({block:'nearest'});
   if(!state)get('content').innerHTML=button('load','重新加载');
  }finally{
   tell('');busy=false;
   get('content').disabled=false;control('close').disabled=false;get('navBack').inert=false;
  }
 }
 function adopt(data){
  state=data;
  // A ticket has one current draft. Do not preselect another run's findings.
  record=(data.record?.plan?.seq??'')===task?data.record:null;
  // Legacy pending rows have no original text to recover. Hide exact repeats
  // without renumbering persisted selection or approval indexes.
  const seen=new Set();
  rows=(record?.findings||[]).map(f=>{
   const pending=f.kind==='保留待核实项';
   const key=pending&&!f.pendingReason?JSON.stringify(f,Object.keys(f).sort()):'';
   const duplicate=!!key&&seen.has(key);
   if(key)seen.add(key);
   return {...f,pending,duplicate,text:f.draft,editing:false};
  });
  const plan=data.plans.find(p=>p.seq===task);
  initial={links:record?.mrs.map(m=>m.url).join('\n')||'',rootCause:record?.rootCause||'',solution:record?.manual||'',plan:plan?.seq||''};
  sourceForm={...initial};index=Math.max(0,rows.findIndex(f=>!f.pending));proof=false;
 }
 async function load(){
  win.clearTimeout(poll);
  // A task-level confirmation must never adopt a different run's materials
  // or approve its suggestions, even if the other run fails.
  if(saved?.running&&!sameTask){
   get('content').innerHTML=`<div class="panel rv-state" role="status">${wheel}同一问题单的另一项复盘正在进行，完成后会打开当前任务的经验确认。可以先返回问题单。</div>`;
   saved.receive=load;
   return;
  }
  const running=session.running;
  const data=running?.base||await request(seq===undefined?'':'?seq='+encodeURIComponent(seq),'GET',null,'正在读取复盘…');
  if(!data)return;
  scopeForm.experienceModule=data.savedScope?.module||'';
  scopeForm.experienceVersion=data.savedScope?.version||'';
  const restored=data.busy&&data.reviewing;
  if(restored&&(seq===undefined||seq===restored.body.seq)){
   const {body}=restored;
   task=body.seq;
   adopt({...data,busy:false,reviewing:undefined});
   sourceForm={links:body.urls.join('\n'),rootCause:body.rootCause||'',solution:body.manual||'',plan:task};
   waitingForNotes=lastStep;
   return startReview(body,false,restored);
  }
  if(data.busy){
   // Another tab may be generating, replaying or confirming. Only poll GET.
   get('content').innerHTML=`<p class="empty" role="status">本单正在处理，完成后自动更新。可以先返回问题单。 ${button('load','刷新')}</p>`;
   poll=win.setTimeout(()=>{if(dialog.open)void load();},3000);
   return;
  }
  task=running?.body.seq??seq??(data.record?data.record.plan?.seq??'':lastStep?'':data.plans[0]?.seq??'');
  adopt(data);
  if(session.form)sourceForm=session.form;
  if(running){
   session.receive=showResult;
   waitingForNotes=lastStep;
   progress();return;
  }
  if(session.failure&&session.previous!==data.record?.created){
   session.error='';session.failure=null;
  }
  onStatus?.(lastFailure()?'failed':data.record?'done':'idle');
  if(lastStep)finalStep();else if(record&&!session.error)report();else source();
 }
 function showPlan(){
  const p=state.plans.find(p=>p.seq===get('plan').value);
  get('retroBranch').innerHTML=icon('branch')+safe(p?.branch||state.branch||'未指定分支');
  get('summary').innerHTML=p?`<div class="mini">原因判断</div><p>${safe(p.cause||'未记录')}</p>
   <div class="mini">建议方案</div><p>${safe(p.solution||'未记录')}</p>`:'<p>'+summary()+'</p>';
 }
 function source(){
  screen('source');
  get('content').innerHTML=`<div id="rvNote"></div><section class="panel setup">
   <div class="form">
    <div class="before">
     <h2>${icon('spark')}AI 原分析</h2>
     <p class="subtle">选择要复盘的那次分析。</p>
     <label for="plan">分析方案</label>
     <select id="plan">${state.plans.map((p,i)=>`<option value="${safe(p.seq)}">${i?'任务':'最近一次分析'} #${safe(p.seq)} · V${safe(p.revision)} · ${safe(p.branch)}</option>`).join('')}
      <option value="">无原方案</option></select>
     <div id="summary"></div>
    </div>
    <div class="after">
     <h2>${icon('check')}实际解决方案</h2>
     <p class="subtle">修复 MR 和正确方案至少填写一项。未合入、不同仓库或分支的 MR 也可复盘。</p>
     <label for="links">修复 MR 链接</label>
     <textarea id="links" rows="2" spellcheck="false" placeholder="粘贴 CodeHub MR 链接，每行一个，最多 5 个"></textarea>
     <div class="row parsed" id="parsed"></div>
     <div class="between"><label for="rootCause">问题根因 <span class="tip">选填</span></label><span id="causeLength" class="tip"></span></div>
     <textarea id="rootCause" rows="3" maxlength="6000" placeholder="什么条件触发了问题？为什么会出现这个现象？"></textarea>
     <label for="solution">正确方案</label>
     <textarea id="solution" rows="3" maxlength="6000" placeholder="实际做了哪些修改？如何验证修复有效？"></textarea>
     <div class="between"><span class="tip">根因和方案均标为人工提供，请先移除敏感信息。</span><span id="length" class="tip"></span></div>
     <div class="invalid" id="error" role="alert"></div>
    </div>
   </div>
   <div class="between sourceFoot"><p class="tip">只读核对修复材料。生成草稿不会向知识中心录入经验。</p>
    <div id="rvAction" class="actions"></div>
   </div>
  </section>
  <div class="outputs"><span>${icon('document')}对比原分析与实际修复</span>${icon('arrow')}<span>${icon('book')}提炼知识与排查规则</span>${icon('arrow')}<span>${icon('again')}隐藏答案重新验证</span></div>`;
  for(const field of Object.keys(sourceForm))get(field).value=sourceForm[field];
  sourceStatus();showPlan();parse();
 }
 function parse(){
  get('causeLength').textContent=get('rootCause').value.length+' / 6000';
  get('length').textContent=get('solution').value.length+' / 6000';
  const links=get('links').value.trim().split(/\s+/).filter(Boolean);
  const matches=links.slice(0,5).map(v=>v.length<=2048&&sourcePattern.exec(v));
  const keys=matches.map(m=>m?m[1]+' !'+m[2]:'');
  const unique=keys.map((key,i)=>key&&new URL(links[i]).hostname+' / '+key);
  get('parsed').innerHTML=keys.filter(Boolean).map(label=>`<span class="tag">${safe(label)}</span>`).join('');
  get('error').textContent=links.length>5?'最多可以添加 5 个链接。':keys.some(k=>!k||k.includes('..'))?'请检查 CodeHub MR 链接格式。':new Set(unique).size!==keys.length?'请删除重复的 MR。':'';
  return get('error').textContent?null:links;
 }
 function generate(){
  const urls=parse(),rootCause=get('rootCause').value.trim(),manual=get('solution').value.trim(),plan=get('plan').value;
  if(!urls){get('links').focus();return;}
  if(rootCause&&(rootCause.length<2||rootCause.length>6000||sensitive(rootCause))){
   get('error').textContent=sensitive(rootCause)?'请先移除问题根因中的敏感信息。':'问题根因请填写 2 至 6000 字。';get('rootCause').focus();return;
  }
  if(!urls.length&&!manual||manual&&(manual.length<2||manual.length>6000)){
   get('error').textContent=manual?'正确方案请填写 2 至 6000 字。':'请提供修复 MR 或正确方案。';get('solution').focus();return;
  }
  return submitReview({urls,manual,rootCause,plan});
 }
 function rerun(){
  if(!record||mode!=='report')return;
  if(record.plan&&!initial.plan){
   tell('原分析已失效，请先修改材料并重新选择分析方案。');return;
  }
  return submitReview({urls:record.mrs.map(m=>m.url),manual:initial.solution,rootCause:initial.rootCause,plan:initial.plan},true);
 }
 function submitReview({urls,manual,rootCause,plan},repeat=false){
  const next=()=>startReview({urls,manual,...(rootCause?{rootCause}:{}),seq:plan,revision:state.record?.revision??null},repeat);
  if(!state.record)return next();
  const source=repeat?'将使用本次结果对应的材料重新复盘。'+(sourceChanged()?'未提交的材料会保留，不参与本次复盘。':''):'';
  const edits=unsaved()?'尚未保存的建议修改将丢失。':'';
  return confirmation(source+edits+'重新生成会替换本单现有草稿、撤回选中的建议，并清空验证结果。已录入的经验保持不变。','重新生成',next);
 }

 function report(){
  screen('report');
  const failed=lastFailure();
  if(record.activity)get('navBack').insertAdjacentHTML('afterbegin',button('history',failed?'上次执行记录':'执行记录','document','btn rv-view-record'));
  if(failed){
   get('notice').innerHTML='<div class="rv-note rv-error" role="alert">'+icon('help')+'<span><b>'+
    stamp(failed.start)+' 发起的复盘失败</b> · '+safe(failed.reason)+'<br>当前显示上次成功的报告'+
    (record.created?'，生成于 '+stamp(record.created):'')+'。</span></div>';
  }else if(record.created){
   get('meta').insertAdjacentHTML('beforeend','<span>'+icon('check')+'复盘生成于 '+stamp(record.created)+'</span>');
   if(record.sameAsPrevious&&record.previousTime)get('notice').innerHTML='<div class="rv-note" role="status">'+icon('check')+
    '<span>本次已重新生成，结论和建议与上次相同。上次生成于 '+stamp(record.previousTime)+'。</span></div>';
  }
  const first=available()[0]||rows[0],{plan,mrs}=record;
  const title=mrs.length?'修复 MR':'开发者提供的正确方案';
  const labels=new Map([['merged','已合入'],['opened','未合入'],['closed','已关闭（未合入）'],['locked','已锁定'],['unknown','状态未知']]);
  const links=mrs.map(m=>{
   const name=safe(m.repo+' !'+m.iid);
   const link=sourcePattern.test(m.url)?`<a class="link" target="_blank" rel="noopener noreferrer" href="${safe(m.url)}">${name}</a>`:name;
   const status=labels.get(m.state)??(m.merged===undefined?'':m.merged?'已合入':'未合入');
   const detail=[m.branch,status].filter(Boolean).map(safe).join(' · ');
   return `<p class="mr-source">${link}${detail?'<span class="ref"> · '+detail+'</span>':''}</p>`;
  }).join('');
  get('content').innerHTML=`<section class="panel">
   ${state.stale?'<div class="warning">原资料已变更，请修改复盘材料并重新生成。本次仍可手动补充经验。</div>':''}
   <div class="focus"><span class="spark">${icon('spark')}</span><div>
    <h2>${first.pending?'待核实 · ':''}${safe(first.headline)}</h2><p>${safe(first.pending?first.pendingReason||first.why:first.draft)}</p>
   </div></div>
   <div class="compare">
    <article class="rv-original"><div class="between"><h3>${icon('document')}原分析</h3><span class="ref">${plan?'#'+safe(plan.seq)+' · V'+safe(plan.revision):'未提供'}</span></div><p class="usertext">${safe(summary(plan))}</p></article>
    <article><div class="between"><h3>${icon(mrs.length?'merge':'document')}${title}</h3>${mrs.length?button('evidence','查看依据','code','link','aria-expanded="false"'):''}</div>
     ${record.rootCause?'<p class="usertext"><b>问题根因 · 人工提供</b><br>'+safe(record.rootCause)+'</p>':''}
     <p class="usertext">${safe(record.solution)}</p>${links}
     ${record.manual?'<p class="usertext"><b>人工说明　</b>'+safe(record.manual)+'</p>':''}</article>
    <span class="cross">${icon('arrow')}</span>
   </div>
   <div id="evidence" hidden></div>
  </section>
  <div class="between heading"><div class="row"><h2>改进建议</h2><div id="progress" class="progress"></div></div><div class="actions"><div id="verify"></div>${button('final','下一步 · 确认经验','arrow','btn primary')}</div></div>
  <div class="desk"><nav class="queue" aria-label="改进建议" id="queue"></nav>
   <section class="preview" id="detail" aria-label="建议详情"></section></div>
  <div id="replay"></div>
  <p class="hint">此处只选择草稿。重新验证不会录入经验，最后一步可补充、确认或跳过。</p>`;
  render();
  if(replayed())showReplay(false);
 }
 function queue(){
  const total=available().length,n=selected().length;
  get('progress').innerHTML=`<span class="track">${Array.from({length:total},(_,i)=>`<i class="${i<n?'yes':''}"></i>`).join('')}</span>已选 ${n} / ${total}`;
  get('queue').innerHTML=rows.map((f,i)=>{
   if(f.duplicate)return '';
   const glyph=kindIcon[f.kind]||'help';
   const similar=rows.filter(row=>!row.duplicate&&row.headline===f.headline);
   const source=/^M[1-9]\d*/.exec(f.evidence)?.[0];
   const suffix=similar.length>1?' · '+(source?source+' · ':'')+(similar.indexOf(f)+1)+'/'+similar.length:'';
   return `<button class="item" type="button" data-idx="${i}" aria-pressed="${i===index}">
    <span class="square ${glyph}">${icon(glyph)}</span>
    <span><strong>${safe(f.headline)}</strong><small>${safe(f.kind)}${suffix} · <em class="${edited(f)?'warn':f.take?'on':''}">${state.stale?'已失效':edited(f)?'未保存':f.take?'已选':f.pending?'仅草稿':'待确认'}</em></small></span>
    <span class="next">${icon('next')}</span>
   </button>`;
  }).join('');
  get('verify').hidden=!total;get('progress').hidden=!total;
  get('verify').innerHTML=button('replay',replayed()?'查看验证结果':'重新验证','again');
 }
 function detail(){
  const f=rows[index],editing=f.editing;
  const text=editing?`<textarea class="editor" aria-label="编辑改进建议" id="draft" rows="3" maxlength="420">${safe(f.text)}</textarea><div class="between checkrow"><span class="tip" id="warning">单行正文，2 至 420 字</span><span class="tip" id="count">${f.text.length} / 420</span></div>`:
    `<div class="detail"><p>${safe(f.draft)}</p></div>`;
  const label=record.mrs.length?f.evidence.split(' · “')[0]:'人工提供的正确方案';
  get('detail').innerHTML=`<div class="between title"><h3>${editing?'编辑建议':safe(f.headline)}</h3>
   <div class="actions">${!editing&&!state.stale?button('edit','编辑','edit','quiet','aria-label="编辑建议" title="编辑建议"'):''}${button('copy','复制','copy','quiet','aria-label="复制建议" title="复制建议"')}</div></div>
   ${f.pending?`<div class="rv-pending">${safe(f.originalKind||'AI 建议')} · 待核实　${safe(f.pendingReason||'暂不能用于验证或录入。')}</div>`:''}
   ${text}
   <div class="info"><b>建议依据</b><span>${safe(f.why)}</span></div>
   ${f.contextNote?`<div class="info"><b>资料范围</b><span>${safe(f.contextNote)}</span></div>`:''}
   <div class="info"><b>适用条件</b><span>${safe(f.scope)}</span></div>
   <div class="info"><b>如何验证</b><span>${safe(f.test)}</span></div>
   <div class="info"><b>${record.mrs.length?'修复证据':'资料来源'}</b>${button('proof',safe(label),proof?'up':'down','link','aria-expanded="'+proof+'"')}</div>
   ${proof?`<div class="note"><span class="usertext">${safe(f.evidence)}</span></div>`:''}
   <div class="between footer">
    <p class="${f.take?'done':''}">${f.take&&!state.stale?'已选 · ':''}${safe(moduleName())} · ${safe(versionName())} · ${safe(f.stage)}</p>
    <div class="actions">${state.stale?'<span class="tip">请重新生成复盘</span>':editing?button('cancel','取消','','quiet')+button('save','保存草稿','check','btn primary'):
     f.pending?'<span class="tip">待核实项暂不能收录</span>':f.take?button('withdraw','取消选择','','quiet')+button('next','下一条','next'):
      button('accept','选入待确认','check')}</div>
   </div>`;
 }
 function render(){
  queue();detail();
  if(!replayed())get('replay').replaceChildren();
 }
 async function save(action){
  const f=rows[index],text=f.text.trim();
  if(action==='save'&&!singleLine(text,420)){
   get('warning').textContent='请输入 2 至 420 字的单行正文';get('warning').className='invalid';get('draft').focus();return;
  }
  // Other cards' unsaved edits stay local. Only the text being saved enters this request.
  const items=rows.map((row,i)=>({
   take:i===index&&['accept','withdraw'].includes(action)?action==='accept':row.take,
   draft:i===index&&action==='save'?text:row.draft
  }));
  const data=await request('','PUT',{revision:record.revision,items},'正在保存草稿…');
  if(!data)return;
  state=data;record=data.record;
  if(action==='save'){f.text=record.findings[index].draft;f.editing=false;}
  rows.forEach((row,i)=>Object.assign(row,record.findings[i]));
  render();
  if(action!=='sync')tell(action==='withdraw'?'已取消选择。':action==='accept'?'已选入待确认，尚未录入问题单经验。':f.take?'已保存选中的草稿，需重新验证。':'已保存当前草稿。');
  return true;
 }
 function verify(){
  const lessons=selected();
  if(!lessons.length){tell('请先选择至少一条建议，再重新验证。');return;}
  if(lessons.some(edited)){tell('请先保存或取消对已选条目的修改。');return;}
  if(replayed())return showReplay();
  get('replay').hidden=false;
  get('replay').innerHTML=`<section class="panel replay"><div class="between"><h2>重新验证</h2>${button('clear','关闭','','quiet')}</div>
   <p class="tip">隐藏修复 MR、问题根因、正确方案和原分析，仅将原问题与选中的 ${lessons.length} 条草稿交给 AI。</p>
   <div class="row parsed">${lessons.map(f=>`<span class="tag">${safe(f.headline)}</span>`).join('')}</div>
   ${button('run','开始验证','again','btn primary')}</section>`;
  get('replay').scrollIntoView?.({block:'nearest'});
 }
 async function run(){
  if(!selected().length||selected().some(edited))return verify();
  if(selectionChanged()&&!await save('sync'))return;
  const data=await request('/replay','POST',{revision:record.revision},'正在重新分析原问题…');
  if(!data)return;
  state=data;record=data.record;showReplay();
 }
 function showReplay(scroll=true){
  get('replay').hidden=false;
  get('replay').innerHTML=`<section class="panel replay">
   <div class="between"><h2>重新验证</h2>${button('clear','收起','up','quiet')}</div>
   <p class="tip">使用选中的 ${selected().length} 条草稿，未提供修复 MR、问题根因、正确方案和原分析。请对照实际修复判断改进是否有效。</p>
   <div class="compare"><article><h3>原分析</h3><p class="usertext">${safe(summary(record.plan))}</p></article>
    <article><h3>重新分析</h3><p class="usertext">${safe(record.replay)}</p></article><span class="cross">${icon('arrow')}</span></div></section>`;
  queue();if(scroll)get('replay').scrollIntoView?.({block:'nearest'});
 }

 function finalStep(){
  if(unsaved()){tell('请先保存或取消建议正文的修改。');return;}
  screen('finish');
  const choices=available(),direct=!choices.length,pending=visible().length-choices.length;
  const needsScope=!knownModule()||!state.version;
  const ticketTitle=ticket.title?.trim()||'';
  const manualScope=`<div class="manualScope">
     <div><label for="stage">适用阶段</label>
      <select id="stage"><option>问题解决</option><option>模块识别</option><option>类型判断</option></select></div>
     <div><label for="business">适用业务</label>
      <select id="business">${businessOptions(manual)}</select></div>
    </div>${versionField(manual)}`;
  const scopeFields=`<div class="scopeFields">
     <h3>录入信息</h3>
     ${needsScope?'<p class="tip">补充的信息仅用于本次录入，不修改原问题单。</p>':''}
     <label for="experienceModule">业务模块</label>
     <input id="experienceModule" maxlength="120" ${knownModule()?'readonly':'required'} placeholder="仅指定模块时填写" aria-describedby="experienceModuleError">
     <div class="invalid" role="alert" id="experienceModuleError"></div>
     <label for="experienceVersion">问题单版本</label>
     <input id="experienceVersion" maxlength="160" ${state.version?'readonly':'required'} placeholder="例如 27B 或 MAE V100R027C10" aria-describedby="experienceVersionError">
     <div class="invalid" role="alert" id="experienceVersionError"></div>
     <div class="tip" id="versionHint"></div>
     ${direct?manualScope:''}
    </div>`;
  get('content').innerHTML=`<section class="panel finish">
   <div class="finalhead between">
    <div><h2>${direct?'补充问题单经验':'哪些经验值得下次使用？'}</h2><p class="subtle">${direct?'可以直接填写处理经验，无需 AI 复盘。':'勾选要保留的建议，或自行补充。'}点击「确认录入」后保存到知识中心。</p></div>
    ${onLibrary?button('library','问题单经验','book'):''}
   </div>
   ${state.approval?`<div class="warning">本单已有 ${safe(state.count)} 条经验。确认录入会替换原记录，跳过则保留原记录。</div>`:''}
   <div class="finalbody${direct?' direct':''}">
    <div class="suggest">
     ${direct||needsScope?scopeFields:''}
     ${!direct||pending?`<div class="between"><h3>待确认的建议</h3><span class="tip">${pending?state.stale?'原复盘已失效，请重新生成':'另有 '+pending+' 条待核实，暂不录入':''}</span></div>`:''}
     ${choices.map((f,i)=>`<div class="pick">
       <label><input type="checkbox" data-choose="${rows.indexOf(f)}" ${f.take?'checked':''}><span><b>${safe(f.headline)}</b><small>${safe(f.kind)} · ${safe(f.stage)}</small></span></label>
       <p>${safe(f.draft)}</p><div class="tip">${safe(f.scope)}</div>
       <label class="business">适用业务<select data-business="${rows.indexOf(f)}" aria-label="第 ${i+1} 条建议的适用业务">${businessOptions(f)}</select></label>
       ${versionField(f,i)}</div>`).join('')}
     <div class="between extras">${button('previous',record?'返回复盘，编辑建议':'提供修复材料，进行 AI 复盘','spark','link')}
      ${direct||needsScope?'':'<span class="tip">'+safe(moduleName())+' · '+safe(versionName())+'</span>'}</div>
    </div>
    <div class="custom">
     <div class="between"><h3>手动补充经验</h3><span class="tip">${direct?'现象和做法各至少 2 字':'选填'}</span></div>
     <div class="between useTitle"><label for="symptom">遇到什么现象？</label>
      ${direct&&ticketTitle.trim().length>=2&&ticketTitle.length<=120?button('useTitle','使用问题单标题','','link'):''}</div>
     <textarea rows="2" id="symptom" maxlength="120" aria-describedby="symptomError" placeholder="填写下次可以识别的现象或触发条件"></textarea>
     <div class="invalid" role="alert" id="symptomError"></div>
     <label for="method">原因和有效做法</label>
     <textarea rows="3" id="method" maxlength="260" aria-describedby="methodError" placeholder="实际原因是什么？怎么排查或解决？可粘贴多行内容"></textarea>
     <div class="invalid" role="alert" id="methodError"></div>
     ${direct?'':manualScope}
     <label for="boundary">适用条件 <span class="tip">选填</span></label>
     <textarea rows="1" id="boundary" maxlength="240" aria-describedby="boundaryError" placeholder="限定环境、触发条件或例外情况"></textarea>
     <div class="invalid" role="alert" id="boundaryError"></div>
    </div>
   </div>
   <div class="invalid" id="finishError" role="alert"></div>
   <div class="between finalfoot">
    <span class="tip" id="selection" aria-live="polite"></span>
    <div class="actions">${button('skip','暂不录入','','quiet')}${button('finish','确认录入','check','btn primary')}</div>
   </div>
  </section><p class="hint">经验默认仅限指定模块和问题单版本。每条经验可分别选择全部业务或全部版本，不改变原问题单。暂不录入后仍可从问题单的复盘入口进入。</p>`;
  for(const key of Object.keys(manual))get(key).value=manual[key];
  if(direct||needsScope){
   get('experienceModule').value=knownModule()||scopeForm.experienceModule;
   get('experienceVersion').value=state.version||scopeForm.experienceVersion;
  }
  refreshCount();
 }
 function inputProblem(code,scope=experienceScope()){
  if(!knownModule()&&!scope.all){
   const name=scope.module;
   if(!name||name==='无法确定')return ['experienceModule','请填写业务模块。'];
   if(name.length>120||!/[\p{L}\d]/u.test(name)||/[<>\r\n\t]/.test(name))return ['experienceModule','请填写有效的业务模块。'];
   if(sensitive(name))return ['experienceModule','请移除密码、令牌等敏感信息。'];
  }
  if(!code||!state.version&&scopeForm.experienceVersion.trim().length>160)
   return ['experienceVersion','请填写有效版本，例如 27B 或 MAE V100R027C10。'];
  if(customStarted()||!selected().length){
   for(const [key,label,max] of [['symptom','问题现象',120],['method','原因和有效做法',260],['boundary','适用条件',240]]){
    const text=compact(manual[key]);
    if(key==='boundary'&&!text)continue;
    if(text.length<2)return [key,label+'至少填写 2 个字。'];
    if(manual[key].trim().length>max)return [key,label+'不能超过 '+max+' 个字。'];
    if(sensitive(text))return [key,'请移除密码、令牌等敏感信息。'];
   }
  }
 }
 function validate(){
  const invalid=inputProblem(versionCode());
  if(!invalid)return true;
  const [key,msg]=invalid;
  get(key+'Error').textContent=msg;
  get(key).setAttribute('aria-invalid','true');
  get(key).focus();
  return false;
 }
 function refreshCount(){
  const n=selected().length,has=customStarted(),code=versionCode(),scope=experienceScope(),invalid=inputProblem(code,scope);
  const count=n+Number(has&&!invalid);
  const moduleField=get('experienceModule');
  if(moduleField&&!knownModule()){
   moduleField.disabled=scope.all;
   moduleField.required=!moduleField.disabled;
  }
  get('finishError').textContent='';
  for(const el of dialog.querySelectorAll('[aria-invalid=true]')){
   el.removeAttribute('aria-invalid');get(el.id+'Error').textContent='';
  }
  if(get('versionHint'))get('versionHint').textContent=!state.version&&code?'将按 '+code+' 录入':'';
  const current='仅问题单版本'+(code?'（'+code+'）':'');
  for(const option of dialog.querySelectorAll('[data-vscope] option[value=current]')){
   if(option.textContent!==current)option.textContent=current;
  }
  const useTitle=control('useTitle');
  if(useTitle)useTitle.hidden=!!manual.symptom.trim();
  const none=!has&&!n&&available().length>0;
  get('selection').textContent=none?'请勾选建议或手动填写经验。':invalid?invalid[1]:
   '将录入 '+count+' 条经验 · '+scope.label+' · '+(scope.versionLabel||code);
  control('finish').disabled=none;
  control('finish').innerHTML=icon('check')+'确认录入'+(count&&!invalid?'（'+count+' 条）':'');
 }
 function receipt({module,version,indexes,manual:extra}){
  const notes=indexes.map(i=>rows[i]);
  if(extra)notes.push({...manual,kind:'人工补充',draft:extra.symptom+' · '+extra.method,scope:extra.scope});
  return `<div class="receipt">${notes.map(n=>`<div>
    <small>${safe(n.stage)} · ${safe(n.kind)} · ${safe(businessName(n.business,module))} · ${n.versionScope==='all'?'全部版本':safe(version)}</small>
    <div>${safe(n.draft)}</div>
    ${n.scope?`<small>适用条件　${safe(n.scope)}</small>`:''}
   </div>`).join('')}</div>`;
 }
 async function complete(skip){
  const payload={action:skip?'skip':'confirm',revision:state.record?.revision??null,seq:task};
  if(!skip){
   if(control('finish').disabled)return;
   const indexes=selected().map(f=>rows.indexOf(f));
   const allModuleIndexes=indexes.filter(i=>rows[i].business==='all');
   const allVersionIndexes=indexes.filter(i=>rows[i].versionScope==='all');
   Object.assign(payload,{approval:state.approval??null,approvalGuard:state.approvalGuard??null,
    module:experienceScope().module,version:versionCode(),indexes});
   if(allModuleIndexes.length)payload.allModuleIndexes=allModuleIndexes;
   if(allVersionIndexes.length)payload.versionScopes=Object.fromEntries(allVersionIndexes.map(i=>[i,'all']));
   if(customStarted()){
    payload.manual={symptom:compact(manual.symptom),method:compact(manual.method),scope:compact(manual.boundary),stage:manual.stage};
    if(manual.business==='all')payload.manual.allModules=true;
    if(manual.versionScope==='all')payload.manual.versionScope='all';
   }
  }
  const data=await request('/finish','POST',payload,skip?'正在保存选择…':'正在核实并录入经验…');
  if(!data)return;
  state=data;screen('complete');
  get('content').innerHTML=`<section class="panel complete"><span class="bigcheck">${icon('check')}</span>
   <h2>${skip?'本次暂不录入':'已确认录入 '+safe(data.count)+' 条经验'}</h2>
   <p>${skip?(data.approval?'原有经验保持不变。':'本次任务已结束，未向知识中心写入任何内容。'):'同类问题可按以下业务、版本和阶段参考经验。可在问题单经验中查看、编辑或删除。'}</p>
   ${skip?'':receipt(payload)}
   <div class="actions">${button('again','返回核对')}${onLibrary?button('library','查看问题单经验','book','btn primary'):''}</div>
  </section>`;
  onFinish?.(data);
 }
 dialog.addEventListener('input',e=>{
  const el=e.target;
  if(el.dataset.choose!==undefined){
   rows[Number(el.dataset.choose)].take=el.checked;
   refreshCount();return;
  }
  if(el.dataset.business!==undefined){
   rows[Number(el.dataset.business)].business=el.value;
   refreshCount();return;
  }
  if(el.dataset.vscope!==undefined){
   const row=el.closest('[data-vrow]').dataset.vrow;
   const note=row===''?manual:rows[Number(row)];
   note.versionScope=el.value;
   refreshCount();return;
  }
  if(Object.hasOwn(scopeForm,el.id)){scopeForm[el.id]=el.value;refreshCount();return;}
  if(Object.hasOwn(manual,el.id)){manual[el.id]=el.value;refreshCount();return;}
  if(Object.hasOwn(sourceForm,el.id)){
   sourceForm[el.id]=el.value;
   if(el.id==='plan')showPlan();
   parse();
  }
  if(el.id==='draft'){
   rows[index].text=el.value;queue();
   get('count').textContent=el.value.length+' / 420';
   get('warning').textContent='单行正文，2 至 420 字';get('warning').className='tip';
  }
 });
 dialog.addEventListener('click',async e=>{
  const el=e.target.closest('button');
  if(!el||el.disabled)return;
  const key=el.dataset.act;
  if(key==='close')return leave();
  if(busy)return;
  if(key==='load')return load();
  if(key==='progress')return progress();
  if(key==='history')return progress(true);
  if(el.dataset.idx!==undefined){
   index=Number(el.dataset.idx);proof=false;render();
   dialog.querySelector('[data-idx="'+index+'"]').focus({preventScroll:true});
   if(win.matchMedia?.('(max-width:640px)').matches)get('detail').scrollIntoView?.({block:'nearest'});
   return;
  }
  const f=rows[index];
  if(['manual','final','again'].includes(key))return finalStep();
  if(key==='previous')return record?report():source();
  if(key==='useTitle'){
   manual.symptom=get('symptom').value=ticket.title.trim();
   refreshCount();get('method').focus();return;
  }
  if(key==='finish'){
   if(!validate())return;
   if(state.approval)return confirmation('将用本次勾选和填写的内容替换本单已录入的经验。','确认替换',()=>complete(false));
   return complete(false);
  }
  if(key==='skip')return complete(true);
  if(key==='library')return leave(true);
  if(key==='source')return source();
  if(key==='report')return report();
  if(key==='generate')return generate();
  if(key==='rerun')return rerun();
  if(key==='evidence'){
   const panel=get('evidence');panel.hidden=!panel.hidden;
   el.setAttribute('aria-expanded',String(!panel.hidden));
   el.innerHTML=icon(panel.hidden?'code':'up')+(panel.hidden?'查看依据':'收起依据');
   panel.innerHTML=visible().map(f=>`<div class="note"><div class="ref">${safe(f.headline)}</div><span class="code usertext">${safe(f.evidence)}</span></div>`).join('');
  }
  if(key==='proof'){proof=!proof;detail();}
  if(key==='edit'){f.editing=true;detail();get('draft').focus();}
  if(key==='cancel'){f.text=f.draft;f.editing=false;render();}
  if(['save','accept','withdraw'].includes(key))return save(key);
  if(key==='copy'){
   try{await win.navigator.clipboard.writeText(f.text);tell('已复制建议。');}catch{
    if(f!==rows[index]||mode!=='report')return;
    f.editing=true;detail();get('draft').readOnly=state.stale;get('draft').focus();get('draft').select();tell('已选中正文，请手动复制。');
   }
  }
  if(key==='next'){
   const next=rows.map((_,i)=>(index+i+1)%rows.length).find(i=>!rows[i].take&&!rows[i].pending);
   index=next??rows.findIndex(f=>!f.pending);proof=false;render();
  }
  if(key==='replay')verify();
  if(key==='run')return run();
  if(key==='clear')get('replay').hidden=true;
 });
 dialog.oncancel=e=>{
  e.preventDefault();
  if(control('close').disabled)return;
  if(mode==='finish'||mode==='history')return record?report():source();
  if(mode==='working'||mode==='report')return source();
  if(mode==='complete')return finalStep();
  leave();
 };
 dialog.onclose=()=>{clearTimeout(timer);dialog.remove();};
 dialog.showModal();dialog.querySelector('.frame').focus({preventScroll:true});
 return load();
}
