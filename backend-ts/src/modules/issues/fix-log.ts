import type {Correction} from './fix-correction.js';
import type {LogSink} from '../../infrastructure/file-logs.js';
import type {ProcessResult} from '../../infrastructure/process.js';
import {redactDiagnostic} from '../autout/diagnostics.js';

type LogRun={id:string;iid?:string;seq:string;step:number;state:string;attempt:number};
const stages=['拉取代码','修改代码','变更验证','提交代码','推送并创建 MR','已完成'];
type Event='plan_correction'|'queued'|'started'|'stage'|'repository_knowledge_failed'|'command_start'|'command_end'|'command_error'|'test_report'|'upload_recovery'|'mr_heartbeat'|'mr_people_excluded'|'finished'|'interrupted';
export type TestReport={label:string;tests:number;passed:number;failures:number;errors:number;skipped:number;missing:number};
export type CommandFailure={tool:string;operation:string;exitCode?:number;timedOut?:boolean;hint?:string};
const setupLabels=new Map([
 ['配置MRreviewers','配置 MR 检视人'],['配置MRapprovers','配置 MR 审核人'],['配置MRassignees','配置 MR 合并人'],
 ['读取MR状态与人员','读取 MR 状态与人员'],['关联单号','关联单号'],['同步单号标题','同步单号标题']
]);
export const mrSetupLabel=(label:string)=>setupLabels.get(label);
const localHints:Record<string,string>={
 ENOENT:'请检查工具是否已安装、可执行文件及工作目录是否存在',EACCES:'本地文件或工具访问权限不足',
 EPERM:'本机不允许执行此操作',ENOSPC:'磁盘空间不足',EEXIST:'工作目录或文件已存在',
 ENOTDIR:'工作路径不是目录',EIO:'本地读写失败',EMFILE:'本机打开的文件数已达上限',ETIMEDOUT:'连接超时'
};

// The caller supplies a controlled failure reason and command metadata, never stdout, argv or paths.
export type CandidateFile={repository:string;path:string;line?:number};
export function diagnosis(run:LogRun,reason:string,analyzing=false,command?:CommandFailure,reports:TestReport[]=[],candidates?:CandidateFile[],correction?:Correction){
 const caseFailed=reports.some(r=>r.errors||r.failures)||command?.hint==='测试用例失败';
 const code=run.state==='待核对'?'MR_RESULT_UNKNOWN':run.state==='已中断'?'TASK_INTERRUPTED':
  run.step===0?'CHECKOUT_FAILED':run.step===1?(analyzing?'ANALYSIS_FAILED':'REPAIR_FAILED'):
  run.step===2&&run.state==='失败'?'COMPILE_FAILED':run.step===2?(caseFailed?'UT_CASE_FAILED':'UT_CHECK_FAILED'):run.step===4?'MR_SETUP_FAILED':'COMMIT_FAILED';
 const stage=code==='COMPILE_FAILED'?'服务编译':code==='MR_SETUP_FAILED'?'完善 MR 信息':run.step===1&&analyzing?'只读分析':stages[run.step]??'任务处理';
 const hint=command?.hint??localHints[reason];
 return {at:new Date().toISOString(),stage,code,reason,...command,...(hint?{hint}:{}),...(reports.length?{reports}:{}),...(candidates?.length?{candidates}:{}),...(correction?{correction}:{})};
}

// Only messages constructed by this workflow may be recorded verbatim.
export class FixError extends Error {}
export class PlanLengthError extends FixError {
 constructor(){super('Agent 回复达到模型输出长度上限，未采用不完整的方案，请缩小修复范围后重新分析');}
}
export class AnalysisError extends FixError {
 constructor(message:string,readonly candidates:CandidateFile[]){super(message);}
}

// MrWorkflow inspects the CLI response in memory to recognize role-specific rejections.
// Only the controlled summary may leave this boundary.
export class MrRoleFailure extends Error {
 constructor(readonly summary:string,output:string){super(redactDiagnostic(output.slice(-4000)));}
}

