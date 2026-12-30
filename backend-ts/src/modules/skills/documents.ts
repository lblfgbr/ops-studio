import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify,toUSVString} from 'node:util';
import {crc32,inflateRaw} from 'node:zlib';
import {isMap,parseDocument} from 'yaml';
import {ZipFile} from 'yazl';
import {z} from 'zod';
import {projectSkillRoot} from '../../infrastructure/pi-skills.js';
import {zipDirectory} from '../../infrastructure/zip.js';

const mib=1024*1024;
export const maxBytes=16*mib;
// Allow ZIP headers and directory records even for an incompressible, full package.
export const maxUploadBytes=maxBytes+mib;
const maxFile=8*mib,maxRefs=256;
const inflate=promisify(inflateRaw);
// Keep UTF-8 BOMs in file bodies so that an unchanged version exports the same bytes.
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
export const invalid=(message:string,statusCode=400)=>Object.assign(Error(message),{statusCode});
const tooLarge=()=>invalid('Skill 最多包含 256 个附加文件，单文件限 8 MiB，解压后合计限 16 MiB',413);
const plain=z.string().refine(s=>toUSVString(s)===s&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s));
const title=z.string().trim().min(1).max(100).regex(/^[^\r\n\t]+$/).pipe(plain);
const desc=z.string().trim().min(1).max(2000).pipe(plain);
const metadata=z.object({title,desc});
export type SkillFile={name:string;body:string;encoding?:'base64'};
const attachment=z.strictObject({name:z.string().min(1).max(240),body:plain,encoding:z.literal('base64').optional()})
 .transform(({name,body,encoding}):SkillFile=>encoding?{name,body,encoding}:{name,body});
export const documentFields={
 title,desc,text:z.string().max(64000).refine(s=>!!s.trim()).pipe(plain),
 rawHeader:z.string().max(16000).pipe(plain).optional(),
 refs:z.array(attachment).max(maxRefs)
};
export type SkillDocument={title:string;desc:string;text:string;rawHeader:string;refs:SkillFile[]};

export function checkPath(name:string){
 const parts=name.split('/');
 if(name.length>240||toUSVString(name)!==name||/[\\:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)||
    parts.some(p=>!p||Buffer.byteLength(p)>255||/[. ]$/.test(p)||/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?:\.|$)/i.test(p))){
  throw invalid('Skill 文件路径无效，请使用包内相对路径');
 }
}

// Include implicit directories in the check. A later file must not occupy a
// parent directory, even if its case or Unicode normalization differs.
function packagePaths(){
 const files=new Set<string>(),folders=new Set<string>();
 return (name:string,folder=false)=>{
  checkPath(name);
  const key=name.normalize('NFC').toUpperCase();
  if(files.has(key)||!folder&&folders.has(key))throw invalid('Skill 中存在重复的文件名或文件与目录重名');
  const parts=key.split('/');
  while(parts.length>1){
   parts.pop();
   const parent=parts.join('/');
   if(files.has(parent))throw invalid('Skill 中存在文件与目录重名');
   folders.add(parent);
  }
  if(folder)folders.add(key);
  else files.add(key);
 };
}

export function fileBytes(file:SkillFile){
 if(!file.encoding)return Buffer.from(file.body,'utf8');
 if(file.body.length>4*Math.ceil(maxFile/3))throw tooLarge();
 const bytes=Buffer.from(file.body,'base64');
 // Node's decoder silently ignores whitespace and invalid characters.
 if(bytes.toString('base64')!==file.body)throw invalid('Skill 二进制文件必须使用有效的 Base64 编码');
 return bytes;
}

function importedFile(name:string,bytes:Buffer):SkillFile{
 if(!/\.(?:pdf|png|jpe?g|gif|webp|avif|ico|bmp|zip|gz|bin|woff2?|ttf|otf|docx?|xlsx?|pptx?)$/i.test(name)){
  try{
   const body=utf8.decode(bytes);
   if(plain.safeParse(body).success)return {name,body};
  }catch{/* Keep non-UTF-8 resources as bytes. */}
 }
 return {name,body:bytes.toString('base64'),encoding:'base64'};
}

export function headerInfo(header:string){
 if(!/^\ufeff?---\r?\n/.test(header)||!/\n---\r?$/.test(header)||header.length>16000)throw invalid('请在 SKILL.md 顶部填写 YAML 格式的 name 和 description');
 const yaml=header.replace(/^\ufeff?---/,'').replace(/---\r?$/,'');
 const doc=parseDocument(yaml,{strict:true,prettyErrors:false,logLevel:'silent'});
 if(doc.errors.length||doc.warnings.length||!isMap(doc.contents))throw invalid('SKILL.md 文件头的 YAML 格式有误');
 const parsed=metadata.safeParse({title:doc.get('name'),desc:doc.get('description')});
 if(!parsed.success)throw invalid('请填写有效的 name 和 description');
 return {doc,...parsed.data};
}

