// Shared by the issue table and its progress board. The controller owns selection and I/O.
import {isLocalIssue} from './issue-id.js';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icons={
 list:'<path d="M8 5h13M8 12h13M8 19h13M3 5h.2M3 12h.2M3 19h.2" stroke-width="2"/>',
 board:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
 chevron:'<path d="m9 6 6 6-6 6"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
 check:'<path d="m5 12 4 4L19 6"/>',
 layers:'<path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>',
 close:'<path d="m6 6 12 12M6 18 18 6"/>'
};
const icon=name=>`<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`;

const scopes={mine:'待处理',closed:'已处理',ignored:'已忽略'};
export function issueScopes({scope,mine,closed,ignored=0}){
 const counts={mine,closed,ignored};
 return Object.entries(scopes).map(([key,label])=>
  `<button type="button" data-ix="${key}" aria-pressed="${scope===key}">${label}<span>${esc(counts[key])}</span></button>`).join('');
}

export function issueHead({scope='mine',mode='list',sync}){
 return `<div class="ixline todo-head">
  <strong class="iv-scope-title">${scopes[scope]||'受影响的问题单'}</strong>
  <span role="status" class="iv-synced">${esc(sync)}</span>
  ${scope==='closed'||scope==='ignored'?'<button type="button" class="kc-btn quiet iv-back" data-ix="mine">返回待处理</button>':
   `<div class="iv-views" role="group" aria-label="问题单视图">${[['list','列表'],['board','进度看板']].map(([key,title])=>
    `<button type="button" data-ix="mode" data-mode="${key}" aria-pressed="${mode===key}">${icon(key)}${title}</button>`).join('')}</div>`}
 </div>`;
}

export function issueDtsBadge(t){
 if(isLocalIssue(t))return '<span class="iv-by-id">本地</span>';
 const status=t.status||t.statusCode||'状态未知';
 const prefix=/^DTS/i.test(status)?'':'<span class="iv-prefix">DTS</span> ';
 return `<span class="iv-dts-state">${prefix}${esc(status)}</span>`;
}

export function issueClosedCells(t,menu=''){
 const label=t.handled?'本地已处理':t.experience||'待核实',tone=label==='待确认'?'warm':label==='已确认'?'good':'plain';
 const next=label==='待确认'?'确认经验':label==='待合入'?'核对 MR':'查看经验';
 const link=t.experience?`<a class="iv-experience" href="/knowledge.html#experience?id=${encodeURIComponent(t.id)}">${next}</a>`:'';
 return `<td><span class="iv-tag iv-${tone}">${esc(label)}</span></td>
  <td class="ixops"><div>${link}
   ${menu&&link?'':`<button type="button" data-ix="records" data-id="${esc(t.id)}" ${link?'class="iv-records" aria-label="查看解决记录" title="查看解决记录"':''}>${link?icon('clock'):'解决记录'}</button>`}${menu}
  </div></td>`;
}

const states=[
 ['','全部'],['check','待复核'],['ready','可分析'],['plan','待审方案'],['auto','处理中'],
 ['error','异常'],['hold','已暂缓'],['mr','已提 MR']
];
const option=(value,text,selected)=>`<option value="${esc(value)}"${value===selected?' selected':''}>${esc(text)}</option>`;
export function issueVersionOptions(rows,filter=''){
 const versions=[...new Set(rows.map(t=>t.version?.code).filter(Boolean))].sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
 return '<option value="">问题版本</option>'+versions.map(v=>option(v,v,filter)).join('');
}
export function issueFilters({rows,query='',filter=''}){
 return `<input type="search" aria-label="搜索问题单" id="ixquery" placeholder="搜索单号、标题、分支或模块" value="${esc(query)}">
  <select id="ixfilter" aria-label="按问题版本筛选">${issueVersionOptions(rows,filter)}</select>`;
}
export function issueStates(items,state,latest,blocked){
 const counts=new Map([['',items.length]]);
 for(const item of items){
  const stage=issueStage(item,latest(item),blocked(item));
  const key=['identifying','analysis','running'].includes(stage)?'auto':['failed','verify'].includes(stage)?'error':stage;
  counts.set(key,(counts.get(key)||0)+1);
 }
 return states.map(([key,title])=>`<button type="button" data-state="${key}" aria-pressed="${key===state}">${title} <b>${counts.get(key)||0}</b></button>`).join('');
}

const activeJobs=['queued','enriching','module','category'];
export function issueStage(t,latest,blocked){
 switch(latest?.state){
  case '排队中':return latest.discussion?.canStop||latest.step!==4&&latest.review&&(!latest.plan||latest.message==='等待重新分析')?'analysis':'running';
  case '分析中':return 'analysis';
  case '待确认':return 'plan';
  case '等待补充':
  case '已暂缓':return 'hold';
  case '执行中':return 'running';
  case 'UT 失败':
  case '失败':
  case '已中断':return 'failed';
  case '待核对':return 'verify';
  case '已合入':
  case '已创建 MR':return 'mr';
 }
 if(activeJobs.includes(t.job?.stage))return 'identifying';
 return blocked||t.fixBlocked||t.review?'check':'ready';
}

