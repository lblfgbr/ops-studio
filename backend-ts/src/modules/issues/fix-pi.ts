import {progressFinding} from '../../infrastructure/pi-issue-knowledge.js';
import {evidenceText} from './agent-input.js';
import {endTool,startTool} from './fix-pi-tools.js';

export type PiActivity={kind:'text'|'tool';title:string;body:string;tool?:string};
type Completion={model?:string;finishReason?:string;content?:string};
const tools=new Map([
 ['ls','查看仓库目录'],['find','查找相关文件'],['grep','搜索相关内容'],
 ['read','读取相关代码'],['experience_search','补查已确认经验'],['skill_reference','读取 Skill 参考资料']
]);
const limit=600001; // Keep one extra character so the caller can reject an oversized plan.
const publicReasons=new Set(['stop','length','toolUse','error','aborted','pending']);

function record(value:unknown):value is Record<string,unknown>{
 return !!value&&typeof value==='object'&&!Array.isArray(value);
}

function assistantText(message:Record<string,unknown>){
 if(typeof message.content==='string')return {text:message.content.slice(0,limit),length:message.content.length};
 let text='',length=0;
 if(Array.isArray(message.content))for(const part of message.content){
  if(!record(part)||part.type!=='text'||typeof part.text!=='string')continue;
  length+=part.text.length;
  if(text.length<limit)text+=part.text.slice(0,limit-text.length);
 }
 return {text,length};
}

