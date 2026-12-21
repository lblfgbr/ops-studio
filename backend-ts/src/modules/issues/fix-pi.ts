import {redactDiagnostic} from '../autout/diagnostics.js';

export type PiActivity={kind:'text'|'tool';title:string;body:string;tool?:string};
type Completion={model?:string;finishReason?:string;content?:string};
const tools=new Map([
 ['ls','查看仓库目录'],['find','查找相关文件'],['grep','搜索相关内容'],
 ['read','读取相关代码'],['experience_search','补查已确认经验']
]);
const limit=600001; // Keep one extra character so the caller can reject an oversized plan.

function record(value:unknown):value is Record<string,unknown>{
 return !!value&&typeof value==='object'&&!Array.isArray(value);
}

// Treat arguments as untrusted. Only a simple source filename and a requested
// starting line can leave this boundary, never a search term or result text.
function readTarget(args:unknown){
 if(!record(args)||typeof args.path!=='string'||args.path.length>260)return '';
 const parts=args.path.replaceAll('\\','/').replace(/^\.\//,'').split('/');
 if(parts.some(part=>!/^[-_\p{L}\p{N}][._\p{L}\p{N}-]*$/u.test(part)))return '';
 const name=parts.at(-1);
 if(!name||name.length>90||!/^.+\.[a-z][a-z0-9]{0,11}$/i.test(name)||
  /(?:password|passwd|credential|private|secret|api[_-]?key|access[_-]?key|token|cookie|authorization|bearer|密钥|私钥|凭据|密码|口令|令牌|gh[pousr]_|sk-|AKIA|[a-z0-9_-]{48,}|\.(?:pem|key|p12|pfx|env)$)/i.test(name)||
  /(?:^|[._-])[a-z]\d{7,}(?:[._-]|$)/i.test(name)||
  redactDiagnostic(name)!==name)return '';
 const offset=args.offset;
 return name+(typeof offset==='number'&&Number.isSafeInteger(offset)&&offset>0&&offset<=10000000?'（从第 '+offset+' 行开始）':'');
}

function assistantText(message:Record<string,unknown>){
 if(typeof message.content==='string')return message.content.slice(0,limit);
 let answer='';
 if(Array.isArray(message.content))for(const part of message.content){
  if(!record(part)||part.type!=='text'||typeof part.text!=='string')continue;
  answer+=part.text.slice(0,limit-answer.length);
  if(answer.length===limit)break;
 }
 return answer;
}

// Pi JSON mode writes one record per stdout line. Only completed assistant
// messages can supply edits. Deltas, tool output and session metadata cannot.
export function piStream(emit:(activity:PiActivity)=>void,acknowledge?:(message:string)=>void,observeRead?:(path:unknown)=>void){
 const pending=new Map<string,{tool:string;action:string}>();
 let plain='',streaming=false,answer='',awaitingText=false;
 let latest:Completion={};
 function take(message:unknown){
  answer='';latest={};
  if(!record(message)||message.role!=='assistant')return;
  if(typeof message.model==='string'&&message.model)latest.model=message.model;
  if(typeof message.stopReason==='string')latest.finishReason=message.stopReason;
  if(message.stopReason!==undefined&&message.stopReason!=='stop'&&message.stopReason!=='length')return;
  const text=assistantText(message);
  if(text)latest.content=text;
  // Classification can diagnose a truncated reply, but edits require a complete answer.
  if(message.stopReason!=='length')answer=text;
 }
 function completion():Completion{
  return streaming?{...latest}:plain?{content:plain}:{};
 }
 function line(raw:string){
  let event:unknown;
  try{event=JSON.parse(raw);}catch{event=undefined;}
  if(!record(event)||typeof event.type!=='string'){
   // Older print-mode callers return plain JSON, sometimes over multiple lines.
   if(!streaming&&plain.length<limit)plain+=((plain?'\n':'')+raw).slice(0,limit-plain.length);
   return;
  }
  streaming=true;plain='';
  switch(event.type){
   case 'agent_start':
   case 'turn_start':
    awaitingText=false;answer='';latest={};return;
   case 'message_start':
    awaitingText=record(event.message)&&event.message.role==='assistant';
    answer='';latest={};return;
   case 'message_update':{
    latest={};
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
    if(event.willRetry){answer='';latest={};}
    else if(Array.isArray(event.messages)&&event.messages.length)take(event.messages.at(-1));
    else if(event.messages!==undefined)latest={};
    if(event.aborted)latest={};
    pending.clear();return;
   case 'agent_settled':
    if(event.aborted){answer='';latest={};}
    return;
   case 'auto_retry_start':latest={};return;
   case 'tool_execution_start':
   case 'tool_execution_end':latest={};break;
   default:return;
  }
  const {toolName:tool,toolCallId:id}=event;
  if(typeof tool!=='string'||typeof id!=='string'||!id||id.length>512)return;
  const title=tools.get(tool);
  if(!title)return;
  if(event.type==='tool_execution_start'){
   answer='';
   if(tool==='read')observeRead?.(record(event.args)?event.args.path:undefined);
   const target=tool==='read'?readTarget(event.args):'';
   const action=target?'读取 '+target:title;
   if(pending.size<128)pending.set(id,{tool,action});
   emit({kind:'text',title,body:'正在'+action+'…'});
  }else{
   const start=pending.get(id);
   pending.delete(id);
   const action=start?.tool===tool?start.action:title;
   const ms=event.durationMs;
   const duration=typeof ms==='number'&&ms>=0&&ms<=1800000?' · '+Math.round(ms)+' ms':'';
   emit({kind:'tool',tool,title,body:(event.isError?action+'未成功':'已'+action)+duration});
  }
 }
 return {line,finish:()=>streaming?answer:plain,completion};
}