export function issueStateMatches(t,latest,state,blocked){
 if(!state)return true;
 const stage=issueStage(t,latest,blocked);
 if(state==='error')return stage==='failed'||stage==='verify';
 return state==='auto'?['identifying','analysis','running'].includes(stage):stage===state;
}

function shortVersion(v){
 return [v?.code,v?.spc,v?.build].filter(Boolean).join(' · ')||'待确认';
}
export function versionButton(t){
 const text=shortVersion(t.version),[series,...build]=text.split(' · ');
 return `<button type="button" class="iv-version" data-ix="version" data-id="${esc(t.id)}" aria-haspopup="dialog"
  aria-label="查看问题版本 ${esc(text)} 的详情" title="${esc(t.version?.raw||'待确认')}">
  <b>${esc(series)}</b>${build.length?`<span>·</span>${esc(build.join(' · '))}`:''}${icon('chevron')}</button>`;
}

export function versionDetails(t,target=t.targetBranch||t.version?.branch){
 const v=t.version??{},manual=!!t.manual?.raw||v.source==='手动修正';
 const local=isLocalIssue(t);
 const source=manual?'手动修正':local?'本地填写':v.source==='sProdBNoName'?'DTS 的 B 版本字段':v.source==='sProdCNoName'?'DTS 的 C 版本字段':'—';
 const rule=!v.code?(local?'可在「编辑问题单」中补充版本，也可手动选择目标分支。':'版本信息不足，请核对 DTS 原单。'):v.inDev?
  v.code+' 是当前在研版本，建议在 master 上修复。':v.code+' 属于维护版本，建议使用对应的维护分支。';
 const fields=[['产品',v.product],[local?'问题版本':'完整版本',v.raw],['版本阶段',v.stage],['数据来源',source],['推断依据',v.basis]];
 if(manual)fields.push([local?'本地原值':'DTS 原值',t.automatic?.version?.raw||t.b||t.c]);
 return `<div class="iv-version-info">
  <div class="ixline"><h2 id="ixhead">问题版本</h2><button type="button" class="kc-btn quiet icon" data-ix="close" aria-label="关闭">${icon('close')}</button></div>
  <div class="ixline"><strong>${esc(shortVersion(v))}</strong><span class="iv-tag iv-${v.inDev?'good':'plain'}">${v.code?(v.inDev?'在研':'维护'):'待确认'}</span></div>
  <dl>${fields.map(([name,value])=>`<dt>${name}</dt><dd>${esc(value||'—')}</dd>`).join('')}</dl>
  <section><h3>${icon('layers')}系统建议的目标分支</h3>
   ${v.branch?`<code>${esc(v.branch)}</code>`:''}<p>${esc(rule)}</p>
   ${target&&target!==v.branch?`<p>实际目标分支　<code>${esc(target)}</code></p>`:''}
  </section>
  <div class="ixline ixactions"><button type="button" class="kc-btn" data-ix="close">关闭</button></div>
 </div>`;
}

const lanes=['识别与分析','审阅方案','修复与验证','已提 MR'];
const stageInfo={
 check:[0,'待复核','warm'],ready:[0,'可分析','plain'],identifying:[0,'识别中','live'],analysis:[0,'分析中','live'],
 plan:[1,'待审方案','warm'],hold:[1,'已暂缓','plain'],running:[2,'修复中','live'],
 failed:[2,'失败','error'],verify:[2,'MR 待核对','warm'],mr:[3,'已提 MR','good']
};
export function waitingForLogProduct(run){
 const job=run?.osmu;
 return !!(job?.pending&&job.jobId&&!job.product&&job.products?.length>1);
}
export function issueLogStage(run){
 if(waitingForLogProduct(run))return '待选择日志产品';
 return run.osmu.jobId&&!run.osmu.queued?'采集中':'等待采集';
}
function stageLabel(stage,run,fallback){
 if(run?.osmu?.pending)return issueLogStage(run);
 if(run?.state==='等待补充')return '等待补充';
 if(run?.state==='已合入')return '已合入';
 if(stage==='running'&&run.step===4&&run.iid&&run.mrRecovery?.attempts>0)return '自动核对';
 if(run?.state==='排队中')return '排队中';
 if(stage==='running'&&run.step===4&&run.iid)return '配置 MR';
 if(stage==='running')return ['拉取中','修复中','验证中','提交中','创建 MR'][run.step]||fallback;
 if(stage==='failed')return run.state==='UT 失败'?'验证失败':run.state;
 return fallback;
}

export function issueBadge(stage,run){
 const [,label,tone]=stageInfo[stage];
 return `<span class="iv-tag iv-${tone}">${esc(stageLabel(stage,run,label))}</span>`;
}

