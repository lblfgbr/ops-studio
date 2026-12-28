import {agentDisplayText} from './agent-display.js';
import {isLocalIssue,validIssueId} from './issue-id.js';
import appMetadata from '../../package.json' with {type:'json'};

// Compact diagnostics never include ticket text or notes. The separate, editable
// report below explicitly selects the four analysis fields for sharing.
const appTitle='【Ops Studio V'+appMetadata.version+' · 问题单自动化】';
const copyIcon='<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h1"/></svg>';
const escapeText=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const count=n=>Number.isSafeInteger(n)&&n>=0;
const codes=['UT_CASE_FAILED','UT_CHECK_FAILED','TASK_INTERRUPTED','MR_RESULT_UNKNOWN','CHECKOUT_FAILED','ANALYSIS_FAILED','REPAIR_FAILED','COMPILE_FAILED','COMMIT_FAILED'];
const steps=['拉取代码','修复代码','变更验证','提交代码','推送并创建 MR'];
const timeFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium',hourCycle:'h23'});
function timestamp(value){
 const ms=typeof value==='string'?Date.parse(value):NaN;
 return Number.isFinite(ms)?timeFormat.format(ms)+' +08:00':'';
}
function references({id,seq}){
 return [validIssueId(id)?id:'',/^[a-f0-9]{12}$/.test(seq)?'任务 #'+seq:''].filter(Boolean).join('　');
}
const sensitiveName=/(?:auth|bearer|cookie|credential|password|passwd|token|secret|private|api[-_]?key|(?:^|[/_.-])(?:sk|sdk|gh[porsu])[-_]|[a-z]\d{4,}|(?:^|[/_.-])[a-z]+\d+(?:$|[/_.-])|[a-z0-9]{30,})/i;
function safeName(value){
 if(typeof value!=='string'||!/^[a-z0-9][\w./-]{0,199}$/i.test(value)||sensitiveName.test(value))return '';
 return value;
}
function safeRepository(value){
 const name=safeName(value);
 return name.length<=120&&!name.includes('/')&&!name.includes('..')&&!name.endsWith('.')&&!/\d{5}/.test(name)?name:'';
}
const runRepositories=r=>Array.isArray(r.repositories)&&r.repositories.length?r.repositories:[r.repo];
function relativeFile(path){
 if(typeof path!=='string'||path.length>260||sensitiveName.test(path)||!/^[\p{L}\p{M}\p{N}_./ -]+$/u.test(path))return '';
 if(path.split('/').some(part=>!part||/^[. ]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)))return '';
 return path;
}
// Candidate paths appear only in the editable report. Never include free-form tool output.
function candidateFiles(r){
 const files=r.diagnostic?.candidates;
 if(r.diagnostic?.code!=='ANALYSIS_FAILED'||!Array.isArray(files))return [];
 const scope=runRepositories(r);
 return files.slice(0,5).flatMap(file=>{
  const repo=safeRepository(file?.repository),path=file?.path,line=file?.line;
  if(!repo||!scope.includes(repo))return [];
  if(!relativeFile(path))return [];
  const suffix=count(line)&&line>0&&line<=10000000?':'+line:'';
  return [repo+'/'+path+suffix];
 });
}
// Accept only short, single-line product messages. Tool output, addresses, account
// identifiers and arbitrary English text are never diagnostic categories.
function productMessage(text){
 if(typeof text!=='string'||text.length>220||!text)return '';
 if(['请检查方案版本及编译命令，仅支持 Maven 编译或 npm run build',
     '请检查核对凭据和编译命令，仅支持 Maven 编译或 npm run build','编译命令无效，仅支持受控的 Maven 编译参数或 npm run build','服务根目录缺少 pom.xml，请检查编译命令',
     '服务根目录缺少 .ci/settings.xml，请检查编译命令'].includes(text))return text;
 const normalized=text.replace(/DTS\d{5,24}|\bLOCAL\d{6,12}\b|release\/27A|\b27B\b/g,'').replace(/Git (?:rev-parse|write-tree|ls-remote|checkout|commit|branch|switch|status|remote|diff|show|add)\b/g,'')
  .replace(/字段 (?:edits|evidence|validation|risks|solution|cause)(?:\.\d+)?(?:\.(?:before|after|path))? /g,'')
  .replace(/\b(?:DTS|Token|CodeHub|Pi|Agent|CLI|Git|Jest|Java|JS|UT|MR|MD|Markdown|TXT|MB|JSON|master|website|edits|SSO|API|HTTP|UTF|Unicode|ENOENT|EACCES|EPERM|ENOSPC|EEXIST|ENOTDIR|EIO|EMFILE|ETIMEDOUT)\b/g,'');
 if(/密码|密钥|原文|原始日志|补充要求|凭据[为是]|账号[为是]|工号[为是]|[^\u3400-\u9fff 0-9，。、“”《》·（）！\-]/.test(normalized)||/\d{5}/.test(normalized))return '';
 return agentDisplayText(text);
}
// Only inspectSources' fixed failures may name a repository in a run reason.
const repositoryReasons=['远端目标分支已变化，请重新发起分析','工作区有其他改动，请重新发起分析',
 '的工作目录已变化，请重新发起分析','未检出目标分支','的仓库地址或提交无效，请重新分析'];