export function failureReason(error:unknown,aborted=false){
 if(aborted)return '任务已中断';
 if(error instanceof MrRoleFailure)return error.summary;
 if(error instanceof FixError)return redactDiagnostic(error.message).slice(0,250);
 if(error instanceof Error){
  if('code' in error&&typeof error.code==='string'&&Object.hasOwn(localHints,error.code))return error.code;
  if(error.message.startsWith('核验受阻：Jest'))return 'Jest 测试套件或报告校验失败';
  if(error.message.includes('多个 opened MR'))return '修复分支匹配到多个 MR，请人工核对';
  if(error.message.includes('授权名单')){
   const role=error.message.match(/^MR (reviewers|approvers|assignees) /)?.[1];
   return (mrSetupLabel('配置MR'+role)??'MR 人员配置')+'未通过授权校验，请配置有效人员后应用最新人员配置';
  }
  if(error.message==='MR 人员名单不完整')return 'CodeHub 未返回完整的 MR 人员名单，已停止配置';
  if(error.message.includes('尚未确认生效'))return 'MR 更新未确认生效，请核对权限或配置';
  if(error instanceof SyntaxError||error.name==='ZodError')return '返回数据格式异常';
 }
 return '操作失败，请核对当前阶段及工具配置';
}

// Match diagnostics without persisting raw command lines, tool output, ticket text or code.
const hints:Array<[RegExp,string]>=[
 [/remote:\s*too many arguments:\s*max\s+64\b/i,'CodeHub 拒绝推送，上传参数数量超过 64 个'],
 [/context (?:window|length)|too many tokens|上下文窗口不足/i,'模型上下文不足'],
 [/rate limit|too many requests|\b429\b/i,'请求限流'],
 [/authentication failed|permission denied|unauthorized|forbidden|invalid api key|\b40[13]\b/i,'认证失败或权限不足'],
 [/remote branch [^\r\n]{1,240} not found|couldn.t find remote ref/i,'目标分支不存在'],
 [/could not resolve host|ENOTFOUND|EAI_AGAIN/i,'域名解析失败'],
 [/certificate verify failed|SSL certificate|unable to get local issuer/i,'证书校验失败'],
 [/timed? ?out|ETIMEDOUT/i,'连接超时'],
 [/connection refused|ECONNREFUSED/i,'连接被拒绝'],
 [/no space left|ENOSPC/i,'磁盘空间不足'],
 [/could not resolve dependencies|ERESOLVE|could not transfer artifact/i,'依赖解析失败'],
 [/compilation error|compilation failure|cannot find symbol/i,'编译失败'],
 [/there are test failures|AssertionFailedError|Tests:\s+\d+ failed/i,'测试用例失败']
];
export function commandResult(result:ProcessResult,emptyReply:boolean){
 const {output,exitCode,terminationReason}=result;
 const timedOut=terminationReason==='timeout'||exitCode===124;
 const hint=timedOut?'命令执行超时':exitCode!==0||emptyReply?hints.find(([pattern])=>pattern.test(output))?.[1]:undefined;
 return {exitCode,timedOut,outputChars:result.outputChars??output.length,truncated:!!result.outputTruncated,hint};
}

export function fixLogger(logs:LogSink,r:LogRun){
 return (event:Event,fields:Record<string,string|number|boolean|undefined>={})=>{
  try{
   const analyzing=r.step===1&&['分析中','等待补充','待确认','已暂缓'].includes(r.state);
   logs.task('issues','solutions',{
    time:new Date().toISOString(),id:r.id,seq:r.seq,attempt:r.attempt,event,state:r.state,
    stage:event==='queued'?'排队':analyzing?'只读分析':r.step===4&&r.iid?'完善 MR 信息':stages[r.step],...fields
   });
  }catch{
   // A broken diagnostic sink must never turn an upload into a retry.
   process.stderr.write('[issues] 解决任务日志写入失败，请检查日志目录。\n');
  }
 };
}