// Count the same facts shown in 信息初判, independently of routing and automation.
const informationFields=['发生环境','发生时间','问题描述','复现条件','影响范围','详情文本','详情截图'];
function assessment(t){
 const info=t.ai?.category?.result?.信息初判??t.information;
 if(!info||activeJobs.includes(t.job?.stage))return null;
 const linked=t.environmentLink?.state==='matched'&&info.发生环境?.状态!=='待核实';
 const rows=informationFields.map(name=>{
  const fact=info[name],picture=name==='详情截图';
  const matched=name==='发生环境'&&linked&&(!fact?.状态||fact.状态==='未提供');
  const status=matched?'已提供':fact?.状态||(picture&&t.hasScreenshots===false?'未提供':'未评估');
  const optional=picture&&status==='未提供',complete=status==='已提供'||status==='清晰';
  const tone=optional||status==='未评估'?'plain':complete?'good':status==='部分清晰'?'warm':'error';
  return {name,status,reason:matched?'':fact?.说明,optional,complete,tone};
 });
 const counted=rows.filter(row=>!row.optional);
 const gaps=counted.filter(row=>!row.complete);
 const total=counted.length,done=total-gaps.length;
 const unknown=gaps.filter(row=>row.status==='未评估').length;
 const percent=total>unknown?Math.round(100*done/total):null;
 const tone=percent===null?'plain':percent===100?'good':percent<50?'error':'warm';
 const label=percent===null?'待评估':percent+'%';
 const attrs=`data-completeness="${tone}" style="--complete:${percent??0}%"`;
 const summary=[`${done}/${total} 项已提供或清晰`,unknown&&`${unknown} 项未评估`,total<rows.length&&'无截图不计入'].filter(Boolean).join(' · ');
 return {info,linked,rows,gaps,label,attrs,summary};
}
export function issueCompletenessLink(t){
 if(t.closed||t.ignored)return '';
 const result=assessment(t);
 if(!result)return '';
 const {label,attrs,summary,gaps}=result;
 const tip=[summary,...gaps.map(row=>row.name+' · '+row.status),'查看识别结果'].join('\n');
 return `<button type="button" class="iv-completeness" ${attrs} data-ix="result" data-id="${esc(t.id)}"
  title="${esc(tip)}" aria-label="资料完整度 ${label}，${esc(summary)}，查看识别结果">完整度 ${label}</button>`;
}
export function issueInformation(t,environmentHtml=''){
 const result=assessment(t);
 if(!result)return null;
 const {info,linked,rows,gaps,label,attrs,summary}=result;
 const conflicts=Array.isArray(info.资料矛盾)?info.资料矛盾:[];
 const questions=Array.isArray(info.建议补充)?info.建议补充.filter(q=>!linked||q!=='请确认问题发生时所用的环境。'):[];
 const html=`<div class="iv-completeness-summary"><strong class="iv-completeness" ${attrs}>资料完整度 ${label}</strong>${esc(summary)}</div>
  <dl>${rows.map(({name,status,reason,tone})=>
   `<dt>${esc(name)}</dt><dd><b data-completeness="${tone}">${esc(status)}</b>　${esc(reason)}${name==='发生环境'?environmentHtml:''}</dd>`).join('')}</dl>`;
 return {html,questions,conflicts,gaps:gaps.map(row=>row.name)};
}

export function issueBoard(rows,{latest,blocked,action,target,picked,batch,repo}){
 if(!rows.length)return '<div class="iv-empty"><b>没有符合条件的问题单</b><button type="button" class="kc-btn quiet" data-ix="reset">清除筛选</button></div>';
 const columns=lanes.map(()=>[]);
 for(const t of rows){
  const run=latest(t),stage=issueStage(t,run,blocked(t));
  const [lane]=stageInfo[stage];
  const failedAnalysis=stage==='failed'&&(run.diagnostic?.code==='ANALYSIS_FAILED'||run.review&&!run.plan&&run.step<2);
  const repository=run?.repo||repo?.(t,run)||'待选仓库';
  const names=run?.repositories||(!run&&t.module?.repositories?.map(item=>item.name));
  const selected=picked.has(t.id);
  columns[failedAnalysis||run?.state==='等待补充'?0:lane].push(`<article class="iv-card${selected?' ixselected':''}" data-row="${esc(t.id)}">
   <div class="iv-card-body">
    ${batch||picked.size?`<input type="checkbox" class="ixpick" data-pick="${esc(t.id)}" aria-label="选择 ${esc(t.id)}"${selected?' checked':''}>`:''}
    <button type="button" data-ix="view" data-id="${esc(t.id)}">
     <span class="iv-card-top"><span>${esc(t.id)}${isLocalIssue(t)?' <span class="iv-by-id">本地</span>':''}</span>${issueBadge(stage,run)}</span>
     <strong>${esc(t.title||'无标题')}</strong>
     <span class="iv-meta">${esc(t.module?.name||'归属不明')}<i></i>${esc(shortVersion(t.version))}</span>
    </button>
   </div>
   <div class="iv-card-branch">${target(t)}</div>
   <div class="iv-card-foot"><span title="${esc(names?.length?names.join('、'):repository)}">${esc(repository)}</span>${action(t)}</div>
  </article>`);
 }
 return columns.map((cards,i)=>`<section>
  <h3>${lanes[i]}<span class="kc-count">${cards.length}</span></h3>
  ${cards.join('')||'<div class="iv-none">暂无单据</div>'}
 </section>`).join('');
}
