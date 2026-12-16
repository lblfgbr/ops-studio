const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pencil='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4m-2-6a2 2 0 0 1 3 3L7 19l-5 2 2-5Z"/></svg>';
const git='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M6 8v8m0 0c0-6 12-1 12-8"/></svg>';
const editable=new Set(['待确认','已暂缓','UT 失败','失败','已中断']);
const repairName=(ref,user,id)=>`${ref}_${user}_${id}`;

function error(ref,user,id){
 if(!ref)return '请输入目标分支，例如 master 或 release/27A。';
 if(ref.length>200)return '目标分支不能超过 200 个字符。';
 if(!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(ref)||ref.includes('..')||ref.includes('//')||/[/.]$/.test(ref)||ref.split('/').some(s=>s.startsWith('.')||s.endsWith('.lock')))
  return '目标分支格式无效。请以字母或数字开头，可使用点、短横线、下划线和斜杠，例如 release/27A。';
 if(user&&repairName(ref,user,id).split('/').some(s=>s.length>255))return '拼接工号和单号后的修复分支过长，请缩短目标分支。';
 return '';
}
function current(ticket,run){
 const suggested=ticket.version.branch||'';
 const active=run&&!run.superseded?run:null;
 const branch=active?.branch||ticket.targetBranch||suggested;
 const locked=!!active&&(!editable.has(active.state)||active.step===4);
 return {id:ticket.id,title:ticket.title,branch,suggested,run:active,manual:!!ticket.targetBranch,locked};
}
function button(target,disabled=false){
 const {branch,id,locked,suggested,manual}=target;
 const label=esc(branch||'设置分支');
 if(locked)return `<span class="iv-target iv-locked" title="${label} · ${esc(target.run.state)}，当前任务分支已锁定">${git}<span>${label}</span></span>`;
 return `<button type="button" class="iv-target${manual||branch!==suggested?' iv-custom':''}" data-ix="target" data-id="${esc(id)}" aria-haspopup="dialog" aria-label="修改目标分支，当前 ${label}" title="${label} · 点击修改目标分支" ${disabled?'disabled':''}>${git}<span>${label}</span>${pencil}</button>`;
}
function editor(target,candidates){
 const {id,title,branch,suggested,run}=target;
 const refs=[...new Set([branch,suggested,...candidates].filter(Boolean))];
 return `<form id="iv-target-form" novalidate>
 <h2 id="iv-target-title">修改目标分支</h2>
 <div class="iv-context">${run?esc(run.repo)+'　·　':''}${esc(id)}</div>
 <h3>${esc(title)}</h3>
 <label>目标分支<input name="target" list="iv-branches" spellcheck="false" autocomplete="off" value="${esc(branch)}" placeholder="选择或输入目标分支" required></label>
 <datalist id="iv-branches">${refs.map(v=>`<option value="${esc(v)}"></option>`).join('')}</datalist>
 <div class="ixline iv-suggest"><span>系统建议　<code>${esc(suggested||'待确认')}</code></span>
 <button type="button" class="kc-btn quiet" data-ix="restore-target">恢复建议</button></div>
 <section><b>${git}修复分支预览</b><code id="iv-source" aria-live="polite"></code></section>
 <p>${run?'换分支后将重新分析，原任务保留用于追溯。新方案仍需你确认。':'只修改本单的目标分支。重新推断会保留手动选择，问题版本保持不变。'}</p>
 <div id="iv-target-error" role="alert"></div>
 <div class="ixline ixactions"><button type="button" class="kc-btn" data-ix="close">取消</button>
 <button type="submit" class="kc-btn primary">${run?'换分支并重新分析':'保存分支'}</button></div></form>`;
}
function preview(form,target,user){
 const value=form.elements.target.value.trim();
 form.querySelector('#iv-source').textContent=error(value,user,target.id)?'请填写有效的目标分支':user?repairName(value,user,target.id):'请先在配置中心填写工号';
 form.querySelector('[data-ix=restore-target]').disabled=!target.suggested||value===target.suggested;
 form.querySelector('[type=submit]').disabled=value===target.branch&&(!!target.run||!target.manual||value!==target.suggested);
 form.elements.target.removeAttribute('aria-invalid');
 form.querySelector('#iv-target-error').replaceChildren();
}

export const issueTarget={current,button,editor,preview,error};
