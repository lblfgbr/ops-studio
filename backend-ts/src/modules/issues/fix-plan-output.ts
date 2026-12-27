import {stripVTControlCharacters} from 'node:util';
import {z} from 'zod';

const envelope=z.object({
 type:z.literal('message_end').optional(),aborted:z.literal(false).optional(),willRetry:z.literal(false).optional(),
 message:z.object({role:z.literal('assistant'),stopReason:z.literal('stop').optional(),
  content:z.union([z.string(),z.array(z.object({type:z.string(),text:z.string().optional()}))])})
});
type Output={
 text:string;
 values:unknown[];
 format:'json'|'text'|'empty'|'incomplete'|'invalid'|'ambiguous';
 offset?:number;
};

// JSON.parse normally retains the last duplicate key, including escaped aliases.
// Count object members before and after parsing so a later path cannot replace an earlier one.
class DuplicateKey extends Error{}
export function strictJson(raw:string):unknown{
 let keys=0;
 const value:unknown=JSON.parse(raw,(_key,item:unknown)=>{
  if(item&&typeof item==='object'&&!Array.isArray(item))keys+=Object.keys(item).length;
  return item;
 });
 for(const token of raw.matchAll(/"(?:\\.|[^"\\])*"(?:\s*:)?/g))if(token[0].endsWith(':'))keys--;
 if(keys)throw new DuplicateKey();
 return value;
}

// Prose such as "[说明" on its own line must not swallow the answer.
// Once a JSON container starts, never promote nested edits out of a broken plan.
function scan(text:string):Output{
 const values:unknown[]=[];
 const ambiguous=():Output=>({text:'',values:[],format:'ambiguous'});
 let start=-1,depth=0,quoted=false,escaped=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(start<0){
   if(c==='<'&&/^<\/?(?:think|thinking|reasoning|analysis)\b/i.test(text.slice(i,i+16)))return ambiguous();
   if(c!== '{'&&c!=='[')continue;
   let next=i+1;
   while(next<text.length&&/\s/.test(text[next]!))next++;
   // Only ignore an unambiguously textual annotation. An object key, array
   // element or wrapper such as {plan: ...} must be parsed with its container.
   const annotation=/^[ \t]*[\p{L}][\p{L}\p{N} ._-]{0,100}(?:[\]}]|\r?\n)/u.exec(text.slice(i+1,i+112));
   if(annotation&&!/^(?:true|false|null)\b/.test(text.slice(next,next+6))){
    i+=annotation[0].length;continue;
   }
   start=i;depth=1;continue;
  }
  if(quoted){
   if(escaped)escaped=false;
   else if(c==='\\')escaped=true;
   else if(c==='"')quoted=false;
   continue;
  }
  if(c==='"')quoted=true;
  else if(c==='{'||c==='[')depth++;
  else if((c==='}'||c===']')&&--depth===0){
   try{values.push(strictJson(text.slice(start,i+1)));}
   catch(error){
    if(error instanceof DuplicateKey)return ambiguous();
    // V8 messages can contain source text. Only expose a numeric offset.
    const match=error instanceof SyntaxError&&/at position (\d+)/.exec(error.message);
    return {text,values:[],format:'invalid',...(match?{offset:start+Number(match[1])}:{})};
   }
   start=-1;
  }
 }
 if(start>=0)return {text,values:[],format:'incomplete',offset:text.length};
 return {text,values,format:values.length?'json':text.trim()?'text':'empty'};
}

export function planOutput(output:string):Output{
 const result=scan(stripVTControlCharacters(output));
 // Older print-mode callers may supply a final assistant envelope instead of text.
 if(!result.values.some(v=>v&&typeof v==='object'&&'message' in v))return result;
 const last=envelope.safeParse(result.values.at(-1));
 if(!last.success||result.values.some(v=>!v||typeof v!=='object'||!('message' in v)||'edits' in v||'segments' in v))
  return {text:'',values:[],format:'ambiguous'};
 const {content}=last.data.message;
 return scan(typeof content==='string'?content:content.filter(c=>c.type==='text').map(c=>c.text).join(''));
}

export function inspectPlanOutput(output:string):Record<string,string|number>{
 const {format,offset}=planOutput(output);
 return {jsonStatus:format,...(offset===undefined?{}:{jsonErrorOffset:offset})};
}
