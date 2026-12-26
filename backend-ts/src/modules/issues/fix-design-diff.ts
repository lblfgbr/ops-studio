import {utTestFile} from '../autout/languages.js';
import {evidenceText} from './agent-input.js';

type Prepared={fresh:boolean;original:string;content:string};
type Edit={path:string;before:string;after:string};
type Hunk={oldStart:number;newStart:number;lines:string[];edits:number[];truncated?:boolean};
export type DesignFile={path:string;kind:'code'|'test'|'doc'|'other';fresh:boolean;hunks:Hunk[];redacted?:boolean;truncated?:boolean};

function kind(path:string):DesignFile['kind']{
 if(/\.(?:mdx?|markdown|rst|adoc)$/i.test(path)||/^docs?\//i.test(path))return 'doc';
 if(utTestFile(path)||utTestFile(path,'JS')||/Tests?\.\w+$/.test(path)||/(?:^|\/)(?:__tests__|tests?|specs?)\/|(?:\.test|\.spec|_test)\.\w+$|(?:^|\/)test_\w+\.py$/i.test(path))return 'test';
 return /\.(?:java|[cm]?[jt]sx?|vue|svelte|py|rs|go|kt|scala|[ch](?:pp)?|cs|rb|php|sh|sql|css|scss|less|html?)$/i.test(path)?'code':'other';
}

// Only the already-validated repository-relative path is given to the view.
// Exclude whole secret stores and multi-line material before selecting lines.
const privatePath=/(?:^|\/)(?:\.env|\.ssh|\.aws|\.kube|\.npmrc|\.netrc|\.pypirc|\.htpasswd|\.git-credentials|kubeconfig|id_(?:rsa|dsa|ecdsa|ed25519)|auth\.json|secrets?|credentials?|passwords?|passwd|keystore)(?:[./_-]|$)|\.(?:pem|key|p12|pfx|jks|ppk|keystore|kdbx)$/i;
const key=/(?:password|passwd|pwd|credentials?|secret|(?:private|access|api)[ _-]?key|token|cookie|authorization|session[ _-]?(?:id|key|token)|signature|passphrase|security[ _-]?code|(?:user(?:name)?|login|auth)["']?\s*[:=]|密钥|私钥|凭据|密码|口令|令牌)/i;
function unsafeFile(text:string){
 if(/-----BEGIN [^\r\n]{0,64}(?:KEY|CERTIFICATE)-----|(?:^|\n)[ \t]*kind:[ \t]*Secret\b/i.test(text))return true;
 return text.split('\n').some(line=>{
  if(!key.test(line))return false;
  // Block scalars, arrays, continued strings and template literals can
  // contain a credential on a later line with no detectable field name.
  return line.length>600||/\bname\s*[:=]|[:=]\s*(?:[|>][+\d-]*|[\[{`]|['"]?\s*$)|\\\s*$|<\w+>\s*$/i.test(line);
 });
}
function unsafeLine(line:string){
 return key.test(line)||/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(line)||evidenceText(line)!==line.trim()||
  /(?:[a-z]:[\\/]|\/(?:Users|home|root|private|var|tmp|etc)\/)|\b(?:eyJ[\w-]+\.|xox[baprs]-|glpat-|github_pat_)|\[REDACTED\]/i.test(line);
}

// Preserve line endings for comparison, including a missing newline at EOF.
const rows=(s:string)=>s.match(/[^\n]+(?:\n|$)|\n/g)??[];
// An interval uses zero-based, half-open line offsets in the current text.
// delta records how far subsequent rows have moved from the original file.
type Span={start:number;end:number;delta:number;edits:number[]};
function replace(spans:Span[],start:number,end:number,delta:number,id:number){
 const span={start,end:end+delta,delta,edits:[id]};
 const next:Span[]=[];
 for(const old of spans){
  if(old.end<=start&&old.start<start)next.push(old);
  else if(old.start>=end&&old.end>end)next.push({...old,start:old.start+delta,end:old.end+delta});
  else{
   span.start=Math.min(span.start,old.start);
   span.end=Math.max(span.end,old.end+delta);
   span.delta+=old.delta;
   span.edits.push(...old.edits);
  }
 }
 next.push(span);
 return next.sort((a,b)=>a.start-b.start||a.end-b.end);
}

// Identify equal lines within a replacement, including large snippets that
// supplied unchanged context to disambiguate a match. Cap the alignment work.
type Budget={scan:number;cells:number;chars:number;lines:number;hunks:number};
function changed(old:string[],next:string[],budget:Budget){
 let start=0,m=old.length,n=next.length;
 while(start<m&&start<n&&old[start]===next[start])start++;
 while(m>start&&n>start&&old[m-1]===next[n-1]){m--;n--;}
 if(m===start&&n===start)return [];
 if(m===start||n===start)return [{a:start,b:start,m,n}];
 const width=n-start+1,cells=(m-start+1)*width;
 if(cells>Math.min(150000,budget.cells))return;
 budget.cells-=cells;
 const scores=new Uint32Array(cells);
 const at=(i:number,j:number)=>(i-start)*width+j-start;
 for(let i=m-1;i>=start;i--)for(let j=n-1;j>=start;j--){
  scores[at(i,j)]=old[i]===next[j]?1+scores[at(i+1,j+1)]!:Math.max(scores[at(i+1,j)]!,scores[at(i,j+1)]!);
 }
 const parts=[];
 let a=start,b=start;
 while(a<m||b<n){
  let i=a,j=b;
  while(i<m&&j<n&&old[i]!==next[j]){
   if(scores[at(i+1,j)]!>=scores[at(i,j+1)]!)i++;
   else j++;
  }
  if(i===m||j===n){i=m;j=n;}
  if(i>a||j>b)parts.push({a,b,m:i,n:j});
  a=i+1;b=j+1;
 }
 return parts;
}

// Replay only to track which proposal items produced each interval. A later
// edit can move or rewrite an earlier one, or remove it altogether. Never use
// the model's before/after strings as display rows.
function locate(file:Prepared,edits:{id:number;edit:Edit}[],budget:Budget){
 let text=file.original,spans:Span[]=[];
 for(const {id,edit} of edits){
  budget.scan-=text.length+edit.before.length+edit.after.length;
  if(budget.scan<0)return;
  const eol=text.includes('\r\n')?'\r\n':'\n';
  const before=edit.before.replace(/\r?\n/g,eol),after=edit.after.replace(/\r?\n/g,eol);
  const start=text.indexOf(before),end=start+before.length;
  if(start<0)return;
  const left=start?text.lastIndexOf('\n',start-1)+1:0,right=text.indexOf('\n',end);
  const suffix=text.slice(end,right<0?text.length:right+1);
  const prefix=text.slice(left,start);
  const original=rows(prefix+before+suffix),replacement=rows(prefix+after+suffix);
  const parts=changed(original,replacement,budget);
  if(!parts||spans.length+parts.length>256)return;
  let line=0;
  for(let i=0;i<left;i++)if(text[i]==='\n')line++;
  // Apply from bottom to top so each part refers to the same initial rows.
  for(const {a,b,m,n} of parts.reverse())spans=replace(spans,line+a,line+m,n-b-(m-a),id);
  text=text.slice(0,start)+after+text.slice(end);
 }
 if(text===file.content)return spans;
}

function preview(path:string,file:Prepared,edits:{id:number;edit:Edit}[],budget:Budget):DesignFile{
 // This is the checked repository-relative map key. The free-text credential
 // filter treats long directory chains as tokens and would drop the entire diff.
 const result:DesignFile={path,kind:kind(path),fresh:file.fresh,hunks:[]};
 const size=file.original.length+file.content.length;
 if(privatePath.test(path))return {...result,redacted:true};
 if(!budget.hunks||size>2_000_000||(budget.scan-=size)<0||
  [file.original,file.content].some(text=>text.split('\n',60001).length>60000))return {...result,truncated:true};
 if(unsafeFile(file.original)||unsafeFile(file.content))return {...result,redacted:true};
 const spans=locate(file,edits,budget);
 if(!spans)return {...result,truncated:true};
 const old=rows(file.original),next=rows(file.content);
 let shift=0;
 for(const span of spans){
  const start=span.start-shift;
  shift+=span.delta;
  const before=old.slice(start,span.end-shift),after=next.slice(span.start,span.end);
  const parts=changed(before,after,budget);
  if(!parts){result.truncated=true;continue;}
  for(const {a,b,m,n} of parts){
   if(!budget.hunks||!budget.lines||budget.chars<1)return {...result,truncated:true};
   budget.hunks--;
   const hunk:Hunk={oldStart:start+a+1,newStart:span.start+b+1,lines:[],edits:[...new Set(span.edits)].sort((x,y)=>x-y)};
   result.hunks.push(hunk);
   const limit=Math.min(100,budget.lines);
   const append=(prefix:string,lines:string[],max:number)=>{
    for(const row of lines){
     if(hunk.lines.length>=max||budget.chars<1){
      result.truncated=hunk.truncated=true;
      return;
     }
     const line=row.replace(/\r?\n$/,'');
     let value=line;
     if(line.length>600||line.length>budget.chars){
      result.truncated=hunk.truncated=true;
      value='[长行已省略]';
     }else if(unsafeLine(line)){
      result.redacted=true;
      value='[已脱敏]';
     }
     hunk.lines.push(prefix+value);
     budget.chars-=value.length+1;
     budget.lines--;
    }
   };
   // Leave room for the proposed replacement even on a large removal.
   append('-',before.slice(a,m),limit-Math.min(n-b,Math.floor(limit/2)));
   append('+',after.slice(b,n),limit);
  }
 }
 return result;
}

export function designDiff(files:ReadonlyMap<string,Prepared>,edits:readonly Edit[]):DesignFile[]{
 const budget:Budget={scan:24_000_000,cells:1_000_000,chars:64000,lines:900,hunks:120};
 const numbered=edits.map((edit,index)=>({edit,id:index+1,path:edit.path.replaceAll('\\','/').replace(/^\.\//,'')}));
 return Array.from(files,([path,file])=>preview(path,file,numbered.filter(item=>item.path===path),budget));
}
