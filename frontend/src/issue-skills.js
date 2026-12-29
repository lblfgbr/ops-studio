// Issue choices are per ticket. The server resolves eligibility and freezes versions on launch.
export function issueSkillSummary(summary,esc){
 if(!summary)return '';
 return `<section class="ia-cap ia-skill-summary"><div><strong>问题单 Skill</strong>
  <a class="kc-btn quiet" href="/knowledge.html#skills">Skill 库</a></div>
  <div>通用默认　${summary.defaults.map(title=>`<span>${esc(title)}</span>`).join('')||'未设置'}
   <a class="kc-btn" href="/knowledge.html#skills">设置默认加载</a></div>
  <div>业务配置　${esc(summary.modules)} 个业务模块已指定 Skill
   <button type="button" class="kc-btn" data-ia="preview">试用问题单</button></div></section>`;
}

export function issueSkillReport(skills,esc){
 if(!skills)return '';
 return `<div class="ia-skill-report"><div><strong>本次加载 ${skills.length} 个 Skill</strong>
  <button type="button" data-run-skills="${esc(JSON.stringify(skills))}">查看记录</button></div>
  ${skills.map(s=>`<span>${esc(s.title)} v${esc(s.version)}</span>`).join('')||'按常规流程分析'}</div>`;
}

export function createIssueSkills({root,request,esc,icon}){
 const ver=s=>`${esc(s.title)} <small>v${esc(s.version)}</small>`;
 const inspect=(s,title)=>`<button type="button" data-issue-skill="${esc(s.id)}" data-version="${esc(s.version)}" aria-label="查看 ${esc(s.title)} 内容">${title}</button>`;
 function dialog(title,body,confirm){
  const d=root.ownerDocument.createElement('dialog');
  d.className='ia ia-skill-dialog';
  d.setAttribute('aria-label',title);
  d.innerHTML=`<header><h2>${esc(title)}</h2><button type="button" aria-label="关闭">×</button></header>
   <div class="ia-skill-body">${body}</div>
   <footer><button type="button" class="kc-btn">${confirm?'取消':'返回'}</button>${confirm?'<button type="button" class="kc-btn primary">应用到本单</button>':''}</footer>`;
  (root.querySelector('.ix')||root).append(d);
  d.addEventListener('close',()=>d.remove(),{once:true});
  for(const button of d.querySelectorAll('header button,footer button'))button.onclick=()=>{
   if(button.classList.contains('primary'))confirm(d);
   d.close();
  };
  d.showModal();
  return d;
 }
 root.addEventListener('click',async e=>{
  const report=e.target.closest('[data-run-skills]');
  if(report){
   const items=JSON.parse(report.dataset.runSkills);
   return dialog('本次 Skill 加载记录','<p>生成方案时已固定版本，后续调整不影响本次任务。</p>'+
    (items.map(s=>`<div class="ia-skill-row"><b>${ver(s)}</b><span>${esc(s.origin)}</span>${inspect(s,'查看内容')}</div>`).join('')||'本单未加载 Skill。'));
  }
  const el=e.target.closest('[data-issue-skill]');
  if(!el)return;
  const {issueSkill:id,version}=el.dataset;
  const d=dialog('Skill 内容','正在读取…'),slot=d.querySelector('.ia-skill-body');
  try{
   const s=await request('/api/skills/'+encodeURIComponent(id)+'/versions/'+encodeURIComponent(version));
   slot.innerHTML=`<b>${ver(s)}</b><p>${esc(s.desc)}</p><pre>${esc(s.text)}</pre>`;
  }catch(error){slot.textContent=error.message;}
 });

 function attach(node,session,data,preview){
  const {moduleName,skills}=data;
  if(!skills)return;
  const choices=node.querySelector('[data-issue-skills]');
  const normal=s=>s.origin!=='本单指定';
  const defaults=skills.filter(normal).map(s=>s.id);
  if(session.skills?.module!==moduleName)delete session.skills;
  if(session.skills){
   // A concurrent settings edit may have removed a previously selected Skill.
   const available=new Set(skills.map(s=>s.id));
   for(const key of ['ids','shown'])session.skills[key]=session.skills[key].filter(id=>available.has(id));
  }
  function draw(){
   const ids=session.skills?.ids??defaults;
   const visible=skills.filter(s=>normal(s)||ids.includes(s.id)||session.skills?.shown.includes(s.id));
   const checked=s=>ids.includes(s.id)?'checked':'';
   const label=s=>`<span class="ia-skill-origin" data-origin="${esc(s.origin)}">${esc(s.origin)}</span>`;
   const row=s=>`<div class="ia-skill-row"><label><input type="checkbox" data-skill-id="${esc(s.id)}" ${checked(s)}>
    <span>${ver(s)}</span></label>${label(s)}${inspect(s,icon?.('file')||'查看')}</div>`;
   choices.innerHTML=`<div class="ia-line"><strong>问题单 Skill</strong><small>已选 ${ids.length} 个</small>
    <button type="button" data-restore-skills>恢复默认</button></div>
    <p>${esc(moduleName)} · ${preview?'仅预览，选择不会带入任务。':'仅对本单生效，可取消默认项或追加其他 Skill。'}</p>
    <div class="ia-skill-list">${visible.map(row).join('')||'<p>未选择 Skill，本次将按常规流程分析。</p>'}
     ${visible.length<skills.length?'<button type="button" data-add-skills>＋ 选择更多 Skill</button>':''}</div>`;
   function apply(ids){
    session.skills={module:moduleName,ids,shown:[...visible.map(s=>s.id),...ids]};
    draw();
   }
   choices.querySelector('[data-restore-skills]').onclick=()=>{delete session.skills;draw();};
   const more=choices.querySelector('[data-add-skills]');
   if(more)more.onclick=()=>dialog('选择本单 Skill',`<p>已筛选适用于「${esc(moduleName)}」的 Skill。本次增减不会修改默认设置。</p>
    ${skills.map(s=>`<label class="ia-skill-row"><input type="checkbox" value="${esc(s.id)}" ${checked(s)}>
     <span><b>${ver(s)}</b><small>${esc(s.desc)}</small></span>${label(s)}</label>`).join('')}`,
    d=>apply([...d.querySelectorAll('input:checked')].map(input=>input.value)));
  }
  choices.onchange=e=>{
   const id=e.target.dataset.skillId;
   const shown=[...choices.querySelectorAll('[data-skill-id]')];
   session.skills={module:moduleName,ids:shown.filter(el=>el.checked).map(el=>el.dataset.skillId),shown:shown.map(el=>el.dataset.skillId)};
   draw();
   [...choices.querySelectorAll('[data-skill-id]')].find(el=>el.dataset.skillId===id)?.focus({preventScroll:true});
  };
  draw();
 }
 return attach;
}
