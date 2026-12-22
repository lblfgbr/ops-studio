import {FixError} from './fix-log.js';

const localeDir=/(?:^|\/)(?:i18n|l10n|locales?|translations?|langs?|languages?)\//i;
const bundle=/(?:^|\/)(?:messages\.properties|(?:messages|labels|i18n|translations?)[._-][a-z]{2,3}(?:[-_][a-z0-9]{2,4})*\.(?:properties|json))$/i;
const invalid=/[\u0000\uFFFD\uD800-\uDFFF]/u;
const nonAscii=/[^\x00-\x7f]/;
const lineBreaks=(text:string)=>text.match(/\r\n?|\n/g)?.length??0;
type Entries=Map<string|Pointer,{signature:string;line:number}>;

export class ResourceError extends FixError {
 // Keep repository keys out of error messages and serialized diagnostics.
 readonly #key:string|undefined;
 get key(){return this.#key;}
 constructor(message:string,key?:string,readonly line?:number,readonly beforeLine?:number){
  super(message);
  this.#key=key;
 }
}
const encodingError=(line?:number,key?:string)=>new ResourceError('国际化资源包含无效字符或转义，请检查文件编码',key,line);
const duplicate=(key:string,line:number)=>new ResourceError('国际化资源存在重复键，请核对翻译条目',key,line);
function checked(text:string,line:number,key?:string|Pointer){
 if(invalid.test(text))throw encodingError(line,key?.toString());
 return text;
}
function placeholders(value:string){
 const tokens=value.match(/\{\{\s*[\w.-]+\s*\}\}|[$#%]?\{[\w.-]+(?:,[^{}]*)?\}|%%|%(?:\d+\$)?[-+#,(<]*\d*(?:\.\d+)?[tT]?[a-zA-Z]/g);
 return JSON.stringify(tokens?.sort()??[]);
}
function unescapeProperty(text:string,line:number,key?:string){
 const controls:Record<string,string>={n:'\n',t:'\t',r:'\r',f:'\f'};
 return checked(text.replace(/\\u([0-9a-fA-F]{4})|\\(.?)/g,(_,hex:string|undefined,c:string|undefined)=>{
  if(hex)return String.fromCharCode(parseInt(hex,16));
  if(!c||c==='u')throw encodingError(line,key);
  return controls[c]??c;
 }),line,key);
}
function properties(text:string){
 const entries:Entries=new Map();
 let pending:string|undefined;
 let start=1;
 for(const [index,physical] of text.split(/\r\n?|\n/).entries()){
  const part=physical.replace(/^[ \t\f]+/,'');
  if(pending===undefined&&(!part||/^[#!]/.test(part)))continue;
  if(pending===undefined)start=index+1;
  const line=(pending??'')+part;
  let end=line.length;
  while(end&&line[end-1]==='\\')end--;
  if((line.length-end)%2){pending=line.slice(0,-1);continue;}
  pending=undefined;
  // Only the first unescaped separator ends the key. Colons in the value are text.
  const raw=/^(?:\\.|[^\\:= \t\f])*/.exec(line)![0];
  const key=unescapeProperty(raw,start);
  if(entries.has(key))throw duplicate(key,start);
  const value=line.slice(raw.length).replace(/^[ \t\f]*[:=]?[ \t\f]*/,'');
  entries.set(key,{signature:placeholders(unescapeProperty(value,start,key)),line:start});
 }
 if(pending!==undefined)throw encodingError(start);
 return entries;
}
// Share paths between versions. Expanding all prefixes of a deeply nested
// array into strings would require quadratic space. Format only a failing key.
class Pointer {
 private children?:Map<string,Pointer>;
 constructor(private parent?:Pointer,private name=''){}
 child(name:string){
  const children=this.children??=new Map<string,Pointer>();
  let child=children.get(name);
  if(!child)children.set(name,child=new Pointer(this,name));
  return child;
 }
 toString(){
  const parts:string[]=[];
  for(let p:Pointer=this;p.parent;p=p.parent)parts.push('/'+p.name.replaceAll('~','~0').replaceAll('/','~1'));
  return parts.reverse().join('');
 }
}
function jsonEntries(text:string,base:Pointer){
 const entries:Entries=new Map();
 try{
  const root:unknown=JSON.parse(text);
  if(root===null||typeof root!=='object')throw new ResourceError('国际化 JSON 必须是对象或数组');
  // JSON.parse validates syntax but loses duplicate keys and line numbers.
  // Walk the validated tokens in source order, including array positions.
  const stack:Array<{path:Pointer;index:number}|{path:Pointer;key?:string}>=[];
  let offset=0,line=1;
  for(const token of text.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\]]|[^\s{}\[\],:"]+/g)){
   line+=lineBreaks(text.slice(offset,token.index));
   const raw=token[0];
   offset=token.index+raw.length;
   if(raw==='}'||raw===']'){stack.pop();continue;}
   const parent=stack.at(-1);
   if(parent&&!('index' in parent)&&parent.key===undefined){
    const name:unknown=JSON.parse(raw);
    if(typeof name!=='string')throw encodingError(line);
    parent.key=checked(name,line);
    continue;
   }
   const path=parent?parent.path.child('index' in parent?String(parent.index++):parent.key!):base;
   if(parent&&!('index' in parent))delete parent.key;
   if(entries.has(path))throw duplicate(path.toString(),line);
   if(raw==='{'||raw==='['){
    stack.push(raw==='['?{path,index:0}:{path});
    entries.set(path,{signature:raw==='['?'array':'object',line});
   }else{
    const value:unknown=JSON.parse(raw);
    const signature=typeof value==='string'?placeholders(checked(value,line,path)):value===null?'null':typeof value;
    entries.set(path,{signature,line});
   }
  }
 }catch(error){
  if(error instanceof FixError)throw error;
  const position=error instanceof SyntaxError?/\(line (\d+) column \d+\)$/.exec(error.message):undefined;
  throw new ResourceError('国际化 JSON 格式或转义无效，请检查翻译条目',undefined,position?Number(position[1]):undefined);
 }
 return entries;
}

function resourceParser(path:string){
 const name=path.replaceAll('\\','/');
 if(!/\.(?:properties|json)$/i.test(name)||!localeDir.test(name)&&!bundle.test(name))return;
 return /\.properties$/i.test(name)?properties:jsonEntries;
}

export function normalizeResource(path:string,before:string,after:string):string{
 if(resourceParser(path)!==properties||before.startsWith('\uFEFF')!==after.startsWith('\uFEFF'))return after;
 const bom=before.startsWith('\uFEFF')?'\uFEFF':'';
 const original=before.slice(bom.length),body=after.slice(bom.length);
 // Only a real Java escape establishes the convention. A literal \\uXXXX does not.
 if(nonAscii.test(original)||!/(?:^|[^\\])(?:\\\\)*\\u[0-9a-fA-F]{4}/.test(original)||
    !nonAscii.test(body)||invalid.test(body)||body.includes('\uFEFF'))return after;
 // An odd preceding backslash would escape the inserted backslash.
 if(/(?:^|[^\\])(?:\\\\)*\\[^\x00-\x7f]/.test(body))return after;
 // Java escapes encode UTF-16 code units, including both halves of a valid pair.
 return bom+body.replace(/[^\x00-\x7f]/g,c=>'\\u'+c.charCodeAt(0).toString(16).toUpperCase().padStart(4,'0'));
}

export function validateResource(path:string,before:string,after:string):boolean{
 const parse=resourceParser(path);
 if(!parse)return false;
 if(before&&before.startsWith('\uFEFF')!==after.startsWith('\uFEFF'))throw encodingError(1);
 before=before.replace(/^\uFEFF/,'');
 after=after.replace(/^\uFEFF/,'');
 const base=new Pointer();
 let original:Entries|undefined;
 try{if(before)original=parse(before,base);}
 catch(error){
  // A broken baseline cannot be repaired by retrying a proposed edit.
  if(error instanceof ResourceError)throw new FixError(error.message);
  throw error;
 }
 const bad=after.search(invalid);
 if(bad!==-1)throw encodingError(1+lineBreaks(after.slice(0,bad)));
 const index=after.search(nonAscii);
 if(parse===properties&&/\\u[0-9a-f]{4}/i.test(before)&&!nonAscii.test(before)&&index!==-1)
  throw new ResourceError('请保留国际化资源原有的 Unicode 转义编码',undefined,1+lineBreaks(after.slice(0,index)));
 const next=parse(after,base);
 if(original)for(const [key,entry] of original){
  const updated=next.get(key);
  if(!updated)throw new ResourceError('国际化资源缺少原有键，请保留原键名',key.toString(),undefined,entry.line);
  if(updated.signature!==entry.signature)
   throw new ResourceError('国际化资源的占位符或值类型已变化，请保留原有格式',key.toString(),updated.line,entry.line);
 }
 return true;
}