// Keep the original header byte-for-byte when editing just the body or a reference.
export function prepareDocument(input:Omit<SkillDocument,'rawHeader'>&{rawHeader?:string|undefined},bundled=false):SkillDocument{
 const {title,desc,text,refs}=input;
 let rawHeader=input.rawHeader??'---\nname: '+JSON.stringify(title)+'\ndescription: '+JSON.stringify(desc)+'\n---';
 const info=headerInfo(rawHeader);
 if(info.title!==title||info.desc!==desc){
  const doc=info.doc;
  if(info.title!==title)doc.set('name',title);
  if(info.desc!==desc)doc.set('description',desc);
  rawHeader=(rawHeader.startsWith('\ufeff')?'\ufeff':'')+'---\n'+doc.toString({lineWidth:0})+'---';
  if(input.rawHeader?.endsWith('\r'))rawHeader=rawHeader.replaceAll('\n','\r\n')+'\r';
  headerInfo(rawHeader);
 }
 const register=packagePaths();
 register('SKILL.md');
 if(bundled&&refs.length>100)throw invalid('内置检视 Skill 最多包含 100 个参考文件',413);
 let total=Buffer.byteLength(rawHeader+'\n'+text);
 for(const f of refs){
  register(f.name);
  if(/(^|\/)skill\.md$/i.test(f.name))throw invalid('Skill 中只能有一个 SKILL.md');
  if(bundled&&f.encoding)throw invalid('内置检视 Skill 仅支持文本参考资料');
  const size=f.encoding?fileBytes(f).length:Buffer.byteLength(f.body);
  if(size>maxFile||(total+=size)>maxBytes)throw tooLarge();
  if(bundled&&(size>512*1024||total>2*mib))throw invalid('内置检视 Skill 单文件限 512 KiB，合计限 2 MiB',413);
 }
 return {title,desc,rawHeader,text,refs};
}

function parseFiles(source:string,refs:SkillFile[],bundled=false){
 const rawHeader=source.match(/^\ufeff?---\r?\n[\s\S]*?\r?\n---\r?(?=\n|$)/)?.[0];
 if(!rawHeader)throw invalid('请在 SKILL.md 顶部填写 name 和 description，并用 --- 包围文件头');
 const {title,desc}=headerInfo(rawHeader);
 const text=source.slice(rawHeader.length+1);
 const result=z.object(documentFields).safeParse({title,desc,text,rawHeader,refs});
 if(!result.success)throw invalid('请核对 Skill 正文、参考资料数量与文本格式，正文限 64000 字且不能为空');
 return prepareDocument({title,desc,text,rawHeader,refs},bundled);
}

export function projectReviewSkill(){
 const root=join(projectSkillRoot(),'code-review-skill'),refs:SkillFile[]=[];
 function visit(prefix:string){
  for(const entry of readdirSync(join(root,prefix),{withFileTypes:true})){
   const name=prefix+entry.name;
   if(entry.isDirectory())visit(name+'/');
   else if(entry.isFile()&&name!=='SKILL.md')refs.push({name,body:readFileSync(join(root,name),'utf8')});
  }
 }
 visit('');
 return parseFiles(readFileSync(join(root,'SKILL.md'),'utf8'),refs,true);
}

export async function parseUpload(filename:string,data:Buffer):Promise<SkillDocument>{
 if(data.length>maxUploadBytes)throw tooLarge();
 if(!/\.(zip|md)$/i.test(filename))throw invalid('请选择 Markdown 或 ZIP 文件');
 try{
  if(/\.md$/i.test(filename)){
   if(data.length>maxFile)throw tooLarge();
   return parseFiles(utf8.decode(data),[]);
  }
  const {selected,knownOnly}=zipDirectory(data,{maxEntries:512,maxExpanded:maxBytes,maxFile,maxArchive:maxUploadBytes,
   accept:()=>true,tooLarge,zip64:true});
  if(!knownOnly)throw invalid('ZIP 中存在链接、特殊文件或不安全的路径');
  const register=packagePaths(),files:{name:string;bytes:Buffer}[]=[];
  for(const entry of selected){
   const name=utf8.decode(entry.name);
   register(entry.folder?name.replace(/\/$/,''):name,entry.folder);
   const bytes=entry.method===8?await inflate(entry.data,{maxOutputLength:Math.max(1,entry.size)}):entry.data;
   if(bytes.length!==entry.size||crc32(bytes)!==entry.crc)throw invalid('ZIP 文件校验失败');
   if(entry.folder)continue;
   if(files.length>maxRefs)throw tooLarge();
   files.push({name,bytes});
  }
  const main=files.filter(f=>/(^|\/)skill\.md$/i.test(f.name));
  if(main.length!==1||!main[0])throw invalid('ZIP 中需要有且只有一个 SKILL.md');
  const file=main[0],prefix=file.name.slice(0,-8);
  if(!files.every(f=>f.name.startsWith(prefix)))throw invalid('参考资料须与 SKILL.md 同级或在其子目录中');
  return parseFiles(utf8.decode(file.bytes),files.filter(f=>f!==file).map(f=>importedFile(f.name.slice(prefix.length),f.bytes)));
 }catch(error){
  if(error instanceof Error&&'statusCode' in error)throw error;
  throw invalid('请检查文件编码及 ZIP 格式，使用 UTF-8 文本和未加密的普通 ZIP');
 }
}

// Only the pinned files are exported. Never install packages, invoke scripts or
// read a path on the server from a manifest or a filename in the archive.
export function exportPackage(document:SkillDocument){
 const zip=new ZipFile(),options={compress:false,mode:0o100644};
 zip.addBuffer(Buffer.from(document.rawHeader+'\n'+document.text),'SKILL.md',options);
 for(const file of document.refs){
  checkPath(file.name);
  zip.addBuffer(fileBytes(file),file.name,options);
 }
 zip.end();
 return zip.outputStream;
}
