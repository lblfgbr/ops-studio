// Only an excerpt captured by the backend can be presented as Agent input.
// Older snapshots keep the local notes, including records without image indices.
function history(images){
 if(!images)return;
 const {items,notes=[],status}=images;
 if(!items?.length||items.filter(item=>item.state==='recognized').length!==notes.length)
  return {状态:status,历史摘要:notes};
 let next=0;
 return {状态:status,逐图:items.map(({state},index)=>({
  序号:index+1,状态:state==='skipped'?'已跳过':state==='failed'?'识别失败':'已识别',
  摘要:state==='recognized'?notes[next++]:undefined
 }))};
}

function firstLine(text){
 const problem=/【问题描述】\s*([^【#\n]+)/.exec(text)?.[1];
 const line=(problem||text).split(/\r?\n/).map(s=>s.replace(/^(?:\s*\d+[.、]\s+)?[\s#*-]*/,'').replace(/\*\*/g,'').trim())
  .find(s=>s&&!/^清晰度[：:]|^(?:场景说明|内容概括|问题描述)[：:]?$/.test(s))||text;
 return line.length>110?line.slice(0,110)+'…':line;
}

export function createAgentInput({esc,icon}){
 const snapshots=new WeakMap();
 function preview(button,agent){
  const dialog=button.ownerDocument.createElement('dialog');
  dialog.className='ev-preview';
  dialog.setAttribute('aria-label','发给 Agent 的内容');
  dialog.innerHTML=`<header><h3>发给 Agent 的内容</h3>
   <button type="button" class="kc-btn quiet icon" aria-label="关闭预览" data-ev-close>${icon('close')}</button></header>
   <div class="ev-inner"><p>定位请求节选，仅展示本次单据与截图相关字段。原图和预览地址不随摘要发送。</p>
   <h4>定位要求</h4><p class="ev-policy">${esc(agent.instruction)}</p>
   <h4>分析输入</h4><pre tabindex="0">${esc(JSON.stringify(agent.excerpt,null,2))}</pre></div>`;
  dialog.querySelector('[data-ev-close]').onclick=()=>dialog.close();
  dialog.onclick=event=>{if(event.target===dialog)dialog.close()};
  dialog.onclose=()=>{dialog.remove();if(button.isConnected)button.focus({preventScroll:true})};
  button.closest('#ixdialog').append(dialog);
  dialog.showModal();
 }
 function shots(images){
  const old=images?.历史摘要;
  const rows=images?.逐图||old?.map(摘要=>({摘要}))||[];
  const count=rows.filter(row=>row.摘要).length;
  const label=!count?'无可用摘要':old?'历史摘要 '+count+' 条':'已识别 '+count+' / '+rows.length+' 张';
  const hint=old?.length?'未保存可靠的原图编号，按摘要顺序展示。':!rows.length?images?.状态||'未提供截图摘要。':'';
  return `<div class="ev-label"><b>${icon('picture')}截图摘要</b><span class="${count===rows.length?'':'ev-attn'}">${label}</span></div>
   ${hint?'<p class="ev-hint">'+esc(hint)+'</p>':''}
   <div class="ev-shots">${rows.map(({序号,状态,摘要},i)=>{
    const title=old?'摘要 '+(i+1):'截图 '+esc(序号);
    if(!摘要)return `<div class="ev-missing"><b>${title}</b><span>${状态==='无可用摘要'?'无可用摘要':esc(状态)+' · 无摘要'}</span></div>`;
    return `<details class="ev-shot"><summary><b>${title}</b><span>${esc(firstLine(摘要))}</span>${icon('chev')}</summary>
     <p>${esc(摘要)}</p></details>`;
   }).join('')}</div>`;
 }
 function card(run,data,agent){
  const scope=run.repositories?.length?run.repositories.join('、'):run.repo;
  const {title,detail}=agent?agent.excerpt.单据:data;
  const note=agent?agent.excerpt.要求:data.note;
  const description=detail?'<details><summary><span>'+esc(firstLine(detail))+'</span>'+icon('chev')+'</summary><p>'+esc(detail)+'</p></details>':'未填写';
  return `<article class="ev-card">
   <header><h3>${icon('file')}本次分析输入</h3>${agent?'<button type="button" data-ev-preview>查看发送内容 '+icon('chev')+'</button>':'<small>任务快照</small>'}</header>
   <dl class="ev-details"><dt>问题标题</dt><dd>${esc(title||(agent?'未填写':run.title))}</dd>
    <dt>分析范围</dt><dd>${esc(scope||'未记录')} · ${esc(run.branch)}</dd>
    <dt>问题描述</dt><dd>${description}</dd>
    <dt>补充要求</dt><dd>${esc(note||'未填写')}</dd></dl>
   ${shots(agent?agent.excerpt.截图摘要:history(data.images))}</article>`;
 }
 function mount(slot){
  const entry=snapshots.get(slot);
  if(!entry)return;
  const panel=slot.closest('.iq-panel');
  const context=panel.querySelector('.iq-pi-context');
  if(context!==entry.node)context.replaceWith(entry.node);
  const description=panel.querySelector('[data-run-description]');
  if(description)description.textContent=entry.description;
 }
 function input(slot,run,data,agent){
  const node=slot.ownerDocument.createElement('div');
  node.className='iq-pi-context';
  if(!data)node.textContent=data===null?'旧任务未保存分析输入。':'无法读取本次分析输入。';
  else{
   node.innerHTML=card(run,data,agent);
   const button=node.querySelector('[data-ev-preview]');
   if(button)button.onclick=()=>preview(button,agent);
  }
  snapshots.set(slot,{node,description:data?.detail||run.title});
  mount(slot);
 }
 return {mount,input};
}
