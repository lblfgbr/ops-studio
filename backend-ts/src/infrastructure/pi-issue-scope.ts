// Loaded inside the Pi process. Keep this extension independent of app state.
import {lstatSync,readdirSync,realpathSync,type Stats} from 'node:fs';
import {dirname,isAbsolute,join,parse,resolve,sep} from 'node:path';

type ToolCall={toolName:string;input:Record<string,unknown>};
interface PiApi {
 on(event:'tool_call',handler:(event:ToolCall,ctx:{cwd:string})=>{block:true;reason:string}|undefined):void;
}

const protectedName=/^(?:\.git|\.hg|\.svn|\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.env(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|pfx|p12|jks))$/i;
const device=/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?:\.|$)/i;
const blocked={block:true as const,reason:'仅可访问本轮授权的仓库、Skill 包和服务日志。请指定具体文件或不含敏感目录及链接的子目录。'};
const tools=new Set(['read','ls','find','grep']);

// Pi interprets @, ~ and several Unicode spaces specially. Reject aliases,
// device/UNC paths and Windows alternate data streams before touching disk.
function local(path:string){
 if(!path||/^[@~]|^[\\/]{2}|[\x00-\x1f\x7f\u00a0\u2000-\u200a\u202f\u205f\u3000]/.test(path))return false;
 const windows=process.platform==='win32';
 if(!windows&&path.includes('\\'))return false;
 const body=windows?path.replace(/^[A-Za-z]:(?=[\\/])/,''):path;
 return !body.includes(':')&&body.split(/[\\/]/).every(part=>part==='.'||part==='..'||
  !/[. ]$/.test(part)&&!protectedName.test(part)&&!(windows&&device.test(part)));
}

function checked(path:string){
 // Check every component, including links that point back inside an allowed
 // directory. Require an existing exact path so Pi's read fallback cannot
 // substitute a different spelling when the requested file is absent.
 let current=parse(path).root,stat:Stats|undefined;
 for(const part of path.slice(current.length).split(sep)){
  current=join(current,part);
  stat=lstatSync(current);
  if(stat.isSymbolicLink())throw Error();
 }
 if(!stat||realpathSync.native(path)!==path)throw Error();
 return stat;
}

function identity(path:string){
 const info=lstatSync(path,{bigint:true});
 if(!info.isDirectory())throw Error();
 return [info.dev,info.ino,info.birthtimeNs].join(':');
}
function readRoots(value:string|undefined){
 const roots:{path:string;identity:string}[]=[];
 try{
  const paths:unknown=JSON.parse(value??'');
  if(!Array.isArray(paths))return [];
  for(const path of paths){
   if(typeof path!=='string'||!local(path)||!isAbsolute(path)||dirname(path)===path||resolve(path)!==path||!checked(path).isDirectory())return [];
   roots.push({path,identity:identity(path)});
  }
  return roots;
 }catch{return [];}
}

// Pi invokes rg/fd with --hidden. An innocent-looking glob can still match
// a protected descendant. Check the search tree independently of the glob.
function searchable(path:string){
 const directories=[path];
 while(directories.length){
  const dir=directories.pop()!;
  for(const entry of readdirSync(dir,{withFileTypes:true})){
   if(protectedName.test(entry.name)||entry.isSymbolicLink())return false;
   const child=join(dir,entry.name);
   if(entry.isDirectory())directories.push(child);
   else if(!entry.isFile()||lstatSync(child).nlink!==1)return false;
  }
 }
 return true;
}

export default function issueReadScope(pi:PiApi){
 const value=process.env.OPS_ISSUE_READ_ROOTS;
 delete process.env.OPS_ISSUE_READ_ROOTS;
 const roots=readRoots(value);
 pi.on('tool_call',({toolName,input},ctx)=>{
  if(!tools.has(toolName))return;
  try{
   const raw=input.path===undefined&&toolName!=='read'?'.':input.path;
   if(typeof raw!=='string'||!local(raw))return blocked;
   const path=resolve(ctx?.cwd??process.cwd(),raw);
   const root=roots.find(r=>path===r.path||path.startsWith(r.path+sep));
   if(!root||!local(path))return blocked;
   const stat=checked(path);
   if(identity(root.path)!==root.identity)return blocked;
   if(stat.isFile()){
    if(stat.nlink!==1||toolName!=='read'&&toolName!=='grep')return blocked;
   }else if(!stat.isDirectory()||toolName==='read')return blocked;
   // Pi ls calls stat on each child and follows directory links.
   if(toolName==='ls'&&readdirSync(path,{withFileTypes:true}).some(entry=>entry.isSymbolicLink()))return blocked;
   if(toolName==='find'||toolName==='grep'){
    const glob=toolName==='find'?input.pattern:input.glob;
    if(glob!==undefined&&(typeof glob!=='string'||!local(glob)||isAbsolute(glob)||glob.split(/[\\/]/).includes('..')))return blocked;
    if(stat.isDirectory()&&!searchable(path))return blocked;
   }
   // Pi uses the validated arguments for execution. Pin the lexical path so
   // an absolute path containing "link/.." cannot be reinterpreted by the OS.
   input.path=path;
  }catch{return blocked;}
 });
}