function runReason(r,text){
 if(typeof text!=='string'||text.length>220)return '';
 const separator=text.indexOf(' '),reason=text.slice(separator+1);
 if(separator<1||!repositoryReasons.some(value=>reason.includes(value)))return productMessage(text);
 const repo=text.slice(0,separator);
 if(!repositoryReasons.includes(reason)||!runRepositories(r).includes(repo))return '';
 return safeRepository(repo)?text:reason.replace(/^的/,'');
}
function runContext(r){
 const repo=safeRepository(r.repo),target=safeName(r.branch);
 return [
  count(r.attempt)&&r.attempt>0?'第 '+r.attempt+' 次尝试':'',
  count(r.plan?.version)?'修复方案　V'+r.plan.version:'',
  repo?'仓库　'+repo:'',target?'目标分支　'+target:'',
  /^[\da-f]{40}(?:[\da-f]{24})?$/i.test(r.sha)?'本地提交　'+r.sha.slice(0,12):'',
  /^\d{1,12}$/.test(r.iid)?'MR　!'+r.iid:''
 ];
}
function testReports(reports){
 if(!Array.isArray(reports))return [];
 return reports.slice(0,4).flatMap(report=>{
  if(!['定向 UT','全量回归'].includes(report?.label)||![report.tests,report.passed,report.failures,report.errors,report.skipped,report.missing].every(count))return [];
  const {label,tests,passed,failures,errors,skipped,missing}=report;
  return [label+'　通过 '+passed+'/'+tests+'，失败 '+failures+'，错误 '+errors+'，跳过 '+skipped+(missing?'，缺少 '+missing+' 个测试文件的通过记录':'')];
 });
}
function taskAdvice(step,hint,reason){
 if(step===1&&reason.startsWith('Agent ')){
  if(reason.startsWith('Agent 回复达到模型输出长度上限'))return '缩小本次修改范围，或提高模型的最大输出 Token 后重新分析。';
  if(reason.startsWith('Agent 分段方案'))return '核对单仓修改范围和文件清单，必要时按文件拆分任务后重新分析。';
  if(/字段 (?:cause|solution) 超过 \d+ 字上限/.test(reason))return '在补充要求中请 Agent 按提示的上限精简超长字段。cause 只写根因和触发条件，定位依据放入 evidence，修复方案放入 solution，然后重新分析。';
  if(/未返回完整的 JSON|JSON 格式|修正格式后仍|重新生成后仍/.test(reason))return '检查 Agent 的结构化输出和结束原因，确认能返回完整 JSON 后重新分析。';
 }
 if(step===4)return '先在 CodeHub 按修复分支或 MR 编号核对上传和关联状态。核对前请勿重复推送或创建 MR。';
 if(hint==='目标分支不存在')return '核对目标仓库和远端分支名称，更正后重新分析。';
 if(hint==='认证失败或权限不足')return '检查当前工具的登录状态和仓库权限。';
 if(hint==='磁盘空间不足')return '检查任务工作目录所在磁盘的剩余空间。';
 if(hint==='模型上下文不足')return '请缩小分析范围，或在 Agent 中选择支持更长上下文的模型。';
 if(hint==='请求限流')return '请核对模型或服务的请求额度，等待限流解除。';
 if(['连接超时','连接被拒绝','域名解析失败','证书校验失败'].includes(hint))return '请检查服务地址、访问网络和证书配置。';
 if(hint==='编译失败'||hint==='依赖解析失败')return '先检查构建依赖和编译结果，再重新分析。';
 return ['检查仓库地址、目标分支和访问权限。','核对仓库、分支与工作区，补充复现步骤后重新分析。',
  '核对文件校验结果或测试报告，补充修复要求后重新分析。','先核对本地提交和工作区与验证快照是否一致。'][step]||'请按任务编号核对后端记录。';
}
const mrSetupFailed=r=>r?.state==='失败'&&r.step===4&&r.diagnostic?.code==='MR_SETUP_FAILED';
const mrRoles=new Map([['配置 MR 合并人','assignees'],['配置 MR 审核人','approvers'],['配置 MR 检视人','reviewers']]);
function mrOperation(r){
 if(!mrSetupFailed(r))return '';
 const label=productMessage(r.diagnostic.operation),role=mrRoles.get(label);
 return role?label+'（'+role+'）':label;
}
function recoveryStatus(r){
 const recovery=r.mrRecovery;
 if(!mrSetupFailed(r)||r.superseded||!count(recovery?.attempts)||recovery.attempts>3||typeof recovery.paused!=='boolean')return '';
 const last=productMessage(recovery.lastError);
 const status=recovery.paused?'已暂停 · ':'后台每 60 秒核对一次，最多 3 次。';
 return status+'已核对 '+recovery.attempts+' / 3 次。'+
  (last?'最近失败原因　'+last:'')+
  (recovery.readOnly&&!recovery.paused?' 后续仅核对远端状态，不修改原 MR。':'');
}
function setupAdvice(r,progress){
 const manual=r.mrRetry===true?'可手动重试当前步骤，或应用最新人员配置。':'旧任务未保存人员配置，请应用最新人员配置。';
 if(progress&&r.mrRecovery.paused)return '请核对最近的失败原因和 CodeHub 权限。'+manual;
 if(progress&&r.mrRecovery.readOnly)return manual;
 if(progress&&r.mrRetry!==true)return '旧任务未保存原人员配置，自动核对会使用当前仓库的人员配置，也可手动应用最新人员配置。';
 return '先核对远端，仅补齐原 MR 缺少的配置，跳过已完成项。'+manual;
}
// Only the failed edit may be copied. The last valid plan and the
// candidate file list can name different repositories.
const privateLocation=/session[-_]?key|密钥|私钥|凭据|密码|令牌|工号|账号|\d{5}|\b\d{1,3}(?:\.\d{1,3}){3}\b|\.(?:pem|key|p12|jks|pfx|env)$/i;
function resourceKey(path,key){
 if(!path||typeof key!=='string'||key.length>120||sensitiveName.test(key)||privateLocation.test(key))return '';
 if(!/^\/?[a-zA-Z_][\w./~-]*$/.test(key)||key.includes('..')||key.includes('//'))return '';
 if(key.startsWith('/')&&(!/\.json$/i.test(path)||/^\/(?:home|users|root|private|var|tmp|etc|mnt|opt|usr|workspace)\//i.test(key)))return '';
 return key;
}
function correctionDiagnostic(r){
 const d=r.diagnostic,c=d.correction;
 const prior=r.plan?.version;
 const review=['待确认','已暂缓'].includes(r.state)&&count(prior)&&prior>0;
 if(!review&&(r.state!=='等待补充'||r.plan))return '';
 if(!c||!count(c.attempts)||c.attempts>2||typeof c.cause!=='string')return '';
 const scope=runRepositories(r);
 const name=safeRepository(c.repository??(scope.length===1?scope[0]:''));
 const repo=name&&scope.includes(name)&&!privateLocation.test(name)?name:'';
 const path=repo?relativeFile(c.path):'';
 const file=privateLocation.test(path)?'':path;
 const key=resourceKey(file,c.key);
 const line=file&&count(c.line)&&c.line>0&&c.line<=10000000?'第 '+c.line+' 行':'';
 const detail=[
  count(c.index)&&c.index>0&&c.index<=40?'第 '+c.index+' 处修改':'',
  count(c.matches)&&c.matches<=9999?'匹配 '+(c.matches===9999?'至少 ':'')+c.matches+' 处':'',
  key?'资源键 '+key:'',line
 ].filter(Boolean).join(' · ');
 const attempts=c.attempts?'已自动纠正 '+c.attempts+' 次':'未自动纠正';
 const cause=productMessage(c.cause)||'方案未通过校验';
 const reasons=[cause,productMessage(c.lastError),productMessage(d.hint)].filter(Boolean);
 const at=timestamp(d.at),created=timestamp(r.created);
 return {title:'方案待修正',stage:'第 2 / 5 步 · 只读分析',code:d.code,context:r,uncertain:true,
  cause:[...new Set(reasons)].join(' · '),evidence:file,reports:[[detail,attempts].filter(Boolean).join(' · ')],
  copyDetails:[file&&'文件　'+file,detail,attempts],
  impact:'已保留分析草案，未写入代码。'+(review?'下方仍为方案 V'+prior+'，确认仅对该版本生效。':''),
  next:'与 Agent 讨论，补充要求或发送“继续”。',
  extra:runContext({attempt:r.attempt,repo,branch:r.branch}),
  time:at?'异常时间　'+at:created?'任务创建时间　'+created:''};
}
function runDiagnostic(r){
 if(r?.review===true&&!r.superseded&&r.step===1&&r.diagnostic?.code==='ANALYSIS_FAILED'&&r.diagnostic.correction){
  const correction=correctionDiagnostic(r);
  if(correction)return correction;
 }
 if(!['失败','UT 失败','已中断','待核对'].includes(r?.state))return '';
 if(r.superseded&&r.state==='已中断'&&!r.diagnostic&&r.message==='目标分支已更换，旧方案已失效，未执行修复')return '';
 const d=r.diagnostic||{},setup=mrSetupFailed(r),uncertain=r.state==='待核对'||r.step===4&&!setup;
 const step=uncertain||setup?4:count(r.step)&&r.step<4?r.step:null;
 const code=setup?d.code:codes.includes(d.code)?d.code:uncertain?'MR_RESULT_UNKNOWN':r.state==='已中断'?'TASK_INTERRUPTED':r.state==='UT 失败'?'UT_CHECK_FAILED':'TASK_FAILED';
 const phase=setup?mrOperation(r)||'完善 MR 信息':productMessage(d.stage)||(step===1&&r.review&&!r.plan?'只读分析与方案':steps[step])||'任务处理';
 const compile=code==='COMPILE_FAILED',retry=r.publishRetry===true&&!r.superseded;
 const title=compile?'服务编译失败':setup?'MR 配置失败':uncertain?'远端结果待核对':r.state==='已中断'?'任务已中断':step===2?'验证未通过，已停止提交':phase+'失败';
 const stage=step===null?phase:'第 '+(step+1)+' / 5 步 · '+phase;
 const hint=productMessage(d.hint),reason=runReason(r,d.reason)||runReason(r,r.message);
 const outOfScope=step===1&&code==='ANALYSIS_FAILED'&&/^修改超出(?:工作区范围|源码或测试范围)/.test(reason);
 const candidates=step===1?candidateFiles(r):[];
 const cause=[...new Set([hint,reason].filter(Boolean))].join(' · ')||
  (uncertain?'尚未确认远端操作的最终结果。':'任务未完成，请按任务编号核对后端执行记录。');
 const tool=d.tool==='pi'?'Agent':['git','mvn','npm','codehub-cli'].includes(d.tool)?d.tool:'';
 const operation=setup?mrOperation(r):productMessage(d.operation);
 const evidence=[tool,operation,Number.isSafeInteger(d.exitCode)?'退出码 '+d.exitCode:'',d.timedOut===true?'已超时':''].filter(Boolean).join(' · ');
 const mr=/^\d{1,12}$/.test(r.iid)?'MR !'+r.iid:'MR';
 const progress=recoveryStatus(r);
 const impact=compile?(r.sha?'本地提交已保留，本轮未上传。':'本地修改已保留，尚未提交。本轮未上传。'):
  setup?'代码已推送，'+mr+' 已创建。不重跑 Agent、不重复上传或创建新 MR。':
  uncertain?((r.step===4?'本地已提交，':'')+'远端可能已有分支或 MR，系统不会自动重试。'):
  outOfScope?'方案未写入工作区。本次未提交、未推送、未创建 MR。':
  step===3?'请核对本地是否已提交。任务未进入推送阶段。':
  step===null?'执行结果尚未确认。':'本次未提交、未推送、未创建 MR。';
 const next=setup?setupAdvice(r,progress):
  retry?compile?'检查依赖与构建环境后，核对并重试。':'核对本地提交和远端结果后，再确认下一步。':
  outOfScope?'请核对目标仓库，使用仓库内的相对路径后重新分析。':
  candidates.length?'核对候选文件，补充复现步骤和预期结果后重新分析。':taskAdvice(step,hint,reason);
 const at=timestamp(d.at),created=timestamp(r.created);
 return {title,stage,code,cause,impact,progress,next,uncertain,evidence,context:r,
  time:at?'异常时间　'+at:created?'任务创建时间　'+created:'',
  reports:testReports(d.reports),extra:runContext(r),candidates};
}
function run(r){
 const diagnostic=runDiagnostic(r);
 return diagnostic?card(diagnostic):'';
}


// Only copy known local routes. Drop query strings and never include request bodies.
function requestPath(path){
 const route=typeof path==='string'?path.split(/[?#]/,1)[0]:'';
 const ticket=/^\/api\/issues\/([^/]+)(?:\/(?:correction|target|environment))?$/.exec(route);
 if(ticket&&validIssueId(ticket[1]))return route;
 const edit=/^\/api\/issues\/local\/([^/]+)$/.exec(route);
 if(edit&&isLocalIssue(edit[1]))return route;
 return /^\/api\/(?:issues(?:\/(?:sync|fetch|infer|settings|remove|local|environments|runs(?:\/(?:remove|[a-f0-9]{12}\/(?:retry|revise|retarget|approve|hold|input|mr-control|publish-check|publish-retry)))?))?|auto-ut\/dts-settings(?:\/refresh)?|knowledge(?:\/documents)?)$/.test(route)?route:'';
}
const statusCauses={
 400:'请求参数未通过校验。',401:'当前身份认证失败。',403:'当前账号无权执行此操作。',
 404:'未找到所请求的资源。',409:'记录或任务状态与当前操作冲突。',413:'上传内容超过大小限制。',
 422:'请求数据未通过校验。',424:'依赖的服务未完成请求。',429:'请求过于频繁。',500:'后端处理请求时出现异常。',
 502:'网关未收到有效响应。',503:'服务暂不可用。',504:'等待上游服务响应超时。'
};
function http(message,method,path,status){
 status=count(status)&&(status===0||status>=100&&status<=599)?status:undefined;
 const fallback=status===0?'请求或响应中断，未收到完整结果。':statusCauses[status]||
  (status>=200&&status<300?'服务响应格式异常，无法确认结果。':'请求失败，请检查服务连接。');
 return Object.assign(new Error(productMessage(message)||fallback),{
  status,method:['GET','POST','PUT','DELETE'].includes(method)?method:'',path:requestPath(path),at:new Date().toISOString()
 });
}
function error(e,context={}){
 const detail=http(e?.message,e?.method,e?.path,e?.status);
 const {status,path,method,message}=detail;
 const uncertain=!!method&&method!=='GET'&&!(status>=400&&status<500&&status!==408);
 const code=status===0?'NETWORK_ERROR':status>=200&&status<300?'RESPONSE_INVALID':status?'HTTP_'+status:'OPERATION_FAILED';
 const stage=productMessage(context.action)||'处理请求';
 const evidence=[method,path,status?'HTTP '+status:''].filter(Boolean).join(' · ');
 const impact=uncertain?'操作结果尚未确认，系统不会自动重试。':'未能完成本次操作。';
 const next=uncertain?'先刷新列表，核对最新记录和任务状态。确认未生效前请勿重复提交。':
  status===401||status===403?'检查登录状态、凭据和访问权限。':
  status===0||status>=500?'检查服务连接和后端日志。':
  status===409?'请先刷新页面核对当前状态。':'请核对输入和配置，仍有问题时复制诊断信息协助排查。';
 return card({title:stage+(uncertain?'结果待核对':'失败'),stage,code,cause:message,impact,uncertain,evidence,context,
  time:'发现时间　'+(timestamp(e?.at)||timestamp(new Date().toISOString())),next,compact:true});
}
function validation(message,context={}){
 const stage=productMessage(context.action)||'表单校验';
 return card({title:'请检查输入',stage,code:'INPUT_INVALID',cause:productMessage(message)||'请核对必填项和输入格式。',
  impact:'本次操作未提交。',next:'请修改后再提交。',context,time:'校验时间　'+timestamp(new Date().toISOString()),compact:true,validation:true});
}

function diagnosticText({title,stage,code,cause,impact,progress,evidence,context,time,next,reports=[],extra=[],copyDetails=[evidence,...reports]}){
 return [appTitle,title,time,references(context),...extra,'阶段　'+stage,'错误标识　'+code,
  '原因　'+cause,...copyDetails,'操作结果　'+impact,progress&&'自动核对　'+progress,'建议　'+next].filter(Boolean).join('\n');
}
function card(diagnostic){
 const {title,code,cause,impact,progress,uncertain,evidence,context,time,next,reports=[],compact,validation}=diagnostic;
 const text=diagnosticText(diagnostic);
 const reference=[references(context),time,code].filter(Boolean).join('　·　');
 return `<section class="issue-diagnostic${uncertain?' is-uncertain':''}${compact?' is-compact':''}" aria-label="问题诊断">
  <h3><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/></svg>${escapeText(validation?cause:title)}</h3>
  ${validation?'':`<p>${escapeText(cause)}</p>
   ${[evidence,...reports].filter(Boolean).map(item=>'<code>'+escapeText(item)+'</code>').join('')}
   <dl><dt>影响</dt><dd>${escapeText(impact)}</dd>
    ${progress?'<dt>自动核对</dt><dd role="status">'+escapeText(progress)+'</dd>':''}
    <dt>下一步</dt><dd>${escapeText(next)}</dd></dl>
   <div class="issue-reference">${escapeText(reference)}</div>`}
  <div class="issue-copy">
   <div class="issue-copy-row">
    <button type="button" data-issue-copy class="kc-btn">${copyIcon}复制诊断信息</button>
    <span role="status" aria-live="polite">不含凭据、工号、原始日志或补充要求。</span>
   </div>
   <details><summary>查看复制内容</summary><textarea readonly spellcheck="false" aria-label="待复制的诊断信息" rows="9">${escapeText(text)}</textarea></details>
  </div>
 </section>`;
}
const shotLabels={recognized:'已识别',failed:'识别失败',skipped:'已跳过'};
const previewId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function screenshots(id,images){
 const notes=Array.isArray(images?.notes)?images.notes:[];
 const items=images?.items;
 if(!Array.isArray(items)||!items.length||!items.every(s=>typeof s?.state==='string'&&Object.hasOwn(shotLabels,s.state))){
  return {html:'',text:notes.map((s,i)=>'摘要 '+(i+1)+'　'+s).join('\n')};
 }
 // Only recognized screenshots consume an entry in the ordered summary list.
 let i=0;
 const rows=items.map((s,n)=>{
  const note=s.state==='recognized'?notes[i++]:agentDisplayText(s.reason);
  const src=validIssueId(id)&&typeof s.previewId==='string'&&previewId.test(s.previewId)
   ?'/api/issues/'+id+'/screenshots/'+s.previewId:'';
  return {title:'截图 '+(n+1),state:s.state,label:shotLabels[s.state],text:note||'',src};
 });
 const html='<div class="ix-shots"><div class="ix-shot-total">'+escapeText(images.status||'')+'</div>'+rows.map(s=>{
  const preview=s.src?`<button type="button" data-shot aria-label="查看${s.title}原图"><img src="${s.src}" alt=""><span>查看原图 ↗</span></button>`:'';
  return `<div class="ix-shot"><div><b>${s.title}</b><span class="${s.state}">${s.label}</span><div class="ix-shot-text">${escapeText(s.text)}</div></div>${preview}</div>`;
 }).join('')+'</div>';
 return {html,text:rows.map(s=>s.title+' · '+s.label+'　'+s.text).join('\n')};
}
function viewScreenshot(button,event){
 const doc=button.ownerDocument;
 const group=button.closest('.ix-shots'),drawer=button.closest('dialog');
 // The drawer can be refreshed while this dialog is open. Keep this group's original order and sources.
 const buttons=[...group.querySelectorAll('[data-shot]')];
 const start=buttons.indexOf(button);
 const shots=buttons.map(b=>({title:b.closest('.ix-shot').querySelector('b').textContent,src:b.querySelector('img').src}));
 const total=group.querySelectorAll('.ix-shot').length;
 const viewer=doc.createElement('dialog');
 viewer.className='ix-viewer';viewer.setAttribute('aria-label','原图预览');
 const control=(key,title,path)=>`<button type="button" data-lens="${key}" title="${title}" aria-label="${title}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg></button>`;
 viewer.innerHTML=`<header>${control('prev','上一张','M15 5l-7 7 7 7')}<b aria-live="polite"></b>${control('next','下一张','M9 5l7 7-7 7')}
  <div class="ix-lens">${control('out','缩小','M5 12h14')}<button type="button" data-lens="percent" title="恢复实际大小">100%</button>${control('in','放大','M5 12h14M12 5v14')}
  <button type="button" data-lens="fit">适应窗口</button></div>${control('close','关闭','M6 6l12 12M6 18L18 6')}</header><div class="ix-frame" tabindex="0"></div>`;
 const controls=Object.fromEntries([...viewer.querySelectorAll('[data-lens]')].map(b=>[b.dataset.lens,b]));
 const frame=viewer.querySelector('.ix-frame');
 let image,index,scale=1,fit=false,drag;
 function resize(value,point){
  if(!image?.naturalWidth)return;
  const w=image.naturalWidth,h=image.naturalHeight;
  const x=point?.x??(image.width<=frame.clientWidth ? 0.5 : (frame.scrollLeft+frame.clientWidth/2)/image.width);
  const y=point?.y??(image.height<=frame.clientHeight ? 0.5 : (frame.scrollTop+frame.clientHeight/2)/image.height);
  fit=value==='fit';
  scale=fit?Math.min(1,frame.clientWidth/w,frame.clientHeight/h):Math.max(.1,Math.min(4,value));
  image.style.width=Math.max(1,Math.floor(w*scale))+'px';
  controls.percent.textContent=Math.round(scale*100)+'%';
  controls.fit.textContent=fit?'实际大小':'适应窗口';
  if((scale<=.1&&controls.out.matches(':focus'))||(scale>=4&&controls.in.matches(':focus')))frame.focus({preventScroll:true});
  controls.out.disabled=scale<=.1;controls.in.disabled=scale>=4;
  frame.scrollLeft=Math.min(1,x)*image.width-frame.clientWidth/2;
  frame.scrollTop=Math.min(1,y)*image.height-frame.clientHeight/2;
 }
 function show(i,point={x:0,y:0}){
  if(!shots[i])return;
  index=i;drag=null;fit=false;
  frame.focus({preventScroll:true});
  const {title,src}=shots[i];
  viewer.querySelector('b').textContent=title+(total>1?' / '+total:'');
  controls.prev.hidden=controls.next.hidden=shots.length===1;
  controls.prev.disabled=i===0;controls.next.disabled=i===shots.length-1;
  for(const b of viewer.querySelectorAll('.ix-lens button'))b.disabled=true;
  controls.percent.textContent='100%';controls.fit.textContent='适应窗口';
  const img=doc.createElement('img');image=img;img.draggable=false;img.alt=title+'原图';
  img.onload=()=>{
   if(image!==img||!viewer.open)return;
   controls.percent.disabled=controls.fit.disabled=false;
   resize(1,point);
  };
  img.onerror=()=>{
   if(image!==img||!viewer.open)return;
   frame.innerHTML='<div role="alert">原图加载失败</div>';
  };
  frame.replaceChildren(img);
  img.src=src;
 }
 controls.close.onclick=()=>viewer.close();
 controls.prev.onclick=()=>show(index-1);controls.next.onclick=()=>show(index+1);
 controls.percent.onclick=()=>resize(1);
 controls.fit.onclick=()=>resize(fit?1:'fit');
 controls.in.onclick=()=>resize(scale*1.25);
 controls.out.onclick=()=>resize(scale/1.25);
 frame.onpointerdown=e=>{
  if(e.target!==image||e.pointerType==='touch'||e.button!==0)return;
  frame.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,x:e.clientX+frame.scrollLeft,y:e.clientY+frame.scrollTop};
 };
 frame.onpointermove=e=>{
  if(drag?.id===e.pointerId){frame.scrollLeft=drag.x-e.clientX;frame.scrollTop=drag.y-e.clientY;}
 };
 frame.onlostpointercapture=()=>{drag=null;};
 viewer.onkeydown=e=>{
  if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;
  const key={ArrowLeft:'prev',ArrowRight:'next','+':'in','=':'in','-':'out','0':'percent'}[e.key];
  if(typeof key==='string'){e.preventDefault();e.stopPropagation();controls[key].click();}
 };
 const Observer=doc.defaultView.ResizeObserver;
 const observer=Observer&&new Observer(()=>{if(fit)resize('fit')});
 observer?.observe(frame);
 viewer.onclose=()=>{
  observer?.disconnect();viewer.remove();
  const origin=button.isConnected?button:[...drawer.querySelectorAll('[data-shot]')].find(b=>b.querySelector('img').src===shots[start].src);
  origin?.focus({preventScroll:true});
 };
 const rect=button.querySelector('img').getBoundingClientRect();
 const point=event?.detail&&event.target.tagName==='IMG'&&rect.width&&rect.height?{x:(event.clientX-rect.left)/rect.width,y:(event.clientY-rect.top)/rect.height}:undefined;
 button.closest('.ix').append(viewer);viewer.showModal();show(start,point);
}
function inputs(r,input,legacy=false){
 const diagnostic=runDiagnostic(r);
 const ref=diagnostic?diagnosticText(diagnostic):[appTitle,references(r),...runContext(r)].filter(Boolean).join('\n');
 const scope=Array.isArray(r.repositories)?r.repositories.map(name=>safeRepository(name)||'（仓库名已隐藏）'):[];
 const candidates=diagnostic?.candidates||[];
 const heading=legacy?'问题单信息':'本次分析输入';
 const source=legacy?'旧任务未保存完整输入。标题和补充要求来自任务记录。'+
  (input?'描述和截图摘要来自当前单据，可能与分析时不同。':'当前单据不可用，无法读取描述和截图摘要。'):'';
 const {title,note}=legacy?r:input;
 const images=input?.images;
 const {text:notes,html}=screenshots(r.id,images);
 const imageStatus=images?.status||(notes?'':input?'未提供截图摘要':'当前单据不可用');
 const fields=[['问题标题',title||'未记录'],['问题描述',input?input.detail||'未填写':'当前单据不可用'],
  ['截图摘要',notes,imageStatus,html],['补充要求',note||'未填写']];
 const text=[ref,scope.length?'分析范围　'+scope.join('、'):'',candidates.length?'候选文件　'+candidates.join('、'):'',
  '【'+heading+'】',source,...fields.map(([key,value,status])=>
  [key+(status?' · '+status:''),value].filter(Boolean).join('\n'))].filter(Boolean).join('\n\n');
 return `<section class="issue-inputs" aria-label="${heading}">
  <div class="issue-input-head"><h3><span class="kc-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H5v20h14V7zM14 2v5h5M8 12h8M8 16h6"/></svg></span>${heading}</h3>
   <button type="button" data-issue-report-copy class="kc-btn primary">${copyIcon}<span>复制排查信息</span></button></div>
  ${source?'<p class="issue-input-source">'+source+'</p>':''}
  <p class="issue-privacy">含下方四项和${diagnostic?'失败诊断':'任务信息'}${candidates.length?'，包括候选文件路径':''}。分享前请检查敏感内容。</p>
  <div role="status" aria-live="polite"></div>
  <details><summary>预览并编辑复制内容</summary>
   <label>可删除敏感内容，修改仅用于本次复制。<textarea spellcheck="false" rows="12">${escapeText(text)}</textarea></label>
   <div class="issue-input-actions"><button type="button" class="kc-btn quiet" data-issue-report-reset>恢复原文</button>
    <button type="button" class="kc-btn" data-issue-report-copy>${copyIcon}复制当前内容</button></div>
  </details>
  <dl>${fields.map(([key,value,status,content])=>`<dt>${key}</dt><dd>${content||(status?'<small>'+escapeText(status)+'</small>':'')+escapeText(value)}</dd>`).join('')}</dl>
 </section>`;
}
function editReport(field){
 const box=field.closest('.issue-inputs'),changed=field.value!==field.defaultValue;
 box.querySelector('.issue-input-head button span').textContent=changed?'复制编辑稿':'复制排查信息';
 box.querySelector('[role=status]').textContent=changed?'将复制编辑后的内容，原单和任务记录保持不变。':'';
}
function resetReport(button){
 const field=button.closest('.issue-inputs').querySelector('textarea');
 field.value=field.defaultValue;
 editReport(field);
}
async function copyText(box){
 const field=box.querySelector('textarea'),status=box.querySelector('[role=status]'),text=field.value;
 if(!text.trim()){
  box.querySelector('details').open=true;
  status.textContent='复制内容为空，请填写或恢复原文。';field.focus();return;
 }
 try{
  await box.ownerDocument.defaultView.navigator.clipboard.writeText(text);
  status.textContent=field.value===text?'已复制，可粘贴到对话中。':'内容已更改，剪贴板仍是修改前的内容，请重新复制。';
 }catch{
  if(field.value!==text)return;
  box.querySelector('details').open=true;
  field.focus();field.select();
  status.textContent='浏览器未允许自动复制，已选中内容。请按 Ctrl+C 或 ⌘C。';
 }
}

const copy=button=>copyText(button.closest('.issue-copy'));
const copyReport=button=>copyText(button.closest('.issue-inputs'));
export const issueDiagnostics={run,http,error,validation,copy,inputs,screenshots,viewScreenshot,copyReport,resetReport,editReport,mrSetupFailed,mrOperation};
