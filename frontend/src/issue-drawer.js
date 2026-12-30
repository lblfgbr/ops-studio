import {createDesignReader} from './issue-design-reader.js';
import {createAgentInput} from './issue-agent-input.js';
import {confirmPublish,compileField,compileChoice,compileDraft,mountCompile} from './issue-publish.js';
import {issueLogStage,waitingForLogProduct} from './issue-views.js';
import {createIssuePi} from './issue-pi.js';
import {issueSkillReport} from './issue-skills.js';

// Refreshes can replace the content while the handle is being dragged.
// Keep pointer capture on the dialog and widths local to this page.
function drawerResize(root){
 const win=root.ownerDocument.defaultView,widths=new Map();
 const minimum=()=>Math.min(480,win.innerWidth);
 let drag=null,splitWidth;
 function sizeSplit(dialog,width){
  const handle=dialog.querySelector('.iq-split');
  if(!handle)return;
  const grid=handle.parentElement,maximum=Math.max(340,grid.clientWidth-380);
  // Shrinking the drawer temporarily clamps the left column in CSS. Keep
  // the user's preferred width for when the drawer is widened again.
  if(width!=null)splitWidth=Math.round(Math.max(340,Math.min(width,maximum)));
  if(splitWidth)dialog.style.setProperty('--iq-left',splitWidth+'px');
  else dialog.style.removeProperty('--iq-left');
  handle.setAttribute('aria-valuemin','340');
  handle.setAttribute('aria-valuemax',maximum);
  handle.setAttribute('aria-valuenow',grid.querySelector('.iq-primary').offsetWidth);
 }
 function size(dialog,width){
  const edge=dialog?.querySelector('.iq-resize');
  if(!edge)return;
  const key=edge.dataset.drawer;
  if(width!=null)widths.set(key,Math.round(Math.max(minimum(),Math.min(width,win.innerWidth))));
  const value=widths.get(key);
  if(value)dialog.style.setProperty('--drawer-width',Math.min(value,win.innerWidth)+'px');
  else dialog.style.removeProperty('--drawer-width');
  edge.setAttribute('aria-valuemin',minimum());
  edge.setAttribute('aria-valuemax',win.innerWidth);
  edge.setAttribute('aria-valuenow',dialog.offsetWidth);
  sizeSplit(dialog);
 }
 root.addEventListener('pointerdown',e=>{
  const edge=e.target.closest('.iq-resize,.iq-split');
  if(!edge||e.button!==0||!e.isPrimary)return;
  const dialog=edge.closest('dialog'),split=edge.matches('.iq-split');
  const width=split?edge.parentElement.querySelector('.iq-primary').offsetWidth:dialog.offsetWidth;
  e.preventDefault();
  drag={dialog,id:e.pointerId,offset:width-e.clientX,resize:split?sizeSplit:size};
  dialog.setPointerCapture(e.pointerId);
  dialog.classList.add(split?'iq-splitting':'iq-resizing');
 });
 root.addEventListener('pointermove',e=>{
  if(drag&&drag.id===e.pointerId)drag.resize(drag.dialog,e.clientX+drag.offset);
 });
 root.addEventListener('lostpointercapture',e=>{
  if(drag&&drag.id===e.pointerId){
   drag.dialog.classList.remove('iq-resizing','iq-splitting');
   drag=null;
  }
 });
 root.addEventListener('dblclick',e=>{
  const dialog=e.target.closest('#ixdialog'),edge=dialog?.querySelector('.iq-resize');
  // Pointer capture can retarget the double click to the dialog itself.
  const handle=dialog?.querySelector('.iq-split');
  if(handle?.offsetWidth){
   const rect=handle.getBoundingClientRect();
   if(e.clientX>=rect.left&&e.clientX<=rect.right&&e.clientY>=rect.top&&e.clientY<=rect.bottom){
    splitWidth=undefined;sizeSplit(dialog);return;
   }
  }
  if(!edge||Math.abs(e.clientX-dialog.getBoundingClientRect().right)>12)return;
  widths.delete(edge.dataset.drawer);
  size(dialog);
 });
 root.addEventListener('keydown',e=>{
  const edge=e.target.closest('.iq-resize,.iq-split');
  if(!edge)return;
  const dialog=edge.closest('dialog'),split=edge.matches('.iq-split'),delta=e.shiftKey&&!split?100:24;
  const width=split?edge.parentElement.querySelector('.iq-primary').offsetWidth:dialog.offsetWidth;
  const values={ArrowLeft:width-delta,ArrowRight:width+delta,Home:split?340:minimum(),End:split?Infinity:win.innerWidth};
  if(!Object.hasOwn(values,e.key))return;
  e.preventDefault();
  if(split)sizeSplit(dialog,values[e.key]);
  else size(dialog,values[e.key]);
 });
 win.addEventListener('resize',()=>size(root.querySelector('#ixdialog[open]')));
 // Recompute the separator value after returning from expanded output and
 // when a scrollbar changes the space available to the two columns.
 const observer=win.ResizeObserver&&new win.ResizeObserver(([entry])=>{
  const dialog=entry.target.closest('#ixdialog[open]');
  if(dialog)sizeSplit(dialog);
 });
 return dialog=>{
  observer?.disconnect();
  size(dialog);
  const grid=dialog.querySelector('.iq-review-grid');
  if(grid){
   observer?.observe(grid);
   observer?.observe(grid.querySelector('.iq-primary'));
  }
 };
}
function edge(key){
 return `<div class="iq-resize" data-drawer="${key}" role="separator" tabindex="0" aria-label="拖动调整抽屉宽度" aria-orientation="vertical" title="左右拖动调整宽度，双击恢复默认宽度"><span></span></div>`;
}

