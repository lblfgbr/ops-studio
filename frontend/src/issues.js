import {openRetrospective} from './issue-retrospective.js';
import {version,localVersion} from '../../shared/issue-version.ts';
import {isLocalIssue} from './issue-id.js';
import {bindLocalPictures,localEditor,localEnvironmentOptions,localScreenshots,readLocal} from './issue-local.js';
import './knowledge-center.css';
import './issues.css';
import {agentDisplayText,agentModelName} from './agent-display.js';
import {issueLogStage,waitingForLogProduct,issueHead,issueScopes,issueDtsBadge,issueClosedCells,issueStates,issueFilters,issueVersionOptions,issueStage,issueBadge,issueCompletenessLink,issueInformation,issueStateMatches,issueBoard,versionButton,versionDetails} from './issue-views.js';
import {issueDiagnostics} from './issue-diagnostics.js';
import {issueTarget} from './issue-target.js';
import './issue-views.css';
import './issue-diagnostics.css';
import './issue-tasks.css';
import './issue-drawer.css';
import './issue-discussion.css';
import './issue-design.css';
import {createIssueDrawer} from './issue-drawer.js';
import './issue-recognition.css';
import './issue-analysis.css';
import './issue-log-time.css';
import './issue-log-upload.css';
import {createAnalysis} from './issue-analysis.js';
import {createRecognition} from './issue-recognition.js';
import {issueCategories} from '../../shared/issue-categories.ts';

