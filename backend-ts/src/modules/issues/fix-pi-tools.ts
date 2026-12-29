import {redactDiagnostic} from '../autout/diagnostics.js';

type Fields=Record<string,unknown>;
function fields(value:unknown):value is Fields{
 return !!value&&typeof value==='object'&&!Array.isArray(value);
}
const positive=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0&&n<=10000000?n:0;
const testFile=(path:string)=>/(?:^|\/)(?:__tests__|tests?|testcases)(?:\/|$)|(?:^|\/)test_[^/]+$|[._-](?:test|spec)\.[a-z0-9]+$/i.test(path)||/Tests?\.[a-z0-9]+$/.test(path);
const source=/\.(?:java|kt|kts|scala|groovy|gradle|xml|jsp|html?|vue|svelte|[cm]?[jt]sx?|css|scss|less|jsonc?|md|txt|py|go|rs|c|cc|cpp|cs|h|hpp|rb|php|swift|dart|sql|proto|yml|yaml|toml|properties|conf|sh|ps1|bat)$/i;

// Never return directories, search terms, code, or tool messages. The only
// free-form display value is a checked, relative source file's basename.
function filename(path:unknown){
 if(typeof path!=='string'||path.length>260)return '';
 const parts=path.replaceAll('\\','/').replace(/^\.\//,'').split('/');
 if(parts.some(part=>!/^[-_\p{L}\p{N}][._\p{L}\p{N}-]*$/u.test(part)))return '';
 const name=parts.at(-1);
 if(!name||name.length>90||!source.test(name)||
  /(?:password|passwd|credential|private|secret|sensitive|api[_-]?key|access[_-]?key|token|cookie|authorization|bearer|密钥|私钥|凭据|密码|口令|令牌|gh[pousr]_|sk-|AKIA|[a-z0-9_-]{48,}|\.env\.)/i.test(name)||
  /(?:\d{1,3}\.){3}\d{1,3}|\d{7}/.test(name.normalize('NFKC').replace(/[-_]/g,''))||
  redactDiagnostic(name)!==name)return '';
 return name;
}

function scope(tool:string,args:Fields){
 const path=typeof args.path==='string'&&args.path.length<=260?args.path.replaceAll('\\','/'):'';
 const root=!path||path==='.'||path==='./';
 const testPath=testFile(path);
 if(tool==='ls')return root?'查看当前目录':testPath?'查看测试目录':'查看指定目录';
 const name=tool==='grep'&&filename(path);
 if(name)return '搜索 '+name;
 const glob=tool==='grep'?args.glob:args.pattern;
 const pattern=typeof glob==='string'&&glob.length<=260?glob:'';
 const ext=/^(?:\*\*\/)?\*(\.[a-z]{1,10})$/i.exec(pattern)?.[1];
 const target=testPath||testFile(pattern)?'测试文件':ext&&source.test(ext)?ext.toLowerCase()+' 文件':'';
 return (tool==='grep'?'搜索':'查找')+(root?'当前工作区':'指定范围')+(target?'中的 '+target:'');
}

export function startTool(tool:string,fallback:string,input:unknown){
 const args=fields(input)?input:{};
 const name=tool==='read'?filename(args.path):'';
 const offset=tool==='read'?positive(args.offset):0;
 const limit=tool==='experience_search'?0:positive(args.limit);
 const title=name?'读取 '+name:['ls','find','grep'].includes(tool)?scope(tool,args):fallback;
 const range=[offset?'从第 '+offset+' 行开始':'',limit?'最多 '+limit+(tool==='read'?' 行':' 条'):''].filter(Boolean);
 const request=title+(range.length?'（'+range.join('，')+'）':'');
 return {tool,title,request,name,first:args.offset===undefined?1:offset,limit,started:performance.now()};
}
type Call=ReturnType<typeof startTool>;
type Observe=(filename:string,first:number,last:number)=>void;

// Pi's "more lines in file" footer means the requested page ended. Only a
// "Showing lines" footer or explicit tool metadata signals a read cap.
function readLines(call:Call,text:string,details:Fields,observe?:Observe){
 const truncation=fields(details.truncation)?details.truncation:{};
 const output=text.replace(/\n$/,'');
 const footer=/\n\n\[(?:Showing lines (\d+)-(\d+) of (\d+)(?: \([^\n\]]{1,60}\))?|\d+ more lines? in file)\. Use offset=(\d+) to continue\.\]$/.exec(output);
 const limited=!!footer?.[1]||truncation.truncated===true||truncation.lastLinePartial===true;
 const suffix=limited?' · 达到读取上限':'';
 if(truncation.firstLineExceedsLimit===true||/^\[Line \d+ is .{1,60}exceeds .{1,60} limit/i.test(text))return '首行超出读取上限';
 const tail=output.slice(output.lastIndexOf('\n')+1);
 if(!call.first||!text||!footer&&tail.startsWith('[')&&/offset=|truncated|limit|showing lines|more lines? in file/i.test(tail))
  return '已'+call.request+suffix;
 const content=footer?output.slice(0,footer.index):output;
 const rows=content.split('\n').length;
 const last=call.first+rows-1;
 const next=footer?positive(Number(footer[4])):0;
 if(!positive(last)||call.limit&&rows>call.limit||truncation.outputLines!==undefined&&truncation.outputLines!==rows||
    footer&&(next!==last+1||footer[1]&&(Number(footer[1])!==call.first||Number(footer[2])!==last||Number(footer[3])<=last)))
  return '已'+call.request+suffix;
 if(call.name&&truncation.lastLinePartial!==true)observe?.(call.name,call.first,last);
 const range='第 '+call.first+(rows>1?'–'+last:'')+' 行';
 const resume=limited&&next&&truncation.lastLinePartial!==true?'，可从第 '+next+' 行继续':'';
 return '已'+call.title+' · '+range+' · '+rows+' 行'+suffix+resume;
}

function listing(tool:string,text:string,details:Fields){
 const grep=tool==='grep',ls=tool==='ls';
 if(grep&&/^No matches found\.?$/.test(text))return '本次搜索未命中';
 if(tool==='find'&&/^No files found(?: matching pattern)?\.?$/.test(text))return '未找到匹配的文件';
 if(ls&&/^\(empty directory\)$/i.test(text))return '目录为空';
 const files=new Set<string>(),matches=new Set<string>(),directories=new Set<string>(),examples:string[]=[];
 let testCount=0,hidden=false;
 // Only count distinct, safely identifiable entries. Context lines and the
 // trailing limit notices in grep output are not matches.
 const lines=text.split('\n',2049);
 for(const line of lines.slice(0,2048)){
  if(ls&&/^[-_\p{L}\p{N}][._\p{L}\p{N}-]{0,89}\/$/u.test(line)){directories.add(line);continue;}
  const match=grep?/^([^:\n]{1,260}):([1-9]\d{0,7}):/.exec(line):undefined;
  const number=positive(Number(match?.[2]));
  if(grep&&!number)continue;
  const path=(match?.[1]??line).replaceAll('\\','/').replace(/^\.\//,'');
  const name=filename(path);
  if(!name){if(line)hidden=true;continue;}
  const key=path+':'+number;
  if(grep?matches.has(key):files.has(path))continue;
  if(!files.has(path)&&testFile(path))testCount++;
  files.add(path);
  if(grep)matches.add(key);
  if(examples.length<3)examples.push(name+(grep?':'+number:''));
 }
 const tail=lines.at(-1)??'';
 const capped=lines.length>2048||details.linesTruncated===true||
  fields(details.truncation)&&details.truncation.truncated===true||
  [details.matchLimitReached,details.resultLimitReached,details.entryLimitReached].some(n=>n===true||positive(n))||
  tail.startsWith('[')&&/limit reached|truncated|limit exceeded/i.test(tail);
 const counts=[directories.size?directories.size+' 个目录':'',files.size?files.size+' 个文件':''].filter(Boolean).join('、');
 if(!counts)return capped?'结果已截断':'';
 const title=grep?'匹配到 '+matches.size+' 行':'找到 '+counts;
 const body=[examples.join('、'),grep?'涉及 '+counts:'',testCount?'测试相关 '+testCount+' 个文件':'',
  capped?'结果已截断，仅统计可见内容':hidden?'仅统计可见内容':''].filter(Boolean).join(' · ');
 return {title,body};
}

function experience(text:string){
 let data:unknown;
 try{data=JSON.parse(text);}catch{data=text;}
 if(fields(data)&&Array.isArray(data.refs)&&data.refs.length<=3){
  if(data.refs.length)return data.refs.every(r=>fields(r)&&typeof r.excerpt==='string'&&r.excerpt.trim())?
   '新增 '+data.refs.length+' 条已确认经验':'';
  data=data.message;
 }
 switch(data){
  case '当前版本暂无其他匹配的问题解决经验。':return '当前版本没有新的匹配经验';
  case '已检索过相同线索，请使用已有结果。':return '已检索过相同线索';
  case '已达到本次补查次数上限。':return '已达补查次数上限';
  case '已达到本次补查片段上限。':return '已达补查片段上限';
  case '请仅提供简短且不含敏感信息的检索词。':
  case '请只提供单行检索词，长度为 2 到 160 个字符。':return '检索词未通过校验';
  case '补充检索暂不可用，请依据已有证据继续分析。':
  case '本次补充检索不可用，请依据已有证据继续分析。':return '经验补查暂不可用';
  default:return '';
 }
}

function summary(call:Call,result:unknown,observe?:Observe){
 if(!fields(result)||!Array.isArray(result.content)||result.content.length!==1)return '';
 const part=result.content[0];
 if(!fields(part)||part.type!=='text'||typeof part.text!=='string'||part.text.length>131072)return '';
 const text=part.text.replaceAll('\r\n','\n');
 if(/[\x00\r]/.test(text))return '';
 const details=fields(result.details)?result.details:{};
 if(call.tool==='read')return readLines(call,text,details,observe);
 if(call.tool==='experience_search')return experience(text);
 return ['grep','find','ls'].includes(call.tool)?listing(call.tool,text.trimEnd(),details):'';
}

export function endTool(start:Call|undefined,fallback:string,event:Fields,observe?:Observe){
 const title=start?.title??fallback;
 const ms=event.durationMs??(start?performance.now()-start.started:undefined);
 const duration=typeof ms==='number'&&ms>=0&&ms<=1800000?Math.round(ms)+' ms':'';
 const detail=event.isError?title+'未成功':start&&summary(start,event.result,observe)||'已'+title;
 const result=typeof detail==='string'?{title,body:detail}:detail;
 return {title:result.title,body:[result.body,duration].filter(Boolean).join(' · ')};
}