const logCount=items=>items.filter(item=>['downloaded','failed','skipped'].includes(item.state)).length;
function logPack(run,esc){
 const job=run.osmu;
 if(!job?.jobId)return '';
 const location=run.workspaceVersion===2?'原包保存在任务目录的 logs/ 下':'';
 return `<div class="ia-pack"><span>${esc([job.environment,location].filter(Boolean).join(' · '))}</span>
  <a href="/?osmuJob=${encodeURIComponent(job.jobId)}#/container/logs" target="_blank" rel="noopener noreferrer">查看采集记录与原包 ↗</a></div>`;
}
function logProgress(run,esc){
 if(waitingForLogProduct(run)){
  const {jobId,products}=run.osmu;
  return `<section class="ia-report" data-outcome="partial" aria-label="选择日志产品">
   <div role="status"><b>日志采集完成</b>共 ${products.length} 个产品。请选择一个，系统将递归解压该产品各服务的日志包。</div>
   <div class="ia-products">${products.map(name=>`<button type="button" class="kc-btn" data-fx="log-product" data-log-product="${esc(name)}" data-job="${esc(jobId)}" data-seq="${esc(run.seq)}">${esc(name)}</button>`).join('')}</div></section>`;
 }
 const items=run.osmu.items,done=logCount(items);
 const labels={queued:'等待采集',running:'采集中',authorization:'等待授权',downloaded:'已采集',skipped:'已跳过',failed:'采集失败'};
 return `<section class="ia-report" data-outcome="running" aria-label="采集进度">
  <div role="status"><b>后台采集</b>已处理 ${done} / ${items.length} 个服务
  <progress max="${items.length}" value="${done}" aria-label="已处理服务数"></progress></div>
  <ul>${items.map(item=>`<li>${esc(item.service)}<span class="${['running','authorization'].includes(item.state)?'ia-active':''}">${labels[item.state]}</span></li>`).join('')}</ul>
  ${logPack(run,esc)}</section>`;
}

function logReport(input,esc){
 const result=input?.collection;
 const badge=(tone,label,text)=>`<div class="ia-report" data-outcome="${tone}"><div><b>${label}</b>${esc(text)}</div></div>`;
 // Historical inputs only prove that a summary was attached, not how many services succeeded.
 if(!result)return input?.materials?.log?badge('success','服务日志','已附日志摘要'):'';
 const {source,files,skipped,reason,items=[],included}=result;
 if(source==='upload')return skipped?
  badge('partial','本地日志 · 部分成功',`已处理 ${files} 个文件 · 跳过 ${skipped} 个 · 已附统计摘要`):
  badge('success','本地日志 · 上传成功',files+' 个文件 · 已附统计摘要');
 if(source==='gateway'&&included)return badge('success','日志采集 · 成功','已附日志网关摘要');
 if(!items.length){
  if(included)return badge('success','服务日志','已附日志摘要');
  const missing={environment:'未选择容器环境',services:'未选择服务',time:'未设置有效采集时段',
   repositories:'本次分析范围内没有模块关联仓库',limit:'采集服务超过 80 个',removed:'已移除摘要',unavailable:'日志采集不可用'}[reason];
  return missing?badge('skipped','日志采集 · 已跳过',missing+'，本次分析不含日志'):
   badge('partial','日志采集 · 未确认','本次分析不含日志');
 }
 const attached=item=>included&&item.state==='downloaded'&&item.included;
 const count=items.filter(attached).length;
 const downloaded=items.filter(item=>item.state==='downloaded').length;
 let tone='partial',title='部分成功';
 if(reason==='interrupted'){tone='failed';title='已中断';}
 else if(count===items.length){tone='success';title='成功';}
 else if(downloaded===items.length&&!count)title='已采集';
 else if(!downloaded){
  if(items.every(item=>item.state==='skipped')){tone='skipped';title='已跳过';}
  else if(items.some(item=>item.state==='unknown'))title='未确认';
  else{tone='failed';title='失败';}
 }
 const status=item=>attached(item)?'已采集 · 已附摘要':
  ({downloaded:'已采集 · 未附摘要',failed:'采集失败',skipped:'已跳过'})[item.state]||'未确认';
 return `<details class="ia-report" data-history="collection" data-outcome="${tone}"><summary><b>日志采集 · ${title}${result.product?' · '+esc(result.product):''}</b>${count?'已附 '+count+' / '+items.length+' 个服务的摘要':'本次分析不含日志'}</summary>
  <ul>${items.map(item=>`<li>${esc(item.service)}<span>${status(item)}</span></li>`).join('')}</ul></details>`;
}