// Pi JSON mode writes one record per stdout line. Only completed assistant
// messages can supply edits. Deltas, tool output and session metadata cannot.
export function piStream(emit:(activity:PiActivity)=>void,acknowledge?:(message:string)=>void,observeRead?:(path:unknown)=>void,isLogPath?:(path:unknown)=>boolean,isSkillPath?:(path:unknown)=>boolean){
 const pending=new Map<string,ReturnType<typeof startTool>|'logs'|'skill'>();
 const reads:{file:string;first:number;last:number}[]=[];
 const reports=new Map<string,NonNullable<ReturnType<typeof progressFinding>>>();
 const published=new Set<string>();
 function observed(file:string,first:number,last:number){
  if(reads.length>=128)reads.shift();
  reads.push({file,first,last});
 }
 function report(event:Record<string,unknown>,id:string){
  if(event.type==='tool_execution_start'){
   reports.delete(id);
   const finding=progressFinding(event.args);
   if(!finding||reports.size>=16||published.size>=5||evidenceText(finding.summary)!==finding.summary)return;
   if(reads.some(r=>finding.file===r.file&&finding.line>=r.first&&finding.line<=r.last))reports.set(id,finding);
   return;
  }
  const finding=reports.get(id);
  reports.delete(id);
  if(!finding||event.isError!==false||published.size>=5||published.has(finding.summary))return;
  published.add(finding.summary);
  emit({kind:'tool',tool:'report_progress',title:'阶段发现 · '+finding.file+':'+finding.line,body:finding.summary});
 }
 let plain='',streaming=false,awaitingText=false,finalAnswerChars=0;
 let latest:Completion={};
 function reset(){latest={};finalAnswerChars=0;}
 function take(message:unknown){
  reset();
  if(!record(message)||message.role!=='assistant')return;
  if(typeof message.model==='string'&&message.model)latest.model=message.model;
  if(typeof message.stopReason==='string')latest.finishReason=message.stopReason;
  if(message.stopReason!==undefined&&message.stopReason!=='stop'&&message.stopReason!=='length')return;
  const {text,length}=assistantText(message);
  finalAnswerChars=length;
  if(text)latest.content=text;
 }
 function completion():Completion{
  return streaming?{...latest}:plain?{content:plain}:{};
 }
 // Classification can diagnose a truncated reply, but edits require a complete answer.
 function finish(){
  if(!streaming)return plain;
  return latest.finishReason==='length'?'':latest.content??'';
 }
 function diagnostic(){
  const reason=latest.finishReason;
  return {finalAnswerChars,finishReason:reason&&publicReasons.has(reason)?reason:'unknown'};
 }
 function line(raw:string){
  let event:unknown;
  try{event=JSON.parse(raw);}catch{event=undefined;}
  if(!record(event)||typeof event.type!=='string'){
   // Older print-mode callers return plain JSON, sometimes over multiple lines.
   if(!streaming){
    finalAnswerChars+=raw.length+(plain?1:0);
    if(plain.length<limit)plain+=((plain?'\n':'')+raw).slice(0,limit-plain.length);
   }
   return;
  }
  if(!streaming){reset();streaming=true;plain='';}
  switch(event.type){
   case 'agent_start':
    pending.clear();reports.clear();published.clear();reads.length=0;
    awaitingText=false;reset();return;
   case 'turn_start':
    awaitingText=false;reset();return;
   case 'message_start':
    awaitingText=record(event.message)&&event.message.role==='assistant';
    reset();return;
   case 'message_update':{
    reset();
    const delta=event.assistantMessageEvent;
    // Signal progress once, without forwarding a fragment of an unverified
    // JSON plan (which can contain source code or an entire replacement).
    if(awaitingText&&record(delta)&&delta.type==='text_delta'&&typeof delta.delta==='string'&&delta.delta){
     awaitingText=false;
     emit({kind:'text',title:'整理分析结果',body:'正在整理分析结果…'});
    }
    return;
   }
   case 'message_end':
    if(acknowledge&&record(event.message)&&event.message.role==='user'){
     const content=event.message.content;
     if(typeof content==='string')acknowledge(content);
     else if(Array.isArray(content)&&content.length===1&&record(content[0])&&content[0].type==='text'&&typeof content[0].text==='string')
      acknowledge(content[0].text);
    }
    awaitingText=false;take(event.message);return;
   case 'agent_end':
    if(event.willRetry||event.aborted)reset();
    else if(Array.isArray(event.messages)&&event.messages.length)take(event.messages.at(-1));
    else if(event.messages!==undefined)reset();
    pending.clear();reports.clear();reads.length=0;return;
   case 'agent_settled':
    if(event.aborted)reset();
    return;
   case 'auto_retry_start':pending.clear();reports.clear();reset();return;
   case 'tool_execution_start':
   case 'tool_execution_end':reset();break;
   default:return;
  }
  const {toolName:tool,toolCallId:id}=event;
  if(typeof tool!=='string'||typeof id!=='string'||!id||id.length>512)return;
  if(tool==='report_progress')return report(event,id);
  if(tool==='skill_script'){
   // Do not pass script arguments, filenames or stdout through tool summaries.
   if(event.type==='tool_execution_start')emit({kind:'text',title:'运行 Skill 脚本',body:'正在隔离环境中分析…'});
   else{
    const result=event.result;
    const ok=!event.isError&&record(result)&&record(result.details)&&result.details.scriptOk===true;
    emit({kind:'tool',tool,title:'运行 Skill 脚本',body:ok?'脚本运行完成':'脚本未成功，继续核查已有资料'});
   }
   return;
  }
  const title=tools.get(tool);
  if(!title)return;
  if(event.type==='tool_execution_start'){
   const path=record(event.args)?event.args.path:undefined;
   if(isSkillPath?.(path)){
    if(pending.size<128)pending.set(id,'skill');
    emit({kind:'text',title:'读取 Skill 资料',body:'正在查阅本轮选用的 Skill 包…'});
    return;
   }
   if(isLogPath?.(path)){
    // Log queries, matching text and filenames must not be replayed as code
    // findings. Log reads also do not participate in the Git approval scope.
    if(pending.size<128)pending.set(id,'logs');
    emit({kind:'text',title:'查阅服务日志',body:'正在查阅本次解压的服务日志…'});
    return;
   }
   if(tool==='read')observeRead?.(path);
   const call=startTool(tool,title,event.args);
   if(pending.size<128)pending.set(id,call);
   emit({kind:'text',title:call.title,body:'正在'+call.request+'…'});
  }else{
   const start=pending.get(id);
   pending.delete(id);
   if(start==='skill'){
    emit({kind:'tool',tool,title:'读取 Skill 资料',body:event.isError===false?'Skill 资料查询完成':'Skill 资料查询未成功'});
    return;
   }
   if(start==='logs'){
    emit({kind:'tool',tool,title:'查阅服务日志',body:event.isError===false?'服务日志查询完成':'服务日志查询未成功'});
    return;
   }
   emit({kind:'tool',tool,...endTool(start?.tool===tool?start:undefined,title,event,event.isError===false?observed:undefined)});
  }
 }
 return {line,finish,completion,diagnostic};
}
