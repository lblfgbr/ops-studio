// Keep issue experience out of the document library and knowledge search.
export function createIssueExperience(root,esc,icon){
 const endpoint='/api/issues/experience';
 const archive='/issues.html#/list?scope=closed';
 const closed=row=>['关闭','已关闭'].includes(row.status?.trim());
 const source=row=>row.retrospective?'retrospective':'dts';
 const sourceName=row=>row.retrospective?'AI 复盘':'DTS 跟踪';
 const key=row=>source(row)+':'+row.id;
 const stages=['模块识别','类型判断','问题解决'];
 const options=(values,value)=>values.map(v=>`<option ${v===value?'selected':''}>${esc(v)}</option>`).join('');
 const business=(row,n)=>n?.allModules?'全部业务':row.module?'仅限'+row.module:'指定模块';
 const businessOptions=(row,n)=>`<option value="module">${esc(business(row))}</option><option value="all" ${n.allModules?'selected':''}>全部业务</option>`;
 const versionRange=(row,n)=>n.versionScope==='all'?'全部版本':row.version||'问题单版本';
 const versionOptions=(row,n)=>`<option value="current">仅问题单版本${row.version?'（'+esc(row.version)+'）':''}</option><option value="all" ${n.versionScope==='all'?'selected':''}>全部版本</option>`;
 const condition=n=>['仅限当前模块和版本','仅限当前版本','无额外条件'].includes(n.scope)?'':n.scope||'';
 const edits=new Map();
 let rows=[],active='',query='',rules=false,origin=false,task=false;
 const route=()=>new URLSearchParams(location.hash.split('?')[1]);
 let loading=false,sending=false,stale=false,error='',notice='',timer,request=0;
 const panel=()=>root.querySelector('#kx');
 const selected=()=>rows.find(row=>key(row)===active);
 const visible=()=>rows.filter(row=>row.id.toUpperCase().includes(query.trim().toUpperCase()));
 const busy=row=>sending||stale||row.busy;
 const disabled=condition=>condition?'disabled':'';
 const button=(action,text,style='',attrs='')=>`<button type="button" class="kc-btn ${style}" data-kx="${action}" ${attrs}>${text}</button>`;
 const link=(action,text,attrs='')=>`<button type="button" class="kx-link" data-kx="${action}" ${attrs}>${text}</button>`;
 const pill=row=>`<span class="kx-pill ${esc(row.group)}">${esc(row.label)}</span>`;
 const notes=row=>row.group==='draft'?edits.get(row.id)?.notes||row.notes:row.notes;
 const kept=row=>notes(row).filter(n=>n.take);
 const canConfirm=row=>!busy(row)&&kept(row).length>0&&kept(row).every(n=>n.text.trim()&&n.text.length<=420);

 function rulesButton(){
  return `<button class="kc-btn" type="button" id="kx-rules" aria-expanded="${rules}">${icon('book')}${rules?'收起规则':'跟踪规则'}</button>`;
 }
 function mrSource(mr){
  const name=`${esc(mr.repo)} !${esc(mr.iid)}`;
  const title=/^https:\/\//i.test(mr.url)?`<a href="${esc(mr.url)}" target="_blank" rel="noopener noreferrer">${name}</a>`:name;
  const evidence=mr.sha?(mr.sha.startsWith('sha256:')?'变更摘要 ':'合入提交 ')+esc(mr.sha):'已合入';
  const diff=mr.merged&&mr.diff?mr.diff.split('\n').map(line=>{
   const cls=line.startsWith('+')?'kx-add':line.startsWith('-')?'kx-sub':'';
   return cls?`<span class="${cls}">${esc(line)}</span>`:esc(line);
  }).join('\n'):'';
  return `<div class="kx-source"><b>${title}</b>　${mr.merged?evidence:'待合入'}
   <small>${esc(mr.branch)}${mr.file?' · '+esc(mr.file):''}</small>${diff?`<pre>${diff}</pre>`:''}</div>`;
 }
 function facts(row){
  if(row.retrospective)return `<div class="kx-facts"><b>AI 复盘</b><p>${esc(row.origin)}</p>
    ${row.stale?'<p>原问题或对照方案已变更，本条经验已暂停复用。请回到问题单重新核对和录入。</p>':''}</div>`;
  const reviewed=row.group!=='tracking';
  const unverified=row.label==='待核实'||stale;
  return `<div class="kx-facts"><div class="kx-flow">
   <span>${icon('clock')} DTS　${esc(row.status||'待核实')}</span>
   ${row.mrs.map(m=>`<span>${icon('layers')} !${esc(m.iid)} ${unverified?'待核实':m.merged?'已合入':'待合入'}</span>`).join('')}
   ${reviewed&&row.adoption?`<span class="kx-adopt">${esc(row.adoption)}</span>`:''}</div>
   <p>${esc(row.ticket)}</p>
   ${reviewed&&row.solution?`<div class="kx-summary"><b>实际修复</b>${esc(row.solution)}</div>`:''}
   <details data-kx-evidence><summary>${reviewed?'核对 AI 建议与实际合入代码':'查看问题单与关联 MR'}</summary>
    <div class="kx-evidence"><p>${esc(row.id)} · 目标分支 <code>${esc(row.branch||'待核实')}</code> · 第 ${esc(row.cycle)} 轮</p>
    ${unverified?'<p>当前合入信息待核实，以下为上次读取的记录。</p>':''}
    ${row.mrs.map(mrSource).join('')||'<p>暂无可核实的关联 MR。</p>'}
    ${reviewed&&row.compare.length?`<table><thead><tr><th>AI 方案</th><th>对比</th><th>实际合入</th></tr></thead>
     <tbody>${row.compare.map(c=>`<tr>${c.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>
     <p>未采用的建议只记录差异。负向经验还需单据修正记录、测试或验证反馈支持。</p>`:''}
    </div></details></div>`;
 }
 function note(row,n,i,mode){
  const editable=mode==='draft',published=mode==='confirmed',scope=condition(n);
  const name=esc(n.kind)+'经验 '+(i+1);
  const field=`data-note="${i}"`;
  const select=(values,value,key,title)=>`<select ${field} data-part="${key}" aria-label="${name}的${title}">${options(values,value)}</select>`;
  return `<div class="kx-entry ${n.kind==='负向'?'kx-negative':'kx-positive'} ${n.take?'':'kx-muted'}">
    <div class="kx-line"><div class="kx-meta">${editable?select(['正向','负向'],n.kind,'kind','方向')+select(stages,n.stage,'stage','适用阶段'):`<b>${esc(n.kind)} · ${esc(n.stage)}</b>`}
     ${editable?`<select ${field} data-part="allModules" aria-label="${name}的适用业务">${businessOptions(row,n)}</select>`:
       `<span class="kx-business ${n.allModules?'all':''}">${esc(business(row,n))}</span><span class="kx-version">${esc(versionRange(row,n))}</span>`}
     ${n.source?'<small>'+esc(n.source)+'</small>':''}</div>
     ${editable?`<label><input type="checkbox" ${field} data-part="take" ${n.take?'checked':''}>收录</label>`:
       published?`<div class="kx-actions">${row.stale?'':link('editNote','编辑',`data-index="${i}" ${disabled(sending)}`)}
        ${link('deleteNote','删除此条',`data-index="${i}" ${disabled(sending)}`)}</div>`:''}</div>
    ${editable?`<label class="kx-versions">适用版本<select ${field} data-part="versionScope" aria-label="${name}的适用版本">${versionOptions(row,n)}</select></label>`:''}
    ${editable?`<textarea rows="2" maxlength="420" aria-label="${name}内容" ${field} data-part="text" placeholder="写明适用条件、具体做法或要避免的错误">${esc(n.text)}</textarea>`:`<p>${esc(n.text)}</p>${scope?'<small>适用条件　'+esc(scope)+'</small>':''}`}
    </div>`;
 }
 function footer(row){
  const list=kept(row),count=list.length,ok=canConfirm(row);
  const globalCount=list.filter(n=>n.allModules).length;
  const summary=globalCount&&globalCount<count?'其中 '+globalCount+' 条适用全部业务':business(row,list[0]);
  const cross=list.filter(n=>n.versionScope==='all').length;
  const versions=cross&&cross<count?'其中 '+cross+' 条适用全部版本':cross?'全部版本':row.version;
  return `<small>${sending?'正在核对状态…':ok?esc(summary)+' · '+esc(versions)+' · 对应阶段':count?'请补全所选经验内容':'请勾选要收录的经验'}</small>
   <div class="kx-actions">${link('skip','不收录本单')}${button('confirm','确认入库（'+count+' 条）','primary',disabled(!ok))}</div>`;
 }
 function usage(row){
  return `<details data-kx-usage><summary>查看后续问题单如何使用</summary>
    <p>选择业务和版本，查看各阶段可参考的经验。</p>
    <label>模拟业务　<select class="kc-select" id="kx-preview-module">
     <option value="module">${esc(row.module||'当前业务')}</option><option value="other">其他业务</option></select></label>
    <label>模拟版本　<select class="kc-select" id="kx-preview-version">
     <option value="current">${esc(row.version||'问题单版本')}</option><option value="other">其他版本</option></select></label>
    ${stages.map(stage=>{
     const related=kept(row).filter(n=>n.stage===stage);
     return `<div class="kx-usage"><b>${stage}</b>${related.map(n=>`<p data-business="${n.allModules?'all':'module'}" data-version="${n.versionScope==='all'?'all':'current'}">${n.kind==='负向'?'需避免':'可参考'} · ${esc(n.text)}</p>`).join('')}<span ${related.length?'hidden':''}>　无相关经验</span></div>`;
    }).join('')}<p>跨版本参考时，请核对目标版本的实际行为。业务实现以目标分支的代码和仓内知识为准。</p></details>`;
 }
 function previewUsage(){
  const other=panel().querySelector('#kx-preview-module').value==='other';
  const cross=panel().querySelector('#kx-preview-version').value==='other';
  for(const group of panel().querySelectorAll('.kx-usage')){
   for(const p of group.querySelectorAll('p'))p.hidden=other&&p.dataset.business!=='all'||cross&&p.dataset.version!=='all';
   group.querySelector('span').hidden=!!group.querySelector('p:not([hidden])');
  }
 }
 function review(row){
  if(row.group==='tracking'||row.busy||stale){
   const retry=row.reason?.includes('重新生成');
   return `<div class="kx-wait"><h3>${icon('clock')}${stale?'请重新加载':row.busy?'正在核实问题单与合入记录':esc(row.label)}</h3>
    <p>${stale?'当前状态已过期，请重新加载最新记录。':esc(row.reason)}</p>
    ${stale||row.busy||row.label==='已停止'?'':button('refreshOne',retry?'重试总结':'刷新本单','',disabled(sending))}</div>`;
  }
  if(row.group==='draft'){
   const limit=disabled(notes(row).length>=20);
   return `<fieldset ${disabled(sending)}><div class="kx-review"><div class="kx-line"><h3>经验草稿 <small>V${esc(row.rev)}</small></h3>
    <div class="kx-actions">${link('positive','＋ 正向经验',limit)}${link('negative','＋ 负向经验',limit)}</div></div>
    <p class="kx-hint">请区分实际合入的做法与验证结论。可逐条编辑或取消收录，确认前不会用于其他单据。</p>
    ${notes(row).map((n,i)=>note(row,n,i,'draft')).join('')}</div>
    <div class="kx-foot">${footer(row)}</div></fieldset>`;
  }
  const included=row.group==='confirmed',list=included?kept(row):[];
  return `<div class="kx-review"><div class="kx-line"><h3>${included?'已收录 '+list.length+' 条经验':'本单未收录'}</h3>
   <div class="kx-actions">${row.retrospective?'':button('edit',included?'撤回并编辑':'恢复草稿','',disabled(sending))}
    ${included?button('delete','删除本单经验','',disabled(sending)):''}</div></div>
   <p class="kx-hint">${row.stale?'已暂停复用。':included?'每条经验按适用业务、版本和阶段复用。保存前原内容继续生效。':'本单经验不会进入分析或识别。'}</p>
   ${list.map((n,i)=>note(row,n,i,'confirmed')).join('')}${included&&!row.stale?usage(row):''}</div>`;
 }
 function details(row){
  return `<article class="kx-detail" aria-label="经验详情" data-id="${esc(row.id)}" data-key="${esc(key(row))}">
    <div class="kx-title"><div class="kx-line"><h2>${esc(row.title)}</h2>${pill(row)}</div>
    <div class="kx-line"><small>${esc([row.id,row.module,row.type,row.version,sourceName(row)].filter(Boolean).join(' · '))}</small></div></div>
    ${facts(row)}${review(row)}
    ${row.retrospective?'':`<details class="kx-history"><summary>跟踪记录 · ${row.history.length} 条</summary>
    <ol>${row.history.map(l=>`<li>${esc(l)}</li>`).join('')}</ol>
    ${row.previous.length?`<details><summary>上一轮经验 · 已停用</summary>${row.previous.map((n,i)=>note(row,n,i)).join('')}</details>`:''}
    </details>`}</article>`;
 }

 function ticket(row){
  return `<button type="button" class="kx-ticket" data-kx="select" data-id="${esc(row.id)}" data-source="${source(row)}" aria-pressed="${key(row)===active}" ${disabled(sending)}>
   <span class="kx-line"><small>${esc(row.id)}</small>${pill(row)}</span><b>${esc(row.title)}</b>
   <small>${esc([row.module||'全部业务',row.version,sourceName(row),kept(row).length+' 条经验'].filter(Boolean).join(' · '))}</small>
  </button>`;
 }
 function content(){
  if(loading)return '<div class="kc-panel kx-empty" role="status">正在加载问题单经验…</div>';
  if(!rows.length&&error)return '';
  const row=selected();
  if(!row){
   const id=route().get('id');
   const text=id?'未找到问题单 '+esc(id)+' 的对应记录。':query?'没有匹配的单号。':'暂无已录入的经验。请在问题单的解决任务中确认录入。';
   return `<div class="kc-panel kx-empty"><p>${text}</p>${id||query?link('all','查看全部'):'<a href="/issues.html#/list">查看问题单列表</a>'}</div>`;
  }
  if(task)return `<div class="kc-panel">${details(row)}</div>`;
  return `<div class="kx-split kc-panel"><div class="kx-list" role="group" aria-label="已录入的问题单">
    ${visible().map(ticket).join('')}</div>${details(row)}</div>`;
 }
 function count(){return '已录入 '+new Set(visible().map(row=>row.id)).size+' 单'}
 function page(){
  return `${rules?`<div class="kx-rules">
    <section><h3>确认后录入</h3><p>在解决任务中确认复盘建议或手动补充经验。DTS 跟踪仅在已关闭并核实合入后生成草稿，待你确认。</p></section>
    <section><h3>按阶段复用</h3><p>默认仅限当前模块和问题单版本。每条经验可分别选择适用业务、版本和阶段。退回开发或补充合入会停用旧结论。</p></section>
    <section><h3>删除经验</h3><p>可删除一条或当前来源下的整单经验。删除后停止复用，刷新跟踪不会恢复，原问题单和解决任务保留。</p></section>
   </div>`:''}
   <div class="kx-tabs">
    ${task?link('all','查看已录入经验',disabled(sending)):`<input type="search" id="kx-query" aria-label="按问题单号筛选" placeholder="按问题单号筛选" value="${esc(query)}" ${disabled(loading||sending)}>
     <small id="kx-count">${loading?'':count()}</small>`}
    ${button('refresh','刷新跟踪','',disabled(loading||sending||stale))}
    ${origin?`<a class="kx-link" href="${task?archive:'/issues.html#/list'}">返回问题单列表</a>`:''}</div>
   ${error?`<div class="kx-banner" role="alert">${esc(error)}${link('reload','重新加载',disabled(sending))}</div>`:
    notice?`<div class="kx-banner" role="status">${esc(notice)}</div>`:''}
   <div id="kx-results">${content()}</div>`;
 }
 function draw(){
  const host=panel();
  if(!host)return;
  const same=host.querySelector('.kx-detail')?.dataset.key===active;
  const open=same?[...host.querySelectorAll('details')].map(d=>d.open):[];
  const list=host.querySelector('.kx-list');
  const preview=host.querySelector('#kx-preview-module')?.value;
  const previewVersion=host.querySelector('#kx-preview-version')?.value;
  const focus=document.activeElement;
  const search=focus?.id==='kx-query';
  const selection=same&&focus?.matches('#kx [data-note]')?{
   index:focus.dataset.note,part:focus.dataset.part,start:focus.selectionStart,end:focus.selectionEnd
  }:null;
  host.innerHTML=page();
  if(search){
   const field=host.querySelector('#kx-query');
   field?.focus({preventScroll:true});
   field?.setSelectionRange(focus.selectionStart,focus.selectionEnd);
  }
  if(same){
   host.querySelectorAll('details').forEach((d,i)=>d.open=!!open[i]);
   const field=host.querySelector('#kx-preview-module');
   if(field&&preview){
    field.value=preview;
    host.querySelector('#kx-preview-version').value=previewVersion;
    previewUsage();
   }
   const next=host.querySelector('.kx-list');
   if(next&&list){next.scrollTop=list.scrollTop;next.scrollLeft=list.scrollLeft;}
   if(selection){
    const field=host.querySelector(`[data-note="${selection.index}"][data-part="${selection.part}"]`);
    field?.focus({preventScroll:true});
    field?.setSelectionRange?.(selection.start,selection.end);
   }
  }else{
   const chosen=host.querySelector('.kx-ticket[aria-pressed=true]');
   if(chosen){
    const list=chosen.parentElement;
    if(list.scrollWidth>list.clientWidth)list.scrollLeft=chosen.offsetLeft-list.firstElementChild.offsetLeft;
    if(list.scrollHeight>list.clientHeight)list.scrollTop=chosen.offsetTop-list.firstElementChild.offsetTop;
   }
  }
 }
 function reconcile(items){
  rows=items;
  for(const [id,edit] of edits){
   if(!task||active!=='dts:'+id)continue;
   const row=selected();
   if(!row||row.revision!==edit.revision||row.group!=='draft'){
    if(!sending)notice='问题单或合入记录已变化，之前的编辑未提交，请重新核对。';
    edits.delete(id);
   }
  }
  // Never substitute another source or ticket for an explicit deep link.
  if(!selected()&&!route().get('id'))active=visible().length?key(visible()[0]):'';
 }
 async function api(path='',body,method=body?'POST':'GET'){
  const options=body?{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{method};
  const res=await fetch(endpoint+path,options);
  const data=await res.json();
  if(!res.ok)throw Object.assign(Error(data.message||'读取问题单经验失败'),{status:res.status});
  return data;
 }
 function manualRow(row){
  return {...row,retrospective:true,group:'confirmed',label:row.stale?'已停用':'已确认',notes:row.notes.map(n=>({...n,take:true}))};
 }
 async function snapshot(){
  if(task){
   const {items}=await api();
   return items.filter(row=>closed(row)&&key(row)===active);
  }
  const [tracked,reviews]=await Promise.all([api('?confirmed=1'),api('/retrospectives')]);
  const manual=reviews.items.filter(row=>row.notes.length).map(manualRow);
  return [...manual,...tracked.items.filter(row=>closed(row)&&row.group==='confirmed'&&kept(row).length)];
 }
 // The server watches DTS and CodeHub. Polling this view only reads its latest snapshot.
 function schedule(){
  clearTimeout(timer);
  if(panel()&&!document.hidden&&!sending&&!stale&&!panel().querySelector('dialog[open]')){
   timer=setTimeout(()=>void load(true),rows.some(r=>r.busy)?2500:60000);
  }
 }
 document.addEventListener('visibilitychange',()=>{
  clearTimeout(timer);
  if(!document.hidden&&panel()&&!sending&&!loading&&!panel().querySelector('dialog[open]'))void load(true);
 });
 async function load(quiet=false){
  const sequence=++request;
  let redraw=true;
  clearTimeout(timer);
  if(!quiet){loading=true;error='';notice='';draw();}
  try{
   const items=await snapshot();
   if(sequence!==request)return;
   // Avoid resetting IME composition, scroll positions or selections on a quiet poll.
   if(quiet&&!stale&&items.length===rows.length&&items.every((r,i)=>{
    const old=rows[i];
    return key(old)===key(r)&&old.stale===r.stale&&old.status===r.status&&old.revision===r.revision&&old.group===r.group&&old.busy===r.busy;
   })){
    redraw=false;
    return;
   }
   if(quiet&&!sending)notice='';
   reconcile(items);
   stale=false;
  }catch(e){
   if(sequence!==request)return;
   stale=true;error=e.message||'读取问题单经验失败';
  }finally{
   if(sequence===request){loading=false;if(redraw)draw();schedule();}
  }
 }
 function editNote(row,index){
  const target=kept(row)[index];
  if(!target||row.group!=='confirmed'||row.stale||panel().querySelector('dialog[open]'))return;
  // Ignore an in-flight background snapshot and pause polling until the editor closes.
  const sequence=++request;
  clearTimeout(timer);
  const dialog=document.createElement('dialog');
  dialog.id='kx-edit';dialog.setAttribute('aria-labelledby','kx-edit-title');
  dialog.innerHTML=`<h2 id="kx-edit-title">编辑经验</h2>
   <p class="kx-hint">${esc([row.id,row.module,row.version,row.retrospective?target.kind:sourceName(row)].filter(Boolean).join(' · '))}</p>
   <fieldset>
    <label>经验内容<textarea id="kx-text" rows="4" maxlength="420" autofocus>${esc(target.text)}</textarea></label>
    <div class="kx-fields">
     ${row.retrospective?'':`<label>经验方向<select id="kx-kind">${options(['正向','负向'],target.kind)}</select></label>`}
     <label>适用阶段<select id="kx-stage">${options(stages,target.stage)}</select></label>
     <label>适用业务<select id="kx-business">${businessOptions(row,target)}</select></label>
    </div>
    <label>适用版本<select id="kx-version">${versionOptions(row,target)}</select></label>
    ${row.module?'':'<label hidden>业务模块<input id="kx-module" maxlength="120" placeholder="填写适用模块"></label>'}
    ${row.retrospective?`<label>适用条件 <small>选填</small><textarea id="kx-condition" maxlength="240" rows="2" placeholder="限定环境、触发条件或例外情况">${esc(condition(target))}</textarea></label>`:''}
    <p class="kx-hint" id="kx-impact" aria-live="polite"></p>
    <div role="alert"></div>
    <div class="kx-actions"><button class="kc-btn" type="button" data-kx-cancel>取消</button>
     <button class="kc-btn primary" type="button" data-kx-save>保存修改</button></div>
   </fieldset>`;
  panel().append(dialog);
  const field=id=>dialog.querySelector('#kx-'+id);
  const all=()=>field('business').value==='all';
  const message=dialog.querySelector('[role=alert]');
  const compact=value=>value.trim().replace(/\s+/g,' ');
  const invalid=(text,el)=>{message.textContent=text;el?.focus();};
  function update(){
   message.textContent='';
   if(field('module'))field('module').parentElement.hidden=all();
   const businessName=all()?'全部业务':row.module||field('module')?.value.trim()||'指定模块';
   const versions=field('version').value==='all'?'全部版本':row.version;
   field('impact').textContent='保存后，'+businessName+'的 '+versions+' 同类问题可在“'+field('stage').value+'”阶段参考这条经验。';
  }
  dialog.oninput=dialog.onchange=update;
  update();
  dialog.oncancel=e=>{if(sending)e.preventDefault();};
  dialog.onclose=()=>{dialog.remove();schedule();};
  dialog.querySelector('[data-kx-cancel]').onclick=()=>dialog.close();
  const save=dialog.querySelector('[data-kx-save]');
  save.onclick=async()=>{
   if(!dialog.open||!dialog.isConnected||sending||selected()!==row||sequence!==request)return;
   const text=compact(field('text').value),scope=compact(field('condition')?.value||'');
   const module=field('module')&&!all()?field('module').value.trim():undefined;
   if(text.length<2||text.length>420)return invalid('经验内容应为 2 至 420 字。',field('text'));
   if(scope&&(scope.length<2||scope.length>240))return invalid('适用条件应为 2 至 240 字，或留空。',field('condition'));
   if(module!==undefined&&(!/[\p{L}\d]/u.test(module)||module==='无法确定'||/[<>]/.test(module)))return invalid('请填写有效的业务模块。',field('module'));
   if(/(?:密码|令牌|token|password)\s*[:=：]/i.test([text,scope,module].join(' ')))return invalid('请移除密码、令牌等敏感信息。');
   const versionScope=field('version').value;
   const body={revision:row.revision,index,text,stage:field('stage').value,allModules:all(),
    ...(versionScope==='all'||target.versionScope?{versionScope}:{}),
    ...row.retrospective?{scope,module}:{kind:field('kind').value}};
   sending=true;dialog.querySelector('fieldset').disabled=true;save.textContent='正在保存…';
   try{
    const {item}=await api(recordPath(row),body,'PATCH');
    if(sequence!==request)return;
    const updated=row.retrospective?manualRow(item):item;
    reconcile(rows.map(r=>r===row?updated:r));
    error='';notice='已保存修改，仅更新了这条经验。';
   }catch(e){
    if(sequence!==request)return;
    if(e.status!==409){
     dialog.querySelector('fieldset').disabled=false;save.textContent='保存修改';
     return invalid(e.message||'保存失败，请核对后重试。');
    }
    error=e.message;notice='';stale=true;
   }finally{
    sending=false;
    if(sequence!==request&&loading&&panel())void load();
   }
   dialog.close();
   if(stale)return void load(true);
   draw();schedule();
   panel()?.querySelector(`[data-kx="editNote"][data-index="${index}"]`)?.focus({preventScroll:true});
  };
  dialog.showModal();
 }
 function recordPath(row){
  return (row.retrospective?'/retrospectives/':'/')+encodeURIComponent(row.id);
 }
 function askDelete(row,index){
  const single=index!==undefined,entry=kept(row)[index];
  if(row.group!=='confirmed'||single&&!entry||panel().querySelector('#kx-remove'))return;
  ++request;clearTimeout(timer);
  const dialog=document.createElement('dialog');
  dialog.id='kx-remove';dialog.setAttribute('aria-labelledby','kx-remove-title');
  dialog.innerHTML=`<h2 id="kx-remove-title">${single?'删除这条经验？':'删除本单的'+sourceName(row)+'经验？'}</h2>
   <p class="kx-hint">${esc(row.id)} · ${sourceName(row)} · ${single?esc(entry.text):'共 '+kept(row).length+' 条'}</p>
   <p>仅删除此来源的经验。删除后立即停止复用，刷新跟踪不会恢复。原问题单和解决任务将保留。</p>
   <div class="kx-actions"><button class="kc-btn" type="button" data-kx-cancel autofocus>取消</button>
    <button class="kc-btn" type="button" data-kx-confirm>确认删除</button></div>`;
  panel().append(dialog);
  dialog.onclose=()=>{dialog.remove();schedule();};
  dialog.querySelector('[data-kx-cancel]').onclick=()=>dialog.close();
  dialog.querySelector('[data-kx-confirm]').onclick=()=>{
   if(!dialog.open||!dialog.isConnected||sending||selected()!==row)return;
   dialog.close();void submit('delete',row,index);
  };
  dialog.showModal();
 }
 async function submit(action,row,index){
  clearTimeout(timer);
  const sequence=++request;
  const refresh=action==='refresh'||action==='refreshOne',remove=action==='delete';
  const id=row?.id,path='/'+encodeURIComponent(id);
  sending=true;error='';notice=refresh?'正在发起回查…':remove?'正在删除经验…':'正在核对状态并保存…';
  draw();
  try{
   if(refresh){
    await api('/refresh',action==='refreshOne'?{id}:{});
   }else if(remove){
    await api(recordPath(row),{revision:row.revision,index},'DELETE');
   }else{
    const body={action,revision:row.revision};
    if(action==='confirm')body.notes=notes(row);
    const {item}=await api(path+'/review',body);
    if(sequence!==request)return;
    // Withdrawing a DTS approval restores a task-specific draft, never a library item.
    if(!task){task=origin=true;query='';history.replaceState({},'','#experience?id='+encodeURIComponent(id));}
    reconcile([item]);
   }
   if(sequence!==request)return;
   if(refresh||remove){
    const items=await snapshot();
    if(sequence!==request)return;
    if(remove&&!task&&!items.some(r=>key(r)===active)){
     active='';history.replaceState({},'','#experience');
    }
    reconcile(items);
   }
   notice=refresh?'已发起跟踪回查。':remove?'已删除经验，已停止复用。':({confirm:'已确认入库，可查看对应阶段的使用方式。',skip:'本单未收录。',edit:'已恢复草稿，等待确认。'})[action];
  }catch(e){
   if(sequence!==request)return;
   notice='';error=e.message||'操作失败，请重新加载';
   if(e.status===409||remove){
    stale=true;
    await load(true);
   }
  }finally{
   sending=false;
   if(sequence!==request&&loading&&panel())void load();
   else{draw();schedule();}
  }
 }
 function editableNotes(row){
  if(!edits.has(row.id))edits.set(row.id,{revision:row.revision,notes:row.notes.map(n=>({...n}))});
  return notes(row);
 }
 function change(field){
  const row=selected(),part=field.dataset.part;
  if(!row||row.group!=='draft'||busy(row))return;
  const n=editableNotes(row)[Number(field.dataset.note)];
  n[part]=part==='take'?field.checked:part==='allModules'?field.value==='all':field.value;
  const entry=field.closest('.kx-entry');
  entry.classList.toggle('kx-muted',!n.take);
  entry.classList.toggle('kx-negative',n.kind==='负向');
  entry.classList.toggle('kx-positive',n.kind==='正向');
  panel().querySelector('.kx-foot').innerHTML=footer(row);
 }
 root.addEventListener('input',e=>{
  if(e.target.matches('#kx textarea[data-note]'))change(e.target);
  if(e.target.id==='kx-query'&&!loading&&!sending){
   query=e.target.value;
   history.replaceState({},'','#experience');
   const first=visible()[0];active=first?key(first):'';
   panel().querySelector('#kx-results').innerHTML=content();
   panel().querySelector('#kx-count').textContent=count();
  }
 });
 root.addEventListener('change',e=>{
  if(e.target.matches('#kx select[data-note],#kx input[data-note]'))change(e.target);
  if(e.target.matches('#kx-preview-module,#kx-preview-version'))previewUsage();
 });
 root.addEventListener('click',e=>{
  const toggle=e.target.closest('#kx-rules');
  if(toggle){
   rules=!rules;toggle.outerHTML=rulesButton();draw();
   root.querySelector('#kx-rules').focus({preventScroll:true});
   return;
  }
  const b=e.target.closest('#kx button[data-kx]');
  if(!b||b.disabled||sending||loading)return;
  const action=b.dataset.kx,row=selected();
  if(action==='all'){
   history.replaceState({},'','#experience');mount();return;
  }
  if(action==='select'){
   active=b.dataset.source+':'+b.dataset.id;
   history.replaceState({},'','#experience?id='+encodeURIComponent(b.dataset.id)+'&source='+b.dataset.source);
   notice='';if(!stale)error='';
   draw();
   const article=panel().querySelector('.kx-detail');
   if(article&&(article.getBoundingClientRect().top<0||window.innerWidth<=900))article.scrollIntoView?.({block:'start'});
   return;
  }
  if(action==='reload')return void load();
  if(action==='refresh')return void submit(action,row);
  if(!row||busy(row))return;
  if(action==='editNote')return editNote(row,Number(b.dataset.index));
  if(action==='delete'||action==='deleteNote')return askDelete(row,action==='deleteNote'?Number(b.dataset.index):undefined);
  if(action==='positive'||action==='negative'){
   if(row.group!=='draft'||notes(row).length>=20)return;
   const list=editableNotes(row);
   list.push({kind:action==='positive'?'正向':'负向',stage:'问题解决',text:'',source:'用户补充',take:true});
   draw();
   panel().querySelector('textarea[data-note="'+(list.length-1)+'"]').focus();
  }else if(action==='confirm'&&!canConfirm(row))return;
  else if(['confirm','edit','skip','refreshOne'].includes(action))void submit(action,row);
 });
 function mount(){
  clearTimeout(timer);++request;
  if(!panel())return;
  const params=route(),id=params.get('id'),from=params.get('source');
  origin=!!id;
  const retrospective=from==='retrospective'||!from&&id?.startsWith('LOCAL');
  task=!!id&&!from&&!retrospective;
  query='';active=id?(retrospective?'retrospective:':'dts:')+id:'';
  rows=[];
  if(sending){loading=true;draw();}
  else void load();
 }
 return {mount,rulesButton};
}
