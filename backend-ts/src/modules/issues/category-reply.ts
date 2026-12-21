// Only normalize punctuation outside strings and literal whitespace inside them.
// Never infer a missing quote, a closing bracket or which of several answers to use.
function normalize(text:string){
 let quoted=false,from=0,out='';
 for(let i=0;i<text.length;i++){
  const char=text[i]!;
  if(quoted&&char==='\\'){i++;continue;}
  if(char==='"'){quoted=!quoted;continue;}
  let replacement=char;
  if(quoted){
   if(char==='\n')replacement='\\n';
   if(char==='\r')replacement='\\r';
   if(char==='\t')replacement='\\t';
  }else if(char==='：')replacement=':';
  else if(char==='，'||char===','){
   let next=i+1;
   while(next<text.length&&/\s/.test(text[next]!))next++;
   replacement=text[next]==='}'||text[next]===']'?'':',';
  }
  if(replacement!==char){
   out+=text.slice(from,i)+replacement;
   from=i+1;
  }
 }
 return out+text.slice(from);
}

export function categoryJson(text:string):unknown{
 let value:unknown;
 try{value=JSON.parse(text);}
 catch{
  const fixed=normalize(text);
  if(fixed===text)throw Error();
  text=fixed;
  value=JSON.parse(text);
 }
 // Like resource-file validation, count key tokens because JSON.parse silently keeps the last duplicate.
 const pending=[value];
 let keys=0;
 while(pending.length){
  const item=pending.pop();
  if(!item||typeof item!=='object')continue;
  const children=Object.values(item);
  if(!Array.isArray(item))keys+=children.length;
  for(const child of children)if(child&&typeof child==='object')pending.push(child);
 }
 for(const token of text.matchAll(/"(?:\\.|[^"\\])*"(?:\s*:)?/g))if(token[0].endsWith(':'))keys--;
 if(keys)throw Error();
 return value;
}

// The compact protocol is accepted only on the one category correction attempt.
export function compactCategory(text:string){
 const lines=text.split(/\r?\n/).map(line=>line.trim());
 if(lines.length!==8||lines[0]!=='【分类开始】'||lines[7]!=='【分类结束】')return;
 const values=['分类','置信度','理由','依据一','依据二','方案'].map((field,index)=>{
  const line=lines[index+1]!;
  if(line.startsWith(field+'：')||line.startsWith(field+':'))return line.slice(field.length+1).trim();
 });
 if(values.some(value=>!value)||!['高','中','低'].includes(values[1]!))return;
 const [分类,置信度,理由,first,second,方案]=values;
 return {分类,置信度,理由,分析依据:[first,second],方案};
}