export function createIssueDrawer(options){
 const {root,esc,icon}=options;
 const inputs=createAgentInput({esc,icon});
 // The collection snapshot is immutable for a run. Keep its expanded state with
 // the same input slot when polling or switching between progress and review.
 const reports=new WeakMap();
 function mountReport(slot,run){
  const report=reports.get(slot);
  if(!report||report.isConnected||run.osmu?.pending)return;
  report.querySelector('.ia-pack')?.remove();
  if(run.osmu?.jobId)report.insertAdjacentHTML('beforeend',logPack(run,esc));
  slot.closest('.iq-panel').querySelector('.iq-primary').prepend(report);
 }
 function input(slot,run,data,agent){
  if(!run.osmu?.pending&&!reports.has(slot)){
   const html=logReport(data,esc);
   if(html){
    const template=slot.ownerDocument.createElement('template');
    template.innerHTML=html;
    reports.set(slot,template.content.firstElementChild);
    mountReport(slot,run);
   }
  }
  inputs.input(slot,run,data,agent);
 }
 const designs=createDesignReader(options);
 const pi=createIssuePi({...options,designs}),size=drawerResize(root);
 function track(r,stage,setup,decision,finish){
  const current=stage==='done'?(decision?6:5):stage==='review'?1:stage==='analysis'||r.diagnostic?.code==='ANALYSIS_FAILED'||r.review&&!r.plan&&r.step<=1?0:
   setup||r.step>=3?4:r.step===2?3:2;
  const steps=['Agent 分析','方案审阅','执行修改',r.tests?.includes('文件校验')?'文件校验':'变更验证',setup?'配置 MR':'提交与 MR'];
  if(stage!=='done'||finish)steps.push('经验确认');
  return `<ol class="iq-track" aria-label="任务进度">${steps.map((label,i)=>{
   const past=i<current,here=i===current,failed=here&&stage==='failed',skipped=i===1&&!r.review&&!r.plan;
   const style=skipped?'':past?'past':failed?'err':here?'current':'';
   const status=skipped?'已跳过':i===5?(decision||(here?'待确认':'未开始')):past?'已完成':here?r.state:'未开始';
   return `<li ${here?'aria-current="step"':''} class="${style}"><b aria-label="${esc(status)}">${skipped?'–':past?icon('check'):failed?'!':i+1}</b>${label}</li>`;
  }).join('')}</ol>`;
 }
 function plan(r,reviewing){
  const p=r.plan,previous=r.previousPlan;
  return `<article class="iq-plan-text">
   <h3>${icon('wrench')}修复方案 <span>V${esc(p.version)}</span>${reviewing?'<small>尚未修改文件</small>':''}</h3>
   <p class="iq-lead">${esc(p.solution)}</p>
   ${r.note?'<p class="iq-change">补充要求　'+esc(r.note)+'</p>':''}
   ${previous?`<details class="ip-revised" data-history="previous"><summary>对照上版方案 V${esc(previous.version)}</summary><p>${esc(previous.solution)}</p><p>${esc(previous.files.join('、'))}</p>${designs.slot(previous,'previous')}</details>`:''}
   ${designs.slot(p,'main',r.repo)}
   ${p.hasDesign?'<article data-design-fallback hidden>':''}
   <section><h4>原因与定位</h4><p>${esc(p.cause)}</p>
    ${p.evidence?.length?`<details class="iq-locate" data-history="evidence"><summary>${icon('file')}<code>${esc(p.evidence[0])}</code><span>查看依据</span></summary>
     ${p.evidence.slice(1).map(line=>'<p>'+esc(line)+'</p>').join('')}
     <p>分析范围　${esc(r.repositories?.join('、')||r.repo)} · ${esc(r.branch)} @ ${esc(p.baseSha?.slice(0,9))}</p></details>`:''}
   </section>
   <section><h4>计划修改 ${p.files.length} 个文件 <small>${esc(r.repo)}</small></h4>
    ${p.files.map(file=>`<div class="iq-file">${icon('file')}<code>${esc(file)}</code></div>`).join('')}</section>
   <section><h4>风险与验证</h4><dl class="iq-checks"><dt>风险</dt><dd>${esc(p.risks)}</dd><dt>验证</dt><dd>${esc(p.validation)}</dd></dl></section>
   ${p.hasDesign?'</article>':''}
  </article>`;
 }
 function panel(r,{stage,setup,nav,context,tabs,primary,source='',footer,decision,finish}){
  const review=stage==='review',failed=stage==='failed';
  const prior=stage==='analysis'||r.diagnostic?.code==='ANALYSIS_FAILED'||r.superseded;
  const outputHint=waitingForLogProduct(r)?'请选择日志产品后继续。':r.osmu?.pending?'采集到多个产品时，请选择一个用于分析。':r.state==='等待补充'?'等待补充，尚未修改代码。':review?'方案 V'+esc(r.plan.version)+' 已生成，请审阅后再确认。':stage==='analysis'?'正在分析，确认前不会修改文件。':esc(r.state);
  const label=r.osmu?.pending?issueLogStage(r):r.state==='待确认'?'待审方案':r.state;
  const tone=review?'warm':failed?'error':stage==='done'?'good':'live';
  return `<div class="iq-panel ${review?'ip-review':'it-view'}" data-stage="${stage}">
   <div class="iq-head">
    <div class="iq-line${review?' ip-controls':''}">
     <div class="iq-inline"><span class="iv-tag iv-${tone}">${esc(label)}</span><span>${esc(r.id)}</span>
      <span class="iq-task-seq">任务 #${esc(r.seq)}${r.attempt>1?' · 第 '+esc(r.attempt)+' 次尝试':''}</span></div>
     <div class="iq-nav">${nav}<button class="kc-btn quiet icon" ${review?'data-fx="leave-plan"':'data-ix="close"'} aria-label="关闭详情">${icon('close')}</button></div>
    </div>
    <h2 id="ixhead" tabindex="-1" autofocus>${esc(r.title||r.id)}</h2>
    <div class="iq-sub">${context}</div>
    <div class="iq-subtabs">${tabs}<button type="button" data-pi="zoom">Agent 详情</button></div>
   </div>
   ${track(r,stage,setup,decision,finish)}
   <div class="iq-scroll"><div class="iq-review-grid" ${pi.wide(r.seq)?'data-pi-wide':''}>
    <div class="iq-primary">${r.osmu?.pending?logProgress(r,esc):''}${issueSkillReport(r.skills,esc)}${primary}
     ${!review&&r.plan?`<details class="iq-fold" data-history="confirmed"><summary>${prior?'原方案':'已确认的方案'} V${esc(r.plan.version)}</summary>${plan(r,false)}</details>`:''}
    </div>
    <div class="iq-split" role="separator" aria-orientation="vertical" aria-label="调整任务信息和 Agent 执行详情宽度" title="拖动分栏，双击恢复默认宽度" tabindex="0"></div>
    ${pi.panel(r)}
    <div class="iq-source"><details class="iq-fold" data-history="inputs"><summary>本次分析输入与资料<small>查看与复制</small></summary>
     ${source}<div ${review?'data-plan-input':'data-fix-input'}></div>
    </details></div>
   </div></div>
   <div class="iq-foot${review?' ip-decision':''}">
    <div class="iq-output-return">${r.discussion?.canSend?'<button type="button" class="kc-btn quiet" data-cd="jump">↑ 本轮过程</button>':''}<span>${outputHint}</span>
     <button type="button" class="kc-btn primary" data-pi="back">${review?'返回审阅方案':'返回任务详情'}</button></div>
    ${footer}
   </div>
  </div>`;
 }
 function mount(dialog,run){
  if(!dialog.querySelector('.iq-resize'))dialog.insertAdjacentHTML('beforeend',edge('task'));
  size(dialog);
  mountCompile(dialog);
  const slot=dialog.querySelector('[data-fix-input],[data-plan-input]');
  inputs.mount(slot);
  mountReport(slot,run);
  designs.mount(dialog.querySelector('.iq-primary'),run.seq);
  pi.mount(run);
 }
 function stop(){
  designs.reset();
  pi.stop();
 }
 function ticket(dialog,html){
  const fromTask=dialog.open&&dialog.querySelector('[data-drawer="task"]');
  stop();
  dialog.innerHTML='<div class="iq-ticket">'+html+'</div>'+edge(fromTask?'task':'ticket');
  size(dialog);
 }
 return {panel,plan,mount,ticket,input,stop,logCount,canDecide:pi.canDecide,
  confirmPublish:(panel,run)=>confirmPublish(panel,run,options),
  compileField:(run,draft)=>compileField(run.repo,run,esc,draft),compileChoice,compileDraft};
}
