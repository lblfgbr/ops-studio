import type {LogSink} from '../../infrastructure/file-logs.js';
import {issueCategories} from '../../../../shared/issue-categories.js';
import {redactDiagnostic} from '../autout/diagnostics.js';
import type {CompletionDetails,Models} from '../models/models.js';

export type CategoryLog={logs:LogSink;source:'fetch'|'infer'|'preview';batch:string};
type Attempt={
 phase:'initial'|'correction'|'review';attempt:number;format:'json'|'compact';durationMs:number;
 failure:'json'|'fields'|'output_limit'|'evidence'|'context'|'upstream';reason:string
};

const fields=new Set<string>([
 ...issueCategories,'其他','高','中','低','分类','置信度','理由','分析依据','方案','来源','内容','证据',
 '信息初判','发生环境','发生时间','问题描述','详情文本','状态','说明','清晰','部分清晰','不清晰','复现条件',
 '影响范围','资料矛盾','涉及','同一场景','依据一','依据二','建议补充','分类开始','分类结束','json','true','false','null'
]);
// Broken JSON cannot be safely scrubbed by walking object keys. Preserve its
// delimiters, misplaced quotes, whitespace and known vocabulary in place.
function mask(text:string){
 return text.replace(/[^{}[\]"'“”‘’：:,，\\`【】 \r\n\t]+/g,word=>fields.has(word)?word:'*'.repeat(word.length));
}
const half=8192;
function safeReply(content:string|undefined){
 if(content===undefined)return {response:null,responseChars:0,logTruncated:false};
 const text=content.replace(/<(think|analysis|reasoning)>[\s\S]*?(?:<\/\1>|$)/gi,'[REDACTED]');
 const logTruncated=text.length>2*half;
 const response=logTruncated?mask(text.slice(0,half))+'…'+mask(text.slice(-half)):mask(text);
 return {response,responseChars:content.length,logTruncated};
}
const sensitiveName=/\/\/|\.\.|(?:\d{1,3}\.){3}\d{1,3}|(?:^|[/:_.-])(?:sk-|gh[pousr]_|AKIA|[a-z]\d{7,}|eyJ[\w-]+\.)|^\d{7,}$|token|secret|password|bearer|api[_-]?key|[\da-z]{32,}/i;
function modelName(value:string|undefined,keys:(string|undefined)[]){
 if(!value)return null;
 if(!/^[a-z0-9][\w.:/-]{0,159}$/i.test(value)||sensitiveName.test(value)||redactDiagnostic(value)!==value
  ||keys.some(key=>value===key||key&&key.length>=4&&value.includes(key)))return '[REDACTED]';
 return value;
}

export function logCategoryFailure(log:CategoryLog&{id:string},provider:ReturnType<Models['current']>['text'],reply:CompletionDetails,attempt:Attempt){
 try{
  const chain=[provider,...provider.fallbacks??[]],selected=chain[reply.providerIndex??0]??provider;
  const keys=chain.map(item=>item.key);
  const finishReason=['length','max_tokens','stop','end_turn','content_filter','tool_calls','toolUse','error','aborted'].find(v=>v===reply.finishReason);
  log.logs.task('issues','classification',{
   time:new Date().toISOString(),event:'classification_failed',id:log.id,batch:log.batch,source:log.source,...attempt,
   provider:provider.active?'text':'pi',requestedModel:provider.active?modelName(selected.model,keys):null,
   model:modelName(reply.model,keys),status:reply.status,finishReason:finishReason??null,
   outputLimit:provider.active?selected.maxOutputTokens??null:null,outputUsed:reply.outputUsed??null,
   segmented:reply.segmented,...safeReply(reply.content)
  });
 }catch{
  process.stderr.write('[issues] 分类诊断日志写入失败，请检查日志目录。\n');
 }
}
