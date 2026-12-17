// Keep issue experience out of the document library and knowledge search.
export function createIssueExperience(root,esc,icon){
 const endpoint='/api/issues/experience';
 const archive='/issues.html#/list?scope=closed';
 const closed=row=>['关闭','已关闭'].includes(row.status?.trim());
 const linkedId=()=>new URLSearchParams(location.hash.split('?')[1]).get('id');
 const groups={all:'全部',draft:'待确认',tracking:'跟踪中',confirmed:'已确认',ignored:'已忽略'};
 const stages=['模块识别','类型判断','问题解决'];
 const edits=new Map();
 let rows=[],active='',filter='all',rules=false,origin=false,pending=null;
 let loading=false,sending=false,stale=false,error='',notice='',timer,request=0;
 const panel=()=>root.querySelector('#kx');
 const selected=()=>rows.find(row=>row.id===active);
 const matches=row=>filter==='all'||row.group===filter;
 const busy=row=>sending||stale||row.busy;
 const disabled=condition=>condition?'disabled':'';
 const button=(action,text,style='',attrs='')=>`<button type="button" class="kc-btn ${style}" data-kx="${action}" ${attrs}>${text}</button>`;
 const link=(action,text,attrs='')=>`<button type="button" class="kx-link" data-kx="${action}" ${attrs}>${text}</button>`;
 const pill=row=>`<span class="kx-pill ${esc(row.group)}">${esc(row.label)}</span>`;
 const notes=row=>edits.get(row.id)?.notes||row.notes;
 const kept=row=>notes(row).filter(n=>n.take);
 const canConfirm=row=>!busy(row)&&kept(row).length>0&&kept(row).every(n=>n.text.trim()&&n.text.length<=420);

 function rulesButton(){
  return `<button class="kc-btn" type="button" id="kx-rules" aria-expanded="${rules}">${icon('book')}${rules?'收起规则':'跟踪规则'}</button>`;
 }
 function badge(){
  return pending?`<span class="kc-count" title="待确认问题单">${pending}</span>`:'';
 }
 function updateBadge(items){
  pending=items.filter(r=>r.group==='draft').length;
  const tab=root.querySelector('.kc-tabs [data-value=experience]');
  tab?.querySelector('.kc-count')?.remove();
  tab?.insertAdjacentHTML('beforeend',badge());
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
 function note(n,i,editable=false){
  const name=esc(n.kind)+'经验 '+(i+1);
  const field=`data-note="${i}"`;
  const select=(values,value,key,title)=>`<select ${field} data-part="${key}" aria-label="${name}的${title}">${values.map(v=>`<option ${v===value?'selected':''}>${v}</option>`).join('')}</select>`;
  return `<div class="kx-entry ${n.kind==='正向'?'kx-positive':'kx-negative'} ${n.take?'':'kx-muted'}">
    <div class="kx-line"><div class="kx-meta">${editable?select(['正向','负向'],n.kind,'kind','方向')+select(stages,n.stage,'stage','适用阶段'):`<b>${esc(n.kind)} · ${esc(n.stage)}</b>`}
     <small>${esc(n.source)}</small></div>
     ${editable?`<label><input type="checkbox" ${field} data-part="take" ${n.take?'checked':''}>收录</label>`:''}</div>
    ${editable?`<textarea rows="2" maxlength="420" aria-label="${name}内容" ${field} data-part="text" placeholder="写明适用条件、具体做法或要避免的错误">${esc(n.text)}</textarea>`:`<p>${esc(n.text)}</p>`}
    </div>`;
 }
 function footer(row){
  const count=kept(row).length,ok=canConfirm(row);
  return `<small>${sending?'正在核对状态…':ok?'仅用于 '+esc(row.module)+' · '+esc(row.version)+' 的对应阶段':count?'请补全所选经验内容':'请勾选要收录的经验'}</small>
   <div class="kx-actions">${link('skip','不收录本单')}${button('confirm','确认入库（'+count+' 条）','primary',disabled(!ok))}</div>`;
 }
 function usage(row){
  return `<details data-kx-usage><summary>查看后续问题单如何使用</summary>
    <p>示例范围　${esc(row.module)} · ${esc(row.version)}　同类问题命中时，只提供当前阶段的已确认经验。</p>
    ${stages.map(stage=>{
     const related=kept(row).filter(n=>n.stage===stage);
     return `<div class="kx-usage"><b>${stage}</b>${related.map(n=>`<p>${n.kind==='正向'?'可参考':'需避免'} · ${esc(n.text)}</p>`).join('')||'　无相关经验'}</div>`;
    }).join('')}<p>其他版本不引用本单经验。业务实现以目标分支的代码和仓内知识为准。</p></details>`;
 }
 function review(row){
  if(row.group==='tracking'||row.busy||stale){
   const retry=row.reason.includes('重新生成');
   return `<div class="kx-wait"><h3>${icon('clock')}${stale?'请重新加载':row.busy?'正在核实问题单与合入记录':esc(row.label)}</h3>
    <p>${stale?'当前状态已过期，请重新加载最新记录。':esc(row.reason)}</p>
    ${stale||row.busy||row.label==='已停止'?'':button('refreshOne',retry?'重试总结':'刷新本单','',disabled(sending))}</div>`;
  }
  if(row.group==='draft'){
   const limit=disabled(notes(row).length>=20);
   return `<fieldset ${disabled(sending)}><div class="kx-review"><div class="kx-line"><h3>经验草稿 <small>V${esc(row.rev)}</small></h3>
    <div class="kx-actions">${link('positive','＋ 正向经验',limit)}${link('negative','＋ 负向经验',limit)}</div></div>
    <p class="kx-hint">请区分实际合入的做法与验证结论。可逐条编辑或取消收录，确认前不会用于其他单据。</p>
    ${notes(row).map((n,i)=>note(n,i,true)).join('')}</div>
    <div class="kx-foot">${footer(row)}</div></fieldset>`;
  }
  const included=row.group==='confirmed',list=included?kept(row):[];
  return `<div class="kx-review"><div class="kx-line"><h3>${included?'已收录 '+list.length+' 条经验':'本单未收录'}</h3>
   ${button('edit',included?'撤回并编辑':'恢复草稿','',disabled(sending))}</div>
   <p class="kx-hint">${included?'仅在 '+esc(row.module)+' · '+esc(row.version)+' 的对应阶段用作参考。撤回后暂停复用。':'本单经验不会进入分析或识别。'}</p>
   ${list.map((n,i)=>note(n,i)).join('')}${included?usage(row):''}</div>`;
 }
 function details(row){
  return `<article class="kx-detail" aria-label="经验详情" data-id="${esc(row.id)}">
    <div class="kx-title"><div class="kx-line"><h2>${esc(row.title)}</h2>${pill(row)}</div>
    <div class="kx-line"><small>${esc(row.id)} · ${esc(row.module)} · ${esc(row.type)} · ${esc(row.version)}</small></div></div>
    ${facts(row)}${review(row)}
    <details class="kx-history"><summary>跟踪记录 · ${row.history.length} 条</summary>
    <ol>${row.history.map(l=>`<li>${esc(l)}</li>`).join('')}</ol>
    ${row.previous.length?`<details><summary>上一轮经验 · 已停用</summary>${row.previous.map((n,i)=>note(n,i)).join('')}</details>`:''}
    </details></article>`;
 }

 function ticket(row){
  const context=row.group==='tracking'?row.status:row.adoption;
  return `<button type="button" class="kx-ticket" data-kx="select" data-id="${esc(row.id)}" aria-pressed="${row.id===active}" ${disabled(sending)}>
   <span class="kx-line"><small>${esc(row.id)}</small>${pill(row)}</span><b>${esc(row.title)}</b>
   <small>${esc([row.module,row.version,context].filter(Boolean).join(' · '))}</small>
  </button>`;
 }
 function content(){
  if(loading)return '<div class="kc-panel kx-empty" role="status">正在加载问题单经验…</div>';
  if(!rows.length&&error)return '';
  const row=selected();
  if(!row){
   const text=active?'未找到问题单 '+esc(active)+' 的跟踪记录。':!rows.length?'暂时没有跟踪的问题单。':'没有“'+groups[filter]+'”问题单。';
   return `<div class="kc-panel kx-empty"><p>${text}</p>${rows.length?link('filter','查看全部','data-group="all"'):`<a href="${archive}">查看问题单列表</a>`}</div>`;
  }
  return `<div class="kx-split kc-panel"><div class="kx-list" role="group" aria-label="跟踪的问题单">
    ${rows.filter(matches).map(ticket).join('')}</div>${details(row)}</div>`;
 }
 function page(){
  const counts={all:rows.length,draft:0,tracking:0,confirmed:0,ignored:0};
  for(const row of rows)counts[row.group]++;
  return `${rules?`<div class="kx-rules">
    <section><h3>按单号跟踪</h3><p>离开个人待办仍继续回查。仅 DTS 状态为“关闭”或“已关闭”才总结。验证通过、已合入或撤销均不算闭环。</p></section>
    <section><h3>以实际合入为准</h3><p>核对目标版本的关联 MR、合入提交和代码差异，包含手工修复。未采纳建议不等于建议有误。</p></section>
    <section><h3>逐条确认后复用</h3><p>按正向做法、负向教训分别收录。退回开发或补充合入会停用旧结论，新草稿需要重新确认。</p></section>
   </div>`:''}
   <div class="kx-tabs" role="group" aria-label="按经验状态筛选">${Object.entries(groups).map(([key,label])=>`<button type="button" data-kx="filter" data-group="${key}" aria-pressed="${filter===key}" ${disabled(loading||sending)}>${label} <span>${counts[key]}</span></button>`).join('')}
    ${link('refresh','刷新跟踪',disabled(loading||sending||stale))}
    ${origin?`<a class="kx-link" href="${archive}">返回问题单列表</a>`:''}</div>
   ${error?`<div class="kx-banner" role="alert">${esc(error)}${link('reload','重新加载',disabled(sending))}</div>`:
    notice?`<div class="kx-banner" role="status">${esc(notice)}</div>`:''}
   ${content()}`;
 }
 function draw(){
  const host=panel();
  if(!host)return;
  const same=host.querySelector('.kx-detail')?.dataset.id===active;
  const open=same?[...host.querySelectorAll('details')].map(d=>d.open):[];
  const list=host.querySelector('.kx-list');
  const focus=document.activeElement;
  const selection=same&&focus?.matches('#kx [data-note]')?{
   index:focus.dataset.note,part:focus.dataset.part,start:focus.selectionStart,end:focus.selectionEnd
  }:null;
  host.innerHTML=page();
  if(same){
   host.querySelectorAll('details').forEach((d,i)=>d.open=!!open[i]);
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
  rows=items.filter(closed);
  for(const [id,edit] of edits){
   const row=rows.find(r=>r.id===id);
   if(!row||row.revision!==edit.revision||row.group!=='draft'){
    if(!sending&&id===active)notice='问题单或合入记录已变化，之前的编辑未提交，请重新核对。';
    edits.delete(id);
   }
  }
  if(active&&selected()&&!matches(selected()))filter='all';
  // Reopening can remove the default selection. Never replace an explicit deep link with another ticket.
  if(!selected()&&!linkedId())active=rows.find(matches)?.id||'';
  updateBadge(rows);
 }
 async function api(path='',body){
  const options=body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{method:'GET'};
  const res=await fetch(endpoint+path,options);
  const data=await res.json();
  if(!res.ok)throw Object.assign(Error(data.message||'读取问题单经验失败'),{status:res.status});
  return data;
 }
 // The server watches DTS and CodeHub. Polling this view only reads its latest snapshot.
 function schedule(){
  clearTimeout(timer);
  if(panel()&&!document.hidden&&!sending&&!stale){
   timer=setTimeout(()=>void load(true),rows.some(r=>r.busy)?2500:60000);
  }
 }
 document.addEventListener('visibilitychange',()=>{
  clearTimeout(timer);
  if(!document.hidden&&panel()&&!sending&&!loading)void load(true);
 });
 async function load(quiet=false){
  const sequence=++request;
  let redraw=true;
  clearTimeout(timer);
  if(!quiet){loading=true;error='';notice='';draw();}
  try{
   const {items}=await api();
   if(sequence!==request)return;
   // Avoid resetting IME composition, scroll positions or selections on a quiet poll.
   if(quiet&&!stale&&items.length===rows.length&&items.every((r,i)=>{
    const old=rows[i];
    return old.id===r.id&&old.status===r.status&&old.revision===r.revision&&old.group===r.group&&old.busy===r.busy;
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
 async function submit(action,row){
  clearTimeout(timer);
  ++request;
  const refresh=action==='refresh'||action==='refreshOne';
  const id=row?.id;
  const body=refresh?(action==='refreshOne'?{id}:{}):{action,revision:row.revision};
  if(action==='confirm')body.notes=notes(row);
  sending=true;error='';notice=refresh?'正在发起回查…':'正在核对状态并保存…';
  draw();
  try{
   const result=await api(refresh?'/refresh':'/'+encodeURIComponent(id)+'/review',body);
   reconcile(refresh?result.items:rows.map(r=>r.id===id?result.item:r));
   notice=refresh?'已发起跟踪回查。':({confirm:'已确认入库，可查看对应阶段的使用方式。',skip:'本单未收录。',edit:'已恢复草稿，等待确认。'})[action];
  }catch(e){
   notice='';
   error=e.message||'操作失败，请重新加载';
   if(e.status===409){
    stale=true;
    await load(true);
   }
  }finally{
   sending=false;draw();schedule();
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
  n[part]=part==='take'?field.checked:field.value;
  const entry=field.closest('.kx-entry');
  entry.classList.toggle('kx-muted',!n.take);
  entry.classList.toggle('kx-negative',n.kind==='负向');
  entry.classList.toggle('kx-positive',n.kind==='正向');
  panel().querySelector('.kx-foot').innerHTML=footer(row);
 }
 root.addEventListener('input',e=>{if(e.target.matches('#kx textarea[data-note]'))change(e.target);});
 root.addEventListener('change',e=>{if(e.target.matches('#kx select[data-note],#kx input[data-note]'))change(e.target);});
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
  if(action==='filter'||action==='select'){
   if(action==='filter')filter=b.dataset.group;
   active=action==='select'?b.dataset.id:rows.find(matches)?.id||'';
   history.replaceState({},'','#experience'+(active?'?id='+encodeURIComponent(active):''));
   notice='';if(!stale)error='';
   draw();
   if(action==='filter')panel().querySelector('[data-group="'+filter+'"]').focus({preventScroll:true});
   else{
    const article=panel().querySelector('.kx-detail');
    if(article&&(article.getBoundingClientRect().top<0||window.innerWidth<=900))article.scrollIntoView?.({block:'start'});
   }
   return;
  }
  if(action==='reload')return void load();
  if(action==='refresh')return void submit(action,row);
  if(!row||busy(row))return;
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
  clearTimeout(timer);
  if(!panel()){
   if(pending===null){
    pending=0;
    const initial=request;
    api('?brief=1').then(({items})=>{
     if(initial===request&&items)updateBadge(items);
    }).catch(()=>{/* A missing count must not block the document library. */});
   }
   return;
  }
  const id=linkedId();
  origin=!!id;
  filter='all';active=id||'';
  if(sending)draw();
  else void load();
 }
 return {mount,rulesButton,badge};
}