const icons={
 book:'<path d="M2 5c3-2 7-2 10 0 3-2 7-2 10 0v15c-3-2-7-2-10 0-3-2-7-2-10 0zM12 5v15"/>',
 picture:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
 copy:'<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h1"/>',
 file:'<path d="M14 2H5v20h14V7zM14 2v5h5M8 12h8M8 16h8"/>',
 more:'<path stroke-width="3.5" d="M5 12h.01M12 12h.01M19 12h.01"/>',
 wrench:'<path d="M14.5 6.5 19 2a6 6 0 0 0-7.3 7.3L3 18a2.1 2.1 0 1 0 3 3l8.7-8.7A6 6 0 0 0 22 5l-4.5 4.5z"/>',
 sync:'<path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6"/>',
 download:'<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
 trash:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
 back:'<path d="M20 12H4m6-6-6 6 6 6"/>',chev:'<path d="m9 5 7 7-7 7"/>',spark:'<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4zM20 2v4m-2-2h4"/>',upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',check:'<path d="m5 12 4 4L19 6"/>',link:'<path d="m10 13 4-4M8 15l-2 2a3 3 0 0 1-4-4l5-5a3 3 0 0 1 4 0m2 3a3 3 0 0 1 0-4l5-5a3 3 0 0 1 4 4l-2 2"/>',alert:'<path d="m12 3 10 18H2zM12 9v5m0 3h.01"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>',"layers": "<path d=\"m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5\"/>", "grid": "<rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"1.5\"/>", "plus": "<path d=\"M12 5v14M5 12h14\"/>", "settings": "<path d=\"M4 7h16M4 17h16\"/><circle cx=\"9\" cy=\"7\" r=\"3\" fill=\"white\"/><circle cx=\"16\" cy=\"17\" r=\"3\" fill=\"white\"/>", "shield": "<path d=\"m12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6z\"/><path d=\"m8 12 3 3 5-6\"/>"};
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
const taskDrawer=createIssueDrawer({root,esc,icon:kcIcon,request,submitDiscussion,refreshDiscussion});
let refreshStatus=null,rows=[],moduleNames=[],cfg,docs=[],modules=0,filter='',query='',msg='',warning='',busy=false,dtsConfigured=false;
let modelNames={};
const listHash=key=>['closed','ignored'].includes(key)?'#/list?scope='+key:'#/list';
let scope='mine',mode='list',state='',batch=false,scrollLeft=0;
let syncing=false,attempted=false,syncError='',snapshot=null,todoIds=new Set();
// Remote reads prove the saved Token works independently of SSO renewal.
// Keep this local to the page. Refreshing cached rows is not a DTS request.
let dtsReadSucceeded=false;
let username='',targetEdit=null,fetchProblems='';
let refreshing=false,refreshFeedback='';
let affectedIds=null,priorList=null,recognitionStamp='',legacyRecognitionStamp='';
const categoryOf=t=>t.manual?.category||t.ai?.category?.result?.分类;
const changedSuggestion=run=>{
 const t=rows.find(row=>row.id===run.id);
 const guess=t?.version?.branch;
 return !t?.targetBranch&&run.branch===run.suggestedBranch&&guess&&guess!==run.branch?guess:'';
};
const recognition=createRecognition({root,request,icon:kcIcon,esc,template:example,
 context:()=>({cfg,docs,rows,fixRuns,modelNames,modules}),syncLinks,
 async onSaved(next,affected){
  cfg={...cfg,...next};
  try{await refresh()}catch{warning='配置已保存，列表刷新失败，请刷新页面'}
  if(affected){
   if(!affectedIds)priorList={scope,query,filter,state,mode};
   affectedIds=affected;switchScope('all');clearFilters();picked.clear();batch=false;
   location.hash='#/list';
  }
 }
});
const recognitionChanged=run=>!!run?.recognitionStamp&&!!recognitionStamp&&![recognitionStamp,legacyRecognitionStamp].includes(run.recognitionStamp);
const latestFor=t=>fixRuns.find(r=>r.id===t.id&&!r.superseded);
const targetFor=t=>issueTarget.current(t,latestFor(t));
const targetButton=t=>issueTarget.button(targetFor(t),syncing||working(t));
const moduleRepos=t=>t?.module?.repositories??(fixCards.find(c=>c.name===t?.module?.name)?.repos||[]).map(name=>({name}));
const analysis=createAnalysis({root,request,esc,icon:kcIcon,context:()=>({rows,cards:fixCards,moduleRepos,targetFor})});
const repoCount=list=>list?.length?list.length+' 个关联仓':'待选仓库';
const runRepo=r=>r.repo||repoCount(r.repositories);
const repoFor=(t,run)=>run?runRepo(run):repoCount(moduleRepos(t));
const errorHtml=(err,action,extra={})=>issueDiagnostics.error(err,{action,...extra});
function clearFilters(){query=filter=state='';}
function switchScope(next){
 if(scope!==next){
  picked.clear();batch=false;clearFilters();
  scope=next;
  if(currentPage()==='list')history.replaceState(history.state,'',listHash(next));
 }
 msg='';fetchProblems='';refreshFeedback='';
}
// The native backdrop targets the dialog itself, as does a click on its padding.
let backdropStart=null;
function isDetailDrawer(dialog){
 return dialog.matches('#ixdialog[open]')&&dialog.querySelector('[data-fix-detail],[data-ticket-view],.ip-review');
}
async function dismissDetail(dialog){
 if(dialog.classList.contains('is-closing'))return;
 dialog.classList.add('is-closing');
 const slide=dialog.getAnimations?.().find(a=>a.transitionProperty==='transform');
 if(slide)await slide.finished.catch(()=>{});
 dialog.classList.remove('is-closing');
 if(!dialog.isConnected||!dialog.open)return;
 const review=!!planReview;
 taskDrawer.stop();
 planReview=null;
 dialog.close();
 dialog.replaceChildren();
 if(review)void loadFixes();
}
root.addEventListener('cancel',event=>{
 if(!isDetailDrawer(event.target))return;
 event.preventDefault();
 event.stopPropagation();
 if(!busy)void dismissDetail(event.target);
},true);
root.addEventListener('click',event=>{
 if(event.target.closest('#ixdialog.is-closing')){event.preventDefault();event.stopImmediatePropagation()}
},true);
function drawerBackdrop(event){
 const dialog=event.target;
 if(busy||event.button!==0||!dialog.matches?.('#ixdialog[open]'))return null;
 if(!dialog.querySelector('#fixForm,[data-fix-detail],[data-ticket-view],.ip-review')||dialog.querySelector('.ip-adjust'))return null;
 const rect=dialog.getBoundingClientRect();
 return event.clientX<rect.left||event.clientX>=rect.right||event.clientY<rect.top||event.clientY>=rect.bottom?dialog:null;
}
root.addEventListener('pointerdown',event=>{backdropStart=drawerBackdrop(event)});
root.addEventListener('pointercancel',()=>{backdropStart=null});
root.addEventListener('click',event=>{
 const dialog=backdropStart;backdropStart=null;
 if(dialog&&dialog===drawerBackdrop(event))dialog.querySelector('[data-fx=leave-plan],[data-ix=close]')?.click();
});
root.addEventListener('error',event=>{
 if(event.target.matches?.('[data-shot] img')){
  const button=event.target.closest('[data-shot]');
  button.replaceWith('原图加载失败');
 }
},true);
root.addEventListener('click',event=>{
 const button=event.target.closest('button');
 if(!button)return;
 if(button.matches('[data-copy-ticket]'))return void copyTicketId(button);
 if(button.matches('[data-shot]'))return issueDiagnostics.viewScreenshot(button,event);
 if(button.matches('[data-issue-copy]')){event.preventDefault();void issueDiagnostics.copy(button)}
 if(button.matches('[data-issue-report-copy]'))void issueDiagnostics.copyReport(button);
 if(button.matches('[data-input-reload]')){
  const slot=button.closest('[data-fix-input],[data-plan-input]');
  const run=slot.hasAttribute('data-plan-input')?planReview?.run:fixRuns.find(r=>r.seq===slot.closest('[data-fix-detail]').dataset.fixDetail);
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
const developer=t=>t.handled!==true&&!t.closed&&!t.cancelled&&!t.ignored&&t.developerFix===true;
const inTodo=t=>developer(t)&&todoIds.has(t.id);
const inClosed=t=>t.handled===true&&!t.ignored;
const restoreName=t=>t.handled===true?'已处理':!t.closed&&t.restoreScope==='mine'?'待处理':'暂不列入';
function inScope(){
 if(affectedIds)return rows.filter(t=>!t.closed&&!t.ignored&&affectedIds.has(t.id));
 return rows.filter(scope==='ignored'?t=>t.ignored:scope==='closed'?inClosed:inTodo);
}
function readDtsRefresh(){
 return request('/api/auto-ut/dts-settings/refresh').catch(()=>null);
}
function needsDtsLogin(status){
 return status?.mode==='browser'&&status.enabled&&!status.next&&!status.loginPending&&!status.busy;
}
function dtsRefreshMessage(status){
 if(syncing||dtsReadSucceeded||!status?.enabled)return '';
 const browser=status.mode==='browser';
 if(browser&&(status.loginPending||status.busy))return '';
 const retained=browser&&dtsConfigured?'已保留原 Token。':'';
 if(status.problem==='network')return 'DTS Token 刷新失败，请检查内网连接。'+retained;
 if(status.problem==='storage')return 'DTS Token 保存失败，请检查本机密钥目录权限。'+retained;
 if(browser)return needsDtsLogin(status)?'SSO 会话已结束，DTS 自动刷新已暂停。'+retained:'';
 if(!status.authorizationIssue&&status.problem!=='authorization')return status.problem?'DTS Token 刷新失败。':'';
 const reason={
  unconfigured:'后端未配置 SSO 授权文件','invalid-path':'SSO 授权文件需要使用绝对路径',
  'file-missing':'找不到 SSO 授权文件','file-unreadable':'无法读取 SSO 授权文件',
  'file-permissions':'SSO 授权文件权限过宽','file-format':'SSO 授权文件格式或大小不符合要求',
  rejected:'SSO 拒绝了当前会话','invalid-response':'SSO 未返回有效的 DTS Token'
 }[status.authorizationIssue]||'SSO 授权不可用';
 return reason+(status.next?'，请检查 DTS 自动刷新设置。':'，DTS 自动刷新已暂停。');
}
function syncStatus(){
 if(syncing)return '正在同步待处理单…';
 if(!snapshot||snapshot.synced===false)return '尚未同步';
 const {at,account,added,updated,partial}=snapshot;
 return [account||'DTS 账号','上次同步 '+new Date(at).toLocaleString('zh-CN'),'新增 '+added+' 单，更新 '+updated+' 单',partial?partial+' 单信息不完整':''].filter(Boolean).join(' · ');
}
function summary(){
 const items=visible();
 if(scope==='ignored')return ['已忽略 '+items.length+' 单',msg].filter(Boolean).join(' · ');
 if(scope==='closed')return ['已处理 '+items.length+' 单',msg].filter(Boolean).join(' · ');
 return ['当前显示 '+items.length+' 单',cfg.enabled||cfg.text&&cfg.category?items.filter(t=>t.review).length+' 单待复核':'仅解析版本',msg].filter(Boolean).join(' · ');
}
function result(t){return {v:t.version,m:t.module,title:t.title,status:t.status};}
// Archived labels are display-only. Keep live recognition inputs and approval checks unchanged.
function displayRecognition(t){
 if(t.handled!==true)return {module:t.module?.name,category:categoryOf(t)};
 return {module:t.manual?.module||t.archivedRecognition?.module||t.module?.name,
  category:t.manual?.category||t.archivedRecognition?.category||t.ai?.category?.result?.分类};
}
function visible(includeAllStates=false){
 const text=query.trim().toLowerCase();
 return inScope().filter(t=>{
  const {v,title}=result(t),{module,category}=displayRecognition(t),run=latestFor(t);
  if(filter&&filter!==v.code)return false;
  if(!includeAllStates&&state&&!issueStateMatches(t,run,state,blocked(t)))return false;
  return !text||[title,t.id,v.raw,v.code,module,category,targetFor(t).branch,run?.repo,
   ...(run?.repositories||[]),...moduleRepos(t).map(r=>r.name)].join(' ').toLowerCase().includes(text);
 });
}
let fixRuns=[],fixRepos=[],fixCards=[],fixTimer,fixError='',fixGeneration=0;
const fixSteps=['拉取代码','应用修改','变更验证','提交代码','推送并创建 MR'];
const checkPolicy='业务代码运行适用的全量 UT，有测试文件时先运行定向测试。文案、配置等执行文件校验。提交前必须通过服务编译。';

const {mrSetupFailed}=issueDiagnostics;
const published=r=>r.state==='已创建 MR'||r.state==='已合入';
const checkingMr=r=>fixing(r)&&r.step===4&&r.iid&&r.mrRecovery?.attempts>0;
const fixBusy=id=>fixRuns.some(r=>r.id===id&&(fixing(r)||awaitingPlan(r)||r.state==='等待补充'||r.state==='待核对'||mrSetupFailed(r)&&!r.superseded));
const canEditLocal=t=>isLocalIssue(t)&&!t.ignored&&!working(t)&&!fixBusy(t.id);
function blocked(t){
 if(!t)return '问题单不存在';
 if(t.fixBlocked)return t.fixBlocked;
 if(working(t)||!t.module?.name||!categoryOf(t))return '请先完成业务模块和问题单类型识别';
 if(t.review)return '请先复核识别结果';
 return '';
}
function canRecheck(t){
 const run=latestFor(t);
 return awaitingPlan(run)&&(recognitionChanged(run)||!!blocked(t));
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
 analysis.refresh(section);
 root.querySelector('#fxerr').replaceChildren();
}
function fixConfig(targets,previous){
 const notice=root.querySelector('#ixdialog[open] #fxerr,.ixfoot');
 if(targets.some(blocked))return notice.textContent='请先完成业务模块和问题单类型识别并复核';
 const replace=awaitingPlan(previous);
 const available=targets.filter(t=>!fixBusy(t.id)||replace&&latestFor(t)?.seq===previous.seq);
 if(!available.length)return notice.textContent='所选单据已有任务，请先查看进度或审阅原方案';
 const d=document.querySelector('#ixdialog');
 const single=!previous&&targets.length===1&&!latestFor(available[0]);
 if(single)showTicket(d,available[0],'work');
 else d.innerHTML=fixForm(available,{previous,skipped:targets.length-available.length});
 d.oncancel=e=>{if(busy)e.preventDefault();};
 if(!d.open)d.showModal();
 d.scrollTop=0;
 if(!single)void analysis.prepare(d.querySelector('#fixForm'),available);
}
function fixForm(available,{previous,skipped=0,embedded=false}){
 const replace=awaitingPlan(previous);
 const heading=embedded?'<h3>代码仓与目标分支</h3>':`<h2 id="ixhead">${replace?'核对范围并重新分析':'开始分析 · '+available.length+' 单'}</h2>
 ${replace?`<p class="ixask">提交后，原方案 V${previous.plan.version} 将失效，记录保留。新方案需要重新审阅。</p>`:''}
 <p>每单使用独立目录，最多并行分析 2 单。请逐单核对分析范围与目标分支。${skipped?'已跳过 '+skipped+' 单运行中的任务。':''}</p>`;
 return `<form id="fixForm" novalidate ${replace?`data-previous="${esc(previous.seq)}" data-version="${previous.plan.version}"`:''}>${heading}
 <fieldset class="fxscope">${available.map(t=>{
  const v=t.version,list=moduleRepos(t);
  const choices=[...new Set([...list.map(r=>r.name),...(cfg.mrs?t.projects||[]:[]),...fixRepos])];
  return `<section class="fxitem" data-id="${esc(t.id)}" data-single="${esc(previous?.repo)}">${embedded?'':`<b>${esc(t.id)} · ${esc(t.title)}</b>`}
  <p>${t.manual?.category?'手动确认问题类型 · '+esc(t.manual.category):esc([t.ai?.category?.result?.理由||agentDisplayText(t.module.reason),t.ai?.category?.result?.方案].filter(Boolean).join(' '))}</p>
  ${repoList(t,list,true)||'<p>当前模块未关联代码仓，请手动指定。</p>'}
  <datalist id="repos-${esc(t.id)}">${choices.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist>
  <div class="fxfields">${list.length?'':repoField(t.id,previous?.repo)}
  <label>目标分支 · ${esc(v.code||'待确认')}<input name="branch" required value="${esc(replace&&changedSuggestion(previous)||previous?.branch||t.targetBranch||v.branch)}" placeholder="请填写目标分支"></label></div>
  <div class="ia" data-material></div>
  <small>工作目录　issues/${t.id}/run-〈任务号〉/</small>
  </section>`;
 }).join('')}
 <label class="fxnote">补充修复要求（选填）<textarea name="note" rows="2" maxlength="4000" placeholder="例如，保持接口兼容，补充边界场景 UT">${esc(previous?.note)}</textarea></label>
 <p>Agent 按目标分支只读分析范围内的所有仓库。确认后可修改方案指定仓库内的文本文件，包括源码、文案和配置。按改动执行校验，通过后自动提交、推送并创建 MR。</p>
 </fieldset><div id="fxerr" role="alert"></div>
 <div class="ixline ixactions"><button type="button" class="kc-btn" data-ix="close">取消</button><button class="kc-btn primary">生成修复方案</button></div></form>`;
}
function fixStatus(r){
 if(r.osmu?.pending)return issueLogStage(r);
 if(checkingMr(r))return r.state==='排队中'?'自动核对已排队':'自动核对中';
 if(r.state==='执行中'&&r.step===4&&r.iid)return '配置 MR';
 return r.state==='执行中'?fixSteps[r.step]:r.state==='UT 失败'?'验证失败':r.state;
}
const fixPicked=new Set();
const removable=r=>!r.osmu?.pending&&(r.state==='等待补充'||awaitingPlan(r)||published(r)||['UT 失败','失败','已中断'].includes(r.state));
function archiveTargets(){
 const tickets=new Set(rows.filter(t=>!t.handled).map(t=>t.id)),latest=new Map();
 for(const run of fixRuns){
  if(run.superseded||!tickets.has(run.id))continue;
  // The API is newest first. A pending sibling also blocks archiving.
  if(!removable(run))latest.set(run.id,null);
  else if(!latest.has(run.id))latest.set(run.id,run);
 }
 return latest;
}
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
 all.nextElementSibling.textContent='已选 '+count+' / '+inputs.length+' 条可删除任务';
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
function confirmFixRemoval(d,targets,archive=false){
 if(!targets.length||!targets.every(removable))return;
 const first=targets[0];
 if(archive&&(targets.length!==1||archiveTargets().get(first.id)!==first))return;
 const action=archive?'confirmArchive':'confirmRemove';
 d.innerHTML=`<h2 id="ixhead">${archive?'归档任务并移至已处理？':'删除 '+targets.length+' 条解决任务记录？'}</h2>
 <ul class="ixchosen">${targets.map(r=>`<li><b>${esc(r.id)}</b>任务 #${esc(r.seq)} · ${esc(r.state)}<br>${esc(runRepo(r))} · ${esc(r.branch)} · ${esc(r.title)}</li>`).join('')}</ul>
 ${archive?'<p>原问题单将移至「问题单列表 → 已处理」。不修改远端 DTS 状态、代码分支或 MR。</p>':''}
 <p>将一并删除所选任务的本地详情、受管工作目录、日志包和采集记录，删除后无法恢复。${archive?'':'原问题单、远端分支和 MR 不受影响。'}旧版未登记归属的目录和共享目录保留。</p>
 <p role="alert" id="fxerr"></p>
 <div class="ixline ixactions"><button class="kc-btn" data-ix="close">取消</button><button class="kc-btn${archive?' primary':''}" data-fx="${action}">${archive?'确认归档':'确认删除'}</button></div>`;
 const button=d.querySelector('[data-fx='+action+']');
 button.dataset.seqs=targets.map(r=>r.seq).join(',');
 if(archive)button.dataset.id=first.id;
 d.oncancel=e=>{if(busy)e.preventDefault();};
 d.showModal();
}
async function removeFixes(button){
 const d=button.closest('dialog'),seqs=button.dataset.seqs.split(',');
 const archive=button.dataset.fx==='confirmArchive';
 lock(d,true);
 // Ignore any older in-flight list read, even if it completes after deletion.
 fixGeneration++;
 clearTimeout(fixTimer);
 try{
  const {removed,id}=archive?await request(base+'/runs/'+encodeURIComponent(seqs[0])+'/finish','POST',{}):
   await request(base+'/runs/remove','POST',{seqs});
  const deleted=new Set(removed);
  if(deleted.size!==seqs.length||seqs.some(seq=>!deleted.has(seq))||archive&&id!==button.dataset.id)
   throw Error(archive?'归档结果未确认':'删除结果未确认');
  fixRuns=fixRuns.filter(r=>!deleted.has(r.seq));
  for(const seq of deleted){fixPicked.delete(seq);lastAnalysis.delete(seq);}
  if(archive){
   rows=rows.map(t=>t.id===id?{...t,handled:true,closed:true,ignored:false}:t);
   todoIds.delete(id);picked.delete(id);
  }else if(beforeAnalysis&&!lastAnalysis.size)setAnalysisScope(false);
  d.close();
 }catch(e){
  d.querySelector('#fxerr').innerHTML=errorHtml(e,archive?'归档任务':'删除任务',{seq:seqs[0]});
  button.remove();
  d.querySelector('[data-ix=close]').textContent='关闭';
  // File cleanup can fail after the local archive was committed. Only re-read.
  if(archive)void refresh().then(()=>{if(!busy)repaint()}).catch(()=>{revision='';schedule(0)});
 }finally{
  lock(d,false);
  if(location.hash!=='#/runs')showPage();
  else{
   if(!d.open&&archive){
    if(fixRuns.length)refreshRuns();else render(true);
    root.querySelector('[data-fx=runs] .kc-count').textContent=currentRuns().length;
    showFeedback(button.dataset.id+' 已归档至「已处理」，本地任务已清理。',4200);
   }else if(!d.open)render();
   void loadFixes();
  }
 }
}

let runQuery='',runFilter='all',runMine=false,runFailure='',runPicking=false;
let lastAnalysis=new Set(),beforeAnalysis=null;
const runGroups={all:'全部任务',plan:'待审方案',auto:'执行中',error:'异常处理',hold:'已暂缓',mr:'已提 MR'};
const runTones={plan:'warm',auto:'live',error:'error',hold:'plain',mr:'good'};
const failureGroups={analysis:'分析失败',tests:'验证失败',setup:'MR 配置失败',verify:'MR 待核对',other:'其他异常'};
function runGroup(r){
 if(r.superseded)return 'history';
 if(r.state==='等待补充')return 'hold';
 if(awaitingPlan(r))return r.state==='已暂缓'?'hold':'plan';
 if(fixing(r))return 'auto';
 return published(r)?'mr':'error';
}
function failureGroup(r){
 if(r.state==='待核对')return 'verify';
 if(mrSetupFailed(r))return 'setup';
 if(r.state==='UT 失败'||['UT_CASE_FAILED','UT_CHECK_FAILED','COMPILE_FAILED'].includes(r.diagnostic?.code))return 'tests';
 if(r.diagnostic?.code==='ANALYSIS_FAILED'||r.review&&!r.plan&&r.step<2)return 'analysis';
 return 'other';
}
// The API is newest first. Older attempts stay accessible in 解决记录.
function currentRuns(source=fixRuns){
 const byTicket=new Map();
 const archived=new Set(rows.filter(t=>t.handled).map(t=>t.id));
 for(const r of source){
  if(archived.has(r.id))continue;
  const current=byTicket.get(r.id);
  if(!current||current.superseded&&!r.superseded)byTicket.set(r.id,r);
 }
 return [...byTicket.values()];
}
function matchingRuns(){
 const q=runQuery.trim().toLowerCase();
 const runs=currentRuns(beforeAnalysis?fixRuns.filter(r=>lastAnalysis.has(r.seq)):fixRuns);
 return runs.filter(r=>(!runMine||todoIds.has(r.id))&&(!q||[r.id,r.title,r.seq,r.repo,r.branch,...(r.repositories||[])].some(v=>v?.toLowerCase().includes(q))));
}
const visibleRuns=()=>matchingRuns().filter(r=>(runFilter==='all'||runGroup(r)===runFilter)&&(!runFailure||failureGroup(r)===runFailure));
function groupButtons(){
 const matches=matchingRuns();
 return Object.entries(runGroups).map(([key,label])=>`<button type="button" data-group="${key}" aria-pressed="${!analysis.active()&&runFilter===key}">${label}<span>${key==='all'?matches.length:matches.filter(r=>runGroup(r)===key).length}</span></button>`).join('');
}
// The same issue can have multiple attempts. A ticket-level decision must
// never complete another attempt, even when they share the same MR.
let decisions=new Map(),decisionsAt=0,decisionRequest=0;
const decisionKey=(id,seq)=>id+'/'+(seq||'');
const decisionOf=r=>decisions.get(decisionKey(r.id,r.seq));
const decisionLabel=r=>({confirmed:'经验已确认',skipped:'经验已跳过'})[decisionOf(r)]||'';
const canFinish=(r,t)=>published(r)&&!r.superseded&&t&&!t.ignored;
function showDecisions(next){
 const prior=decisions;
 decisions=next;
 const changed=r=>decisionOf(r)!==prior.get(decisionKey(r.id,r.seq));
 if(!fixRuns.some(changed))return;
 refreshRuns();
 const panel=root.querySelector('#ixdialog[open] [data-fix-detail]');
 const run=panel&&fixRuns.find(r=>r.seq===panel.dataset.fixDetail);
 if(run&&changed(run))updateFixDetail(run,run);
}
async function loadDecisions(){
 // A ticket can be reviewed before any fix is published.
 if((currentPage()!=='list'&&!fixRuns.some(published))||Date.now()-decisionsAt<60000)return;
 const generation=++decisionRequest,phaseVersion=reviewVersion;
 decisionsAt=Date.now();
 try{
  const {items,reviewing=[]}=await request(base+'/experience/decisions');
  if(generation!==decisionRequest)return;
  showDecisions(new Map(items.map(({id,seq,decision})=>[decisionKey(id,seq),decision])));
  // A local progress watcher takes over once a review is opened.
  if(phaseVersion!==reviewVersion)return;
  const active=new Set(reviewing);
  for(const id of remoteReviews)if(!active.has(id)){
   remoteReviews.delete(id);
   showReviewPhase(id,'idle');
  }
  for(const id of active)if(reviewPhases.get(id)!=='working'){
   remoteReviews.add(id);
   showReviewPhase(id,'working');
  }
 }catch{
  // A status badge must not block access to the task or its MR. The
  // confirmation dialog always fetches and verifies the current record.
  if(generation===decisionRequest)decisionsAt=Date.now()-50000;
 }
}
const reviewPhases=new Map(),remoteReviews=new Set();
let reviewVersion=0;
function reviewCaption(phase){
 if(phase==='working')return '<span class="rv-wheel" aria-hidden="true"></span>复盘中';
 if(phase==='done')return kcIcon('check')+'查看复盘';
 if(phase==='failed')return kcIcon('alert')+'复盘失败';
 return kcIcon('spark')+'AI 复盘';
}
function reviewButton(t,place){
 const phase=reviewPhases.get(t.id)||'idle',hidden=place==='badge'&&phase==='idle';
 const attrs=place==='menu'?'role="menuitem" tabindex="-1"':'class="rv-'+place+'"';
 return `<button type="button" ${attrs} data-ix="retrospective" data-id="${esc(t.id)}" data-rv-state="${phase}"${hidden?' hidden':''}>${hidden?'':reviewCaption(phase)}</button>`;
}
function showReviewPhase(id,phase){
 if(phase==='idle')reviewPhases.delete(id);
 else reviewPhases.set(id,phase);
 // Only change the controls. The current tab, file inputs and focus belong to the open drawer.
 for(const el of root.querySelectorAll('[data-rv-state]')){
  if(el.dataset.id!==id||el.dataset.rvState===phase)continue;
  el.dataset.rvState=phase;
  el.hidden=phase==='idle'&&el.classList.contains('rv-badge');
  el.innerHTML=el.hidden?'':reviewCaption(phase);
 }
}
function reviewExperience(ticket,button){
 const seq=button.dataset.seq;
 if(seq&&!fixRuns.some(r=>r.id===ticket.id&&r.seq===seq&&canFinish(r,ticket)))return;
 const drawer=root.querySelector('#ixdialog');
 if(!seq&&!drawer.open){
  showTicket(drawer,ticket);
  drawer.showModal();
  drawer.querySelector('.rv-group [data-ix="'+button.dataset.ix+'"]')?.focus({preventScroll:true});
 }
 return openRetrospective(ticket,{
  seq,lastStep:button.dataset.ix==='finishExperience',
  onStatus:phase=>{
   ++reviewVersion;
   remoteReviews.delete(ticket.id);
   showReviewPhase(ticket.id,phase);
  },
  onLibrary:id=>{location.href='/knowledge.html#experience'+(id?'?id='+encodeURIComponent(id)+'&source=retrospective':'');},
  onFinish:({decision})=>{
   ++decisionRequest;
   decisionsAt=0;
   if(decision&&decision.id===ticket.id){
    const next=new Map(decisions);
    if(decision.decision==='confirmed'){
     for(const [key,state] of next)if(key.startsWith(ticket.id+'/')&&state==='confirmed')next.delete(key);
    }
    next.set(decisionKey(ticket.id,decision.seq),decision.decision);
    showDecisions(next);
   }
   void loadDecisions();
  }
 });
}
function finishButton(r,detail=false){
 const label=detail?decisionOf(r)?'查看经验确认':'下一步 · 确认经验':'确认经验';
 return `<button type="button" class="${detail?'kc-btn primary':'ixticket'}" data-ix="finishExperience" data-id="${esc(r.id)}" data-seq="${esc(r.seq)}">${label}</button>`;
}
function runAction(r,ticket){
 const url=safeMrUrl(r),seq=esc(r.seq);
 if(canFinish(r,ticket)&&!decisionOf(r))return finishButton(r);
 if(url&&(published(r)||r.state==='待核对'||mrSetupFailed(r)))return `<a class="ixticket" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${r.state==='待核对'?'核对 MR':'查看 MR'} !${esc(r.iid)} ↗</a>`;
 if(awaitingPlan(r))return `<button data-fx="plan" data-seq="${seq}">${changedSuggestion(r)||recognitionChanged(r)?'核对变化':r.state==='已暂缓'?'继续审阅':'审阅方案'}</button>`;
 const label=waitingForLogProduct(r)?'选择日志产品':r.state==='等待补充'?'继续讨论':r.superseded||published(r)?'查看详情':fixing(r)?'查看进度':r.state==='待核对'?'核对状态':'查看原因';
 return `<button data-fx="detail" data-seq="${seq}">${label}</button>`;
}
function fixRows(visible){
 const totals=new Map(),targets=archiveTargets();
 for(const r of fixRuns)totals.set(r.id,(totals.get(r.id)||0)+1);
 const tickets=new Map(rows.map(t=>[t.id,t]));
 return visible.map(r=>{
  const seq=esc(r.seq),id=esc(r.id),ticket=tickets.get(r.id),past=totals.get(r.id)-1;
  const group=runGroup(r),failure=group==='error'?failureGroup(r):'';
  const label=r.superseded?'历史任务':r.diagnostic?.code==='COMPILE_FAILED'?'编译失败':group==='plan'?'待审方案':failure&&failure!=='other'?failureGroups[failure]:fixStatus(r);
  const proof=r.step>2?'验证通过':r.state==='UT 失败'?'验证未通过':!r.plan?r.step+' / 5 步完成':'';
  const record=waitingForLogProduct(r)?'已采集 '+r.osmu.products.length+' 个产品':r.osmu?.pending?'采集日志 '+taskDrawer.logCount(r.osmu.items)+' / '+r.osmu.items.length:
   [r.plan?'方案 V'+r.plan.version:'',proof].filter(Boolean).join(' · ');
  const history=past&&ticket?` · <button data-ix="records" data-id="${id}">历史 ${past} 次</button>`:'';
  const pick=`<input type="checkbox" class="ixpick" data-fxpick="${seq}" aria-label="选择任务 #${seq}" title="${protect(r)}" ${removable(r)?'':'disabled'}>`;
  return `<tr data-run="${seq}"><td>${ticketCode(r.id,pick,!!ticket)}</td>
  <td><button class="ir-title" data-fx="${awaitingPlan(r)?'plan':'detail'}" data-seq="${seq}">${esc(r.title||'无标题')}</button></td>
  <td>${issueDtsBadge(ticket||{id:r.id})}</td>
  <td title="${esc(r.repositories?.join('、')||r.repo)}">${esc(runRepo(r))}<small>${esc(r.branch)}</small></td>
  <td>#${seq}<small>${esc(record)}${history}</small></td>
  <td><span class="iv-tag iv-${failure==='verify'?'warm':runTones[group]||'plain'}">${esc(label)}</span>${decisionLabel(r)?'<small>'+decisionLabel(r)+'</small>':''}</td>
  <td class="ixops"><div class="ir-actions">${runAction(r,ticket)}
  ${targets.get(r.id)===r?`<button type="button" data-fx="archive" data-seq="${seq}" title="归档任务并移至已处理" aria-label="归档任务并移至已处理">${kcIcon('check')}归档</button>`:''}
  <button type="button" data-fx="remove" data-seq="${seq}" title="${protect(r)||'删除本地任务'}" aria-label="删除本地任务" ${removable(r)?'':'disabled'}>${kcIcon('trash')}</button></div></td></tr>`;
 }).join('')||'<tr><td class="ir-empty" colspan="7">没有符合条件的解决任务 <button data-group="reset">清除筛选</button></td></tr>';
}
function analysisBar(){
 if(!lastAnalysis.size&&!beforeAnalysis)return '';
 const current=fixRuns.filter(r=>lastAnalysis.has(r.seq));
 if(!beforeAnalysis)return `<button class="kc-btn" data-fx="analysis">本次分析（${current.length}）</button>`;
 return `<strong>本次分析 · ${current.length} 单</strong><span>待审方案 ${current.filter(r=>runGroup(r)==='plan').length} 单</span>
 <button class="kc-btn quiet" data-fx="analysis">退出本次分析</button>`;
}
function fixPanel(){
 const visible=visibleRuns();
 return `<section class="ir-panel${runPicking?' ir-picking':''}">
 <div class="ixline ir-analysis${beforeAnalysis?' active':''}">${analysisBar()}</div>
 <div class="ixline ixbar">
 <strong id="ir-group-name">${runGroups[runFilter]} <span>${visible.length}</span></strong>
 <select id="ir-failure" aria-label="异常类型" ${runFilter==='error'?'':'hidden'}><option value="">全部异常</option>${Object.entries(failureGroups).map(([key,label])=>`<option value="${key}" ${runFailure===key?'selected':''}>${label}</option>`).join('')}</select>
 <input type="search" id="ir-query" placeholder="搜索单号、任务号、仓库或分支" aria-label="搜索解决任务" value="${esc(runQuery)}">
 <select id="ir-range" aria-label="任务范围"><option value="all">全部记录</option><option value="mine" ${runMine?'selected':''}>我的待处理</option></select>
 <button class="kc-btn" data-fx="batch" aria-pressed="${runPicking}">${runPicking?'退出批量':'批量操作'}</button></div>
 ${fixRuns.length?`<div class="ixline ir-selection"><label><input type="checkbox" id="fxall" class="ixpick" aria-label="全选可删除的任务"> <span></span></label><button hidden class="kc-btn" data-fx="removeMany"></button></div>
 <div class="ir-table kc-panel"><table aria-label="解决任务"><thead><tr><th>问题单编码</th><th>问题标题</th><th>DTS 状态</th><th>代码仓 / 分支</th><th>执行记录</th><th>任务状态</th><th>下一步</th></tr></thead><tbody id="fxrows">${fixRows(visible)}</tbody></table></div>`:'<p class="ixfoot">暂无解决任务。回到问题单列表，勾选一张或多张单据后点击「开始分析」。</p>'}</section>`;
}
function refreshRuns(){
 const panel=root.querySelector('.ir-panel');
 if(!panel)return;
 const visible=visibleRuns();
 const selected=new Set(visible.filter(removable).map(r=>r.seq));
 for(const seq of fixPicked)if(!selected.has(seq))fixPicked.delete(seq);
 root.querySelector('#fxsummary').innerHTML=groupButtons();
 panel.querySelector('#ir-group-name').innerHTML=runGroups[runFilter]+' <span>'+visible.length+'</span>';
 const failure=panel.querySelector('#ir-failure');
 failure.hidden=runFilter!=='error';failure.value=runFailure;
 panel.querySelector('.ir-analysis').innerHTML=analysisBar();
 const list=panel.querySelector('#fxrows');
 if(list){list.innerHTML=fixRows(visible);fixSelection();}
}
function resetRuns(){runQuery='';runMine=false;runFilter='all';runFailure='';}
function setAnalysisScope(active){
 if(active){
  beforeAnalysis??={runQuery,runMine,runFilter,runFailure};
  resetRuns();
 }else{
  ({runQuery,runMine,runFilter,runFailure}=beforeAnalysis);
  beforeAnalysis=null;
 }
 runPicking=false;fixPicked.clear();
}
root.addEventListener('change',e=>{
 if(e.target.id==='ir-failure'){runFailure=e.target.value;refreshRuns();}
});
root.addEventListener('click',e=>{
 const button=e.target.closest('[data-group]');
 if(!button||busy)return;
 if(button.dataset.group==='reset'){
  resetRuns();
  root.querySelector('#ir-query').value='';root.querySelector('#ir-range').value='all';
 }else{
  button.closest('[popover]')?.hidePopover();
  runFilter=button.dataset.group;runFailure='';
 }
 if(analysis.active()){location.hash='#/runs';return;}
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
  if(reason)return `<button data-ix="result" data-id="${esc(t.id)}" title="${esc(reason)}">${working(t)?'查看进度':'复核归属'}</button>`;
  return `<button data-fx="start" data-id="${esc(t.id)}" ${syncing?'disabled':''}>开始分析</button>`;
 }
 const url=safeMrUrl(latest);
 if(published(latest)&&url)return `<a class="ixticket" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${latest.state==='已合入'?'已合入 · ':''}查看 MR</a>`;
 if(awaitingPlan(latest))return runAction(latest);
 const label=latest.state==='等待补充'?'继续讨论':fixing(latest)?'查看进度':latest.state==='待核对'?'核对状态':published(latest)?'查看详情':'查看原因';
 return `<button data-fx="detail" data-seq="${esc(latest.seq)}">${label}</button>`;
}

function drawerNav(key,task,nextOnly=false){
 const list=task?visibleRuns():visible();
 const index=list.findIndex(row=>(task?row.seq:row.id)===key);
 if(index<0||list.length<2)return '';
 const nav=(delta,title,mark)=>{
  const row=list[(index+delta+list.length)%list.length];
  return `<button type="button" class="kc-btn${nextOnly?'':' quiet'}" data-neighbor="${esc(task?row.seq:row.id)}" data-kind="${task?'task':'ticket'}" aria-label="${title}">${mark}</button>`;
 };
 if(nextOnly)return nav(1,'下一单','下一单');
 return `<span class="ir-nav">${nav(-1,'上一单','‹')}${index+1} / ${list.length}${nav(1,'下一单','›')}</span>`;
}
function runNav(r,nextOnly=false){
 return location.hash==='#/runs'?drawerNav(r.seq,true,nextOnly):drawerNav(r.id,false,nextOnly);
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
 const neighbor=ticket||ticketView&&rows.find(t=>t.id===run?.id);
 if(neighbor&&(ticketView||!run)){
  showTicket(drawer,neighbor,ticketView?.dataset.ticketView);drawer.scrollTop=0;
  drawer.oncancel=e=>{if(busy)e.preventDefault();};
 }else if(run){
  if(awaitingPlan(run))return openPlan(run);
  showFixDetail(run);
 }
 void loadFixes();
});

function nextReview(run){
 const items=location.hash==='#/runs'?visibleRuns():visible().map(latestFor).filter(Boolean);
 const start=items.findIndex(r=>r.seq===run.seq);
 if(start<0)return;
 return [...items.slice(start+1),...items.slice(0,start)].find(r=>runGroup(r)==='plan'&&!changedSuggestion(r)&&!recognitionChanged(r)&&!blocked(rows.find(t=>t.id===r.id)));
}
function drawerHeading(r,t,editing=false){
 const category=t?.manual?.category?categoryOf(t)+'（手动修正）':t&&categoryOf(t);
 const labels=[t?.module?.name,category,runRepo(r)].filter(Boolean);
 return {
  nav:editing?'':runNav(r)+(t?issueMenu(t,true):''),
  context:esc(labels.join(' · '))+'　'+runTarget(r),
  tabs:issueTabs(t,t&&latestFor(t)?.seq===r.seq?'work':'')
 };
}
const discussionButton='<button type="button" class="kc-btn cd-open" data-cd="open">与 Agent 讨论</button>';
function reviewMarkup(){
 const {run:r,editing}=planReview;
 const plan=r.plan,t=rows.find(t=>t.id===r.id);
 const facts=t?.manual?.category?null:t?.ai?.category?.result;
 const reason=facts?.分析依据||facts?.理由;
 const list=moduleRepos(t);
 const reviewed=(r.repositories||[]).map(name=>list.find(item=>item.name===name)||{name});
 const invalidTarget=!r.repo||reviewed.length&&!r.repositories.includes(r.repo);
 const suggested=changedSuggestion(r),recheck=recognitionChanged(r);
 const blockedReason=recheck?'识别配置已变更。'+(blocked(t)||'请核对业务模块、问题类型和分析范围后生成新方案。'):suggested?'在研版本已变更，方案基于 '+r.branch+'，请核对当前建议分支 '+suggested+' 并重新分析。':
  blocked(t)||(invalidTarget?'请先确认拟修改仓库在分析范围内':'');
 const paused=r.state==='已暂缓';
 const source=`${repoList(t,reviewed)}
  <p>拟修改仓库　<b>${esc(r.repo||'待定位')}</b> · 基线 <code>${esc(plan.baseSha?.slice(0,9))}</code></p>
  ${reason?`<details><summary>问题识别依据</summary><p>${esc(reason)}</p></details>`:''}`;
 const adjustment=editing?`<section class="ip-adjust iq-feedback">
  <label for="ip-note"><b>调整方案</b></label>
  <textarea maxlength="4000" id="ip-note" rows="4" placeholder="例如，保持接口兼容，增加边界场景测试">${esc(r.note)}</textarea>
  <p>Agent 将重新分析，生成的新方案仍需你确认。</p></section>`:'';
 const actions=editing?'<button class="kc-btn" data-fx="cancel-adjust">取消</button><button class="kc-btn primary" data-fx="revise">更新方案</button>':
  (paused?'':'<button class="kc-btn quiet" data-fx="hold">暂缓</button>')+
  (t&&blocked(t)?`<button class="kc-btn primary" data-ix="result" data-id="${esc(r.id)}">复核识别结果</button>`:
   recheck?'<button class="kc-btn primary" data-fx="replace-plan">核对范围并重新分析</button>':
   suggested?`<button class="kc-btn primary" data-fx="check-target" data-id="${esc(r.id)}">核对分支并重新分析</button>`:`
   ${r.discussion?r.discussion.canSend?discussionButton:'':`<button class="kc-btn" data-fx="adjust" ${blockedReason?'disabled':''}>调整方案</button>`}
   <button class="kc-btn primary" data-fx="approve" ${blockedReason?'disabled data-plan-blocked':''}>确认方案并修复</button>
   ${!blockedReason&&nextReview(r)?'<button class="kc-btn" data-fx="approve-next">确认并查看下一单</button>':''}`);
 const hint=editing?'调整要求后会重新生成方案。':`<details><summary>验证及服务编译通过后提交，创建 MR 并关联问题单。</summary>${checkPolicy}</details>`;
 const footer=`<div role="alert" id="ip-alert" class="iq-hint iq-error">${esc(blockedReason)}</div>
  ${blockedReason?'':'<div class="iq-hint">'+hint+'</div>'}<div class="iq-actions">${actions}</div>`;
 const command=blockedReason||editing?'':taskDrawer.compileField(r,planReview.command);
 return taskDrawer.panel(r,{...drawerHeading(r,t,editing),stage:'review',primary:issueDiagnostics.run(r)+adjustment+command+taskDrawer.plan(r,true),source,footer});
}
function preserveTyping(dialog){
 const composer=dialog.querySelector('.cd-composer');
 if(!composer)return;
 const field=composer.querySelector('textarea'),typing=document.activeElement===field;
 const rect=composer.getBoundingClientRect(),scroll=composer.closest('.iq-scroll').getBoundingClientRect();
 const visible=rect.height>0&&rect.top>=scroll.top&&rect.bottom<=scroll.bottom+1;
 if(!typing&&!visible)return;
 const start=field.selectionStart,end=field.selectionEnd;
 return ()=>{
  if(!field.isConnected||dialog.querySelector('.ev-preview[open]'))return;
  // On narrow drawers, the plan appearing above the panel shifts the editor.
  composer.scrollIntoView?.({block:'nearest'});
  if(typing){field.focus({preventScroll:true});field.setSelectionRange(start,end)}
 };
}
function openPlan(run){
 if(!awaitingPlan(run))return showFixDetail(run);
 clearTimeout(fixTimer);
 planReview={run,editing:false};
 const d=root.querySelector('#ixdialog'),restore=preserveTyping(d);
 const prior=d.querySelector('[data-fix-detail],.ip-review');
 const priorInput=prior?.querySelector('[data-pi-id]')?.dataset.piId===run.seq?prior.querySelector('[data-fix-input],[data-plan-input]'):null;
 // A preview is a sibling of the task panel. Keep its native modal state on review.
 const preview=priorInput&&d.querySelector('.ev-preview[open]');
 if(priorInput)prior.outerHTML=reviewMarkup();
 else d.innerHTML=reviewMarkup();
 restoreInput(d.querySelector('[data-plan-input]'),run,priorInput,true);
 d.oncancel=e=>{
  if(busy)return e.preventDefault();
  planReview=null;void loadFixes();
 };
 if(!d.open)d.showModal();
 taskDrawer.mount(d,run);
 if(preview)preview.addEventListener('close',()=>{
  if(d.open&&planReview?.run.seq===run.seq)(d.querySelector('[data-ev-preview]')||d.querySelector('#ixhead')).focus({preventScroll:true});
 },{once:true});
 else d.querySelector('#ixhead').focus({preventScroll:true});
 restore?.();
 d.scrollTop=0;
}
async function decidePlan(action){
 const panel=root.querySelector('.ip-review'),alert=panel.querySelector('#ip-alert');
 const {run}=planReview,body={version:run.plan.version};
 if(!taskDrawer.canDecide(run))return;
 if(action!=='hold'&&changedSuggestion(run)){
  alert.textContent='在研版本已变更，请核对建议分支并重新分析。';return;
 }
 const next=action==='approve-next'?nextReview(run):null;
 if(action==='approve-next')action='approve';
 if(action==='approve')Object.assign(body,taskDrawer.compileChoice(panel,run));
 if(action==='revise'){
  body.note=panel.querySelector('#ip-note').value.trim();
  if(!body.note||body.note===run.note){alert.innerHTML=issueDiagnostics.validation('请先调整修复要求。',{action:'调整方案',id:run.id,seq:run.seq});return;}
 }
 const enabled=panel.querySelectorAll('button:enabled,input:enabled,textarea:enabled');
 lock(panel,true);
 try{
  await request(base+'/runs/'+encodeURIComponent(run.seq)+'/'+action,'POST',body);
  planReview=null;busy=false;
  await refreshTaskView(action==='hold'?null:next?.seq||run.seq,!!next);
 }catch(e){
  // An interrupted decision must be checked against the server before another approval.
  alert.innerHTML=errorHtml(e,'更新修复方案',{id:run.id,seq:run.seq});
  if(action==='approve'&&e.status===400){
   // Input validation rejected this request before claiming the plan.
   for(const control of enabled)control.disabled=false;
   panel.querySelector('[data-publish-command]')?.focus();
  }else panel.querySelector('[data-fx=leave-plan]').disabled=false;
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
const canPublishRetry=r=>r.publishRetry===true&&!r.superseded&&latestFor(r)?.seq===r.seq&&
 ['失败','已中断','待核对'].includes(r.state)&&!mrSetupFailed(r);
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
 if(canPublishRetry(r))return '';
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
 const ticket=rows.find(t=>t.id===r.id);
 const ready=published(r),merged=r.state==='已合入',check=r.state==='待核对',queued=r.state==='排队中';
 const setup=configuringMr(r),automatic=checkingMr(r),readOnly=automatic&&r.mrRecovery.readOnly;
 const diagnostic=issueDiagnostics.run(r),action=fixDetailAction(r);
 const finish=canFinish(r,ticket),decision=decisionLabel(r);
 const replaced=r.superseded&&r.state==='已中断'&&!diagnostic;
 const failed=['失败','已中断','UT 失败'].includes(r.state);
 const waiting=r.state==='等待补充',reviewing=['待确认','已暂缓'].includes(r.state),analyzing=r.state==='分析中';
 const tone=failed?'failed':check||reviewing?'uncertain':ready?'done':'active';
 const publishStep=merged||automatic?'核对原 MR':setup?issueDiagnostics.mrOperation(r)||'完善 MR 信息':'推送与创建 MR';
 const steps=['拉取代码',analyzing||reviewing||(r.review&&!r.plan)?'只读分析与方案':'AI 修复','变更验证','提交代码',publishStep];
 const collecting=r.osmu?.pending,choosing=waitingForLogProduct(r);
 const summary=choosing?'等待选择日志产品':collecting?(r.osmu.jobId&&!r.osmu.queued?'正在采集服务日志':'等待空闲采集位置'):replaced?'旧方案已失效':automatic?'第 '+r.mrRecovery.attempts+' / 3 次自动核对'+(queued?'已排队':'中'):{
  '已合入':'MR'+(r.iid?' !'+r.iid:'')+' 已合入',
  '已创建 MR':'MR'+(r.iid?' !'+r.iid:'')+' 已创建，等待评审',
  '待核对':'MR 状态待核对','排队中':setup?'MR 配置已排队':'任务已排队','UT 失败':'验证未通过，已停止提交',
  '失败':steps[r.step]+'失败','已中断':'任务已中断','分析中':'正在进行只读分析',
  '待确认':'修复方案待确认','已暂缓':'修复方案已暂缓','等待补充':'等待补充'
 }[r.state]||'正在'+steps[r.step];
 const message=agentDisplayText(r.message);
 const next=choosing?'选定后自动继续，无需重新采集。':collecting?'可在「解决任务」查看进度。采集到多个产品时，请选择一个用于分析。':
  waiting?'在对话框里补充要求，或发送“继续”。':replaced?'目标分支已更换，请查看新任务。原方案不会再执行。':reviewing?'确认后按改动执行校验，通过后自动提交、推送并创建 MR。':
  merged?message||'原 MR 已合入，已停止自动核对。':
  readOnly?'仅核对远端状态，不修改原 MR。':
  setup?'先核对原 MR 的远端状态和人员，跳过已完成项，不重跑 Agent、不重复上传。':
  queued?'有空闲执行位置后将自动开始。':check?'请在 CodeHub 核对修复分支和 MR 状态，避免重复推送。':
  analyzing?'只读检查目标分支并生成方案。确认前不会修改文件。':
  failed?'请查看下方诊断信息。':message||(ready?'请在 CodeHub 查看合并请求。':'关闭详情后，任务仍会在后台继续。');
 const reports=['已检出 '+r.branch+'。',r.summary,[r.tests,r.compilation].filter(Boolean).join(' · ')||'验证通过。','已提交通过验证的代码快照。',merged?'原 MR 已合入。':'已推送分支并关联 '+r.id+'。'];
 const running=['正在准备独立工作目录。',r.review?'正在应用已确认的方案。':'正在修改文件。','根据本次改动执行适用的校验。','核对工作区与验证快照。',readOnly?'正在核对原 MR 状态。':setup?'正在核对并补齐原 MR 配置。':'正在向 CodeHub 提交合并请求。'];
 const timeline=steps.map((name,i)=>{
  const state=i<r.step?'done':i===r.step&&!queued?tone:'wait';
  const label=state==='done'?'已完成':state==='wait'?(failed?'未执行':'等待中'):r.state;
  const detail=state==='done'?reports[i]:state==='wait'?'':reviewing?r.plan?.cause:waiting?next:analyzing?message:failed||check?'':running[i];
  const mark=state==='done'?kcIcon('check'):state==='failed'?kcIcon('close'):state==='uncertain'?'!':i+1;
  return `<div class="it-step ${state}"><span class="it-dot" aria-label="${esc(label)}">${mark}</span>
   <div><div class="it-stage">${esc(name)}${state==='done'?'':'<em>'+esc(label)+'</em>'}</div>${detail?'<p>'+esc(detail)+'</p>':''}</div></div>`;
 }).join('');
 const analysisPending=collecting||waiting||r.discussion?.canStop||analyzing||queued&&r.review&&(!r.plan||r.message==='等待重新分析');
 const stage=failed||check?'failed':ready?'done':analysisPending?'analysis':'running';
 const primary=`${diagnostic?diagnostic+(action?'<div class="ir-followup">'+action+'</div>':''):`<div class="it-callout iq-status ${tone}" role="status">
  <div><h3>${kcIcon(ready?'check':failed||check?'alert':analysisPending?'spark':'clock')}${esc(summary)}${fixing(r)?'<time data-pi-elapsed aria-hidden="true"></time>':''}</h3>
  <p>${esc(next)}${finish?' '+(decision?decision+'。':'可确认处理经验，或暂不录入。'):''}</p></div>${action}</div>`}
  <div id="fxerr" role="alert"></div>
  <div class="iq-plan-text it-info">
   ${analysisPending?`<h4>分析范围</h4><p>${esc(r.repositories?.join('、')||r.repo||'尚未定位')}</p>
     <h4>问题描述</h4><p data-run-description>${esc(ticket?.detail||r.title)}</p>
     ${r.note?'<h4>补充要求</h4><p>'+esc(r.note)+'</p>':''}`:`
     <dl>${r.repositories?.length?'<dt>分析范围</dt><dd>'+esc(r.repositories.join('、'))+'</dd>':''}
      <dt>目标仓库</dt><dd>${esc(r.repo||'尚未定位')}</dd><dt>目标分支</dt><dd>${runTarget(r)}</dd>
      ${r.plan?'<dt>修复方案</dt><dd>V'+esc(r.plan.version)+'</dd>':''}
      <dt>验证结果</dt><dd>${fixTestResults(r)}${!r.tests&&r.step<3?'<p>'+checkPolicy+'</p>':''}</dd>
      ${r.compilation?'<dt>服务编译</dt><dd>'+esc(r.compilation)+'</dd>':''}
      ${r.files?.length?'<dt>修改文件</dt><dd>'+r.files.map(esc).join('<br>')+'</dd>':''}
     </dl>`}
   <details class="iq-fold" data-history="execution"><summary>执行信息</summary><dl>
    ${analysisPending?'<dt>目标仓库</dt><dd>'+esc(r.repo||'尚未定位')+'</dd><dt>目标分支</dt><dd>'+esc(r.branch)+'</dd>':''}
    <dt>修复分支</dt><dd><code>${esc(r.source||'—')}</code></dd>
    <dt>工作目录</dt><dd>${esc(r.dir||'—')}</dd>
    ${r.sha?'<dt>提交号</dt><dd><code>'+esc(r.sha)+'</code></dd>':''}
   </dl></details>
  </div>
  <details class="it-track iq-fold" data-history="workflow"><summary>执行流程<small>${esc(r.step)} / ${steps.length} 步完成</small></summary>${timeline}</details>`;
 const footer=`<div class="iq-hint">${choosing?'可稍后回到「解决任务」选择产品。':fixing(r)?'关闭详情后，任务仍会在后台继续。':''}</div>
  <div class="iq-actions">${ticket?'<button class="kc-btn" data-ix="log" data-id="'+esc(ticket.id)+'">操作记录</button>':''}${collecting?'<button class="kc-btn primary" data-ix="close">返回列表</button>':runNav(r,true)}
   ${r.discussion?.canSend&&analysisPending?discussionButton:''}
   ${finish?finishButton(r,true):''}
   ${canPublishRetry(r)?'<button type="button" class="kc-btn primary" data-fx="publish-check" data-seq="'+esc(r.seq)+'">核对并重试</button>':''}</div>`;
 return taskDrawer.panel(r,{...drawerHeading(r,ticket),stage,setup,primary,footer,decision,finish});
}
// Each drawer owns its request. A late response cannot populate a different task.
const inputRequests=new WeakMap();
async function loadFixInput(slot,run,keepDraft=false){
 const requestId=Symbol();
 inputRequests.set(slot,requestId);
 slot.toggleAttribute('data-agent-pending',fixing(run));
 if(!keepDraft)slot.innerHTML='<p role="status">正在读取分析输入…</p>';
 try{
  const {input,agent}=await request(base+'/runs/'+encodeURIComponent(run.seq)+'/input','GET',undefined,{'x-ops-agent-input':'1'});
  if(!slot.isConnected||inputRequests.get(slot)!==requestId)return;
  if(input===undefined)throw Error('缺少任务输入');
  const legacy=input===null;
  const ticket=legacy?rows.find(t=>t.id===run.id):null;
  const data=ticket?{detail:ticket.detail,images:ticket.ai?.images}:input;
  slot.toggleAttribute('data-agent-pending',fixing(run)&&!agent);
  const panel=slot.closest('.iq-panel');
  const refocus=panel.querySelector('[data-ev-preview]')===document.activeElement;
  const expanded=new Set([...panel.querySelectorAll('.ev-card details[open]')].map(node=>node.textContent));
  taskDrawer.input(slot,run,input,agent);
  if(expanded.size)for(const node of panel.querySelectorAll('.ev-card details')){
   if(expanded.has(node.textContent))node.open=true;
  }
  if(refocus)panel.querySelector('[data-ev-preview]')?.focus({preventScroll:true});
  if(keepDraft)return;
  slot.innerHTML=issueDiagnostics.inputs(run,data,legacy)+analysis.snapshot(data?.materials,run.branch);
 }catch{
  if(!slot.isConnected||inputRequests.get(slot)!==requestId)return;
  taskDrawer.input(slot,run);
  if(keepDraft)return;
  slot.innerHTML='<div class="it-flex" role="alert">无法读取本次分析输入。<button type="button" class="kc-btn" data-input-reload>重新读取</button></div>';
 }
}
function restoreInput(slot,run,input,changed){
 const editor=input?.querySelector('textarea');
 if(!input||changed&&!editor){
  void loadFixInput(slot,run);return;
 }
 const reviewing=slot.hasAttribute('data-plan-input');
 input.toggleAttribute('data-plan-input',reviewing);
 input.toggleAttribute('data-fix-input',!reviewing);
 slot.replaceWith(input);
 if(changed){
  // Reuse the slot so its existing Agent card stays mounted until the refresh returns.
  if(editor.value===editor.defaultValue){void loadFixInput(input,run);return;}
  // Update the Agent card independently of an edited copy of a prior report.
  void loadFixInput(input,run,true);
  input.closest('details').open=true;
  input.querySelector('[data-issue-report-reset]').setAttribute('data-input-reload','');
  input.querySelector('.issue-privacy').textContent='任务已更新。已保留编辑稿，点击「恢复原文」可载入最新排查信息。';
 }
}
function showFixDetail(r){
 const d=root.querySelector('#ixdialog');
 if(!d||!r)return;
 const prior=d.querySelector('.ip-review'),restore=preserveTyping(d);
 const priorInput=prior?.querySelector('[data-pi-id]')?.dataset.piId===r.seq?prior.querySelector('[data-plan-input]'):null;
 const html=`<div data-fix-detail="${esc(r.seq)}">${fixDetail(r)}</div>`;
 if(priorInput)prior.outerHTML=html;
 else d.innerHTML=html;
 d.oncancel=e=>{if(busy)e.preventDefault();};
 if(!d.open)d.showModal();
 if(!d.querySelector('.ev-preview[open]'))d.querySelector('#ixhead').focus({preventScroll:true});
 d.scrollTop=0;
 restoreInput(d.querySelector('[data-fix-input]'),r,priorInput,true);
 taskDrawer.mount(d,r);
 restore?.();
}
function updateFixDetail(r,previous){
 const panel=root.querySelector('#ixdialog[open] [data-fix-detail]');
 if(!panel||busy||panel.dataset.fixDetail!==r.seq)return;
 const d=panel.closest('dialog'),top=panel.querySelector('.iq-scroll').scrollTop,restore=preserveTyping(d);
 const expanded=new Set([...panel.querySelectorAll('[data-history][open]')].map(node=>node.dataset.history));
 const showing=panel.querySelector('.issue-diagnostic details')?.open;
 const selector=['#ixhead','[data-ix=close]','[data-fx=retry]','[data-fx=plan]','[data-fix-locate]','a','summary'].find(key=>panel.querySelector(key)===document.activeElement);
 const message=panel.querySelector('#fxerr');
 const input=panel.querySelector('[data-fix-input]');
 const focused=input.contains(document.activeElement)?document.activeElement:null;
 // The drawer may open during checkout, before the first Agent request exists.
 const ready=input.hasAttribute('data-agent-pending')&&previous?.message!==r.message&&/^Agent (?:定位并生成修改|修正返回格式|讨论修复方案)/.test(r.message);
 const changed=previous?.osmu?.pending&&!r.osmu?.pending||ready||previous?.discussion?.turn!==r.discussion?.turn||previous?.note!==r.note||previous?.plan?.version!==r.plan?.version||previous?.mrRetry!==r.mrRetry||previous?.iid!==r.iid||
  previous?.state!==r.state||JSON.stringify(previous?.diagnostic)!==JSON.stringify(r.diagnostic)||
  JSON.stringify(previous?.mrRecovery)!==JSON.stringify(r.mrRecovery);
 panel.innerHTML=fixDetail(r);
 for(const node of panel.querySelectorAll('[data-history]'))node.open=expanded.has(node.dataset.history);
 restoreInput(panel.querySelector('[data-fix-input]'),r,input,changed);
 taskDrawer.mount(d,r);
 if(focused?.isConnected)focused.focus({preventScroll:true});
 if(showing&&panel.querySelector('.issue-diagnostic details'))panel.querySelector('.issue-diagnostic details').open=true;
 if(previous?.state===r.state)panel.querySelector('#fxerr').replaceWith(message);
 if(selector)(panel.querySelector(selector)||panel.querySelector('#ixhead')).focus({preventScroll:true});
 panel.querySelector('.iq-scroll').scrollTop=top;
 restore?.();
}
root.addEventListener('click',event=>{
 const button=event.target.closest('[data-fix-locate]');
 if(!button)return;
 const details=button.closest('.it-view').querySelector('.it-info > details');
 details.open=true;
 details.querySelector('summary').focus();
 details.scrollIntoView?.({block:'nearest'});
});

// A discussion may finish before the first refresh, including a question
// answered without a plan change. Keep this drawer and its event cursor.
async function refreshDiscussion(run){
 const changed=await loadFixes(run.seq);
 if(changed===undefined)throw Object.assign(Error('未能刷新讨论状态，请重新读取后核对最新任务。'),{stale:true});
}
async function submitDiscussion(run,action,body,accepted){
 if(busy||!run.discussion?.canSend||action==='stop'&&!run.discussion.canStop)
  throw Error('任务状态已变更，请重新读取。');
 const path=base+'/runs/'+encodeURIComponent(run.seq)+'/'+action;
 busy=true;fixGeneration++;clearTimeout(fixTimer);
 try{
  const {ids}=await request(path,'POST',body);
  if(ids?.length!==1||ids[0]!==run.seq)throw Error('未确认任务编号，请核对最新状态。');
  accepted();
 }finally{
  busy=false;
  await refreshDiscussion(run);
 }
}
async function loadFixes(discussionSeq){
 const generation=++fixGeneration;
 clearTimeout(fixTimer);
 try{
  const data=await request(base+'/runs');
  if(generation!==fixGeneration)return;
  const previous=fixRuns;
  const changed=JSON.stringify(data.runs)!==JSON.stringify(previous);
  fixError='';fixRuns=data.runs;fixRepos=data.repositories||[];username=data.username||'';
  void loadDecisions();
  root.querySelector('#ix-fix-error')?.replaceChildren();
  const selectable=new Set(fixRuns.filter(removable).map(r=>r.seq));
  for(const seq of fixPicked)if(!selectable.has(seq))fixPicked.delete(seq);
  const count=root.querySelector('[data-fx=runs] .kc-count');
  if(count)count.textContent=currentRuns().length;
  if(planReview&&planReview.run.seq!==discussionSeq)return;
  if(location.hash==='#/runs'){
   const list=root.querySelector('#fxrows');
   // Keep a cleanup error visible even if the last run has already disappeared.
   if(!!list!==!!fixRuns.length&&!root.querySelector('#ixdialog[open] #fxerr'))render();
   else if(list){
    if(changed&&!busy)refreshRuns();
   }
  }else if(changed&&root.querySelector('#ixrows')&&!busy)repaint();
  if(planReview){
   const run=fixRuns.find(t=>t.seq===discussionSeq);
   if(!run){planReview=null;root.querySelector('#ixdialog').close()}
   else if(JSON.stringify(planReview.run)!==JSON.stringify(run)){
    planReview=null;openPlan(run);
   }
   return changed;
  }
  const panel=root.querySelector('#ixdialog[open] [data-fix-detail]');
  if(panel&&!busy&&changed&&!panel.closest('.is-closing')){
   const run=fixRuns.find(t=>t.seq===panel.dataset.fixDetail);
   const prior=previous.find(t=>t.seq===panel.dataset.fixDetail);
   if(!run){
    taskDrawer.stop();
    const dialog=panel.closest('dialog');
    dialog.close();dialog.replaceChildren();
   }else if(JSON.stringify(prior)===JSON.stringify(run))return changed;
   else if(awaitingPlan(run)&&prior&&(fixing(prior)||prior.discussion))openPlan(run);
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
// Keep the originating filters when a single issue changes state. Only a batch
// moves to the task list, scoped to the exact sequences accepted by the server.
async function refreshTaskView(seq,onlyPending=false){
 const origin=location.hash;
 render();
 await loadFixes();
 if(fixError||!seq||location.hash!==origin||root.querySelector('dialog[open]'))return;
 const run=fixRuns.find(r=>r.seq===seq);
 if(!run||onlyPending&&runGroup(run)!=='plan')return;
 if(awaitingPlan(run))openPlan(run);else showFixDetail(run);
}
async function goToFixes(seq,previous){
 if(previous&&seq&&lastAnalysis.delete(previous))lastAnalysis.add(seq);
 if(!seq&&location.hash!=='#/runs')history.pushState(null,'','#/runs');
 await refreshTaskView(seq);
}
async function retryPublish(button,r){
 const panel=button.closest('[data-fix-detail]');
 if(!canPublishRetry(r)||panel?.dataset.fixDetail!==r.seq)return;
 const path=base+'/runs/'+encodeURIComponent(r.seq)+'/publish-retry';
 const alert=panel.querySelector('#fxerr'),bar=button.closest('.iq-actions'),origin=location.hash;
 // Freeze this drawer until the check is cancelled or its single confirmation is submitted.
 fixGeneration++;clearTimeout(fixTimer);
 alert.replaceChildren();lock(bar,true);button.textContent='核对中…';
 try{
  const body=await taskDrawer.confirmPublish(panel,r);
  if(!body||!panel.isConnected||location.hash!==origin)return;
  button.textContent='提交中…';
  const {ids}=await request(path,'POST',body);
  if(!Array.isArray(ids)||ids.length!==1||ids[0]!==r.seq)throw issueDiagnostics.http('未确认任务编号','POST',path,200);
  const queued={...r,state:'排队中',publishRetry:false,diagnostic:undefined,message:'等待核对发布状态'};
  fixRuns=fixRuns.map(run=>run.seq===r.seq?queued:run);
  busy=false;
  if(location.hash==='#/runs')refreshRuns();else repaint();
  updateFixDetail(queued,r);
 }catch(e){
  alert.innerHTML=errorHtml(e,'核对并重试',{seq:r.seq,id:r.id});
  alert.scrollIntoView?.({block:'nearest'});
 }finally{
  button.textContent='核对并重试';lock(bar,false);
  if(location.hash!==origin)showPage();else await loadFixes();
 }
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
async function chooseLogProduct(button,run){
 const panel=button.closest('[data-fix-detail]'),{job,logProduct:product}=button.dataset;
 if(panel?.dataset.fixDetail!==run.seq||!waitingForLogProduct(run)||job!==run.osmu.jobId||!run.osmu.products.includes(product))return;
 const choices=button.closest('.ia-products'),alert=panel.querySelector('#fxerr');
 alert.replaceChildren();
 busy=true;fixGeneration++;clearTimeout(fixTimer);
 for(const option of choices.querySelectorAll('button'))option.disabled=true;
 choices.setAttribute('aria-busy','true');
 let accepted=false;
 try{
  const result=await request('/api/osmu/jobs/'+encodeURIComponent(job)+'/product','POST',{seq:run.seq,product});
  if(result.id!==job||result.product!==product)throw Error('未能核对所选产品，请刷新任务状态。');
  accepted=true;
  choices.textContent='已选择 '+product+'，正在继续分析…';
 }catch(e){
  alert.innerHTML=errorHtml(e,'选择日志产品',{id:run.id,seq:run.seq});
 }finally{
  // A lost response may still mean the choice was accepted. Only refresh the task.
  busy=false;
  await loadFixes();
  if(choices.isConnected){
   choices.removeAttribute('aria-busy');
   if(!accepted)for(const option of choices.querySelectorAll('button'))option.disabled=false;
  }
 }
}
async function launchFix(form,retry){
 const d=root.querySelector('#ixdialog');
 const sections=form?[...form.querySelectorAll('.fxitem')]:[];
 const items=sections.map(el=>{
  const item={id:el.dataset.id,branch:el.querySelector('[name=branch]').value.trim()};
  const single=el.querySelector('[name=repo]');
  return single?{...item,repo:single.value.trim()}:{...item,repositories:[...el.querySelectorAll('[data-repository]')].map(li=>li.dataset.repository)};
 });
 for(const item of items){
  const reason=!item.repo&&!item.repositories?.length?'请选择或填写代码仓。':
   item.repo&&(!/^[A-Za-z0-9][\w.-]{0,119}$/.test(item.repo)||item.repo.includes('..')||item.repo.endsWith('.'))?'请输入有效的代码仓名称，不要填写 Git 地址。':
   issueTarget.error(item.branch,username,item.id);
  if(reason){
   d.querySelector('#fxerr').innerHTML=issueDiagnostics.validation(reason,{id:item.id,action:'发起修复分析'});
   return;
  }
 }
 const previous=form?.dataset.version&&form.dataset.previous;
 const path=previous?'/'+encodeURIComponent(previous)+'/reanalyze':retry?'/'+encodeURIComponent(retry)+'/retry':'';
 lock(d,true);
 try{
  if(form){
   form.querySelector('#fxerr').replaceChildren();
   const submit=form.querySelector('.ixactions .primary');
   const work=analysis.collectForPlan(form,(mode,counts)=>{
    submit.textContent=mode==='upload'?'正在处理本地日志…':
     counts&&(counts.queued||counts.running>1)?'采集中 '+counts.running+' · 排队中 '+counts.queued:'正在采集服务日志…';
   });
   if(work){
    try{if(await work===false)return;}finally{submit.textContent='生成修复方案';}
    if(!d.open||!form.isConnected)return;
   }
   sections.forEach((section,i)=>{
    const choice=analysis.choice(section);
    if(choice)items[i].materials=choice;
    const skillIds=analysis.skillChoice(section);
    if(skillIds)items[i].skillIds=skillIds;
   });
  }
  const body=previous?{version:Number(form.dataset.version),item:items[0],note:form.elements.note.value.trim()}:
   form?{items,note:form.elements.note.value.trim(),review:true}:{review:true};
  const result=await request(base+'/runs'+path,'POST',body);
  for(const item of items)picked.delete(item.id);
  d.close();busy=false;
  const ids=result.ids||[];
  if(ids.length>1){
   lastAnalysis=new Set(ids);setAnalysisScope(true);
  }
  await goToFixes(ids.length===1?ids[0]:null,retry||form?.dataset.previous);
 }catch(e){
  const target=d.querySelector('#fxerr')||d.querySelector('p');
  target.innerHTML=errorHtml(e,'发起修复分析',{id:items[0]?.id,seq:retry});
 }finally{lock(d,false);}
}
root.addEventListener('click',async e=>{
 const btn=e.target.closest('[data-fx]');if(!btn||busy)return;
 const action=btn.dataset.fx;
 if(action==='single-repo')return toggleRepo(btn);
 if(action==='analysis'){setAnalysisScope(!beforeAnalysis);render();return;}
 if(action==='batch'){
  runPicking=!runPicking;fixPicked.clear();
  btn.setAttribute('aria-pressed',String(runPicking));
  btn.textContent=runPicking?'退出批量':'批量操作';
  btn.closest('.ir-panel').classList.toggle('ir-picking',runPicking);
  fixSelection();return;
 }
 if(action==='replace-plan'){
  const run=planReview?.run,ticket=run&&rows.find(t=>t.id===run.id);
  if(!ticket||blocked(ticket)||!recognitionChanged(run)||latestFor(ticket)?.seq!==run.seq)return;
  planReview=null;
  fixConfig([ticket],run);void loadFixes();return;
 }
 if(action==='check-target'){
  const t=rows.find(t=>t.id===btn.dataset.id);
  if(!t||!planReview||!changedSuggestion(planReview.run))return;
  openTarget(t);root.querySelector('#iv-target-form [data-ix=restore-target]')?.click();return;
 }
 if(action==='runs'){location.hash='#/runs';return;}
 if(action==='leave-plan')return dismissDetail(root.querySelector('#ixdialog'));
 if(action==='adjust'||action==='cancel-adjust'){
  if(action==='adjust')planReview.command=taskDrawer.compileDraft(root.querySelector('.ip-review'));
  planReview.editing=action==='adjust';
  const input=root.querySelector('[data-plan-input]');
  root.querySelector('.ip-review').outerHTML=reviewMarkup();
  root.querySelector('[data-plan-input]').replaceWith(input);
  taskDrawer.mount(root.querySelector('#ixdialog'),planReview.run);
  root.querySelector('#ip-note')?.focus();return;
 }
 if(['approve','approve-next','revise','hold'].includes(action))return decidePlan(action);
 if(action==='start'){
  const targets=btn.dataset.id?rows.filter(t=>t.id===btn.dataset.id):selectedRows();
  const drawer=btn.closest('#ixdialog');
  if(drawer?.querySelector('[data-ticket-view]'))drawer.close();
  await loadFixes();
  if(!root.querySelector('#ixrows')||busy||root.querySelector('dialog[open]')||syncing)return;
  if(fixError)return;
  if(targets.length>100)return root.querySelector('.ixfoot').textContent='一次最多启动 100 单，请分批选择';
  const existing=targets.length===1&&latestFor(targets[0]);
  if(existing&&awaitingPlan(existing))return openPlan(existing);
  if(existing&&fixBusy(existing.id))return showFixDetail(existing);
  return fixConfig(targets);
 }
 if(action==='confirmRemove'||action==='confirmArchive')return removeFixes(btn);
 if(action==='removeMany')return confirmFixRemoval(root.querySelector('#ixdialog'),visibleRuns().filter(t=>fixPicked.has(t.seq)));
 if(action==='retry')return launchFix(null,btn.dataset.seq);
 const r=fixRuns.find(t=>t.seq===btn.dataset.seq);
 if(!r)return;
 const d=root.querySelector('#ixdialog');
 if(action==='log-product')return chooseLogProduct(btn,r);
 if(action==='publish-check')return retryPublish(btn,r);
 if(action==='mr-control')return controlMr(btn,r);
 if(action==='remove'||action==='archive')return confirmFixRemoval(d,[r],action==='archive');
 if(action==='plan')return openPlan(r);
 if(action==='reanalyze'){
  fixConfig([rows.find(t=>t.id===r.id)],r);
  const form=d.querySelector('#fixForm');
  if(form)form.dataset.previous=r.seq;
  return;
 }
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
 document.querySelector('#ixbatch').hidden=!selecting;
 for(const b of root.querySelectorAll('#ixbatch [data-ix]:not([data-ix=clear])'))b.disabled=syncing||!picked.size;
 for(const input of document.querySelectorAll('#ixrows [data-pick]')){
  input.checked=picked.has(input.dataset.pick);
  input.closest('[data-row]').classList.toggle('ixselected',input.checked);
 }
 if(scope==='closed'){
  document.querySelector('#ixselected').textContent='已选 '+picked.size+' 单';
  return;
 }
 document.querySelector('#ixregular').hidden=selecting;
 const selected=selectedRows(),countBlocked=selected.filter(blocked).length;
 root.querySelector('#ixbatch [data-ix=reload]').hidden=selected.some(isLocalIssue);
 const available=selected.filter(t=>!blocked(t)&&!latestFor(t)).length;
 root.querySelector('#ixbatch [data-ix=only-ready]').hidden=!available||available===selected.length;
 document.querySelector('#ixbatch [data-fx=start]').disabled=syncing||!!countBlocked||available!==selected.length||!picked.size;
 document.querySelector('#ixselected').textContent='已选 '+picked.size+' 单'+(countBlocked?' · '+countBlocked+' 单识别未完成或待复核':available<selected.length?' · 含已有任务':'');
}
function capture(d,targets){
 d.dataset.targets=targets.map(t=>t.id).join(',');
 return '<ul class="ixchosen">'+targets.map(t=>'<li><b>'+esc(t.id)+'</b> '+esc(t.title)+'</li>').join('')+'</ul>';
}
function issueMenu(t,drawer=false){
 const id=esc(t.id),menuId=(drawer?'iv-detail-':'iv-more-')+id;
 const locked=fixBusy(t.id),canEdit=!locked||canRecheck(t);
 const item=(key,label,symbol,disabled=false,hidden=false)=>`<button type="button" role="menuitem" tabindex="-1" data-ix="${key}" data-id="${id}" ${disabled?'disabled':''} ${hidden?'hidden':''}>${kcIcon(symbol)}${label}</button>`;
 const separator='<div role="separator"></div>';
 const archive=t.ignored?item('restore','恢复','back',syncing):item('ignore','移至已忽略','layers',syncing);
 const readOnly=t.closed||t.ignored;
 return `<button type="button" class="iv-more${drawer?' kc-btn quiet icon':''}" aria-label="更多操作 · ${id}" title="更多操作" aria-haspopup="menu" aria-expanded="false" aria-controls="${menuId}">${kcIcon('more')}</button>
  <div popover="manual" class="iv-menu" id="${menuId}" role="menu" aria-label="更多操作 · ${id}">
   ${item('view','问题详情','file')}${item('records','解决记录','layers')}${item('log','操作记录','clock')}
   ${t.ignored?'':reviewButton(t,'menu')+item('finishExperience','确认或补充经验','book')}
   ${readOnly?'':`${separator}${item('trial','试识别','spark',syncing)}
   ${item('edit','修正识别结果','wrench',syncing||!canEdit,!canEdit)}
   ${item('again','重新识别','sync',syncing||working(t)||!canEdit,!canEdit)}
   ${isLocalIssue(t)?(canEditLocal(t)?item('editLocal','编辑问题单','wrench',syncing):''):item('refetch','重新抓取','download',syncing||working(t)||locked,locked)}
   `}${separator}${archive}
   ${t.ignored||t.closed&&drawer?'':(locked?'':separator)+item('remove','删除本地记录','trash',syncing||locked,locked)}
  </div>`;
}
let rowMenu;
function closeRowMenu(restore=false){
 if(!rowMenu)return;
 const {trigger,menu,events}=rowMenu;
 rowMenu=null;events.abort();
 trigger.setAttribute('aria-expanded','false');
 if(menu.isConnected)menu.hidePopover();
 if(restore&&trigger.isConnected)trigger.focus({preventScroll:true});
}
function toggleRowMenu(trigger,last=false){
 if(rowMenu?.trigger===trigger)return closeRowMenu(true);
 closeRowMenu();
 const menu=document.getElementById(trigger.getAttribute('aria-controls')),events=new AbortController();
 menu.style.maxHeight='';
 menu.showPopover();
 trigger.setAttribute('aria-expanded','true');
 rowMenu={trigger,menu,events};
 const rect=trigger.getBoundingClientRect(),gap=5,edge=9;
 const below=innerHeight-rect.bottom-gap-edge,above=rect.top-gap-edge;
 const up=menu.offsetHeight>below&&above>below;
 menu.style.maxHeight=Math.max(0,up?above:below)+'px';
 menu.style.left=Math.max(edge,Math.min(rect.right,innerWidth-edge)-menu.offsetWidth)+'px';
 menu.style.top=(up?rect.top-gap-menu.offsetHeight:rect.bottom+gap)+'px';
 const options={capture:true,signal:events.signal};
 const outside=e=>{if(!trigger.contains(e.target)&&!menu.contains(e.target))closeRowMenu()};
 document.addEventListener('pointerdown',outside,options);
 document.addEventListener('focusin',outside,options);
 document.addEventListener('scroll',e=>{
  // 滚动到按钮后，浏览器可能在点击之后才派发上一次滚动事件。
  if(e.target===menu)return;
  const next=trigger.getBoundingClientRect();
  if(next.top!==rect.top||next.right!==rect.right)closeRowMenu();
 },options);
 window.addEventListener('resize',()=>closeRowMenu(),options);
 const entries=[...menu.querySelectorAll('button:not(:disabled,[hidden])')];
 menu.addEventListener('keydown',e=>{
  if(e.key==='Tab'){closeRowMenu(true);return}
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeRowMenu(true);return}
  const pos=entries.indexOf(document.activeElement);
  const next={ArrowDown:(pos+1)%entries.length,ArrowUp:(pos+entries.length-1)%entries.length,Home:0,End:entries.length-1}[e.key];
  if(typeof next==='number'){e.preventDefault();entries[next].focus()}
 },options);
 entries.at(last?-1:0).focus({preventScroll:true});
 menu.scrollTop=last?menu.scrollHeight:0;
}
root.addEventListener('keydown',e=>{
 const trigger=e.target.closest('.iv-more');
 if(!trigger||busy||!['ArrowDown','ArrowUp'].includes(e.key))return;
 e.preventDefault();toggleRowMenu(trigger,e.key==='ArrowUp');
});

function experienceLink(t,detail=false){
 if(!t.closed||!t.experience)return '';
 const label=t.experience==='待确认'?'经验待确认':'经验 · '+esc(t.experience);
 return `<small><a class="iv-experience" href="/knowledge.html#experience?id=${encodeURIComponent(t.id)}">${label}${detail?' · 核对经验':''}</a></small>`;
}
function ticketCode(value,pick,viewable=false){
 const id=esc(value);
 const link=viewable?`<button type="button" class="ixticket" data-ix="view" data-id="${id}" title="查看本地问题详情">${id}</button>`:
  isLocalIssue(value)?`<span class="ixticket">${id}</span>`:
  `<a class="ixticket" href="https://dts-szv.clouddragon.huawei.com/DTSPortal/ticket/${encodeURIComponent(value)}" target="_blank" rel="noopener noreferrer">${id}</a>`;
 return `<div class="iv-code">${pick}${link}
  <button type="button" class="iv-copy-id" data-copy-ticket="${id}" title="复制问题单编码" aria-label="复制问题单编码 ${id}">${kcIcon('copy')}</button>
 </div>`;
}
let copyFeedbackTimer;
function showFeedback(message,duration=2400){
 const feedback=root.querySelector('#iv-copy-feedback');
 feedback.textContent=message;
 clearTimeout(copyFeedbackTimer);
 copyFeedbackTimer=setTimeout(()=>{feedback.textContent=''},duration);
}
async function copyTicketId(button){
 const id=button.dataset.copyTicket,feedback=root.querySelector('#iv-copy-feedback');
 let copied=false;
 try{
  await navigator.clipboard.writeText(id);
  copied=true;
 }catch{
  // Intranet HTTP pages may not expose the Clipboard API. Copy plain text, not the DTS link.
  if(!button.isConnected)return;
  const field=document.createElement('textarea');
  field.value=id;field.readOnly=true;
  field.style.cssText='position:fixed;top:0;left:0;opacity:0;pointer-events:none';
  document.body.append(field);
  try{field.select();copied=document.execCommand?.('copy')}
  catch{copied=false}
  finally{field.remove();button.focus({preventScroll:true})}
  if(!copied)window.getSelection()?.selectAllChildren(button.parentElement.querySelector('.ixticket'));
 }
 if(!feedback.isConnected)return;
 showFeedback(copied?'已复制问题单编码':'复制失败，请手动复制单号');
}
function list(){
 const items=visible();
 if(!items.length){
  const message=scope==='ignored'&&!inScope().length?'暂无已忽略的问题单':scope==='closed'&&!inScope().length?'暂无已处理的问题单':
   scope==='mine'&&!inScope().length?(syncing?'正在读取待处理单…':syncError||!snapshot?'暂无待处理数据':'当前没有待处理的问题单'):'没有匹配的问题单，请调整筛选条件或按单号抓取';
  return `<tr><td colspan="${scope==='closed'?8:7}">${message}</td></tr>`;
 }
 return items.map(t=>{
  const {m,title}=result(t),id=esc(t.id),run=latestFor(t);
  const pick=t.ignored?'':`<input type="checkbox" class="ixpick" data-pick="${id}" aria-label="选择 ${id}" ${picked.has(t.id)?'checked':''}>`;
  const ticket=`<td>${ticketCode(t.id,pick,isLocalIssue(t))}</td>
   <td><div class="iv-ticket-cell"><button class="iv-ticket-title" data-ix="view" data-id="${id}">${esc(title||'无标题')}</button>
    ${t.ignored?'':reviewButton(t,'badge')}
    ${isLocalIssue(t)?'<small><span class="iv-by-id">本地</span></small>':!t.closed&&!t.ignored&&t.manualTodoAt?'<small><span class="iv-by-id">按号抓取</span></small>':''}
   </div></td>
   ${scope==='closed'?`<td class="iv-dts-cell">${issueDtsBadge(t)}</td>`:''}`;
  if(inClosed(t)||t.ignored){
   const {module,category}=displayRecognition(t);
   const cells=t.ignored?`<td>${restoreName(t)}</td>
    <td class="ixops"><div><button type="button" data-ix="restore" data-id="${id}" ${syncing?'disabled':''}>恢复</button></div></td>`:issueClosedCells(t,issueMenu(t));
   return `<tr data-row="${id}" class="${picked.has(t.id)?'ixselected':''}">${ticket}
    <td>${versionButton(t)}<small>${esc(targetFor(t).branch||'待确认')}</small></td>
    <td>${esc(module||'待确认')}</td><td>${esc(category||'未识别')}</td>${cells}</tr>`;
  }
  const stage=issueStage(t,run,blocked(t)),biz=t.ai?.business,kind=t.ai?.category;
  const field=(label,caption)=>`<button type="button" class="iv-field" data-ix="result" data-id="${id}">${esc(label)}<small>${esc(caption)}</small></button>`;
  const confidence=r=>r?.error?'调用失败':r?.result?.置信度?r.result.置信度+'置信度':'';
  const mod=working(t)&&t.job.module&&!t.manual?.module?field(stages[t.job.stage],''):
   field(m.name||(cfg.enabled?'待复核':'未启用'),t.manual?.module?'手动修正':biz?.review||!m.name&&cfg.enabled?'待复核':confidence(biz)||agentDisplayText(m.reason));
  const category=working(t)&&t.job.category&&!t.manual?.category?field(t.job.stage==='queued'?'排队中':t.job.stage==='category'?'分类中':'等待分类',''):
   field(categoryOf(t)||(cfg.text&&cfg.category?kind?.error?'分类失败':'待重新推断':'未启用'),t.manual?.category?'手动修正':confidence(kind));
  const reason=changedSuggestion(run||{})&&awaitingPlan(run)?'分支待核对':mrSetupFailed(run||{})?'MR 配置失败':
   t.job?.stage==='interrupted'?'推断中断':t.job?.stage==='failed'?'推断失败':t.warnings?.length?'资料不完整':'';
  return `<tr data-row="${id}" class="${picked.has(t.id)?'ixselected':''}">${ticket}
   <td>${versionButton(t)}<div>${targetButton(t)}</div></td><td>${mod}</td><td>${category}</td>
   <td><button class="iv-status" data-ix="${run?'work':'result'}" data-id="${id}">${issueBadge(stage,run)}</button>${issueCompletenessLink(t)}${reason?'<small>'+reason+'</small>':''}</td>
   <td class="ixops"><div>${issueAction(t)}${issueMenu(t)}</div>
   </td></tr>`;
 }).join('');
}
function stateButtons(){
 return issueStates(visible(true),state,latestFor,blocked);
}
function boardContent(){
 return issueBoard(visible(),{latest:latestFor,blocked,action:issueAction,target:targetButton,picked,batch:batch||picked.size>0,repo:repoFor});
}
function collection(){
 const archived=scope==='closed'||scope==='ignored',board=!archived&&mode==='board',items=inScope();
 const head=issueHead({scope,mode,sync:syncStatus()});
 const fields=issueFilters({rows:items,query,filter});
 const labels=['版本 / 目标分支','业务模块','问题类型',scope==='ignored'?'恢复后':archived?'经验状态':'自动化状态','下一步'];
 const all='<input class="ixpick" type="checkbox" id="ixcheckall" aria-label="全选当前筛选结果" title="全选当前筛选结果">';
 const hint=scope==='ignored'?'同步后仍保留在这里，恢复后按当前 DTS 状态归类。':'仅显示已在「解决任务」中归档的问题单';
 const tools=archived?`<span class="iv-muted">${hint}</span>`:`<div class="ixline" id="ixregular">
 ${board?'<button class="kc-btn" data-ix="batch">批量操作</button>':`<button class="kc-btn" data-ix="all" ${syncing?'disabled':''}>重新推断当前列表</button>`}
 <span style="margin-left:auto">${cfg.enabled?'已启用 '+modules+' 个模块':'模块匹配已关闭'}　·　在研 ${esc(cfg.active||'自动推断')}</span></div>`;
 const filters=archived?'':`<div id="ixstate" role="group" aria-label="按处理状态筛选">${stateButtons()}</div>
 ${affectedIds?`<div class="ixline iv-affected">配置变更影响范围 · ${items.length} 单<button class="kc-btn quiet" data-ix="unaffected">退出筛选</button></div>`:''}
 `;
 const controls=scope==='ignored'?'':`<div id="ixbatch" hidden class="ixline">
  ${board?all:''}<strong id="ixselected" role="status"></strong>
  ${archived?'':`<button class="kc-btn primary" data-fx="start">开始分析</button>
  <button class="kc-btn quiet" data-ix="only-ready" hidden>只选可分析的单据</button>
  <button class="kc-btn" data-ix="picked">重新推断</button>
  <button class="kc-btn" data-ix="reload">重新抓取</button>
  <button class="kc-btn" data-ix="ignore" data-bulk="1">移至已忽略</button>`}
  <button class="kc-btn" data-ix="discard">删除本地记录</button>
  <button data-ix="clear">取消选择</button>
 </div>`;
 return `<section class="kc-panel ixbox iv-collection${archived?' iv-closed':''}">${head}
 <div class="ixline ixbar">${fields}${tools}</div>
 ${filters}${controls}
 <div id="ixprogress" role="status">${progress()}</div>
 <div id="ix-refresh-status" role="status"></div>
 ${fetchProblems}
 ${board?'':`<div class="iv-wide iv-triage"><table aria-label="问题单列表"><thead><tr><th>${scope==='ignored'?'':all}${scope==='closed'?'<span class="iv-closed-code">问题单编码</span><label class="iv-closed-all" for="ixcheckall">全选当前筛选结果</label>':'问题单编码'}</th><th>问题标题</th>${scope==='closed'?'<th class="iv-dts-cell">DTS 状态</th>':''}${labels.map(s=>'<th>'+s+'</th>').join('')}</tr></thead><tbody id="ixrows">${list()}</tbody></table></div>`}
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
   state='';await goToFixes(seq,run?.seq);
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


const compactMenu=window.matchMedia?.('(max-width:900px)');
compactMenu?.addEventListener('change',()=>root.querySelector('#iq-side')?.toggleAttribute('popover',compactMenu.matches));
const sections=[['list','问题单列表','grid'],['runs','解决任务','layers'],['settings','识别配置','settings']];
const currentPage=()=>location.hash==='#/runs'||analysis.active()?'runs':location.hash==='#/settings'?'settings':'list';
let collapsed='',keepMenu=false;
function sectionLinks(){
 if(currentPage()==='runs')return `<div id="fxsummary">${groupButtons()}</div><button type="button" data-ia="settings" aria-pressed="${analysis.active()}">分析能力</button>`;
 if(currentPage()==='settings')return recognition.links((action,key,label,active)=>`<button type="button" data-config="${key}" aria-pressed="${key===active}">${label}</button>`);
 return issueScopes({scope,mine:rows.filter(inTodo).length,closed:rows.filter(inClosed).length,ignored:rows.filter(t=>t.ignored).length});
}
function syncLinks(){
 const panel=root.querySelector('#iq-sections .active .iq-links');
 if(!panel)return;
 const html=sectionLinks();
 if(panel.innerHTML!==html)panel.innerHTML=html;
}
function navigation(){
 return `<nav id="iq-sections" aria-label="问题单自动化功能">${sections.map(([key,title,symbol])=>{
  const active=currentPage()===key,expanded=active&&collapsed!==key;
  const action=key==='runs'?'data-fx="runs"':key==='settings'?'data-ix="settings"':'data-ix="back"';
  return `<div class="iq-section${active?' active':''}">
   <button class="iq-toggle" type="button" data-section="${key}" ${action} aria-expanded="${expanded}" aria-controls="iq-links-${key}">
    ${kcIcon(symbol)}${title}${key==='runs'?`<span class="kc-count">${currentRuns().length}</span>`:''}${kcIcon('chev')}</button>
   <div class="iq-links" id="iq-links-${key}" ${expanded?'':'hidden'}>${active?sectionLinks():''}</div></div>`;
 }).join('')}</nav>
 <a class="iq-center-link" href="/index.html#/home/settings">${kcIcon('settings')}配置中心 ↗</a>`;
}
root.addEventListener('click',e=>{
 const button=e.target.closest('button');
 if(!button||busy)return;
 const side=button.closest('#iq-side');
 if(button.dataset.section){
  if(button.dataset.section===currentPage()){
   e.stopPropagation();
   const panel=document.getElementById(button.getAttribute('aria-controls'));
   panel.hidden=!panel.hidden;collapsed=panel.hidden?currentPage():'';
   button.setAttribute('aria-expanded',String(!panel.hidden));
  }else{
   collapsed='';keepMenu=!!compactMenu?.matches;
  }
 }else if(side&&button.dataset.group===undefined){
  if(side.hasAttribute('popover'))side.hidePopover();
  if(button.dataset.config)recognition.select(button.dataset.config);
 }
 if(button.dataset.state!==undefined){
  state=button.dataset.state;repaint();
  root.querySelector('#ixstate [aria-pressed=true]')?.focus({preventScroll:true});
 }
 if(button.closest('.iv-menu'))closeRowMenu(true);
 if(button.matches('.iv-more'))toggleRowMenu(button);
},true);

function page(){
 return `<div class="kc ix"><aside id="iq-side" class="kc-sidebar" ${compactMenu?.matches?'popover="auto"':''}><a class="kc-brand" href="/index.html#/home/tools"><div class="kc-mark">${kcIcon('layers')}</div><div>Ops Studio<small>研发协作工作台</small></div></a>
<div class="kc-nav-label">工作空间</div><nav class="kc-nav" aria-label="主导航"><a href="/index.html#/home/tools">${kcIcon('back')}<span>返回工具中心</span></a></nav>
${navigation()}
<div class="kc-side-bottom"><div class="kc-avatar">运</div><div><strong>Ops Studio</strong><small>V0.2.366 · 问题单自动化</small></div></div></aside>
<div class="kc-main"><header class="kc-top"><button class="iq-menu" type="button" popovertarget="iq-side" aria-label="问题单导航"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18M3 12h18M3 19h18"/></svg></button><a class="kc-mobile-brand" href="/index.html#/home/tools"><span class="kc-mark">${kcIcon('layers')}</span>Ops Studio</a><a class="kc-desktop-crumb" href="/index.html#/home/tools">工具中心</a><span class="kc-desktop-crumb">/</span><strong>问题单自动化</strong><span class="spacer"></span><div class="kc-avatar">运</div></header>
<main class="kc-content">${pageContent()}</main></div></div>`;
}
function pageContent(){
 const settings=currentPage()==='settings',runs=currentPage()==='runs';
 const refreshProblem=dtsRefreshMessage(refreshStatus);
 return `<div class="kc-heading"><h1>${settings?'识别配置':runs?'解决任务':'问题单列表'}</h1>
${runs?`<div class="ixline">${analysis.active()?'<button class="kc-btn" data-fx="runs">返回解决任务</button>':'<button class="kc-btn" data-ia="settings">分析能力</button>'}<button class="kc-btn" data-ix="back">返回问题单列表</button></div>`:settings?`<div class="ixline" id="rc-tools">${recognition.tools()}</div>`:`<div class="ixline"><button class="kc-btn" data-ix="refresh" ${syncing?'disabled':''} title="刷新本地列表与推断进度，不重新请求 DTS"><span class="kc-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6"/></svg></span><span data-refresh-label>刷新列表</span></button><button class="kc-btn" data-ix="newLocal">${kcIcon('plus')}新建问题单</button><button class="kc-btn" data-ix="fetch" ${syncing?'disabled':''}>${kcIcon('download')}按单号抓取</button><button class="kc-btn primary" data-ix="sync" ${syncing||!dtsConfigured?'disabled':''}>${syncing?'正在同步…':'同步我的待处理'}</button></div>`}</div>
 ${refreshProblem?`<div class="ixnote" role="alert">${esc(refreshProblem)} <a href="/index.html#/home/settings?dts">${needsDtsLogin(refreshStatus)?'重新登录 SSO':'打开 DTS 设置'}</a></div>`:''}
 ${!settings?`<div id="ix-sync-error">${syncError}</div><div id="ix-fix-error">${fixError}</div>`:''}
 ${warning?'<div class="ixnote">'+esc(warning)+'</div>':''}
 ${!settings&&!dtsConfigured&&!refreshProblem?'<div class="ixnote">本地建单无需 DTS Token。同步或抓取远端单据前，请在 <a href="/index.html#/home/settings">配置中心</a> 中保存 DTS Token。</div>':''}
 ${analysis.active()?analysis.page():runs?fixPanel():settings?recognition.render():collection()}
 <div id="iv-copy-feedback" role="status"></div>
 <dialog id="ixdialog" aria-labelledby="ixhead"></dialog>
 <dialog id="iv-target-dialog" aria-label="修改目标分支"></dialog>`;
}
document.addEventListener('input',e=>{
 const el=e.target;
 if(el.matches('.issue-inputs textarea'))issueDiagnostics.editReport(el);
 if(el.id==='ir-query'){runQuery=el.value;refreshRuns();return;}
 if(el.id==='ixquery'){query=el.value;repaint()}
 if(el.form?.id==='iv-target-form')issueTarget.preview(el.form,targetEdit,username);
 if(el.id==='ixfilter')applyFilters();
});

function applyFilters(){
 filter=root.querySelector('#ixfilter').value;repaint();
}
async function request(path,method='GET',body,headers){
 const options={method,headers};
 if(body instanceof FormData)options.body=body;
 else if(body){options.headers={'Content-Type':'application/json'};options.body=JSON.stringify(body);}
 let response;
 try{response=await fetch(path,options)}catch(e){throw issueDiagnostics.http(e.message,method,path,0)}
 const data=await response.json().catch(()=>null);
 if(!response.ok||!data)throw issueDiagnostics.http(data?.message,method,path,response.status);
 return data;
}
function render(keepSidebar=false){
 closeRowMenu();
 const wide=root.querySelector('.iv-wide');
 if(wide)scrollLeft=wide.scrollLeft;
 if(filter&&!inScope().some(t=>t.version.code===filter))filter='';
 trimSelection();
 if(keepSidebar){
  root.querySelector('main.kc-content').innerHTML=pageContent();
  syncLinks();
 }else root.innerHTML=page();
 if(analysis.active())void analysis.show();
 if(keepMenu&&compactMenu?.matches){
  const side=root.querySelector('#iq-side');side.showPopover();side.querySelector('.active .iq-toggle')?.focus();
 }
 keepMenu=false;
 checkState();fixSelection();showRefreshState();schedule();
 const table=root.querySelector('.iv-wide');if(table)table.scrollLeft=scrollLeft;
}
function schedule(ms){
 clearTimeout(timer);
 if(refreshing||document.hidden||!root.querySelector('#ixrows,#fxrows'))return;
 // The service rechecks DTS separately. Even when recognition is idle, a
 // closure or reopening can change both lists and the experience badge.
 if(rows.some(working))timer=setTimeout(poll,ms??1200);
 else if(rows.length&&root.querySelector('#ixrows'))timer=setTimeout(poll,ms===0?0:60000);
}
function repaint(){
 closeRowMenu();
 const table=root.querySelector('#ixrows');
 if(!table){
  if(root.querySelector('#fxrows')){
   refreshRuns();
   refreshTicketView();
  }
  return;
 }
 trimSelection();
 if(table.classList.contains('iv-board')){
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
 const states=root.querySelector('#ixstate');
 if(states)states.innerHTML=stateButtons();
 syncLinks();
 root.querySelector('.ixfoot').textContent=summary();
 root.querySelector('#ixprogress').innerHTML=progress();
 refreshTicketView();
}
function refreshTicketView(){
 const dialog=root.querySelector('#ixdialog[open]');
 const view=dialog?.querySelector('[data-ticket-view]');
 if(!view||dialog.classList.contains('is-closing'))return;
 const ticket=rows.find(t=>t.id===view.dataset.id);
 if(!ticket)return dialog.close();
 const top=dialog.scrollTop,innerTop=dialog.querySelector('.iq-ticket')?.scrollTop,expanded=dialog.querySelector('details')?.open;
 showTicket(dialog,ticket,view.dataset.ticketView);
 if(expanded&&dialog.querySelector('details'))dialog.querySelector('details').open=true;
 dialog.scrollTop=top;
 if(innerTop)dialog.querySelector('.iq-ticket').scrollTop=innerTop;
}
function accept(data){
 snapshot=data.todos||null;todoIds=new Set(snapshot?.ids||[]);
 fixCards=data.repositories||[];rows=data.items;moduleNames=data.moduleNames||[];modules=data.modules;warning=data.warning;
 recognitionStamp=data.recognitionStamp||'';legacyRecognitionStamp=data.legacyRecognitionStamp||'';
 if(cfg&&data.activeVersion!==undefined)cfg.active=data.activeVersion;
 revision=data.revision||'';
 track();schedule();
}
async function poll(){
 if(refreshing||syncing||busy)return schedule();
 const generation=epoch;
 try{
  const data=await request(base+(revision?'?since='+encodeURIComponent(revision):''));
  if(generation!==epoch||busy||syncing||!root.querySelector('#ixrows,#fxrows'))return schedule();
  if(remoteReviews.size)void loadDecisions();
  if(!syncError)root.querySelector('#ix-sync-error')?.replaceChildren();
  if(!data.unchanged){
   accept(data);
   const select=root.querySelector('#ixfilter');
   if(select){
    const items=inScope();
    if(filter&&!items.some(t=>t.version.code===filter))filter='';
    const options=issueVersionOptions(items,filter);
    if(select.innerHTML!==options)select.innerHTML=options;
   }
   repaint();
  }
  else schedule();
 }catch(e){
  if(generation!==epoch||busy||syncing||!root.querySelector('#ixrows,#fxrows'))return;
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
document.addEventListener('visibilitychange',()=>{
 schedule(0);
 if(!document.hidden){decisionsAt=0;void loadDecisions();}
});
async function sync(){
 if(syncing||busy||!dtsConfigured)return;
 epoch++;syncing=true;attempted=true;syncError='';msg='';render();
 try{
  dtsReadSucceeded=false;
  await request(base+'/sync','POST',{});
  dtsReadSucceeded=true;
  await refresh();
  if(filter&&!inScope().some(t=>t.version.code===filter))filter='';
 }catch(error){syncError=errorHtml(error,'同步我的待处理');}
 finally{
  syncing=false;
  if(!planReview&&currentPage()==='list'){
   const modal=root.querySelector('dialog[open]');
   if(modal){
    modal.addEventListener('close',()=>{if(modal.isConnected&&!busy)render(true);},{once:true});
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
 taskDrawer.stop();
 planReview=null;
 decisionsAt=0;
 if(currentPage()==='runs'){render();void loadFixes();return;}
 fixPicked.clear();
 if(currentPage()==='list'&&!affectedIds)switchScope(['closed','ignored'].find(key=>location.hash===listHash(key))||'mine');
 if(location.hash!=='#/settings'&&dtsConfigured&&!attempted&&!affectedIds)void sync();
 else render();
 if(location.hash!=='#/settings')void loadFixes();
}
function lock(form,value){
 if(value){epoch++;refreshFeedback='';showRefreshState();}
 busy=value;
 // A fieldset locks late-arriving preview controls without overwriting
 // disabled states set by the service, environment and time validators.
 const scope=form.querySelector('#fixForm .fxscope');
 if(scope)scope.disabled=value;
 form.querySelectorAll(scope?'#fixForm .ixactions button':'button,input,textarea').forEach(el=>el.disabled=value);
}
root.addEventListener('change',async e=>{
 const input=e.target;
 if(input.id==='ir-range'){runMine=input.value==='mine';refreshRuns();return;}
 if(input.id==='ixfilter')return applyFilters();
 if(input.id==='ixcheckall'||input.dataset.pick){
  const ids=input.id==='ixcheckall'?visible().map(t=>t.id):[input.dataset.pick];
  for(const id of ids)if(input.checked)picked.add(id);else picked.delete(id);
  if(mode==='board')repaint();else checkState();return;
 }
});
root.addEventListener('submit',async e=>{
 e.preventDefault();
 if(busy)return;
 if(e.target.id==='iv-target-form')return saveTarget(e.target);
 if(e.target.id==='fixForm'&&!e.target.hidden)return launchFix(e.target);
});
function environmentField(t){
 const link=t.environmentLink;
 if(!link)return '';
 const matched=link.state==='matched',manual=link.match==='手动关联';
 const title=matched?'已关联 · '+link.name:link.state==='ambiguous'?'环境待核实':'未匹配到环境';
 const hint=matched?(manual?'手动关联':'按'+link.match+'匹配'):
  link.state==='ambiguous'?'资料有冲突或对应多个环境，请核实后选择。':'请添加环境，保存后重新匹配，或选择已有配置。';
 return `<div class="iv-environment" data-environment-link>
  <strong>${esc(title)}</strong><span>${esc(hint)}</span>
  <div class="iv-link-actions"><select aria-label="关联环境" data-link-select disabled><option>正在读取环境…</option></select>
  <button class="kc-btn quiet" type="button" data-ix="link-environment" data-id="${esc(t.id)}" disabled>保存关联</button>
  <button class="kc-btn quiet" type="button" data-ix="rematch" data-id="${esc(t.id)}" ${syncing?'disabled':''}>重新匹配</button>
  ${matched?'':'<a class="kc-btn quiet" href="/index.html?addEnvironment=1#/environments/container" target="_blank" rel="noopener noreferrer">添加环境 ↗</a>'}</div>
  <div role="status"></div><div role="alert"></div></div>`;
}
// Keep a single live form per open ticket. Upload selections and in-flight
// collection state belong to its controls and cannot be copied as strings.
const workScopes=new WeakMap();
function showTicket(dialog,t,tab='view'){
 const last=dialog.querySelector('[data-ticket-view]');
 const same=dialog.open&&last?.dataset.id===t.id;
 const focusTab=same&&dialog.querySelector('.iv-tabs')?.contains(document.activeElement);
 if(!same)taskDrawer.ticket(dialog,'<div class="iq-ticket-info"></div>');
 const pane=dialog.querySelector('.iq-ticket');
 let form=pane.querySelector('#fixForm');
 if(form||tab==='work'){
  const ready=!t.closed&&!latestFor(t)&&!blocked(t)&&!fixBusy(t.id);
  const scope=JSON.stringify([t.module.name,moduleRepos(t),t.targetBranch||t.version.branch,t.version.code,
   t.title,t.detail,t.occurredAt,categoryOf(t),recognitionStamp]);
  const link=t.environmentLink;
  const environment=JSON.stringify([link?.state,link?.type,link?.id,link?.name,link?.match]);
  const previous=workScopes.get(form);
  if(form&&(!ready||previous.scope!==scope)){
   form.remove();form=null;
  }
  if(tab==='work'&&!ready)tab='result';
  if(tab==='work'&&!form){
   pane.insertAdjacentHTML('beforeend',fixForm([t],{embedded:true}));
   form=pane.querySelector('#fixForm');
   workScopes.set(form,{scope,environment});
   void analysis.prepare(form,[t]);
  }else if(form&&previous.environment!==environment){
   previous.environment=environment;
   analysis.refresh(form.querySelector('.fxitem'),{environmentChanged:true});
  }
  if(form)form.hidden=tab!=='work';
 }
 pane.querySelector('.iq-ticket-info').innerHTML=details(t,tab);
 pane.scrollTop=0;
 if(focusTab)pane.querySelector('.iv-tabs [aria-pressed=true]')?.focus({preventScroll:true});
 const box=dialog.querySelector('[data-environment-link]');
 if(box)void fillEnvironmentChoices(box,t,pane);
}
async function fillEnvironmentChoices(box,t,pane){
 const select=box.querySelector('select'),save=box.querySelector('[data-ix=link-environment]');
 try{
  const {items}=await request(base+'/environments');
  if(!box.isConnected)return;
  select.replaceChildren(new Option('自动匹配',''));
  for(const item of items){
   const type={CONTAINER:'容器',VM:'虚机',BUILD:'构建'}[item.type];
   select.add(new Option([item.name,type,item.version,item.host].filter(Boolean).join(' · '),String(item.id)));
  }
  const link=t.environmentLink;
  select.value=pane.dataset.linkDraft??(link.match==='手动关联'?String(link.id):'');
  if(select.selectedIndex<0){
   box.querySelector('[role=alert]').textContent='环境已变更，请重新匹配。';
  }
  select.disabled=syncing;
  save.disabled=syncing||select.selectedIndex<0;
  select.onchange=()=>{pane.dataset.linkDraft=select.value;save.disabled=syncing;};
 }catch{
  select.replaceChildren(new Option('读取失败',''));
  box.querySelector('[role=alert]').textContent='无法读取环境配置，请重新匹配。';
 }
}
async function linkEnvironment(dialog,t,save){
 const box=dialog.querySelector('[data-environment-link]'),select=box.querySelector('select');
 if(save&&(select.disabled||select.selectedIndex<0))return;
 busy=true;epoch++;clearTimeout(timer);
 const message=box.querySelector('[role=status]'),error=box.querySelector('[role=alert]');
 message.textContent=save?'正在保存…':'正在匹配…';error.textContent='';
 try{
  if(save){
   const environmentId=select.value?Number(select.value):null;
   const result=await request(base+'/'+encodeURIComponent(t.id)+'/environment','POST',{environmentId});
   t.environmentLink=result.environmentLink;
   revision='';
   // Linking an environment increments localRevision and changes the displayed assessment.
   if(isLocalIssue(t))await refresh();
  }else await refresh();
  delete dialog.querySelector('.iq-ticket')?.dataset.linkDraft;
  repaint();
  const status=dialog.querySelector('[data-environment-link] [role=status]');
  if(status)status.textContent=save?'关联设置已保存。':'已按最新配置核对。';
 }catch{
  message.textContent='';
  error.textContent=save?'未能确认关联结果，请重新匹配并核对环境。':'读取最新环境失败，请稍后重试。';
 }finally{busy=false;schedule();}
}
function initialInformation(t){
 const assessed=issueInformation(t,environmentField(t));
 if(!assessed)return '';
 const {html,questions,conflicts,gaps}=assessed;
 const warn=gaps.length&&!blocked(t)&&!latestFor(t)&&!t.closed&&!t.ignored;
 return `${warn?`<p class="ixask iv-gaps"><b>资料待核对</b>　${esc(gaps.join('、'))}。可继续分析。</p>`:''}
 <section data-initial class="issue-inputs" aria-label="信息初判" style="--it-muted:var(--kc-muted)">
  <div class="issue-input-head"><h3>${kcIcon('file')}信息初判</h3>${questions.length?'<small class="issue-privacy">建议补充 '+questions.length+' 项</small>':''}</div>
  ${html}
  ${conflicts.length?`<p class="ixask"><b>资料待核实</b><br>${conflicts.map(esc).join('<br>')}</p>`:''}
  ${questions.length?`<div class="issue-input-source"><b>建议向提单人确认</b>${questions.map((q,i)=>`<div>${i+1}. ${esc(q)}</div>`).join('')}</div>`:''}
 </section>`;
}
function analysisPanel(t){
 const {business,category,images}=t.ai||{};
 const mod=working(t)&&t.job.module,kind=working(t)&&t.job.category;
 const b=!mod&&business?.result,c=!kind&&category?.result;
 const trace=(label,record)=>record?`<p>${label} · ${esc([agentModelName(record.model),record.at&&new Date(record.at).toLocaleString()].filter(Boolean).join(' · '))}<br>${esc(record.sources?.join('、'))}${record.error?'<br>推断未完成。':''}</p>${record.error?errorHtml(Error(record.error),label,{id:t.id}):''}`:`<p>${label} · 待重新推断</p>`;
 const line=(label,value)=>value?.length?`<p><b>${label}</b>　${esc(Array.isArray(value)?value.join('、'):value)}</p>`:'';
 return `<section class="ixtrace"><strong>识别记录</strong>
 ${working(t)?`<p>后台推断 · ${stages[t.job.stage]}，关闭窗口后仍会继续处理。</p>`:t.job?.stage==='interrupted'?'<p>服务重启或配置已变更，推断中断，请重新推断。</p>':''}
 ${cfg.text?cfg.enabled?mod?'<p>业务模块 · '+stages[t.job.stage]+'</p>':trace('业务模块',business):'<p>业务知识未启用</p>':'<p>文本模型已关闭，仅使用规则</p>'}
 ${cfg.text&&cfg.category?kind?'<p>问题单类型 · '+(t.job.stage==='category'?'分类中':'等待分类')+'</p>':trace('问题单类型',category):''}
 ${cfg.text&&cfg.vision?line('截图',[images?.model,images?.status||(working(t)?'处理中':'无摘要，请重新抓取')].filter(Boolean))+line('截图摘要',images?.notes):''}</section>
 ${b?`<h3>模型建议 · ${esc(b.业务)} · ${esc(b.置信度)}置信度</h3>
 ${line('子业务',b.子业务)}${line('分组',b.分组)}${line('建议路由责任人',b.建议路由责任人)}${line('命中特征',b.命中特征)}${line('判断依据',b.判断依据)}${line('备注',b.备注)}
 ${business.review?`<p class="ixask">待复核 · ${esc(b.澄清问题?.join('、')||'请核对业务归属和判断依据')}</p>`:''}`:''}
 ${c?`<hr><h3>模型分类 · ${esc(c.分类)} · ${esc(c.置信度)}置信度</h3>${line('理由',c.理由)}${line('分析依据',c.分析依据)}${line('建议方案',c.方案)}<p>模型依据来自识别时的单据和版本配置。请以当前目标分支为准。</p>`:''}`;
}
function issueTabs(t,active){
 if(!t)return '';
 const tabs=[['view','问题详情'],['result','识别结果'],['records','解决记录']];
 const run=latestFor(t),reason=!run&&blocked(t);
 if(!t.closed)tabs.push(['work',run?'当前任务':'处理问题']);
 return `<div class="iv-tabs" role="group" aria-label="问题单详情">${tabs.map(([key,label])=>
  `<button type="button" data-ix="${key}" data-id="${esc(t.id)}" aria-pressed="${active===key}"${key==='work'&&reason?' disabled title="'+esc(reason)+'"':''}>${label}</button>`).join('')}
  ${t.ignored?'':`<span class="rv-group">${reviewButton(t,'open')}
   <button type="button" class="rv-notes" data-ix="finishExperience" data-id="${esc(t.id)}">${kcIcon('book')}确认或补充经验</button></span>`}</div>`;
}
function records(t){
 const runs=fixRuns.filter(r=>r.id===t.id);
 if(!runs.length)return '<p>此问题单暂无解决记录。</p>';
 return runs.map(r=>`<button type="button" class="iv-record" data-fx="${awaitingPlan(r)?'plan':'detail'}" data-seq="${esc(r.seq)}">
  <b>${esc(fixStatus(r))}${r.superseded?' · 已替代':''}</b><span>#${esc(r.seq)}</span>
  <small>${esc([r.repo,r.branch,agentDisplayText(r.message)].filter(Boolean).join(' · '))}</small></button>`).join('');
}
function operationLog(t){
 const entries=[];
 const add=(at,label)=>{if(Number.isFinite(Date.parse(at)))entries.push({at,label});};
 if(isLocalIssue(t)){
  add(t.manualTodoAt,'新建本地问题单');
  if(t.updated!==t.manualTodoAt)add(t.updated,'编辑本地问题单');
 }else add(t.updated,'从 DTS 抓取问题单');
 for(const [key,label] of [['business','业务模块识别'],['category','问题分类']]){
  const trace=t.ai?.[key];
  if(trace)add(trace.at,label+(trace.error?'失败':'完成'));
 }
 for(const r of fixRuns.filter(r=>r.id===t.id)){
  add(r.created,'创建解决任务 #'+r.seq);
  if(r.diagnostic)add(r.diagnostic.at,'任务 #'+r.seq+' · '+[r.diagnostic.stage,r.diagnostic.reason].map(agentDisplayText).filter(Boolean).join(' · '));
 }
 entries.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
 return '<h3>操作记录</h3>'+(entries.length?'<div class="iv-log">'+entries.map(({at,label})=>
  `<div><time datetime="${esc(at)}">${esc(new Date(at).toLocaleString())}</time>${esc(label)}</div>`).join('')+'</div>':'<p>暂无操作记录。</p>');
}
function details(t,tab='view'){
 const v=t.version,m=t.module,reason=t.handled===true?'':blocked(t),run=latestFor(t),id=esc(t.id);
 const {module,category}=displayRecognition(t);
 const manual=[t.manual?.raw,t.manual?.module,t.manual?.category].filter(Boolean);
 const edit=`<button class="kc-btn" data-ix="edit" data-id="${id}" ${syncing||fixBusy(t.id)&&!canRecheck(t)?'disabled':''}>手动修正</button>`;
 const actions=t.ignored?'':t.closed?(tab==='result'?edit:''):`<div class="ixline ixactions">${edit}<button class="kc-btn" data-ix="trial" data-id="${id}">试识别</button>
  <button class="kc-btn primary" data-ix="again" data-id="${id}" ${syncing||working(t)||fixBusy(t.id)&&!canRecheck(t)?'disabled':''}>重新推断</button></div>`;
 const header=`<div class="ixline" data-ticket-view="${tab}" data-id="${id}">
  <h2 id="ixhead">${esc(t.title||t.id)}</h2>${run?runNav(run):drawerNav(t.id,false)}${issueMenu(t,true)}
  <button class="kc-btn quiet icon" data-ix="close" aria-label="关闭详情">${kcIcon('close')}</button></div>
  <p>${isLocalIssue(t)?`${id} <span class="iv-by-id">本地</span>`:`<a class="ixticket" href="https://dts-szv.clouddragon.huawei.com/DTSPortal/ticket/${encodeURIComponent(t.id)}" target="_blank" rel="noopener noreferrer">${id}</a>`}　${esc([t.status,t.handler,t.severity].filter(Boolean).join(' · '))}</p>
  ${issueTabs(t,tab)}`;
 if(tab==='work')return header;
 if(tab==='log')return header+operationLog(t);
 if(tab==='records')return header+experienceLink(t,true)+records(t)+operationLog(t);
 const common=`${recognitionChanged(run)&&awaitingPlan(run)?'<p class="ixask">识别配置已变更，请核对识别结果后在当前任务中重新分析。</p>':''}
  ${manual.length?`<p>已手动修正 · ${esc(manual.join(' / '))}</p>`:''}
  ${reason&&!working(t)?'<p class="ixask">'+esc(reason)+'</p>':''}
  ${t.warnings?.length?'<p>'+esc(t.warnings.join('、'))+'</p>':''}`;
 const repos=repoList(t,moduleRepos(t));
 if(tab==='result')return header+common+`
  ${initialInformation(t)}
  <h3>业务模块 · ${esc(working(t)&&t.job.module&&!t.manual?.module?stages[t.job.stage]:module||agentDisplayText(m.reason))}</h3>
  <p>问题类型　${esc(category||'待确认')}</p>
  ${repos}
  ${run?.repo?'<p>任务目标仓库　<b>'+esc(run.repo)+'</b></p>':''}
  ${analysisPanel(t)}
  <details><summary>版本与模块的规则匹配依据</summary>
  <p>${esc([v.stage,v.basis,t.automatic?.version?.raw].filter(Boolean).join(' · '))}</p>
  <p>${esc(agentDisplayText(m.reason))}</p>
  ${(m.candidates||[]).map(c=>'<p>'+esc([c.name,c.group,c.owner,...c.evidence].filter(Boolean).join('　'))+'</p>').join('')}
  ${m.hints?.length?'<p>辅助线索　'+esc(m.hints.join('、'))+'</p>':''}</details>`+actions;
 if(isLocalIssue(t))return header+common+`
  <h3>问题描述</h3><p style="overflow-wrap:anywhere">${esc(t.detail||'未填写')}</p>
  ${localScreenshots(t,issueDiagnostics.screenshots(t.id,t.ai?.images).text)}
  <h3>问题版本</h3><p>${esc(v.raw||'未填写')}</p>
  <h3>发生时间</h3><p>${esc(t.occurredAt||'未填写')}</p>
  <h3>发生环境</h3><p>${esc(t.environmentLink?.name||'未关联')}</p>
  <div class="ir-target">目标分支　${t.ignored?esc(targetFor(t).branch||'待确认'):targetButton(t)}</div>
  ${repos}${canEditLocal(t)?`<div class="ixline ixactions"><button class="kc-btn" data-ix="editLocal" data-id="${id}" ${syncing?'disabled':''}>编辑问题单</button></div>`:''}`;
 const images=t.ai?.images,shots=issueDiagnostics.screenshots(t.id,images);
 const field=([label,value])=>value?'<h3>'+label+'</h3><p>'+esc(value)+'</p>':'';
 return header+common+`
  <h3>问题版本 · ${esc(v.code||'待确认')}</h3><p>${esc(v.raw||'无版本字段')}　${esc(v.source)}</p>
  <p>建议分支　<b>${esc(v.branch||'待确认')}</b></p><div class="ir-target">目标分支　${t.closed||t.ignored?esc(targetFor(t).branch||'待确认'):targetButton(t)}</div>
  ${repos}
  ${[['特性',t.feature],['详细描述',t.detail]].map(field).join('')}
  <h3>截图摘要</h3>${shots.html||'<p>'+esc(shots.text||images?.status||'暂无截图摘要')+'</p>'}
  ${[['方案设计',t.solution],['评论',t.comments],['MR 关联仓库',t.projects?.join('、')],['抓取时间',t.updated&&new Date(t.updated).toLocaleString()]].map(field).join('')}`+actions;
}
// Keep the revision from the moment the editor opened, even if polling
// refreshes the list before the user finishes typing.
let localDraft;
async function openLocal(d,ticket){
 localDraft=ticket;
 d.innerHTML=localEditor(ticket,[],kcIcon);
 bindLocalPictures(d,ticket,kcIcon);
 d.oncancel=e=>{if(busy)e.preventDefault();};
 if(!d.open)d.showModal();
 d.scrollTop=0;
 d.querySelector('#ix-local-title').focus();
 const select=d.querySelector('#ix-local-env');
 select.disabled=true;
 try{
  const {items}=await request(base+'/environments');
  if(!select.isConnected)return;
  select.innerHTML=localEnvironmentOptions(ticket,items);
  select.disabled=busy;
 }catch{
  if(select.isConnected)d.querySelector('#ixerr').textContent='环境列表读取失败，仍可保留当前选择并保存。';
 }
}
async function saveLocal(d){
 const ticket=localDraft,body=readLocal(d,ticket);
 if(!body)return;
 const error=d.querySelector('#ixerr'),select=d.querySelector('#ix-local-env');
 lock(d,true);select.disabled=true;
 error.textContent='正在保存…';
 try{
  const {item}=await request(base+'/local'+(ticket?'/'+ticket.id:''),ticket?'PUT':'POST',body);
  try{await refresh();}
  catch{
   // A failed list refresh must not invite a second creation.
   rows=[item,...rows.filter(t=>t.id!==item.id)];
   if(developer(item))todoIds.add(item.id);
   else todoIds.delete(item.id);
   warning='问题单已保存，列表刷新失败，请刷新列表确认最新状态。';
   revision='';track();
  }
  if(!ticket){
   affectedIds=null;priorList=null;switchScope('mine');clearFilters();picked.clear();batch=false;
  }else if(!visible().length)clearFilters();
  msg=item.id+' 已保存到本地。';
  localDraft=undefined;
  d.close();render();
 }catch(e){
  error.innerHTML=errorHtml(e,ticket?'编辑问题单':'新建问题单',{id:ticket?.id});
 }finally{lock(d,false);select.disabled=false;}
}
function fetchDialog(){
 return `<h2 id="ixhead">抓取问题单</h2>${dtsConfigured?`<p>输入 DTS 单号，用换行、空格或逗号分隔，最多 20 个。仅开发人员修改节点进入待处理。解决任务归档后，问题单才会进入已处理。已忽略的单据不会自动恢复。</p>
 <textarea id="ixids" aria-label="DTS 单号" rows="5" placeholder="DTS…"></textarea><div id="ixerr" role="alert"></div>`:`<p>请先在 <a href="/index.html#/home/settings">配置中心</a> 中配置 DTS Token。</p>`}
 <div class="ixline"><button class="kc-btn" data-ix="close">取消</button>${dtsConfigured?'<button class="kc-btn primary" data-ix="go">开始抓取</button>':''}</div>`;
}
async function runFetch(dialog){
 const ids=[...new Set(dialog.querySelector('#ixids').value.trim().toUpperCase().split(/[\s,，]+/))];
 const note=dialog.querySelector('#ixerr');
 if(ids.length>20||!ids.every(id=>/^DTS\d{5,24}$/.test(id)))return note.innerHTML=issueDiagnostics.validation('请输入 1 至 20 个有效的 DTS 单号，每个单号由 DTS 和 5 至 24 位数字组成。',{action:'按单号抓取'});
 lock(dialog,true);note.textContent='正在抓取 '+ids.length+' 张问题单…';
 try{
  dtsReadSucceeded=false;
  const data=await request(base+'/fetch','POST',{ids});
  dtsReadSucceeded=data.items.length>0;
  const updated=new Set(data.items.map(t=>t.id));
  if(!updated.size&&data.errors.length){
   note.innerHTML=data.errors.map(e=>errorHtml(Error(e.message),'按单号抓取',{id:e.id})).join('');return;
  }
  try{await refresh();}
  catch{
   rows=[...data.items,...rows.filter(t=>!updated.has(t.id))];
   for(const t of data.items){
    if(!developer(t))todoIds.delete(t.id);
    else todoIds.add(t.id);
   }
   warning='抓取已完成，列表刷新失败，请刷新页面确认最新状态';revision='';track();
  }
  const added=rows.filter(t=>updated.has(t.id)),pending=added.filter(inTodo).length;
  const closed=added.filter(inClosed).length,ignored=added.filter(t=>t.ignored).length;
  const cancelled=added.filter(t=>!t.ignored&&!inClosed(t)&&t.cancelled).length,other=added.length-pending-closed-ignored-cancelled;
  affectedIds=null;priorList=null;switchScope(pending?'mine':closed?'closed':ignored?'ignored':'mine');clearFilters();picked.clear();batch=false;
  msg=['成功抓取 '+updated.size+' 单','待处理 '+pending+' 单',closed?'已处理 '+closed+' 单':'',
   ignored?'已忽略 '+ignored+' 单':'',cancelled?'撤销或作废 '+cancelled+' 单':'',other?'其他状态 '+other+' 单':'',
   data.errors.length?'失败 '+data.errors.length+' 单':''].filter(Boolean).join(' · ');
  fetchProblems=data.errors.map(e=>errorHtml(Error(e.message),'按单号抓取',{id:e.id})).join('');
  dialog.close();render();
 }catch(error){note.innerHTML=errorHtml(error,'按单号抓取');}
 finally{lock(dialog,false);}
}
async function moveIssues(dialog,targets,ignored){
 if(!targets.length)return;
 const ids=targets.map(t=>t.id);
 busy=true;epoch++;clearTimeout(timer);
 try{
  await request(base+'/ignore','POST',{ids,ignored});
  // Keep the successful write visible if the follow-up read fails.
  for(const ticket of targets){
   if(ignored){
    ticket.restoreScope=inClosed(ticket)?'closed':inTodo(ticket)?'mine':'none';
    todoIds.delete(ticket.id);
   }else if(ticket.restoreScope==='mine')todoIds.add(ticket.id);
   ticket.ignored=ignored;
  }
  picked.clear();batch=false;fetchProblems='';revision='';
  if(dialog.open)dialog.close();
  try{await refresh();}
  catch{warning='操作已保存，列表刷新失败，请刷新页面确认最新状态。';}
  const restored=rows.find(t=>t.id===ids[0]);
  const destination=restored&&inClosed(restored)?'已处理':restored&&inTodo(restored)?'待处理':'暂不列入';
  msg=ignored?'已移至「已忽略」 '+ids.length+' 单，可随时恢复。':'已恢复 '+ids[0]+' · '+destination;
  render();
 }catch(error){
  const feedback=errorHtml(error,ignored?'移至已忽略':'恢复问题单');
  if(dialog.open){
   dialog.querySelector('[data-move-error]')?.remove();
   dialog.insertAdjacentHTML('afterbegin','<div data-move-error>'+feedback+'</div>');
   dialog.scrollTop=0;
  }else{refreshFeedback=feedback;showRefreshState();}
 }finally{busy=false;schedule();}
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
  const [data,renew]=await Promise.all([request(base),readDtsRefresh()]);
  if(!current())return;
  if(renew){
   refreshStatus=renew;
   if(typeof renew.configured==='boolean')dtsConfigured=renew.configured;
   if(!dtsConfigured)dtsReadSucceeded=false;
  }
  const changed=JSON.stringify(data.todos?.ids)!==JSON.stringify(snapshot?.ids)||
   data.items.length!==rows.length||data.items.some((t,i)=>JSON.stringify(t)!==JSON.stringify(rows[i]));
  accept(data);
  decisionsAt=0;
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
 dtsReadSucceeded=success>0;
 msg='已重新抓取 '+success+' 单';
 fetchProblems=failures.join('');
 try{await refresh();}catch{warning='请刷新列表确认抓取结果';}
 lock(d,false);d.close();render();
}
async function change(d,key,ticket){
 const error=d.querySelector('#ixerr');
 const checked=id=>d.querySelector('#'+id).checked;
 const closedRemoval=d.querySelector('[data-closed-removal]');
 if(closedRemoval){
  const current=new Set(rows.filter(inClosed).map(t=>t.id));
  if(d.dataset.targets.split(',').some(id=>!current.has(id)||fixBusy(id))){
   error.textContent='问题单状态已变化，请重新选择要删除的记录。';
   return;
  }
 }
 let path,method,payload,message;
 if(key==='drop'){
  payload={ids:d.dataset.targets.split(',')};
  path='/remove';method='POST';message='已删除 '+payload.ids.length+' 条本地记录';
 }else if(key==='delete'){
  path='/'+ticket.id;method='DELETE';message='已删除本地记录';
 }else if(key==='apply'){
  path='/'+ticket.id+'/correction';method='PUT';message='识别结果已更新';
  payload={raw:d.querySelector('#ixraw').value.trim(),module:d.querySelector('#ixmodule').value.trim()};
  const category=d.querySelector('#ixcategory-manual').value;
  if(category||ticket.manual?.category)payload.category=category;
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
  const response=await request(base+path+(closedRemoval?'?scope=closed':''),method,payload);
  if(response.queued)message='已提交后台推断 '+payload.ids.length+' 单';
  msg=message;
  if(key==='drop'||key==='run'&&d.dataset.batch==='yes')for(const id of payload.ids)picked.delete(id);
  if(key==='drop'||key==='delete'){
   const removed=new Set(key==='drop'?payload.ids:[ticket.id]);
   rows=rows.filter(t=>!removed.has(t.id));
   for(const id of removed){
    ++reviewVersion;
    remoteReviews.delete(id);
    reviewPhases.delete(id);
    openRetrospective.forget?.(id);
   }
  }
  try{await refresh();}catch{warning='操作已完成，列表刷新失败，请刷新页面';}
  if(!visible().length)clearFilters();
  d.close();render();
 }catch(e){error.innerHTML=errorHtml(e,({drop:'删除本地记录',delete:'删除本地记录',apply:'手动修正',run:'重新推断'})[key],{id:ticket?.id});}
 finally{lock(d,false);}
}
root.addEventListener('click',e=>{
 const button=e.target.closest('[data-ix]');
 if(!button||busy)return;
 const key=button.dataset.ix,d=root.querySelector('#ixdialog');
 if(key==='settings'||key==='back'){location.hash=key==='settings'?'#/settings':listHash(scope);return;}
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
 if(key==='unaffected'){
  affectedIds=null;
  switchScope(priorList?.scope||'mine');
  if(priorList)({query,filter,state,mode}=priorList);
  priorList=null;render();return;
 }
 if(['mine','closed','ignored','sync'].includes(key)){
  affectedIds=null;priorList=null;
  switchScope(key==='sync'?'mine':key);
  if(key==='sync'){clearFilters();return void sync()}
  render();root.querySelector('#iq-links-list [aria-pressed=true]')?.focus({preventScroll:true});return;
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
 if(key==='close'){
  if(isDetailDrawer(d))return void dismissDetail(d);
  d.close();if(!syncing)render();return;
 }
 if(syncing&&!['view','result','records','log','version','newLocal','saveLocal','retrospective','finishExperience'].includes(key))return;
 if(key==='refresh')return void refreshList();
 if(key==='dismiss-refresh'){refreshFeedback='';showRefreshState();return;}
 if(key==='clear'){picked.clear();batch=false;repaint();return;}
 if(key==='pull')return void refetch(d);
 if(key==='go')return void runFetch(d);
 const ticket=rows.find(t=>t.id===button.dataset.id);
 if(ticket&&(key==='link-environment'||key==='rematch'))return void linkEnvironment(d,ticket,key==='link-environment');
 if(key==='ignore'||key==='restore')return void moveIssues(d,button.dataset.bulk?selectedRows():ticket?[ticket]:[],key==='ignore');
 if(key==='target'&&ticket)return openTarget(ticket);
 if(key==='version'&&ticket)d.innerHTML=versionDetails(ticket,targetFor(ticket).branch);
 if(['delete','drop','apply','run'].includes(key))return void change(d,key,ticket);
 if((key==='retrospective'||key==='finishExperience')&&ticket)return void reviewExperience(ticket,button);
 if(key==='newLocal'||key==='editLocal'&&canEditLocal(ticket))return void openLocal(d,ticket);
 if(key==='saveLocal')return void saveLocal(d);
 if(key==='fetch')d.innerHTML=fetchDialog();
 if(key==='trial'&&ticket){
  recognition.go('test',ticket.id);d.close();location.hash='#/settings';return;
 }
 if(['view','result','records','log','work'].includes(key)&&ticket){
  if(button.getAttribute('aria-pressed')==='true')return;
  const reviewing=!!planReview;
  planReview=null;
  if(key==='work'){
   const run=latestFor(ticket);
   if(run)return awaitingPlan(run)?openPlan(run):showFixDetail(run);
  }
  showTicket(d,ticket,key);
  if(reviewing)void loadFixes();
 }
 const actions=(id,text)=>`<div id="ixerr" role="alert"></div><div class="ixline ixactions"><button class="kc-btn" data-ix="close">取消</button><button class="kc-btn primary" data-ix="${id}" data-id="${esc(ticket?.id||'')}">${text}</button></div>`;
 if(scope==='closed'&&(key==='remove'||key==='discard')){
  const chosen=key==='remove'?rows.filter(t=>t.id===button.dataset.id&&inClosed(t)):selectedRows();
  if(!chosen.length)return;
  const locked=chosen.filter(t=>fixBusy(t.id));
  d.innerHTML=locked.length?`<h2 id="ixhead">删除本地记录</h2><p>以下单据有关联任务、正在处理或需要核对。请取消勾选后再操作。</p>
   ${capture(d,locked)}<button class="kc-btn" data-ix="close">关闭</button>`:
   `<h2 id="ixhead" data-closed-removal>删除 ${chosen.length} 单的本地记录？</h2>
   <p>将删除本地问题单、手动修正、手动复盘及手动录入的经验，并停止相关推断。DTS 原单和历史解决任务会保留。</p>
   ${capture(d,chosen)}${actions(key==='remove'?'delete':'drop','确认删除')}`;
 }else if(key==='discard'||key==='reload'||key==='refetch'){
  const chosen=ticket?[ticket]:selectedRows(),remove=key==='discard';
  if(!remove&&chosen.some(isLocalIssue))return;
  const targets=chosen.filter(t=>!fixBusy(t.id)&&(remove||!working(t)));
  const skipped=chosen.length-targets.length;
  if(!targets.length)return root.querySelector('.ixfoot').textContent='所选单据正在处理或已有关联任务，请先核对进度';
  const removal=targets.some(isLocalIssue)?'将清除选中单据的本地记录和手动修正，并停止相关推断。自建问题单删除后无法通过 DTS 同步找回。':'将清除选中单据的本地记录和手动修正，并停止相关推断。DTS 原单不受影响，仍属待处理的单据下次同步时会重新出现。';
  d.innerHTML=`<h2 id="ixhead">${remove?'删除本地记录':'从 DTS 重新抓取'} · ${targets.length} 单</h2>
   <p>${remove?removal:'更新单据资料并重新推断，保留手动修正。'}${skipped?' 跳过 '+skipped+' 单（正在处理或有关联任务）。':''}</p>
   ${capture(d,targets)}${actions(remove?'drop':'pull',remove?'确认删除':'确认抓取')}`;
 }
 else if(key==='remove')d.innerHTML=`<h2 id="ixhead">删除本地记录？</h2><p>${esc(ticket.id)} · ${esc(ticket.title)}</p><p>同时清除本地修正。${isLocalIssue(ticket)?'自建问题单删除后无法通过 DTS 同步找回。':'DTS 原单不受影响。仍在你名下的待处理单会在下次同步时重新出现。'}</p>${actions('delete','确认删除')}`;
 if(key==='edit'){
  const auto={...result(ticket.automatic||ticket),title:ticket.title};
  d.innerHTML=`<h2 id="ixhead">编辑识别结果</h2><p>${esc(ticket.id)} · ${esc(auto.title)}</p>
  <div class="ixedit"><label>问题版本<input id="ixraw" maxlength="160" value="${esc(ticket.manual?.raw||'')}" placeholder="${esc(auto.v.raw)}"></label>
  <small>自动推断 · ${esc(auto.v.raw)}　${auto.v.code}</small>
  <p id="ixpreview"></p>
  <label>业务模块<input id="ixmodule" list="ixoptions" maxlength="80" value="${esc(ticket.manual?.module||'')}" placeholder="${esc(auto.m.name||'选择或输入模块')}"></label>
  <datalist id="ixoptions">${moduleNames.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist>
  <small>自动推断 · ${esc(auto.m.name||'待复核')}</small>
  <label>问题类型<select id="ixcategory-manual"><option value="">自动推断 · ${esc(ticket.ai?.category?.result?.分类||'待确认')}</option>
   ${issueCategories.map(c=>`<option ${ticket.manual?.category===c?'selected':''}>${esc(c)}</option>`).join('')}</select></label>
  <p>留空的字段使用自动推断结果。手动修正仅在本地生效。</p></div>${actions('apply','保存修正')}`;
  const input=d.querySelector('#ixraw');
  input.oninput=()=>{
   const raw=input.value.trim(),v=!raw?auto.v:isLocalIssue(ticket)?localVersion(raw,cfg.active):version(raw,'',cfg.active);
   d.querySelector('#ixpreview').textContent=v.code?v.code+' · 建议分支 '+v.branch:isLocalIssue(ticket)?'可填写如 27B 的简写或完整版本。':'请填写完整版本，例如 MAE-MIE V100R027C10B041';
   d.querySelector('[data-ix=apply]').disabled=!!input.value.trim()&&!v.code;};
  input.oninput();
 }
 if(key==='again'||key==='all'||key==='picked'){
  const chosen=ticket?[ticket]:key==='picked'?selectedRows():visible();
  const targets=chosen.filter(t=>!working(t)&&(!fixBusy(t.id)||canRecheck(t)));
  if(!targets.length)return root.querySelector('.ixfoot').textContent='当前没有可推断的问题单，正在处理的单据会自动跳过';
  const skipped=chosen.length-targets.length;
  const names=capture(d,targets);
  d.dataset.batch=key==='picked'?'yes':'no';
  const auto=ticket&&{...result(ticket.automatic||ticket),title:ticket.title};
  d.innerHTML=`<h2 id="ixhead">重新推断${ticket?'':' · '+targets.length+' 单'}</h2><p>使用已抓取的单据、当前版本规则和知识配置，不重新请求 DTS。${skipped?' 已跳过 '+skipped+' 单（正在处理或有关联任务）。':''}</p>${key==='picked'?names:''}
  ${ticket?`<p>${esc(ticket.id)} · ${esc(auto.title)}</p><p>自动结果　${auto.v.code} · ${esc(auto.m.name||'待复核')}</p>`:''}
  <div class="ixedit"><label><input type="checkbox" id="ixv" checked> 问题版本与建议分支</label><label><input type="checkbox" id="ixm" ${cfg.enabled?'checked':'disabled'}> 业务模块${cfg.enabled?'':'（模块匹配已关闭）'}</label>
  <label><input type="checkbox" id="ixcategory" ${cfg.text&&cfg.category?'checked':'disabled'}> 问题单类型</label><small>${cfg.text?esc(agentModelName(modelNames.text)||'Agent')+' · 复用已保存的截图摘要，更新截图请重新抓取':'仅规则扫描'} · 版本始终按规则解析</small>
  <label><input type="checkbox" id="ixoverride"> 覆盖所选字段的手动修正</label></div>${actions('run','确认推断')}`;
 }
 d.oncancel=e=>{if(busy)e.preventDefault();};
 if(!d.open)d.showModal();
 d.scrollTop=0;
});
async function start(){
 root.textContent='正在读取问题单…';
 try{
  const [settings,status,kb,renew]=await Promise.all([request(base+'/settings'),request('/api/auto-ut/dts-settings'),request('/api/knowledge').catch(()=>null),readDtsRefresh(),refresh()]);
  modelNames=settings.modelNames||{};cfg=settings;dtsConfigured=renew?.configured??status.configured;
  refreshStatus=renew;
  if(!dtsConfigured)dtsReadSucceeded=false;
  if(!kb)warning='知识中心读取失败，请刷新后再配置知识文档';
  const folders=new Map(kb?.folders.map(f=>[f.id,f.name]));
  docs=(kb?.documents||[]).filter(d=>d.status==='ready'&&/\.(md|txt)$/i.test(d.name)).map(d=>({...d,folder:folders.get(d.folderId)}));
  recognition.reset();showPage();
 }catch(error){root.innerHTML='<div class="kc ix">'+errorHtml(error,'读取问题单')+'</div><p class="ixnote"><a href="/index.html#/home/tools">返回工具中心</a> · <a href="">重试</a></p>';}
}
window.addEventListener('hashchange',()=>{if(cfg&&!busy)showPage();});
window.addEventListener('pageshow',e=>{if(e.persisted&&!busy)void start();});
void start();
