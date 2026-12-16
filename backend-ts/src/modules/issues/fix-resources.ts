import {FixError} from './fix-log.js';

const localeDir=/(?:^|\/)(?:i18n|l10n|locales?|translations?|langs?|languages?)\//i;
const bundle=/(?:^|\/)(?:messages\.properties|(?:messages|labels|i18n|translations?)[._-][a-z]{2,3}(?:[-_][a-z0-9]{2,4})*\.(?:properties|json))$/i;
const encodingError=()=>new FixError('国际化资源包含无效字符或转义，请检查文件编码');
const duplicate=()=>new FixError('国际化资源存在重复键，请核对翻译条目');
function checked(text:string){
 if(/[\u0000\uFFFD\uD800-\uDFFF]/u.test(text))throw encodingError();
 return text;
}
function placeholders(value:string){
 const tokens=value.match(/\{\{\s*[\w.-]+\s*\}\}|[$#%]?\{[\w.-]+(?:,[^{}]*)?\}|%%|%(?:\d+\$)?[-+#,(<]*\d*(?:\.\d+)?[tT]?[a-zA-Z]/g);
 return JSON.stringify(tokens?.sort()??[]);
}
function unescapeProperty(text:string){
 const controls:Record<string,string>={n:'\n',t:'\t',r:'\r',f:'\f'};
 return checked(text.replace(/\\u([0-9a-fA-F]{4})|\\(.?)/g,(_,hex:string|undefined,c:string|undefined)=>{
  if(hex)return String.fromCharCode(parseInt(hex,16));
  if(!c||c==='u')throw encodingError();
  return controls[c]??c;
 }));
}
function properties(text:string){
 const entries=new Map<string,string>();
 let pending:string|undefined;
 for(const physical of text.split(/\r\n?|\n/)){
  const part=physical.replace(/^[ \t\f]+/,'');
  if(pending===undefined&&(!part||/^[#!]/.test(part)))continue;
  const line=(pending??'')+part;
  let end=line.length;
  while(end&&line[end-1]==='\\')end--;
  if((line.length-end)%2){pending=line.slice(0,-1);continue;}
  pending=undefined;
  // Only the first unescaped separator ends the key. Colons in the value are text.
  const raw=/^(?:\\.|[^\\:= \t\f])*/.exec(line)![0];
  const key=unescapeProperty(raw);
  if(entries.has(key))throw duplicate();
  const value=line.slice(raw.length).replace(/^[ \t\f]*[:=]?[ \t\f]*/,'');
  entries.set(key,placeholders(unescapeProperty(value)));
 }
 if(pending!==undefined)throw encodingError();
 return entries;
}
function jsonEntries(text:string){
 const entries=new Map<string,string>();
 let keys=0;
 function visit(value:unknown,path:string){
  if(value!==null&&typeof value==='object'){
   const array=Array.isArray(value);
   entries.set(path,array?'array':'object');
   for(const [name,child] of Object.entries(value)){
    if(!array)keys++;
    visit(child,path+'/'+checked(name).replaceAll('~','~0').replaceAll('/','~1'));
   }
  }else entries.set(path,typeof value==='string'?placeholders(checked(value)):value===null?'null':typeof value);
 }
 try{
  const root:unknown=JSON.parse(text);
  if(root===null||typeof root!=='object')throw new FixError('国际化 JSON 必须是对象或数组');
  visit(root,'');
  // JSON.parse keeps only the last duplicate. Count key tokens, skipping quoted values.
  for(const token of text.matchAll(/"(?:\\.|[^"\\])*"(?:\s*:)?/g))if(token[0].endsWith(':'))keys--;
  if(keys)throw duplicate();
 }catch(error){
  if(error instanceof FixError)throw error;
  throw new FixError('国际化 JSON 格式或转义无效，请检查翻译条目');
 }
 return entries;
}

export function validateResource(path:string,before:string,after:string):boolean{
 const name=path.replaceAll('\\','/');
 if(!/\.(?:properties|json)$/i.test(name)||!localeDir.test(name)&&!bundle.test(name))return false;
 const java=/\.properties$/i.test(name),parse=java?properties:jsonEntries;
 if(before&&before.startsWith('\uFEFF')!==after.startsWith('\uFEFF'))throw encodingError();
 before=before.replace(/^\uFEFF/,'');
 after=after.replace(/^\uFEFF/,'');
 if(java&&/\\u[0-9a-f]{4}/i.test(before)&&!/[^\x00-\x7f]/.test(before)&&/[^\x00-\x7f]/.test(after))
  throw new FixError('请保留国际化资源原有的 Unicode 转义编码');
 const next=parse(checked(after));
 if(before)for(const [key,signature] of parse(before)){
  if(!next.has(key))throw new FixError('国际化资源缺少原有键，请保留原键名');
  if(next.get(key)!==signature)throw new FixError('国际化资源的占位符或值类型已变化，请保留原有格式');
 }
 return true;
}
