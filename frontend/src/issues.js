import {version} from '../../shared/issue-version.ts';
import './knowledge-center.css';
import './issues.css';
import {issueHead,issueFilters,issueStateMatches,issueBoard,versionButton,versionDetails} from './issue-views.js';
import {issueDiagnostics} from './issue-diagnostics.js';
import {issueTarget} from './issue-target.js';
import './issue-views.css';
import './issue-diagnostics.css';

const icons={clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',check:'<path d="m5 12 4 4L19 6"/>',link:'<path d="m10 13 4-4M8 15l-2 2a3 3 0 0 1-4-4l5-5a3 3 0 0 1 4 0m2 3a3 3 0 0 1 0-4l5-5a3 3 0 0 1 4 4l-2 2"/>',alert:'<path d="m12 3 10 18H2zM12 9v5m0 3h.01"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>',"layers": "<path d=\"m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5\"/>", "grid": "<rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"1.5\"/>", "plus": "<path d=\"M12 5v14M5 12h14\"/>", "settings": "<path d=\"M4 7h16M4 17h16\"/><circle cx=\"9\" cy=\"7\" r=\"3\" fill=\"white\"/><circle cx=\"16\" cy=\"17\" r=\"3\" fill=\"white\"/>", "shield": "<path d=\"m12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6z\"/><path d=\"m8 12 3 3 5-6\"/>"};
function kcIcon(n){return '<span class="kc-icon"><svg viewBox="0 0 24 24" aria-hidden="true">'+(icons[n])+'</svg></span>';}
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const example=`### 1. 故障助手
- **典型关键词**：智能诊断、故障助手
- [服务](ssh://example.org/demo/FaultService.git)
### 2. 近端探测
- **典型关键词**：OTDR、驻波探测
### 3. 智能对话
- **典型关键词**：多意图
### 3.1 关键词优先级
| 等级 | 说明 | 示例 | 关键词 |
| P1 | 专有词 | - | 智能诊断、OTDR、驻波探测、多意图 |`;

const root=document.querySelector('#issues-app');
const base='/api/issues';
let refreshProblem='',rows=[],moduleNames=[],cfg,docs=[],modules=0,filter='',query='',msg='',warning='',busy=false,dtsConfigured=false;
let modelNames={};
let scope='mine',mode='list',state='',batch=false,scrollLeft=0,previousFilters=null;
let syncing=false,attempted=false,syncError='',snapshot=null,todoIds=new Set(),fetched=new Set();
let username='',targetEdit=null,fetchProblems='';
let refreshing=false,refreshFeedback='';
const latestFor=t=>fixRuns.find(r=>r.id===t.id&&!r.superseded);
const targetFor=t=>issueTarget.current(t,latestFor(t));
const targetButton=t=>issueTarget.button(targetFor(t),syncing||working(t));
const moduleRepos=t=>t?.module?.repositories??(fixCards.find(c=>c.name===t?.module?.name)?.repos||[]).map(name=>({name}));
const repoCount=list=>list?.length?list.length+' 个关联仓':'待选仓库';
const runRepo=r=>r.repo||repoCount(r.repositories);
const repoFor=(t,run)=>run?runRepo(run):repoCount(moduleRepos(t));
const errorHtml=(err,action,extra={})=>issueDiagnostics.error(err,{action,...extra});
function clearFilters(){query=filter=state='';}
function switchScope(next){
 if(scope!==next){
  picked.clear();batch=false;
  if(next==='fetched')clearFilters();
  if(next==='mine'&&scope==='fetched'&&previousFilters){
   ({query,filter,state}=previousFilters);previousFilters=null;
  }
  scope=next;
 }
 msg='';fetchProblems='';refreshFeedback='';
}
function closeRange(event){
 const menu=root.querySelector('.iv-range[open]');
 if(!menu)return;
 if(event.key==='Escape'){menu.open=false;menu.querySelector('summary')?.focus();return}
 if(!menu.contains(event.target))menu.open=false;
}
document.addEventListener('click',closeRange);
document.addEventListener('focusin',closeRange);
document.addEventListener('keydown',event=>{if(event.key==='Escape')closeRange(event)});
root.addEventListener('click',event=>{
 const button=event.target.closest('button');
 if(!button)return;
 if(button.matches('[data-issue-copy]')){event.preventDefault();void issueDiagnostics.copy(button)}
 if(button.matches('[data-issue-report-copy]'))void issueDiagnostics.copyReport(button);
 if(button.matches('[data-input-reload]')){
  const slot=button.closest('[data-fix-input]');
  const run=fixRuns.find(r=>r.seq===slot.closest('[data-fix-detail]').dataset.fixDetail);
  if(run)void loadFixInput(slot,run);
 }else if(button.matches('[data-issue-report-reset]'))issueDiagnostics.resetReport(button);
});

const stages={queued:'排队中',enriching:'补充资料中',module:'推断中',category:'分类中'};
const working=t=>!!stages[t.job?.stage];
let batches=new Set(),revision='',timer,epoch=0;
function progress(){
 const jobs=inScope().filter(t=>batches.has(t.job?.batch));
 if(!jobs.length)return '';
 const done=jobs.filter(t=>!working(t)).length;
 const failed=jobs.filter(t=>['failed','interrupted'].includes(t.job.stage)).length;
 const label=done<jobs.length?'后台推断':failed?'本批已结束':'推断完成';
 return `<span>${label}　${done} / ${jobs.length}</span><progress value="${done}" max="${jobs.length}"></progress><span>${failed?failed+' 单失败或中断，可重新推断':done<jobs.length?'可继续查看、搜索和编辑单据':'结果已更新'}</span>`;
}
function track(){
 const active=rows.filter(working);
 if(active.length){
  if(!active.some(t=>batches.has(t.job.batch)))batches.clear();
  for(const t of active)batches.add(t.job.batch);
 }
}
function inScope(){
 if(scope==='all')return rows;
 const ids=scope==='mine'?todoIds:fetched;
 return rows.filter(t=>ids.has(t.id));
}
function syncStatus(){
 if(syncing)return '正在同步待处理单…';
 if(!snapshot)return '尚未同步';
 const {at,account,added,updated,partial}=snapshot;
 return [account||'DTS 账号','上次同步 '+new Date(at).toLocaleString('zh-CN'),'新增 '+added+' 单，更新 '+updated+' 单',partial?partial+' 单信息不完整':''].filter(Boolean).join(' · ');
}
function summary(){
 const items=visible();
 return ['当前显示 '+items.length+' 单',cfg.enabled||cfg.text&&cfg.category?items.filter(t=>t.review).length+' 单待复核':'仅解析版本',msg].filter(Boolean).join(' · ');
}
function result(t){return {v:t.version,m:t.module,title:t.title,status:t.status};}
function visible(){
 const text=query.trim().toLowerCase();
 return inScope().filter(t=>{
  const {v,m,title}=result(t),run=latestFor(t);
  if(filter&&filter!==v.code)return false;
  if(state&&!issueStateMatches(t,run,state,blocked(t)))return false;
  return !text||[title,t.id,v.raw,v.code,m.name,t.ai?.category?.result?.分类,targetFor(t).branch,run?.repo,
   ...(run?.repositories||[]),...moduleRepos(t).map(r=>r.name)].join(' ').toLowerCase().includes(text);
 });
}
let fixRuns=[],fixRepos=[],fixCards=[],fixTimer,fixError='',fixGeneration=0;
const fixSteps=['拉取代码','应用修改','变更验证','提交代码','推送并创建 MR'];
const checkPolicy='业务代码运行适用的全量 UT，有测试文件时先运行定向测试。文案、配置等执行文件校验。';

const {mrSetupFailed}=issueDiagnostics;
const published=r=>r.state==='已创建 MR'||r.state==='已合入';
const checkingMr=r=>fixing(r)&&r.step===4&&r.iid&&r.mrRecovery?.attempts>0;
const fixBusy=id=>fixRuns.some(r=>r.id===id&&(fixing(r)||awaitingPlan(r)||r.state==='待核对'||mrSetupFailed(r)&&!r.superseded));
function blocked(t){
 if(!t)return '问题单不存在';
 if(t.fixBlocked)return t.fixBlocked;
 if(working(t)||!t.module?.name||!t.ai?.category?.result?.分类)return '请先完成业务模块和问题单类型识别';
 if(t.review)return '请先复核识别结果';
 return '';
}
function repoList(t,list,edit=false){
 if(!list.length)return '';
 return `<div class="fxrepos"><div class="ixline"><strong>${esc(t?.module?.name||'分析范围')} · ${repoCount(list)}</strong>
  ${edit?'<button type="button" class="kc-btn quiet" data-fx="single-repo">手动指定单仓</button>':''}</div>
  <ul>${list.map(({name,role,shared})=>{
   const label=[role,shared?'共享':''].filter(Boolean).join(' · ');
   return `<li data-repository="${esc(name)}">${esc(name)}${label?'<small>'+esc(label)+'</small>':''}</li>`;
  }).join('')}</ul></div>`;
}
function repoField(id,value){
 return `<label>代码仓<input required name="repo" list="repos-${esc(id)}" placeholder="选择或输入代码仓名" value="${esc(value)}"></label>`;
}
function toggleRepo(button){
 const section=button.closest('.fxitem'),fields=section.querySelector('.fxfields');
 const input=fields.querySelector('[name=repo]');
 if(input){
  section.dataset.single=input.value;
  input.closest('label').remove();
 }else{
  fields.insertAdjacentHTML('afterbegin',repoField(section.dataset.id,section.dataset.single));
  fields.querySelector('[name=repo]').focus();
 }
 section.querySelector('.fxrepos ul').hidden=!input;
 button.textContent=input?'手动指定单仓':'恢复按模块分析';
 root.querySelector('#fxerr').replaceChildren();
}
function fixConfig(targets,previous){
 const notice=root.querySelector('#ixdialog[open] #fxerr,.ixfoot');
 if(targets.some(blocked))return notice.textContent='请先完成业务模块和问题单类型识别并复核';
 const available=targets.filter(t=>!fixBusy(t.id));
 if(!available.length)return notice.textContent='所选单据已有任务，请先查看进度或审阅原方案';
 const d=document.querySelector('#ixdialog');
 d.innerHTML=`<form id="fixForm" novalidate><h2 id="ixhead">开始分析 · ${available.length} 单</h2>
 <p>每单使用独立目录，最多并行分析 2 单。请逐单核对分析范围与目标分支。${targets.length>available.length?'已跳过 '+(targets.length-available.length)+' 单运行中的任务。':''}</p>
 ${available.map(t=>{
  const v=t.version,list=moduleRepos(t);
  const choices=[...new Set([...list.map(r=>r.name),...(cfg.mrs?t.projects||[]:[]),...fixRepos])];
  return `<section class="fxitem" data-id="${esc(t.id)}" data-single="${esc(previous?.repo)}"><b>${esc(t.id)} · ${esc(t.title)}</b>
  <p>${esc(t.ai?.category?.result?.理由||t.module.reason)} ${esc(t.ai?.category?.result?.方案)}</p>
  ${repoList(t,list,true)||'<p>当前模块未关联代码仓，请手动指定。</p>'}
  <datalist id="repos-${esc(t.id)}">${choices.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist>
  <div class="fxfields">${list.length?'':repoField(t.id,previous?.repo)}
  <label>目标分支 · ${esc(v.code||'待确认')}<input name="branch" required value="${esc(previous?.branch||t.targetBranch||v.branch)}" placeholder="请填写目标分支"></label></div>
  <small>工作目录　issues/${t.id}/run-〈任务号〉/</small>
  </section>`;
 }).join('')}
 <label class="fxnote">补充修复要求（选填）<textarea name="note" rows="2" maxlength="4000" placeholder="例如，保持接口兼容，补充边界场景 UT">${esc(previous?.note)}</textarea></label>
 <p>Pi 按目标分支只读分析范围内的所有仓库。确认后可修改方案指定仓库内的文本文件，包括源码、文案和配置。按改动执行校验，通过后自动提交、推送并创建 MR。</p>
 <div id="fxerr" role="alert"></div>
 <div class="ixline ixactions"><button type="button" class="kc-btn" data-ix="close">取消</button><button class="kc-btn primary">生成修复方案</button></div></form>`;
 d.oncancel=e=>{if(busy)e.preventDefault();};
 if(!d.open)d.showModal();
 d.scrollTop=0;
}
function fixStatus(r){
 if(checkingMr(r))return r.state==='排队中'?'自动核对已排队':'自动核对中';
 if(r.state==='执行中'&&r.step===4&&r.iid)return '配置 MR';
 return r.state==='执行中'?fixSteps[r.step]:r.state==='UT 失败'?'验证失败':r.state;
}
const fixPicked=new Set();
const removable=r=>awaitingPlan(r)||published(r)||['UT 失败','失败','已中断'].includes(r.state);
const protect=r=>removable(r)?'':r.state==='待核对'?'请先核对远端 MR 状态，保留记录以防重复上传':'任务尚未结束，暂不可删除';
function fixSelection(){
 const all=root.querySelector('#fxall');
 if(!all)return;
 const inputs=[...root.querySelectorAll('#fxrows [data-fxpick]:enabled')];
 for(const input of inputs){
  input.checked=fixPicked.has(input.dataset.fxpick);
  input.closest('tr').classList.toggle('ixselected',input.checked);
 }
 const count=inputs.filter(el=>el.checked).length;
 all.disabled=!inputs.length;
 all.checked=count>0&&count===inputs.length;
 all.indeterminate=count>0&&!all.checked;
 const button=root.querySelector('[data-fx=removeMany]');
 button.hidden=!count;
 button.textContent='删除所选（'+count+'）';
}
root.addEventListener('change',e=>{
 if(!e.target.matches('#fxall,[data-fxpick]'))return;
 const inputs=e.target.id==='fxall'?root.querySelectorAll('#fxrows [data-fxpick]:enabled'):[e.target];
 for(const input of inputs){
  if(e.target.checked)fixPicked.add(input.dataset.fxpick);
  else fixPicked.delete(input.dataset.fxpick);
 }
 fixSelection();
});
function confirmFixRemoval(d,targets){
 if(!targets.length||!targets.every(removable))return;
 d.innerHTML=`<h2 id="ixhead">删除 ${targets.length} 条解决任务记录？</h2>
 <ul class="ixchosen">${targets.map(r=>`<li><b>${esc(r.id)}</b>任务 #${r.seq} · ${esc(r.state)}<br>${esc(runRepo(r))} · ${esc(r.branch)} · ${esc(r.title)}</li>`).join('')}</ul>
 <p>仅删除本地任务记录，删除后无法恢复。问题单、工作目录、代码分支和远端 MR 均保留。</p>
 <p role="alert" id="fxerr"></p>
 <div class="ixline ixactions"><button class="kc-btn" data-ix="close">取消</button><button class="kc-btn" data-fx="confirmRemove">确认删除</button></div>`;
 d.querySelector('[data-fx=confirmRemove]').dataset.seqs=targets.map(r=>r.seq).join(',');
 d.oncancel=e=>{if(busy)e.preventDefault();};
 d.showModal();
}
async function removeFixes(button){
 const d=button.closest('dialog'),seqs=button.dataset.seqs.split(',');
 lock(d,true);
 // Ignore any older in-flight list read, even if it completes after deletion.
 fixGeneration++;
 clearTimeout(fixTimer);
 try{
  const {removed}=await request(base+'/runs/remove','POST',{seqs});
  const deleted=new Set(removed);
  if(deleted.size!==seqs.length||seqs.some(seq=>!deleted.has(seq)))throw Error('删除结果未确认');
  fixRuns=fixRuns.filter(r=>!deleted.has(r.seq));
  for(const seq of deleted)fixPicked.delete(seq);
  d.close();
 }catch(e){
  d.querySelector('#fxerr').innerHTML=errorHtml(e,'删除任务',{seq:seqs[0]});
  button.remove();
  d.querySelector('[data-ix=close]').textContent='关闭';
 }finally{
  lock(d,false);
  if(location.hash!=='#/runs')showPage();
  else{
   if(!d.open)render();
   void loadFixes();
  }
 }
}

let runQuery='',runFilter='all',runMine=false;
const runGroups={all:'全部',todo:'待我处理',auto:'处理中',mr:'已提 MR'};
function runGroup(run){
 if(run.superseded)return '';
 if(fixing(run))return 'auto';
 return published(run)?'mr':'todo';
}
function matchingRuns(){
 const q=runQuery.trim().toLowerCase();
 return fixRuns.filter(r=>(!runMine||todoIds.has(r.id))&&(!q||[r.id,r.title,r.seq,r.repo,r.branch,...(r.repositories||[])].some(v=>v?.toLowerCase().includes(q))));
}
const visibleRuns=()=>matchingRuns().filter(r=>runFilter==='all'||runGroup(r)===runFilter);
function groupButtons(){
 const matches=matchingRuns();
 return Object.entries(runGroups).map(([key,label])=>`<button type="button" data-group="${key}" aria-pressed="${runFilter===key}">${label} <b>${key==='all'?matches.length:matches.filter(r=>runGroup(r)===key).length}</b></button>`).join('');
}
function fixRows(){
 return visibleRuns().map(r=>{
  const url=safeMrUrl(r),seq=esc(r.seq);
  const label=r.superseded?'历史任务':fixStatus(r);
  return `<tr><td><div class="ir-ticket"><input type="checkbox" class="ixpick" data-fxpick="${seq}" aria-label="选择任务 #${seq}" title="${protect(r)}" ${removable(r)?'':'disabled'}>
  <div><button data-fx="detail" data-seq="${seq}">${esc(r.title||r.id)}</button>
  <small><a class="ixticket" target="_blank" rel="noopener noreferrer" href="https://dts-szv.clouddragon.huawei.com/DTSPortal/ticket/${encodeURIComponent(r.id)}">${esc(r.id)}</a></small></div></div></td>
  <td title="${esc(r.repositories?.join('、')||r.repo)}">${esc(runRepo(r))}<small>${esc(r.branch)}</small></td>
  <td>#${seq}<small>${r.plan?'方案 V'+esc(r.plan.version)+' · ':''}${r.step>2?'验证通过':r.state==='UT 失败'?'验证未通过':esc(r.step)+' / 5 步完成'}</small></td>
  <td><span class="${runGroup(r)==='todo'?'pending':'ok'}">${esc(label)}</span></td>
  <td class="ixops">${url?`<a class="ixticket" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${r.state==='待核对'?'核对 MR':'查看 MR'} !${esc(r.iid)}</a>`:''}
  ${awaitingPlan(r)?`<button data-fx="plan" data-seq="${seq}">${r.state==='已暂缓'?'继续审阅':'审阅方案'}</button>`:''}
  <button data-fx="detail" data-seq="${seq}">${!r.superseded&&!awaitingPlan(r)&&runGroup(r)==='todo'?'查看原因':'查看详情'}</button>
  <button data-fx="remove" data-seq="${seq}" title="${protect(r)}" ${removable(r)?'':'disabled'}>删除</button></td></tr>`;
 }).join('')||'<tr><td class="ir-empty" colspan="5">没有符合条件的解决任务 <button data-group="reset">清除筛选</button></td></tr>';
}
function fixPanel(){
 return `<section class="kc-panel ixbox ir-panel"><div class="ixline ixbar">
 <div id="fxsummary" role="group" aria-label="筛选解决任务">${groupButtons()}</div>
 <input type="search" id="ir-query" placeholder="搜索单号、标题、仓库或分支" aria-label="搜索解决任务" value="${esc(runQuery)}">
 <select id="ir-range" aria-label="任务范围"><option value="all">全部记录</option><option value="mine" ${runMine?'selected':''}>我的待处理</option></select>
 <button hidden class="kc-btn" data-fx="removeMany"></button><button class="kc-btn" data-ix="back">返回选单</button></div>
 ${fixRuns.length?`<div class="ir-table"><table aria-label="解决任务"><thead><tr><th><input type="checkbox" id="fxall" class="ixpick" aria-label="全选可删除的任务" title="全选可删除的任务">问题单 / 单号</th><th>代码仓 / 分支</th><th>执行记录</th><th>当前状态</th><th>下一步</th></tr></thead><tbody id="fxrows">${fixRows()}</tbody></table></div>`:'<p class="ixfoot">暂无解决任务。回到问题单列表，勾选一张或多张单据后点击「开始分析」。</p>'}</section>`;
}
function refreshRuns(){
 const list=root.querySelector('#fxrows');
 if(!list)return;
 const selected=new Set(visibleRuns().filter(removable).map(r=>r.seq));
 for(const seq of fixPicked)if(!selected.has(seq))fixPicked.delete(seq);
 root.querySelector('#fxsummary').innerHTML=groupButtons();
 list.innerHTML=fixRows();fixSelection();
}
function resetRuns(){runQuery='';runMine=false;runFilter='all';}
root.addEventListener('click',e=>{
 const button=e.target.closest('[data-group]');
 if(!button||busy)return;
 if(button.dataset.group==='reset'){
  resetRuns();
  root.querySelector('#ir-query').value='';root.querySelector('#ir-range').value='all';
 }else runFilter=button.dataset.group;
 refreshRuns();
 root.querySelector('#fxsummary [aria-pressed=true]')?.focus({preventScroll:true});
});

let planReview=null;
const awaitingPlan=r=>!!r?.plan&&!r.superseded&&['待确认','已暂缓'].includes(r.state);
const fixing=r=>['排队中','分析中','执行中'].includes(r.state);
function issueAction(t){
 const latest=latestFor(t);
 const reason=blocked(t);
 if(!latest){
  if(reason)return `<button data-ix="view" data-id="${esc(t.id)}" title="${esc(reason)}">${working(t)?'查看进度':'复核归属'}</button>`;
  return `<button data-fx="start" data-id="${esc(t.id)}" ${syncing?'disabled':''}>开始分析</button>`;
 }
 const url=safeMrUrl(latest);
 if(published(latest)&&url)return `<a class="ixticket" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${latest.state==='已合入'?'已合入 · ':''}查看 MR</a>`;
 if(awaitingPlan(latest))return `<button data-fx="plan" data-seq="${esc(latest.seq)}">${latest.state==='已暂缓'?'继续审阅':'审阅方案'}</button>`;
 const label=fixing(latest)?'查看进度':latest.state==='待核对'?'核对状态':published(latest)?'查看详情':'查看原因';
 return `<button data-fx="detail" data-seq="${esc(latest.seq)}">${label}</button>`;
}

function drawerNav(key,task){
 const list=task?visibleRuns():visible();
 const index=list.findIndex(row=>(task?row.seq:row.id)===key);
 if(index<0||list.length<2)return '';
 const nav=(delta,title,mark)=>{
  const row=list[(index+delta+list.length)%list.length];
  return `<button type="button" class="kc-btn quiet" data-neighbor="${esc(task?row.seq:row.id)}" data-kind="${task?'task':'ticket'}" aria-label="${title}">${mark}</button>`;
 };
 return `<span class="ir-nav">${nav(-1,'上一单','‹')}${index+1} / ${list.length}${nav(1,'下一单','›')}</span>`;
}
function runNav(r){
 return location.hash==='#/runs'?drawerNav(r.seq,true):drawerNav(r.id,false);
}
function runTarget(r){
 const t=rows.find(t=>t.id===r.id);
 return t&&latestFor(t)?.seq===r.seq?targetButton(t):`<code>${esc(r.branch)}</code>`;
}
root.addEventListener('click',e=>{
 const button=e.target.closest('[data-neighbor]');
 if(!button||busy)return;
 const key=button.dataset.neighbor;
 const ticket=button.dataset.kind==='ticket'?visible().find(t=>t.id===key):null;
 const run=ticket?latestFor(ticket):visibleRuns().find(r=>r.seq===key);
 const drawer=root.querySelector('#ixdialog');
 const ticketView=drawer.querySelector('[data-ticket-view]');
 planReview=null;
 if(ticket&&(ticketView||!run)){
  drawer.innerHTML=details(ticket);drawer.scrollTop=0;
  drawer.oncancel=e=>{if(busy)e.preventDefault();};
 }else if(run){
  if(awaitingPlan(run))return openPlan(run);
  showFixDetail(run);
 }
 void loadFixes();
});

function reviewMarkup(){
 const {run:r,editing}=planReview;
 const plan=r.plan,t=rows.find(t=>t.id===r.id);
 const facts=t?.ai?.category?.result;
 const source=[t?.detail,t?.ai?.images?.notes,facts?.分析依据||facts?.理由].flat().filter(Boolean).join('\n');
 const context=[r.id,t?.module?.name,facts?.分类,r.repo+' @ '+plan.baseSha.slice(0,9)].filter(Boolean);
 const list=moduleRepos(t);
 const reviewed=(r.repositories||[]).map(name=>list.find(item=>item.name===name)||{name});
 const invalidTarget=!r.repo||reviewed.length&&!r.repositories.includes(r.repo);
 const blockedReason=blocked(t)||(invalidTarget?'请先确认拟修改仓库在分析范围内':'');
 const paused=r.state==='已暂缓';
 return `<div class="ip-review">
 <div class="ip-line ip-controls"><button class="kc-btn quiet" data-fx="leave-plan">← ${location.hash==='#/runs'?'解决任务':'问题单列表'}</button><span>任务 #${esc(r.seq)}</span>${editing?'':runNav(r)}</div>
 <div class="kc-heading"><div><h1 id="ixhead" tabindex="-1" autofocus>${esc(r.title)}</h1><p>${esc(context.join('　·　'))}</p><div class="ir-target">目标分支　${runTarget(r)}</div></div></div>
 <div class="ip-flow"><div aria-current="step"><span>1</span>审阅方案</div><div><span>2</span>自动修复与验证</div><div><span>3</span>创建 MR</div></div>
 <p class="ip-note" role="status">先核对证据和方案，再决定是否让 AI 修改文件。当前未修改任何文件。</p>
 <div class="ip-pair">
 <section class="kc-panel ip-panel">
 <div class="ip-line"><h2>AI 分析</h2><span class="ok">只读分析</span></div>
 ${repoList(t,reviewed)}
 <p>拟修改仓库　<b>${esc(r.repo||'待定位')}</b></p>
 <h3>原因判断</h3><p>${esc(plan.cause)}</p>
 ${source?`<details class="ip-evidence"><summary>问题单与识别依据</summary><p>${esc(source)}</p></details>`:''}
 <details class="ip-evidence" open><summary>代码定位</summary>
 ${plan.evidence.map(line=>`<pre>${esc(line)}</pre>`).join('')}</details>
 ${r.note?`<div class="ip-evidence"><b>修复要求</b><p>${esc(r.note)}</p></div>`:''}
 </section>
 <section class="kc-panel ip-panel">
 <div class="ip-line"><h2>修复方案 <em>V${plan.version}</em></h2><span class="pending">${paused?'已暂缓':'待你确认'}</span></div>
 ${r.previousPlan?`<details class="ip-revised"><summary>查看上版方案 V${esc(r.previousPlan.version)}</summary><p>${esc(r.previousPlan.solution)}</p><p>${esc(r.previousPlan.files.join('、'))}</p></details>`:''}
 <h3>建议修改</h3><p>${esc(plan.solution)}</p>
 <details class="ip-evidence" open><summary>计划修改 ${plan.files.length} 个文件</summary>
 ${plan.files.map(file=>`<p><code>${esc(file)}</code></p>`).join('')}</details>
 <div class="ip-evidence"><b>风险与验证</b><p>${esc(plan.risks)}</p><p>${esc(plan.validation)}</p></div>
 ${editing?`<div class="ip-adjust"><label for="ip-note"><b>调整方案</b></label><p>补充约束或修改要求，重新分析后再确认。</p>
 <textarea maxlength="4000" id="ip-note" rows="4" placeholder="例如，保持接口兼容，增加边界场景测试">${esc(r.note)}</textarea>
 <div class="ip-buttons"><button class="kc-btn" data-fx="cancel-adjust">取消</button><button class="kc-btn primary" data-fx="revise">更新方案</button></div></div>`:
 `<div class="ip-decision"><p>确认后按改动执行校验。${checkPolicy}验证通过后自动提交、推送并创建 MR，等待人工评审。</p>
 <div class="ip-buttons">${paused?'':'<button class="kc-btn" data-fx="hold">暂不修复</button>'}
 <button class="kc-btn" data-fx="adjust" ${blockedReason?'disabled':''}>调整方案</button>
 <button class="kc-btn primary" data-fx="approve" ${blockedReason?'disabled':''}>确认方案并启动</button></div></div>`}
 <div role="alert" id="ip-alert">${esc(blockedReason)}</div>
 </section></div></div>`;
}
function openPlan(run){
 if(!awaitingPlan(run))return showFixDetail(run);
 clearTimeout(fixTimer);
 planReview={run,editing:false};
 const d=root.querySelector('#ixdialog');
 d.innerHTML=reviewMarkup();
 d.oncancel=e=>{
  if(busy)return e.preventDefault();
  planReview=null;void loadFixes();
 };
 if(!d.open)d.showModal();
 d.querySelector('#ixhead').focus({preventScroll:true});
 d.scrollTop=0;
}
async function decidePlan(action){
 const panel=root.querySelector('.ip-review'),alert=panel.querySelector('#ip-alert');
 const {run}=planReview,body={version:run.plan.version};
 if(action==='revise'){
  body.note=panel.querySelector('#ip-note').value.trim();
  if(!body.note||body.note===run.note){alert.innerHTML=issueDiagnostics.validation('请先调整修复要求。',{action:'调整方案',id:run.id,seq:run.seq});return;}
 }
 lock(panel,true);
 try{
  await request(base+'/runs/'+encodeURIComponent(run.seq)+'/'+action,'POST',body);
  planReview=null;busy=false;
  await goToFixes(action==='hold'?null:run.seq);
 }catch(e){
  // An interrupted decision must be checked against the server before another approval.
  alert.innerHTML=errorHtml(e,'更新修复方案',{id:run.id,seq:run.seq});
  panel.querySelector('[data-fx=leave-plan]').disabled=false;
 }finally{
  busy=false;
 }
}

function safeMrUrl(r){
 if(!r.url)return '';
 try{
  const url=new URL(r.url);
  return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:'';
 }catch{return '';}
}
function canResumeMr(r){
 if(!mrSetupFailed(r)||r.superseded||latestFor(r)?.seq!==r.seq||!/^\d{1,12}$/.test(r.iid))return false;
 const url=safeMrUrl(r);
 return !!url&&new URL(url).pathname.replace(/\/$/,'').endsWith('/merge_requests/'+r.iid);
}
const configuringMr=r=>mrSetupFailed(r)||r.step===4&&r.iid&&fixing(r);
function fixDetailAction(r){
 const url=safeMrUrl(r);
 if(configuringMr(r)){
  const link=url?`<a class="kc-btn quiet" href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看 MR !${esc(r.iid)} ${kcIcon('link')}</a>`:'';
  if(!canResumeMr(r))return link;
  const control=(key,label,primary)=>`<button class="kc-btn${primary?' primary':''}" data-fx="mr-control" data-action="${key}" data-seq="${esc(r.seq)}">${label}</button>`;
  return link+control('apply-settings','应用最新人员配置',r.mrRetry!==true)+(r.mrRetry===true?control('retry','重试当前步骤',true):'');
 }
 if(url&&(published(r)||r.state==='待核对')){
  return `<a class="kc-btn primary" href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看 MR${r.iid?' !'+esc(r.iid):''} ${kcIcon('link')}</a>`;
 }
 if(r.state==='待核对'||r.step===4&&!fixing(r))return '<button class="kc-btn" data-fix-locate>查看分支</button>';
 if(['待确认','已暂缓'].includes(r.state)&&r.plan){
  return `<button class="kc-btn primary" data-fx="plan" data-seq="${esc(r.seq)}">审阅方案</button>`;
 }
 if(['失败','已中断'].includes(r.state)&&!r.superseded&&!fixBusy(r.id)&&fixRuns.find(t=>t.id===r.id)?.seq===r.seq){
  const reason=blocked(rows.find(t=>t.id===r.id));
  return `<button class="kc-btn primary" data-fx="reanalyze" data-seq="${esc(r.seq)}" ${reason?'disabled title="'+esc(reason)+'"':''}>补充要求，重新分析</button>`;
 }
 if(r.state!=='UT 失败'||r.superseded||fixBusy(r.id)||fixRuns.find(t=>t.id===r.id)?.seq!==r.seq)return '';
 const reason=blocked(rows.find(t=>t.id===r.id));
 return `<button class="kc-btn primary" data-fx="retry" data-seq="${esc(r.seq)}" ${reason?'disabled title="'+esc(reason)+'"':''}>重新分析方案</button>`;
}
function fixTestResults(r){
 const counts=/^定向通过 (\d+) 条，全量通过 (\d+) 条$/.exec(r.tests);
 if(counts)return `<dl><dt>定向 UT</dt><dd>通过 ${counts[1]} 条</dd><dt>全量 UT</dt><dd>通过 ${counts[2]} 条</dd></dl>`;
 if(r.tests)return '<p>'+esc(r.tests)+'</p>';
 const stopped=['失败','已中断'].includes(r.state);
 const status=r.state==='UT 失败'?'验证未通过':r.step>2?'验证通过':stopped?'未完成':r.step===2?'验证中':'待执行';
 return '<p>'+status+'</p>';
}
function fixDetail(r){
 const ready=published(r),merged=r.state==='已合入',check=r.state==='待核对',queued=r.state==='排队中';
 const setup=configuringMr(r),automatic=checkingMr(r),readOnly=automatic&&r.mrRecovery.readOnly;
 const diagnostic=issueDiagnostics.run(r),action=fixDetailAction(r);
 const replaced=r.superseded&&r.state==='已中断'&&!diagnostic;
 const failed=['失败','已中断','UT 失败'].includes(r.state);
 const reviewing=['待确认','已暂缓'].includes(r.state),analyzing=r.state==='分析中';
 const tone=failed?'failed':check||reviewing?'uncertain':ready?'done':'active';
 const publishStep=merged||automatic?'核对原 MR':setup?issueDiagnostics.mrOperation(r)||'完善 MR 信息':'推送与创建 MR';
 const steps=['拉取代码',analyzing||reviewing||(r.review&&!r.plan)?'只读分析与方案':'AI 修复','变更验证','提交代码',publishStep];
 const summary=replaced?'旧方案已失效':automatic?'第 '+r.mrRecovery.attempts+' / 3 次自动核对'+(queued?'已排队':'中'):{
  '已合入':'MR'+(r.iid?' !'+r.iid:'')+' 已合入',
  '已创建 MR':'MR'+(r.iid?' !'+r.iid:'')+' 已创建，等待评审',
  '待核对':'MR 状态待核对','排队中':setup?'MR 配置已排队':'任务已排队','UT 失败':'验证未通过，已停止提交',
  '失败':steps[r.step]+'失败','已中断':'任务已中断','分析中':'正在进行只读分析',
  '待确认':'修复方案待确认','已暂缓':'修复方案已暂缓'
 }[r.state]||'正在'+steps[r.step];
 const next=replaced?'目标分支已更换，请查看新任务。原方案不会再执行。':reviewing?'确认后按改动执行校验，通过后自动提交、推送并创建 MR。':
  merged?r.message||'原 MR 已合入，已停止自动核对。':
  readOnly?'仅核对远端状态，不修改原 MR。':
  setup?'先核对原 MR 的远端状态和人员，跳过已完成项，不重跑 Pi、不重复上传。':
  queued?'有空闲执行位置后将自动开始。':check?'请在 CodeHub 核对修复分支和 MR 状态，避免重复推送。':
  analyzing?'只读检查目标分支并生成方案。确认前不会修改文件。':
  failed?'请查看下方诊断信息。':r.message||(ready?'请在 CodeHub 查看合并请求。':'关闭详情后，任务仍会在后台继续。');
 const reports=['已检出 '+r.branch+'。',r.summary,r.tests||'验证通过。','已提交通过验证的代码快照。',merged?'原 MR 已合入。':'已推送分支并关联 '+r.id+'。'];
 const running=['正在准备独立工作目录。',r.review?'正在应用已确认的方案。':'正在修改文件。','根据本次改动执行适用的校验。','核对工作区与验证快照。',readOnly?'正在核对原 MR 状态。':setup?'正在核对并补齐原 MR 配置。':'正在向 CodeHub 提交合并请求。'];
 const timeline=steps.map((name,i)=>{
  const state=i<r.step?'done':i===r.step&&!queued?tone:'wait';
  const label=state==='done'?'已完成':state==='wait'?(failed?'未执行':'等待中'):r.state;
  const detail=state==='done'?reports[i]:state==='wait'?'':reviewing?r.plan?.cause:analyzing?r.message:failed||check?'':running[i];
  const mark=state==='done'?kcIcon('check'):state==='failed'?kcIcon('close'):state==='uncertain'?'!':i+1;
  return `<div class="it-step ${state}"><span class="it-dot" aria-label="${esc(label)}">${mark}</span>
   <div><div class="it-stage">${esc(name)}${state==='done'?'':'<em>'+esc(label)+'</em>'}</div>${detail?'<p>'+esc(detail)+'</p>':''}</div></div>`;
 }).join('');
 return `<div class="it-view">
 <div class="it-head"><div><div class="it-kicker it-flex">${kcIcon('layers')}<b>解决任务 #${esc(r.seq)}</b><i></i>${esc(r.id)}${r.attempt>1?' · 第 '+esc(r.attempt)+' 次尝试':''}</div>
  <h2 id="ixhead" tabindex="-1" autofocus>${esc(r.title||r.id)}</h2></div>
  ${runNav(r)}<button class="kc-btn quiet icon" data-ix="close" aria-label="关闭详情">${kcIcon('close')}</button></div>
 ${diagnostic?diagnostic+(action?'<div class="ir-followup">'+action+'</div>':''):`<div class="it-callout ${tone}" role="status"><div class="it-badge">${kcIcon(ready?'check':failed||check?'alert':'clock')}</div>
  <div><strong>${esc(summary)}</strong><p>${esc(next)}</p></div>${action}</div>`}
 <div id="fxerr" role="alert"></div>
 <div data-fix-input></div>
 <div class="it-body">
  <section class="it-track"><div class="it-flex"><h3>执行流程</h3><span>${esc(r.step)} / ${steps.length} 步完成</span></div>${timeline}</section>
  <div class="it-info"><h3>任务信息</h3>
   <dl>${r.repositories?.length?'<dt>分析范围</dt><dd>'+esc(r.repositories.join('、'))+'</dd>':''}
    <dt>${r.repositories?.length?'目标仓库':'代码仓'}</dt><dd>${esc(r.repo||'尚未定位')}</dd><dt>目标分支</dt><dd>${runTarget(r)}</dd>${r.plan?'<dt>修复方案</dt><dd>V'+esc(r.plan.version)+'</dd>':''}</dl>
   <section class="it-group"><h3>验证结果</h3>${fixTestResults(r)}${!r.tests&&r.step<3?'<p>'+checkPolicy+'</p>':''}</section>
   <details><summary>执行信息</summary><dl>
    <dt>修复分支</dt><dd><code>${esc(r.source||'—')}</code></dd>
    <dt>工作目录</dt><dd>${esc(r.dir||'—')}</dd>
    ${r.files?.length?'<dt>修改文件</dt><dd>'+r.files.map(esc).join('<br>')+'</dd>':''}
    ${r.sha?'<dt>提交号</dt><dd><code>'+esc(r.sha)+'</code></dd>':''}
   </dl></details>
  </div>
 </div></div>`;
}
// Each drawer owns its request. A late response cannot populate a different task.
async function loadFixInput(slot,run){
 slot.innerHTML='<p role="status">正在读取分析输入…</p>';
 try{
  const {input}=await request(base+'/runs/'+encodeURIComponent(run.seq)+'/input');
  if(!slot.isConnected)return;
  if(input===undefined)throw Error('缺少任务输入');
  const legacy=input===null;
  const ticket=legacy?rows.find(t=>t.id===run.id):null;
  const data=ticket?{detail:ticket.detail,images:ticket.ai?.images}:input;
  slot.innerHTML=issueDiagnostics.inputs(run,data,legacy);
 }catch{
  if(!slot.isConnected)return;
  slot.innerHTML='<div class="it-flex" role="alert">无法读取本次分析输入。<button type="button" class="kc-btn" data-input-reload>重新读取</button></div>';
 }
}
function showFixDetail(r){
 const d=root.querySelector('#ixdialog');
 if(!d||!r)return;
 d.innerHTML=`<div data-fix-detail="${esc(r.seq)}">${fixDetail(r)}</div>`;
 d.oncancel=e=>{if(busy)e.preventDefault();};
 if(!d.open)d.showModal();
 d.querySelector('#ixhead').focus({preventScroll:true});
 d.scrollTop=0;
 void loadFixInput(d.querySelector('[data-fix-input]'),r);
}
function updateFixDetail(r,previous){
 const panel=root.querySelector('#ixdialog[open] [data-fix-detail]');
 if(!panel||busy||panel.dataset.fixDetail!==r.seq)return;
 const d=panel.closest('dialog'),top=d.scrollTop,expanded=panel.querySelector('.it-info > details').open;
 const showing=panel.querySelector('.issue-diagnostic details')?.open;
 const selector=['#ixhead','[data-ix=close]','[data-fx=retry]','[data-fx=plan]','[data-fix-locate]','a','summary'].find(key=>panel.querySelector(key)===document.activeElement);
 const message=panel.querySelector('#fxerr');
 const input=panel.querySelector('[data-fix-input]');
 const focused=input.contains(document.activeElement)?document.activeElement:null;
 const editor=input.querySelector('textarea');
 const edited=editor&&editor.value!==editor.defaultValue;
 const changed=previous?.note!==r.note||previous?.plan?.version!==r.plan?.version||previous?.mrRetry!==r.mrRetry||previous?.iid!==r.iid||
  previous?.state!==r.state||JSON.stringify(previous?.diagnostic)!==JSON.stringify(r.diagnostic)||
  JSON.stringify(previous?.mrRecovery)!==JSON.stringify(r.mrRecovery);
 panel.innerHTML=fixDetail(r);
 const slot=panel.querySelector('[data-fix-input]');
 if(changed&&!edited)void loadFixInput(slot,r);
 else{
  slot.replaceWith(input);
  if(changed){
   input.querySelector('[data-issue-report-reset]').setAttribute('data-input-reload','');
   input.querySelector('.issue-privacy').textContent='任务已更新。已保留编辑稿，点击「恢复原文」可载入最新排查信息。';
  }
  focused?.focus({preventScroll:true});
 }
 panel.querySelector('.it-info > details').open=expanded;
 if(showing&&panel.querySelector('.issue-diagnostic details'))panel.querySelector('.issue-diagnostic details').open=true;
 if(previous?.state===r.state)panel.querySelector('#fxerr').replaceWith(message);
 if(selector)(panel.querySelector(selector)||panel.querySelector('#ixhead')).focus({preventScroll:true});
 d.scrollTop=top;
}
root.addEventListener('click',event=>{
 const button=event.target.closest('[data-fix-locate]');
 if(!button)return;
 const details=button.closest('.it-view').querySelector('.it-info > details');
 details.open=true;
 details.querySelector('summary').focus();
 details.scrollIntoView?.({block:'nearest'});
});

async function loadFixes(){
 const generation=++fixGeneration;
 clearTimeout(fixTimer);
 try{
  const data=await request(base+'/runs');
  if(generation!==fixGeneration)return;
  const previous=fixRuns;
  const changed=JSON.stringify(data.runs)!==JSON.stringify(previous);
  fixError='';fixRuns=data.runs;fixRepos=data.repositories||[];username=data.username||'';
  root.querySelector('#ix-fix-error')?.replaceChildren();
  const selectable=new Set(fixRuns.filter(removable).map(r=>r.seq));
  for(const seq of fixPicked)if(!selectable.has(seq))fixPicked.delete(seq);
  const count=root.querySelector('[data-fx=runs] .kc-count');
  if(count)count.textContent=fixRuns.length;
  if(planReview)return;
  if(location.hash==='#/runs'){
   const list=root.querySelector('#fxrows');
   if(!!list!==!!fixRuns.length)render();
   else if(list){
    if(changed&&!busy)refreshRuns();
   }
  }else if(changed&&root.querySelector('#ixrows')&&!busy)repaint();
  const panel=root.querySelector('#ixdialog[open] [data-fix-detail]');
  if(panel&&!busy&&changed){
   const run=fixRuns.find(t=>t.seq===panel.dataset.fixDetail);
   const prior=previous.find(t=>t.seq===panel.dataset.fixDetail);
   if(!run)panel.closest('dialog').close();
   else if(JSON.stringify(prior)===JSON.stringify(run))return changed;
   else if(awaitingPlan(run)&&prior&&fixing(prior))openPlan(run);
   else updateFixDetail(run,prior);
  }
  return changed;
 }catch(e){
  if(generation!==fixGeneration)return;
  fixError=errorHtml(e,'更新解决任务');
  const status=root.querySelector('#ix-fix-error');
  if(status)status.innerHTML=fixError;
 }finally{
  if(generation===fixGeneration&&!planReview){
   const list=root.querySelector('#ixrows');
   if(location.hash==='#/runs'||list&&fixRuns.some(fixing))fixTimer=setTimeout(loadFixes,fixError?5000:2000);
   // The backend owns the 60-second recovery cycle. This page only reads its progress.
   else if(list&&fixRuns.some(r=>mrSetupFailed(r)&&!r.superseded&&r.mrRecovery?.paused===false))fixTimer=setTimeout(loadFixes,15000);
  }
 }
}
async function goToFixes(seq){
 resetRuns();fixPicked.clear();
 if(location.hash!=='#/runs')history.pushState(null,'','#/runs');
 render();
 await loadFixes();
 if(fixError||!seq||location.hash!=='#/runs')return;
 const run=fixRuns.find(r=>r.seq===seq);
 if(run)awaitingPlan(run)?openPlan(run):showFixDetail(run);
}
async function controlMr(button,r){
 const {action}=button.dataset;
 if(!canResumeMr(r)||!(action==='apply-settings'||action==='retry'&&r.mrRetry===true))return;
 const bar=button.closest('.ir-followup'),alert=bar.closest('[data-fix-detail]').querySelector('#fxerr');
 const path=base+'/runs/'+encodeURIComponent(r.seq)+'/mr-control';
 // Ignore any pre-click poll and keep this drawer and its edited report on the same run.
 fixGeneration++;clearTimeout(fixTimer);
 alert.replaceChildren();lock(bar,true);
 try{
  const {ids}=await request(path,'POST',{action});
  if(!Array.isArray(ids)||ids.length!==1||ids[0]!==r.seq)throw issueDiagnostics.http('未确认任务编号','POST',path,200);
  const queued={...r,state:'排队中',diagnostic:undefined,mrRecovery:undefined,message:'等待完善 MR 信息'};
  fixRuns=fixRuns.map(run=>run.seq===r.seq?queued:run);
  busy=false;
  if(location.hash==='#/runs')refreshRuns();else repaint();
  updateFixDetail(queued,r);
 }catch(e){
  alert.innerHTML=errorHtml(e,action==='retry'?'重试当前步骤':'应用最新人员配置',{seq:r.seq,id:r.id});
  alert.scrollIntoView?.({block:'nearest'});
 }finally{
  lock(bar,false);
  await loadFixes();
 }
}
async function launchFix(form,retry){
 const d=root.querySelector('#ixdialog');
 const items=form?[...form.querySelectorAll('.fxitem')].map(el=>{
  const item={id:el.dataset.id,branch:el.querySelector('[name=branch]').value.trim()};
  const single=el.querySelector('[name=repo]');
  return single?{...item,repo:single.value.trim()}:{...item,repositories:[...el.querySelectorAll('[data-repository]')].map(li=>li.dataset.repository)};
 }):[];
 for(const item of items){
  const reason=!item.repo&&!item.repositories?.length?'请选择或填写代码仓。':
   item.repo&&(!/^[A-Za-z0-9][\w.-]{0,119}$/.test(item.repo)||item.repo.includes('..')||item.repo.endsWith('.'))?'请输入有效的代码仓名称，不要填写 Git 地址。':
   issueTarget.error(item.branch,username,item.id);
  if(reason){
   d.querySelector('#fxerr').innerHTML=issueDiagnostics.validation(reason,{id:item.id,action:'发起修复分析'});
   return;
  }
 }
 const body=form?{items,note:form.elements.note.value.trim(),review:true}:{review:true};
 lock(d,true);
 try{
  const result=await request(base+'/runs'+(retry?'/'+encodeURIComponent(retry)+'/retry':''),'POST',body);
  for(const item of items)picked.delete(item.id);
  d.close();busy=false;
  await goToFixes(result.ids?.length===1?result.ids[0]:null);
 }catch(e){
  const target=d.querySelector('#fxerr')||d.querySelector('p');
  target.innerHTML=errorHtml(e,'发起修复分析',{id:items[0]?.id,seq:retry});
 }finally{lock(d,false);}
}
root.addEventListener('click',async e=>{
 const btn=e.target.closest('[data-fx]');if(!btn||busy)return;
 const action=btn.dataset.fx;
 if(action==='single-repo')return toggleRepo(btn);
 if(action==='runs'){location.hash='#/runs';return;}
 if(action==='leave-plan'){planReview=null;root.querySelector('#ixdialog').close();void loadFixes();return;}
 if(action==='adjust'||action==='cancel-adjust'){
  planReview.editing=action==='adjust';
  root.querySelector('.ip-review').outerHTML=reviewMarkup();
  root.querySelector('#ip-note')?.focus();return;
 }
 if(['approve','revise','hold'].includes(action))return decidePlan(action);
 if(action==='start'){
  const targets=btn.dataset.id?rows.filter(t=>t.id===btn.dataset.id):selectedRows();
  await loadFixes();
  if(!root.querySelector('#ixrows')||busy||root.querySelector('dialog[open]')||syncing)return;
  if(fixError)return;
  if(targets.length>100)return root.querySelector('.ixfoot').textContent='一次最多启动 100 单，请分批选择';
  const existing=targets.length===1&&latestFor(targets[0]);
  if(existing&&awaitingPlan(existing))return openPlan(existing);
  if(existing&&fixBusy(existing.id))return showFixDetail(existing);
  return fixConfig(targets);
 }
 if(action==='confirmRemove')return removeFixes(btn);
 if(action==='removeMany')return confirmFixRemoval(root.querySelector('#ixdialog'),visibleRuns().filter(t=>fixPicked.has(t.seq)));
 if(action==='retry')return launchFix(null,btn.dataset.seq);
 const r=fixRuns.find(t=>t.seq===btn.dataset.seq);
 if(!r)return;
 const d=root.querySelector('#ixdialog');
 if(action==='mr-control')return controlMr(btn,r);
 if(action==='remove')return confirmFixRemoval(d,[r]);
 if(action==='plan')return openPlan(r);
 if(action==='reanalyze')return fixConfig([rows.find(t=>t.id===r.id)],r);
 showFixDetail(r);
});

const picked=new Set();
function selectedRows(){return visible().filter(t=>picked.has(t.id));}
function trimSelection(){
 const current=new Set(visible().map(t=>t.id));
 for(const id of picked)if(!current.has(id))picked.delete(id);
}
function checkState(){
 const all=document.querySelector('#ixcheckall');
 if(!all)return;
 const count=visible().length;
 all.disabled=!count;
 all.checked=count>0&&picked.size===count;
 all.indeterminate=picked.size>0&&picked.size<count;
 const selecting=picked.size>0||mode==='board'&&batch;
 document.querySelector('#ixregular').hidden=selecting;
 document.querySelector('#ixbatch').hidden=!selecting;
 for(const b of root.querySelectorAll('#ixbatch [data-ix]:not([data-ix=clear])'))b.disabled=syncing||!picked.size;
 const selected=selectedRows(),countBlocked=selected.filter(blocked).length;
 const available=selected.filter(t=>!blocked(t)&&!latestFor(t)).length;
 root.querySelector('#ixbatch [data-ix=only-ready]').hidden=!available||available===selected.length;
 document.querySelector('#ixbatch [data-fx=start]').disabled=syncing||!!countBlocked||available!==selected.length||!picked.size;
 document.querySelector('#ixselected').textContent='已选 '+picked.size+' 单'+(countBlocked?' · '+countBlocked+' 单识别未完成或待复核':available<selected.length?' · 含已有任务':'');
 for(const input of document.querySelectorAll('#ixrows [data-pick]')){
  input.checked=picked.has(input.dataset.pick);
  input.closest('[data-row]').classList.toggle('ixselected',input.checked);
 }
}
function capture(d,targets){
 d.dataset.targets=targets.map(t=>t.id).join(',');
 return '<ul class="ixchosen">'+targets.map(t=>'<li><b>'+esc(t.id)+'</b> '+esc(t.title)+'</li>').join('')+'</ul>';
}
function issueProblem(t){
 const run=latestFor(t);
 if(!run)return '';
 const label=mrSetupFailed(run)?'MR 配置失败':run.state==='待核对'?'远端状态待核对':run.state==='UT 失败'?'验证失败':['失败','已中断'].includes(run.state)?run.state:'';
 return label?`<button class="iv-problem" data-fx="detail" data-seq="${esc(run.seq)}">${label} · 查看原因</button>`:'';
}
function list(){return visible().map(t=>{
 const {m,title,status}=result(t);
 const biz=t.ai?.business,kind=t.ai?.category;
 const pending=!t.manual?.module&&cfg.enabled&&(!m.name||biz?.review);
 return `<tr data-row="${esc(t.id)}" class="${picked.has(t.id)?'ixselected':''}"><td><input type="checkbox" class="ixpick" data-pick="${esc(t.id)}" aria-label="选择 ${esc(t.id)}" ${picked.has(t.id)?'checked':''}><a class="ixticket" href="https://dts-szv.clouddragon.huawei.com/DTSPortal/ticket/${encodeURIComponent(t.id)}" target="_blank" rel="noopener noreferrer">${esc(t.id)}</a></td><td><button data-ix="view" data-id="${esc(t.id)}">${esc(title||"无标题")}</button>${issueProblem(t)}</td><td>${esc(status)}<small>${esc(t.handler)}</small></td><td>${versionButton(t)}</td><td>${targetButton(t)}</td><td>${working(t)&&t.job.module&&!t.manual?.module?`<span class="ixworking">${stages[t.job.stage]}</span>`:`<span class="${pending?'pending':'ok'}">${esc(m.name||(cfg.enabled?'待复核':'未启用'))}</span><small>${esc(t.manual?.module?'手动':biz?.error?'调用失败':biz?.result?[biz.result.置信度+'置信度',pending?'待复核':''].filter(Boolean).join(' · '):m.reason)}</small>`}</td>
 <td>${working(t)&&t.job.category?`<span class="ixworking">${t.job.stage==='queued'?'排队中':t.job.stage==='category'?'分类中':'等待分类'}</span>`:`${esc(kind?.result?.分类||(cfg.text&&cfg.category?kind?.error?'分类失败':'待重新推断':'未启用'))}<small>${kind?.result?esc(kind.result.置信度)+'置信度'+(kind.result.置信度==='低'?' · 待复核':''):kind?.error?'待复核':''}</small>`}</td><td class="ixops">${issueAction(t)}${[['edit','编辑'],['again','重新推断'],['remove','删除']].map(([k,n])=>`<button ${fixBusy(t.id)?'disabled title="请先处理关联的解决任务"':syncing||k==='again'&&working(t)?'disabled':''} data-ix="${k}" data-id="${esc(t.id)}">${n}</button>`).join('')}<small>${esc([...t.warnings,t.job?.stage==='interrupted'?'推断中断，请重试':t.job?.stage==='failed'?'推断失败，请重试':''].filter(Boolean).join('、'))}</small></td></tr>`;
 }).join('')||'<tr><td colspan="8">'+(scope==='mine'&&!inScope().length?(syncing?'正在读取待处理单…':syncError||!snapshot?'暂无待处理数据':'当前没有待处理的问题单'):'没有匹配的问题单，请调整筛选条件或按单号抓取')+'</td></tr>';
}
function boardContent(){
 return issueBoard(visible(),{latest:latestFor,blocked,action:issueAction,target:targetButton,picked,batch:batch||picked.size>0,repo:repoFor});
}
function collection(){
 const board=mode==='board',items=inScope();
 const head=issueHead({scope,mode,mine:rows.filter(t=>todoIds.has(t.id)).length,total:rows.length,
  fetched:rows.filter(t=>fetched.has(t.id)).length,sync:syncStatus()});
 const fields=issueFilters({rows:items,query,filter,state});
 const labels=['问题单标题','DTS 状态','问题版本','目标分支','业务模块','问题单类型','操作'];
 const all='<input class="ixpick" type="checkbox" id="ixcheckall" aria-label="全选当前筛选结果" title="全选当前筛选结果">';
 return `<section class="kc-panel ixbox iv-collection">${head}
 <div class="ixline ixbar">${fields}<div class="ixline" id="ixregular">
 ${board?'<button class="kc-btn" data-ix="batch">批量操作</button>':`<button class="kc-btn" data-ix="all" ${syncing?'disabled':''}>重新推断当前列表</button>`}
 <span style="margin-left:auto">${cfg.enabled?'已启用 '+modules+' 个模块':'知识注入已关闭'}　·　在研 ${esc(cfg.active||'自动推断')}</span></div>
 <div id="ixbatch" hidden class="ixline">
  ${board?all:''}<strong id="ixselected" role="status"></strong>
  <button class="kc-btn primary" data-fx="start">开始分析</button>
  <button class="kc-btn quiet" data-ix="only-ready" hidden>只选可分析的单据</button>
  <button class="kc-btn" data-ix="picked">重新推断</button>
  <button class="kc-btn" data-ix="reload">重新抓取</button>
  <button class="kc-btn" data-ix="discard">删除本地记录</button>
  <button data-ix="clear">取消选择</button>
 </div></div>
 <div id="ixprogress" role="status">${progress()}</div>
 <div id="ix-refresh-status" role="status"></div>
 ${fetchProblems}
 ${board?'':`<div class="iv-wide"><table aria-label="问题单列表"><thead><tr><th>${all}单号</th>${labels.map(s=>'<th>'+s+'</th>').join('')}</tr></thead><tbody id="ixrows">${list()}</tbody></table></div>`}
 <div class="ixfoot" role="status">${esc(summary())}</div></section>
 ${board?`<div id="ixrows" class="iv-board">${boardContent()}</div>`:''}`;
}
function openTarget(ticket){
 const target=targetFor(ticket);
 if(target.locked||working(ticket))return;
 const dialog=root.querySelector('#iv-target-dialog');
 const candidates=fixRuns.filter(r=>target.run?.repo&&r.repo===target.run.repo).map(r=>r.branch);
 targetEdit=target;
 dialog.innerHTML=issueTarget.editor(target,candidates);
 if(!target.run?.repo)dialog.querySelector('.iv-context').textContent=repoFor(ticket,target.run)+'　·　'+ticket.id;
 dialog.oncancel=e=>{if(busy)e.preventDefault();};
 dialog.showModal();
 const form=dialog.querySelector('form');
 issueTarget.preview(form,target,username);
 form.elements.target.select();
}
async function saveTarget(form){
 const ticket=targetEdit;
 const dialog=form.closest('dialog'),alert=form.querySelector('#iv-target-error'),value=form.elements.target.value.trim();
 const problem=issueTarget.error(value,username,ticket.id);
 if(problem){
  form.elements.target.setAttribute('aria-invalid','true');form.elements.target.focus();
  alert.innerHTML=issueDiagnostics.validation(problem,{action:'修改目标分支',id:ticket.id});return;
 }
 if(form.querySelector('[type=submit]').disabled)return;
 const run=ticket.run,body={branch:value===ticket.suggested?null:value};
 lock(dialog,true);fixGeneration++;clearTimeout(fixTimer);
 try{
  let seq;
  if(run){
   if(run.plan)body.version=run.plan.version;
   const result=await request(base+'/runs/'+encodeURIComponent(run.seq)+'/retarget','POST',body);
   seq=result.ids?.[0];
   if(!seq)throw Error('未收到新的任务编号，请检查解决任务');
  }else await request(base+'/'+encodeURIComponent(ticket.id)+'/target','PUT',body);
  const row=rows.find(t=>t.id===ticket.id);
  if(row)row.targetBranch=body.branch;
  dialog.close();
  planReview=null;targetEdit=null;busy=false;
  msg=ticket.id+' 的目标分支已更新';
  if(seq){
   state='';await goToFixes(seq);
  }else{
   if(row&&!visible().includes(row))query='';
   render();void loadFixes();
  }
 }catch(e){
  alert.innerHTML=errorHtml(e,run?'换分支并重新分析':'修改目标分支',{id:ticket.id,seq:run?.seq});
  lock(dialog,false);
  if(run||e.status===409){
   form.querySelector('[type=submit]').remove();
   form.querySelector('[data-ix=restore-target]').remove();
   form.elements.target.disabled=true;
   form.querySelector('[data-ix=close]').textContent='关闭并核对任务';
   dialog.onclose=()=>{dialog.onclose=null;planReview=null;showPage();void refreshListAfterTarget();};
  }
  void loadFixes();
 }finally{busy=false;}
}
async function refreshListAfterTarget(){
 try{await refresh();repaint()}catch(e){warning='请刷新页面核对分支设置';}
}


function page(){
 const settings=location.hash==='#/settings',runs=location.hash==='#/runs';
 const check=(key,label)=>`<label><input type="checkbox" name="${key}" ${!cfg.text&&['vision','category'].includes(key)?'disabled':''} ${cfg[key]?'checked':''}> ${label}</label>`;
 return `<div class="kc ix"><aside class="kc-sidebar"><a class="kc-brand" href="/index.html#/home/tools"><div class="kc-mark">${kcIcon('layers')}</div><div>Ops Studio<small>研发协作工作台</small></div></a>
<div class="kc-nav-label">工作空间</div><nav class="kc-nav" aria-label="主导航"><a href="/index.html#/home/tools">${kcIcon('grid')}<span>返回工具中心</span></a></nav>
<div class="kc-side-bottom"><div class="kc-avatar">运</div><div><strong>Ops Studio</strong><small>V0.2.264 · 问题单自动化</small></div></div></aside>
<div class="kc-main"><header class="kc-top"><a class="kc-mobile-brand" href="/index.html#/home/tools"><span class="kc-mark">${kcIcon('layers')}</span>Ops Studio</a><a class="kc-desktop-crumb" href="/index.html#/home/tools">工具中心</a><span class="kc-desktop-crumb">/</span><strong>问题单自动化</strong><span class="spacer"></span><div class="kc-avatar">运</div></header>
<main class="kc-content"><div class="kc-heading"><div><h1>问题单自动化</h1><p>首次打开列表时同步当前 DTS 账号的待处理单，自动识别问题版本和业务模块。</p></div>
${settings||runs?'':`<div class="ixline"><button class="kc-btn" data-ix="refresh" ${syncing?'disabled':''} title="刷新本地列表与推断进度，不重新请求 DTS"><span class="kc-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6"/></svg></span><span data-refresh-label>刷新列表</span></button><button class="kc-btn" data-ix="fetch" ${syncing?'disabled':''}>${kcIcon('plus')}按单号抓取</button><button class="kc-btn primary" data-ix="sync" ${syncing||!dtsConfigured?'disabled':''}>${syncing?'正在同步…':'同步我的待处理'}</button></div>`}</div>
<nav class="kc-tabs" aria-label="问题单自动化功能"><button data-ix="back" class="${settings||runs?'':'active'}">${kcIcon('grid')}问题单列表<span class="kc-count">${inScope().length}</span></button><button data-fx="runs" class="${runs?'active':''}">${kcIcon('layers')}解决任务<span class="kc-count">${fixRuns.length}</span></button><button data-ix="settings"  class="${settings?'active':''}">${kcIcon('settings')}识别配置</button><span class="kc-tab-note">${kcIcon('shield')} ${dtsConfigured?'DTS Token 已配置':'DTS Token 未配置'}　<a data-dts-link href="/index.html#/home/settings?dts">DTS 刷新设置 ↗</a></span></nav>
 ${refreshProblem?`<div class="ixnote" role="alert">${refreshProblem==='authorization'?'SSO 授权已失效或不可用，自动刷新已暂停。':'DTS Token 刷新失败。'} <a href="/index.html#/home/settings?dts">检查刷新设置</a></div>`:''}
 ${!settings?`<div id="ix-sync-error">${syncError}</div><div id="ix-fix-error">${fixError}</div>`:''}
 ${warning?'<div class="ixnote">'+esc(warning)+'</div>':''}
 ${!settings&&!dtsConfigured?'<div class="ixnote">请先在 <a href="/index.html#/home/settings">配置中心</a> 中保存 DTS Token。</div>':''}
 ${runs?fixPanel():settings?`<form id="ixconfig" class="kc-panel ixform">
 <div class="ixline"><h3 style="margin:0">DTS 连接</h3><span>${dtsConfigured?'Token 已配置':'Token 未配置'}</span><a href="/index.html#/home/settings">前往配置中心 ↗</a></div><hr><h3>抓取范围</h3><div class="ixline"><span>单据详情、版本与方案设计</span>${check('comments','最近 10 条评论')}${check('mrs','关联 MR')}</div>
 <hr><h3>模型识别</h3>
 <div class="ixmodels">
 <div>${check('text','文本模型推断')}<p>${esc(modelNames.text)} · 规则唯一命中时仍参与业务归属判断。</p></div>
 <div>${check('vision','视觉模型识图')}<p>${esc(modelNames.vision)} · 有截图时提取内容作为佐证。</p></div>
 <div>${check('category','问题单类型分类')}<p>按脚本的八类体系输出类型、置信度、依据和建议方案。</p></div></div>
 <details><summary>查看八类问题单</summary><p>同步单、性能单、功能单、易用性、规格单、修改不明确、问题单信息不明确、其它。</p></details>
 <p>启用后，所选单据信息和业务知识全文将发送给配置的文本模型，截图由视觉模型处理。文本接口未启用时使用本机 Pi CLI。</p>
 <hr><h3>版本识别</h3><label>在研版本　<input type="text" name="active" value="${esc(cfg.active)}" placeholder="留空按日期推断" maxlength="4"></label><p>优先读取 B 版本，缺失时使用 C 版本。在研版本建议走 master，其他版本建议走 release 分支。</p>
 <hr><h3>业务模块</h3>${check('enabled','启用知识中心注入')}
 <fieldset id="ixdocs" ${cfg.enabled?'':'disabled'}><p>选择业务知识文档，编译规则并向文本模型注入全文。关闭文本模型时，仅按 MR 仓库和 P0 / P1 关键词识别。</p>
 <div id="ixfiles">${docs.map(d=>`<label><input type="checkbox" value="${esc(d.id)}" name="doc" ${cfg.documents.includes(d.id)?'checked':''}> ${esc(d.name+" · "+(d.folder||"根目录"))}</label>`).join('')}</div>
 <div class="ixline"><label class="kc-btn">上传文档<input hidden type="file" id="ixupload" accept=".md,.txt"></label><a download="业务模块模板.md" href="data:text/plain;charset=utf-8,${encodeURIComponent(example)}">下载模板</a><span>上传至知识中心根目录 · UTF-8 MD / TXT，最多 8 份，合计 ≤ 1 MB</span></div></fieldset>
 <hr><div class="ixline"><button class="kc-btn primary">保存并编译</button><span role="status" id="ixmsg">${esc(msg)}</span></div></form>`:
 collection()}
 <dialog id="ixdialog" aria-labelledby="ixhead"></dialog>
 <dialog id="iv-target-dialog" aria-label="修改目标分支"></dialog></main></div></div>`;
}
document.addEventListener('input',e=>{
 const el=e.target;
 if(el.matches('.issue-inputs textarea'))issueDiagnostics.editReport(el);
 if(el.id==='ir-query'){runQuery=el.value;refreshRuns();return;}
 if(el.id==='ixquery'){query=el.value;repaint()}
 if(el.form?.id==='iv-target-form')issueTarget.preview(el.form,targetEdit,username);
 if(el.id==='ixfilter'||el.id==='ixstate')applyFilters();
 if(el.form?.id==='ixconfig'&&el.name==='text')for(const key of ['vision','category'])el.form.elements[key].disabled=!el.checked;
 if(el.form?.id==='ixconfig'&&el.name==='enabled')document.querySelector('#ixdocs').disabled=!el.checked;
});

function applyFilters(){
 filter=root.querySelector('#ixfilter').value;state=root.querySelector('#ixstate').value;repaint();
}
async function request(path,method='GET',body){
 const options={method};
 if(body instanceof FormData)options.body=body;
 else if(body){options.headers={'Content-Type':'application/json'};options.body=JSON.stringify(body);}
 let response;
 try{response=await fetch(path,options)}catch(e){throw issueDiagnostics.http(e.message,method,path,0)}
 const data=await response.json().catch(()=>null);
 if(!response.ok||!data)throw issueDiagnostics.http(data?.message,method,path,response.status);
 return data;
}
function render(){
 const wide=root.querySelector('.iv-wide');
 if(wide)scrollLeft=wide.scrollLeft;
 if(scope==='fetched'&&!inScope().length)switchScope('mine');
 if(filter&&!inScope().some(t=>t.version.code===filter))filter='';
 trimSelection();root.innerHTML=page();checkState();fixSelection();showRefreshState();schedule();
 const table=root.querySelector('.iv-wide');if(table)table.scrollLeft=scrollLeft;
}
function schedule(ms=1200){
 clearTimeout(timer);
 if(!refreshing&&rows.some(working)&&root.querySelector('#ixrows')&&!document.hidden)timer=setTimeout(poll,ms);
}
function repaint(){
 const table=root.querySelector('#ixrows');
 if(!table)return;
 trimSelection();
 if(mode==='board'){
  const focused=document.activeElement?.closest('[data-row]');
  const previous=focused&&[...focused.querySelectorAll('input,button,a')].indexOf(document.activeElement);
  table.innerHTML=boardContent();
  if(focused)[...table.querySelectorAll('[data-row]')].find(el=>el.dataset.row===focused.dataset.row)?.querySelectorAll('input,button,a')[previous]?.focus({preventScroll:true});
 }else{
 const next=document.createElement('tbody');
 next.innerHTML=list();
 // Preserve focus, scroll, open dialogs and unchanged controls as results arrive.
 if(table.rows.length!==next.rows.length)table.replaceChildren(...next.children);
 else for(let i=0;i<next.rows.length;i++){
  const row=table.rows[i],fresh=next.rows[i];
  if(row.dataset.row!==fresh.dataset.row||row.cells.length!==fresh.cells.length){row.replaceWith(fresh.cloneNode(true));continue;}
  for(let j=0;j<row.cells.length;j++)if(!row.cells[j].isEqualNode(fresh.cells[j]))row.cells[j].replaceWith(fresh.cells[j].cloneNode(true));
 }
 }
 checkState();
 root.querySelector('.ixfoot').textContent=summary();
 root.querySelector('#ixprogress').innerHTML=progress();
 const dialog=root.querySelector('#ixdialog[open]');
 const view=dialog?.querySelector('[data-ix=again]');
 if(!view)return;
 const ticket=rows.find(t=>t.id===view.dataset.id);
 if(!ticket)return dialog.close();
 const top=dialog.scrollTop,expanded=dialog.querySelector('details')?.open;
 dialog.innerHTML=details(ticket);
 dialog.querySelector('details').open=!!expanded;
 dialog.scrollTop=top;
}
function accept(data){
 snapshot=data.todos||null;todoIds=new Set(snapshot?.ids||[]);
 fixCards=data.repositories||[];rows=data.items;moduleNames=data.moduleNames||[];modules=data.modules;warning=data.warning;
 revision=data.revision||'';
 track();schedule();
}
async function poll(){
 if(refreshing||syncing||busy)return schedule();
 const generation=epoch;
 try{
  const data=await request(base+(revision?'?since='+encodeURIComponent(revision):''));
  if(generation!==epoch||busy||syncing||!root.querySelector('#ixrows'))return schedule();
  if(!syncError)root.querySelector('#ix-sync-error')?.replaceChildren();
  if(!data.unchanged){accept(data);repaint();}
  else schedule();
 }catch(e){
  if(generation!==epoch||busy||syncing||!root.querySelector('#ixrows'))return;
  const error=root.querySelector('#ix-sync-error');
  if(error&&!syncError)error.innerHTML=errorHtml(e,'更新识别进度');
  schedule(4000);
 }
}
async function refresh(){
 const generation=++epoch;
 const data=await request(base);
 if(generation===epoch)accept(data);
}
document.addEventListener('visibilitychange',()=>schedule(0));
async function sync(){
 if(syncing||busy||!dtsConfigured)return;
 epoch++;syncing=true;attempted=true;syncError='';msg='';render();
 try{
  await request(base+'/sync','POST',{});
  await refresh();
  if(filter&&!inScope().some(t=>t.version.code===filter))filter='';
 }catch(error){syncError=errorHtml(error,'同步我的待处理');}
 finally{
  syncing=false;
  if(!planReview&&location.hash!=='#/settings'&&location.hash!=='#/runs'){
   const modal=root.querySelector('dialog[open]');
   if(modal){
    modal.addEventListener('close',()=>{if(modal.isConnected&&!busy)render();},{once:true});
    return;
   }
   const input=document.activeElement,search=input?.id==='ixquery';
   const caret=search?input.selectionStart:0;
   render();
   if(search){const next=root.querySelector('#ixquery');next.focus({preventScroll:true});next.setSelectionRange(caret,caret);}
  }
 }
}
function showPage(){
 planReview=null;
 if(location.hash==='#/runs'){render();void loadFixes();return;}
 fixPicked.clear();
 if(location.hash!=='#/settings'&&dtsConfigured&&!attempted)void sync();
 else render();
 if(location.hash!=='#/settings')void loadFixes();
}
function lock(form,value){
 if(value){epoch++;refreshFeedback='';showRefreshState();}
 busy=value;
 form.querySelectorAll('button,input,textarea').forEach(el=>el.disabled=value);
 if(!value&&form.id==='ixconfig')for(const key of ['vision','category'])form.elements[key].disabled=!form.elements.text.checked;
}
root.addEventListener('change',async e=>{
 const input=e.target;
 if(input.id==='ir-range'){runMine=input.value==='mine';refreshRuns();return;}
 if(input.id==='ixfilter'||input.id==='ixstate')return applyFilters();
 if(input.id==='ixcheckall'||input.dataset.pick){
  const ids=input.id==='ixcheckall'?visible().map(t=>t.id):[input.dataset.pick];
  for(const id of ids)if(input.checked)picked.add(id);else picked.delete(id);
  if(mode==='board')repaint();else checkState();return;
 }
 if(input.id!=='ixupload'||busy)return;
 const file=input.files[0],form=input.form,note=form.querySelector('#ixmsg');
 if(!file)return;
 input.value='';note.className='error';
 if(!/\.(md|txt)$/i.test(file.name)||file.size>1048576)return note.innerHTML=issueDiagnostics.validation('请选择不超过 1 MB 的 Markdown 或 TXT 文档',{action:'上传知识文档'});
 const body=new FormData();body.append('file',file);
 lock(form,true);note.textContent='正在上传…';
 try{
  const doc=await request('/api/knowledge/documents','POST',body);
  if(doc.status!=='ready')throw Error(doc.error||'请到知识中心检查文档状态');
  docs.push(doc);
  form.querySelector('#ixfiles').insertAdjacentHTML('beforeend',`<label><input type="checkbox" name="doc" value="${esc(doc.id)}" checked> ${esc(doc.name)} · 根目录</label>`);
  note.className='';note.textContent='已上传到知识中心，请保存并编译';
 }catch(error){note.innerHTML=errorHtml(error,'上传知识文档');}
 finally{lock(form,false);}
});
root.addEventListener('submit',async e=>{
 e.preventDefault();
 if(busy)return;
 if(e.target.id==='iv-target-form')return saveTarget(e.target);
 if(e.target.id==='fixForm')return launchFix(e.target);
 const f=e.target,data=new FormData(f),note=f.querySelector('#ixmsg');
 const enabled=data.has('enabled'),active=data.get('active').trim().toUpperCase();
 const documents=data.getAll('doc');
 note.className='error';
 if(active&&!/^\d{1,3}[AB]$/.test(active))return note.innerHTML=issueDiagnostics.validation('请填写版本代号，例如 27B',{action:'保存自动化设置'});
 if(enabled&&(!documents.length||documents.length>8))return note.innerHTML=issueDiagnostics.validation('请勾选 1 至 8 份文档',{action:'保存自动化设置'});
 const next={enabled,active,text:data.has('text'),vision:f.elements.vision.checked,category:f.elements.category.checked,documents:enabled?documents:cfg.documents,comments:data.has('comments'),mrs:data.has('mrs')};
 lock(f,true);note.textContent='正在保存…';
 try{
  const saved=await request(base+'/settings','PUT',next);
  cfg=next;filter='';
  msg=enabled?'编译成功 · '+saved.modules.length+' 个模块，'+saved.terms+' 个关键词及仓库名':'设置已保存，知识注入已关闭';
  try{await refresh();}catch{warning='配置已保存，列表刷新失败，请刷新页面';}
  render();
 }catch(error){note.innerHTML=errorHtml(error,'保存自动化设置');}
 finally{lock(f,false);}
});
function analysisPanel(t){
 const {business,category,images}=t.ai||{};
 const mod=working(t)&&t.job.module,kind=working(t)&&t.job.category;
 const b=!mod&&business?.result,c=!kind&&category?.result;
 const trace=(label,record)=>record?`<p>${label} · ${esc(record.model)} · ${esc(new Date(record.at).toLocaleString())}<br>${esc(record.sources?.join('、'))}${record.error?'<br>推断未完成。':''}</p>${record.error?errorHtml(Error(record.error),label,{id:t.id}):''}`:`<p>${label} · 待重新推断</p>`;
 const line=(label,value)=>value?.length?`<p><b>${label}</b>　${esc(Array.isArray(value)?value.join('、'):value)}</p>`:'';
 return `<section class="ixtrace"><strong>识别记录</strong>
 ${working(t)?`<p>后台推断 · ${stages[t.job.stage]}，关闭窗口后仍会继续处理。</p>`:t.job?.stage==='interrupted'?'<p>服务重启或配置已变更，推断中断，请重新推断。</p>':''}
 ${cfg.text?cfg.enabled?mod?'<p>业务模块 · '+stages[t.job.stage]+'</p>':trace('业务模块',business):'<p>业务知识未启用</p>':'<p>文本模型已关闭，仅使用规则</p>'}
 ${cfg.text&&cfg.category?kind?'<p>问题单类型 · '+(t.job.stage==='category'?'分类中':'等待分类')+'</p>':trace('问题单类型',category):''}
 ${cfg.text&&cfg.vision?line('截图',[images?.model,images?.status||(working(t)?'处理中':'无摘要，请重新抓取')].filter(Boolean))+line('截图摘要',images?.notes):''}</section>
 ${b?`<h3>模型建议 · ${esc(b.业务)} · ${esc(b.置信度)}置信度</h3>
 ${line('子业务',b.子业务)}${line('分组',b.分组)}${line('建议路由责任人',b.建议路由责任人)}${line('命中特征',b.命中特征)}${line('判断依据',b.判断依据)}${line('备注',b.备注)}
 ${business.review?`<p class="ixask">待复核 · ${esc(b.澄清问题?.join('、')||'请核对业务归属和判断依据')}</p>`:''}`:''}
 ${c?`<hr><h3>问题单类型 · ${esc(c.分类)} · ${esc(c.置信度)}置信度</h3>${line('理由',c.理由)}${line('分析依据',c.分析依据)}${line('建议方案',c.方案)}`:''}`;
}
function details(t){
 const v=t.version,m=t.module,reason=blocked(t),run=latestFor(t);
 return `<div class="ixline" data-ticket-view><h2 id="ixhead">${esc(t.title||t.id)}</h2>${drawerNav(t.id,false)}</div><p>${esc([t.id,t.status,t.handler,t.severity].filter(Boolean).join(' · '))}</p>
 ${t.manual?.raw||t.manual?.module?`<p>已手动修正 · 原始推断为 ${esc(t.automatic.version.raw||'未知版本')} / ${esc(t.automatic.module.name||'待复核')}</p>`:''}
 ${reason&&!working(t)?'<p class="ixask">'+esc(reason)+'</p>':''}
 ${analysisPanel(t)}
 <hr><h3>问题版本 · ${esc(v.code||'待确认')}</h3><p>${esc(v.raw||'无版本字段')}　${esc(v.source)}</p>
 <p>${esc([v.stage,v.basis].filter(Boolean).join(' · '))}</p><p>建议分支　<b>${esc(v.branch||'待确认')}</b></p><div class="ir-target">目标分支　${targetButton(t)}</div>
 <hr><h3>业务模块 · ${esc(working(t)&&t.job.module&&!t.manual?.module?stages[t.job.stage]:m.name||m.reason)}</h3>
 ${repoList(t,moduleRepos(t))}
 ${run?.repo?'<p>任务目标仓库　<b>'+esc(run.repo)+'</b></p>':''}
 <p>${working(t)?'':esc(m.reason)+' · '}以下为规则预扫描结果</p>
 ${(m.candidates||[]).map(c=>'<p>'+esc([c.name,c.group,c.owner,...c.evidence].filter(Boolean).join('　'))+'</p>').join('')}
 ${m.hints?.length?'<p>辅助线索　'+esc(m.hints.join('、'))+'</p>':''}
 <p>${esc(t.warnings.join('、'))}</p><details><summary>单据详情与抓取记录</summary>
 ${[['特性',t.feature],['详细描述',t.detail],['方案设计',t.solution],['评论',t.comments],['MR 关联仓库',t.projects.join('、')],['抓取时间',t.updated&&new Date(t.updated).toLocaleString()]].filter(([,value])=>value).map(([label,value])=>'<strong>'+label+'</strong><p>'+esc(value)+'</p>').join('')}</details>
 <div class="ixline ixactions"><button class="kc-btn" data-ix="close">关闭</button><button class="kc-btn" data-ix="edit" data-id="${esc(t.id)}" ${syncing||fixBusy(t.id)?'disabled':''}>手动修正</button><button class="kc-btn primary" data-ix="again" data-id="${esc(t.id)}" ${syncing||working(t)||fixBusy(t.id)?'disabled':''}>重新推断</button></div>`;
}
function fetchDialog(){
 return `<h2 id="ixhead">抓取问题单</h2>${dtsConfigured?`<p>输入 DTS 单号，用换行、空格或逗号分隔，最多 20 个。已有单据将更新。</p>
 <textarea id="ixids" aria-label="DTS 单号" rows="5" placeholder="DTS…"></textarea><div id="ixerr" role="alert"></div>`:`<p>请先在 <a href="/index.html#/home/settings">配置中心</a> 中配置 DTS Token。</p>`}
 <div class="ixline"><button class="kc-btn" data-ix="close">取消</button>${dtsConfigured?'<button class="kc-btn primary" data-ix="go">开始抓取</button>':''}</div>`;
}
async function runFetch(dialog){
 const ids=[...new Set(dialog.querySelector('#ixids').value.trim().toUpperCase().split(/[\s,，]+/))];
 const note=dialog.querySelector('#ixerr');
 if(ids.length>20||!ids.every(id=>/^DTS\d{5,24}$/.test(id)))return note.innerHTML=issueDiagnostics.validation('请输入 1 至 20 个有效的 DTS 单号，每个单号由 DTS 和 5 至 24 位数字组成。',{action:'按单号抓取'});
 lock(dialog,true);note.textContent='正在抓取 '+ids.length+' 张问题单…';
 try{
  const data=await request(base+'/fetch','POST',{ids});
  const updated=new Set(data.items.map(t=>t.id));
  if(!updated.size&&data.errors.length){
   note.innerHTML=data.errors.map(e=>errorHtml(Error(e.message),'按单号抓取',{id:e.id})).join('');return;
  }
  if(scope==='mine')previousFilters={query,filter,state};
  fetched=updated;switchScope('fetched');clearFilters();picked.clear();batch=false;
  rows=[...data.items,...rows.filter(t=>!updated.has(t.id))];
  warning=data.warning;revision='';track();
  msg='成功抓取 '+updated.size+' 单'+(data.errors.length?' · 失败 '+data.errors.length+' 单':'');
  fetchProblems=data.errors.map(e=>errorHtml(Error(e.message),'按单号抓取',{id:e.id})).join('');
  dialog.close();render();
 }catch(error){note.innerHTML=errorHtml(error,'按单号抓取');}
 finally{lock(dialog,false);}
}
function showRefreshState(){
 const button=root.querySelector('[data-ix=refresh]');
 if(!button)return;
 button.disabled=syncing||refreshing;
 if(refreshing)button.setAttribute('aria-busy','true');
 else button.removeAttribute('aria-busy');
 button.querySelector('[data-refresh-label]').textContent=refreshing?'刷新中…':'刷新列表';
 root.querySelector('#ix-refresh-status').innerHTML=refreshFeedback;
}
async function refreshList(){
 if(refreshing)return;
 const generation=++epoch;
 // Switching scope or view replaces the button but does not invalidate this read.
 const current=()=>generation===epoch&&!busy&&!syncing&&root.querySelector('#ixrows');
 refreshing=true;refreshFeedback='';showRefreshState();
 clearTimeout(timer);
 try{
  const data=await request(base);
  if(!current())return;
  const changed=JSON.stringify(data.todos?.ids)!==JSON.stringify(snapshot?.ids)||
   data.items.length!==rows.length||data.items.some((t,i)=>JSON.stringify(t)!==JSON.stringify(rows[i]));
  accept(data);
  const tasksChanged=await loadFixes();
  if(!current())return;
  if(tasksChanged!==undefined){
   const time=new Date().toLocaleTimeString('zh-CN',{hour12:false});
   const result=changed||tasksChanged?'记录或任务有更新':'记录和任务暂无变化';
   refreshFeedback=`<div class="ix-refreshed">${kcIcon('check')}<span>本地列表已刷新 · ${esc(time)} · ${result}。未请求 DTS。</span>
    <button type="button" class="kc-btn quiet icon" data-ix="dismiss-refresh" aria-label="关闭刷新提示">${kcIcon('close')}</button></div>`;
  }
  if(root.querySelector('dialog[open]'))return repaint();
  const input=root.querySelector('#ixquery'),caret=document.activeElement===input?input.selectionStart:null;
  render();
  if(document.activeElement===document.body&&caret!==null&&query){
   const next=root.querySelector('#ixquery');
   next.focus({preventScroll:true});next.setSelectionRange(caret,caret);
  }
 }catch(e){
  if(current())refreshFeedback=errorHtml(e,'刷新问题单列表');
 }finally{refreshing=false;showRefreshState();schedule();}
}
async function refetch(d){
 const ids=d.dataset.targets.split(','),note=d.querySelector('#ixerr');
 let success=0;
 const failures=[];
 lock(d,true);
 try{
  for(let i=0;i<ids.length;i+=20){
   note.textContent='正在重新抓取 '+(i+1)+' 至 '+Math.min(i+20,ids.length)+' 单…';
   const data=await request(base+'/fetch','POST',{ids:ids.slice(i,i+20),selectedOnly:true});
   for(const item of data.items)picked.delete(item.id);
   success+=data.items.length;
   failures.push(...data.errors.map(e=>errorHtml(Error(e.message),'重新抓取',{id:e.id})));
  }
 }catch(e){failures.push(errorHtml(e,'重新抓取'));}
 msg='已重新抓取 '+success+' 单';
 fetchProblems=failures.join('');
 try{await refresh();}catch{warning='请刷新列表确认抓取结果';}
 lock(d,false);d.close();render();
}
async function change(d,key,ticket){
 const error=d.querySelector('#ixerr');
 const checked=id=>d.querySelector('#'+id).checked;
 let path,method,payload,message;
 if(key==='drop'){
  payload={ids:d.dataset.targets.split(',')};
  path='/remove';method='POST';message='已删除 '+payload.ids.length+' 条本地记录';
 }else if(key==='delete'){
  path='/'+ticket.id;method='DELETE';message='已删除本地记录';
 }else if(key==='apply'){
  path='/'+ticket.id+'/correction';method='PUT';message='识别结果已更新';
  payload={raw:d.querySelector('#ixraw').value.trim(),module:d.querySelector('#ixmodule').value.trim()};
 }else{
  path='/infer';method='POST';
  const ids=d.dataset.targets.split(',');
  payload={ids,version:checked('ixv'),module:checked('ixm'),category:checked('ixcategory'),overwrite:checked('ixoverride')};
  if(!payload.version&&!payload.module&&!payload.category)return error.innerHTML=issueDiagnostics.validation('请至少选择一项。',{action:'重新推断'});
  message='已重新推断 '+ids.length+' 单'+(payload.overwrite?' · 成功项采用自动结果':' · 保留手动修正');
 }
 lock(d,true);
 try{
  if(key==='run')error.textContent='正在提交…';
  const response=await request(base+path,method,payload);
  if(response.queued)message='已提交后台推断 '+payload.ids.length+' 单';
  msg=message;
  if(key==='drop'||key==='run'&&d.dataset.batch==='yes')for(const id of payload.ids)picked.delete(id);
  if(key==='drop'){const removed=new Set(payload.ids);rows=rows.filter(t=>!removed.has(t.id));}
  if(key==='delete')rows=rows.filter(t=>t.id!==ticket.id);
  try{await refresh();}catch{warning='操作已完成，列表刷新失败，请刷新页面';}
  if(!visible().length)clearFilters();
  d.close();render();
 }catch(e){error.innerHTML=errorHtml(e,({drop:'删除本地记录',delete:'删除本地记录',apply:'手动修正',run:'重新推断'})[key],{id:ticket?.id});}
 finally{lock(d,false);}
}
root.addEventListener('click',e=>{
 const button=e.target.closest('[data-ix]');
 if(!button||busy)return;
 const key=button.dataset.ix,d=root.querySelector('dialog');
 if(key==='settings'||key==='back'){location.hash=key==='settings'?'#/settings':'#/list';return;}
 if(key==='mode'){
  if(mode===button.dataset.mode)return;
  mode=button.dataset.mode;batch=mode==='board'&&picked.size>0;
  render();root.querySelector('[data-ix=mode][aria-pressed=true]')?.focus({preventScroll:true});return;
 }
 if(key==='batch'){batch=true;repaint();return}
 if(key==='only-ready'){
  for(const t of selectedRows())if(blocked(t)||latestFor(t))picked.delete(t.id);
  repaint();return;
 }
 if(key==='reset'){clearFilters();render();return}
 if(['mine','local','fetched','sync'].includes(key)){
  switchScope(key==='local'?'all':key==='fetched'?'fetched':'mine');
  if(key==='sync'){clearFilters();return void sync()}
  render();root.querySelector('.iv-range summary')?.focus({preventScroll:true});return;
 }
 if(button.closest('#iv-target-dialog')){
  const dialog=button.closest('dialog');
  if(key==='close')dialog.close();
  if(key==='restore-target'){
   const form=dialog.querySelector('form');
   form.elements.target.value=targetEdit.suggested;
   issueTarget.preview(form,targetEdit,username);form.elements.target.focus();
  }
  return;
 }
 if(key==='close'){d.close();if(!syncing)render();return;}
 if(syncing&&!['view','version'].includes(key))return;
 if(key==='refresh')return void refreshList();
 if(key==='dismiss-refresh'){refreshFeedback='';showRefreshState();return;}
 if(key==='clear'){picked.clear();batch=false;repaint();return;}
 if(key==='pull')return void refetch(d);
 if(key==='go')return void runFetch(d);
 const ticket=rows.find(t=>t.id===button.dataset.id);
 if(key==='target'&&ticket)return openTarget(ticket);
 if(key==='version'&&ticket)d.innerHTML=versionDetails(ticket,targetFor(ticket).branch);
 if(['delete','drop','apply','run'].includes(key))return void change(d,key,ticket);
 if(key==='fetch')d.innerHTML=fetchDialog();
 if(key==='view')d.innerHTML=details(ticket);
 const actions=(id,text)=>`<div id="ixerr" role="alert"></div><div class="ixline ixactions"><button class="kc-btn" data-ix="close">取消</button><button class="kc-btn primary" data-ix="${id}" data-id="${esc(ticket?.id||'')}">${text}</button></div>`;
 if(key==='discard'||key==='reload'){
  const chosen=selectedRows(),remove=key==='discard';
  const targets=chosen.filter(t=>!fixBusy(t.id)&&(remove||!working(t)));
  const skipped=chosen.length-targets.length;
  if(!targets.length)return root.querySelector('.ixfoot').textContent='所选单据正在处理或已有关联任务，请先核对进度';
  d.innerHTML=`<h2 id="ixhead">${remove?'删除本地记录':'从 DTS 重新抓取'} · ${targets.length} 单</h2>
   <p>${remove?'将清除选中单据的本地记录和手动修正，并停止相关推断。DTS 原单不受影响，仍属待处理的单据下次同步时会重新出现。':'更新单据资料并重新推断，保留手动修正。'}${skipped?' 跳过 '+skipped+' 单（正在处理或有关联任务）。':''}</p>
   ${capture(d,targets)}${actions(remove?'drop':'pull',remove?'确认删除':'确认抓取')}`;
 }
 if(key==='remove')d.innerHTML=`<h2 id="ixhead">删除本地记录？</h2><p>${esc(ticket.id)} · ${esc(ticket.title)}</p><p>同时清除本地修正。DTS 原单不受影响。仍在你名下的待处理单会在下次同步时重新出现。</p>${actions('delete','确认删除')}`;
 if(key==='edit'){
  const auto={...result(ticket.automatic||ticket),title:ticket.title};
  d.innerHTML=`<h2 id="ixhead">编辑识别结果</h2><p>${esc(ticket.id)} · ${esc(auto.title)}</p>
  <div class="ixedit"><label>问题版本<input id="ixraw" maxlength="160" value="${esc(ticket.manual?.raw||'')}" placeholder="${esc(auto.v.raw)}"></label>
  <small>自动推断 · ${esc(auto.v.raw)}　${auto.v.code}</small>
  <p id="ixpreview"></p>
  <label>业务模块<input id="ixmodule" list="ixoptions" maxlength="80" value="${esc(ticket.manual?.module||'')}" placeholder="${esc(auto.m.name||'选择或输入模块')}"></label>
  <datalist id="ixoptions">${moduleNames.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist>
  <small>自动推断 · ${esc(auto.m.name||'待复核')}</small><p>留空的字段使用自动推断结果。手动修正仅在本地生效。</p></div>${actions('apply','保存修正')}`;
  const input=d.querySelector('#ixraw');
  input.oninput=()=>{const v=input.value.trim()?version(input.value.trim(),'',cfg.active):auto.v;
   d.querySelector('#ixpreview').textContent=v.code?v.code+' · 建议分支 '+v.branch:'请填写完整版本，例如 MAE-MIE V100R027C10B041';
   d.querySelector('[data-ix=apply]').disabled=!!input.value.trim()&&!v.code;};
  input.oninput();
 }
 if(key==='again'||key==='all'||key==='picked'){
  const chosen=ticket?[ticket]:key==='picked'?selectedRows():visible();
  const targets=chosen.filter(t=>!working(t)&&!fixBusy(t.id));
  if(!targets.length)return root.querySelector('.ixfoot').textContent='当前没有可推断的问题单，正在处理的单据会自动跳过';
  const skipped=chosen.length-targets.length;
  const names=capture(d,targets);
  d.dataset.batch=key==='picked'?'yes':'no';
  const auto=ticket&&{...result(ticket.automatic||ticket),title:ticket.title};
  d.innerHTML=`<h2 id="ixhead">重新推断${ticket?'':' · '+targets.length+' 单'}</h2><p>使用已抓取的单据、当前版本规则和知识配置，不重新请求 DTS。${skipped?' 已跳过 '+skipped+' 单（正在处理或有关联任务）。':''}</p>${key==='picked'?names:''}
  ${ticket?`<p>${esc(ticket.id)} · ${esc(auto.title)}</p><p>自动结果　${auto.v.code} · ${esc(auto.m.name||'待复核')}</p>`:''}
  <div class="ixedit"><label><input type="checkbox" id="ixv" checked> 问题版本与建议分支</label><label><input type="checkbox" id="ixm" ${cfg.enabled?'checked':'disabled'}> 业务模块${cfg.enabled?'':'（知识注入已关闭）'}</label>
  <label><input type="checkbox" id="ixcategory" ${cfg.text&&cfg.category?'checked':'disabled'}> 问题单类型</label><small>${cfg.text?esc(modelNames.text)+' · 复用已保存的截图摘要，更新截图请重新抓取':'仅规则扫描'} · 版本始终按规则解析</small>
  <label><input type="checkbox" id="ixoverride"> 覆盖所选字段的手动修正</label></div>${actions('run','确认推断')}`;
 }
 d.oncancel=e=>{if(busy)e.preventDefault();};
 if(!d.open)d.showModal();
 d.scrollTop=0;
});
async function start(){
 root.textContent='正在读取问题单…';
 try{
  const [settings,status,kb,renew]=await Promise.all([request(base+'/settings'),request('/api/auto-ut/dts-settings'),request('/api/knowledge').catch(()=>null),request('/api/auto-ut/dts-settings/refresh').catch(()=>null),refresh()]);
  modelNames=settings.modelNames||{};cfg=settings;dtsConfigured=status.configured;
  refreshProblem=renew?.enabled?renew.problem:'';
  if(!kb)warning='知识中心读取失败，请刷新后再配置知识文档';
  const folders=new Map(kb?.folders.map(f=>[f.id,f.name]));
  docs=(kb?.documents||[]).filter(d=>d.status==='ready'&&/\.(md|txt)$/i.test(d.name)).map(d=>({...d,folder:folders.get(d.folderId)}));
  showPage();
 }catch(error){root.innerHTML='<div class="kc ix">'+errorHtml(error,'读取问题单')+'</div><p class="ixnote"><a href="/index.html#/home/tools">返回工具中心</a> · <a href="">重试</a></p>';}
}
window.addEventListener('hashchange',()=>{if(cfg&&!busy)showPage();});
window.addEventListener('pageshow',e=>{if(e.persisted&&!busy)void start();});
void start();
