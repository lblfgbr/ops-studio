import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {compileCommand,defaultCompileCommand} from '../autout/compile-command.js';
import type {Execute} from './fix-code.js';
import {FixError} from './fix-log.js';

// A missing manifest is an option for project detection. A link or invalid
// directory must not allow falling back to a different build.
async function present(root:string,path:string,directory=false){
 let current=root;
 const target=join(root,path);
 for(const part of path.split('/')){
  current=join(current,part);
  const entry=await lstat(current).catch((error:unknown)=>{
   if(error instanceof Error&&'code' in error&&error.code==='ENOENT')return undefined;
   throw error;
  });
  if(!entry)return false;
  const expectDirectory=current!==target||directory;
  if(expectDirectory?!entry.isDirectory():!entry.isFile()||entry.nlink>1)
   throw new FixError('编译路径包含链接或文件类型异常，已停止编译');
 }
 return true;
}

type Settings=Pick<TaskStore,'getRecord'>;
const domain='issue-service-compile';
const goals=new Set(['compile','test-compile','package','install']);
const switches=new Set(['-B','-ntp','-U','-q','-DskipTests','-DskipTests=true','-Dmaven.test.skip=true','-Djacoco.skip=true']);

// Pass canonical tokens to Execute, never a user-supplied shell string.
export function validateServiceCommand(command:string):string{
 const invalid=new FixError('编译命令无效，仅支持受控的 Maven 编译参数或 npm run build');
 if(typeof command!=='string'||command.length>4096||/[^\t -~]/.test(command))throw invalid;
 const args=command.trim().split(/[ \t]+/);
 if(!args[0])return '';
 if(args.join(' ')==='npm run build')return 'npm run build';
 if(args[0]!=='mvn')throw invalid;
 const seen=new Set<string>();
 let goal=false;
 for(let i=1;i<args.length;i++){
  const arg=args[i]!;
  if(seen.has(arg))throw invalid;
  seen.add(arg);
  if(switches.has(arg)||arg==='-am')continue;
  if(arg==='-s'){
   if(args[++i]!=='.ci/settings.xml')throw invalid;
   continue;
  }
  if(arg==='-pl'&&args[i+1]){
   // Apply the same module path rules used by UT governance.
   try{args[i+1]=compileCommand([...defaultCompileCommand,'-pl',args[i+1]].join(' ')).at(-1)!;}
   catch{throw invalid;}
   i++;
   continue;
  }
  if(goal)throw invalid;
  if(arg==='clean')continue;
  if(!goals.has(arg))throw invalid;
  goal=true;
 }
 if(!goal||seen.has('-am')&&!seen.has('-pl'))throw invalid;
 return args.join(' ');
}

export function saveServiceCommand(store:Pick<TaskStore,'putRecord'|'deleteRecord'>,repo:string,command:string):void{
 const validated=validateServiceCommand(command);
 if(validated)store.putRecord(domain,repo.toLowerCase(),{command:validated});
 else store.deleteRecord(domain,repo.toLowerCase());
}

function explicitCommand(store:Settings,repo:string){
 const saved=store.getRecord<{command?:unknown}>(domain,repo.toLowerCase());
 if(saved===undefined)return '';
 if(typeof saved?.command!=='string'||!saved.command.trim())throw new FixError('服务编译命令无效，请重新指定');
 return validateServiceCommand(saved.command);
}

function parseUtCommand(command:unknown){
 try{
  if(typeof command!=='string')throw Error();
  return compileCommand(command);
 }catch{throw new FixError('服务编译命令无效，请检查 UT 治理保存的模块配置');}
}

function utCommand(store:Settings,repo:string){
 const saved=store.getRecord<{command?:unknown}>('auto-ut-service-compile',repo.toLowerCase());
 if(saved!==undefined)return parseUtCommand(saved?.command);
}

export function serviceCommandSnapshot(store:Settings,repo:string){
 const command=explicitCommand(store,repo);
 if(command)return {command,fromUt:false};
 const inherited=utCommand(store,repo);
 return {command:inherited?.join(' ')??'',fromUt:!!inherited};
}

export function serviceCommand(store:Settings,repo:string):string{
 return serviceCommandSnapshot(store,repo).command;
}

async function mavenCommand(dir:string,selection=defaultCompileCommand){
 const args=[...selection];
 if(!await present(dir,'.ci/settings.xml'))args.splice(args.indexOf('-s'),2);
 return args;
}

const packageSchema=z.object({scripts:z.object({build:z.string().trim().min(1)})});
async function compileNpm(dir:string,run:Execute){
 if(!await present(dir,'package.json'))throw new FixError('缺少前端依赖清单，无法编译');
 const text=await readFile(join(dir,'package.json'),'utf8');
 try{packageSchema.parse(JSON.parse(text.replace(/^\uFEFF/,'')));}
 catch{throw new FixError('前端依赖清单无效或缺少构建脚本，无法编译');}
 if(!await present(dir,'node_modules',true)){
  await run(['npm','install','--force','--ignore-engines','--package-lock=false'],'安装前端编译依赖',dir);
 }
 await run(['npm','run','build'],'编译前端',dir);
}

// Compilation is a publication gate even for file-only changes and old
// local commits. Only the selected service is built, never analysis peers.
export async function compileService(dir:string,repo:string,store:Settings,run:Execute,files:readonly string[]=[],command?:string,
 builtWebsite=false,fromUt=false){
 if(!(await lstat(dir)).isDirectory())throw new FixError('服务编译目录无效');
 // A submitted snapshot (including auto-detect '') takes precedence over
 // mutable service preferences for the entire publication attempt.
 const inherited=fromUt&&command?parseUtCommand(command):undefined;
 const configured=command===undefined?explicitCommand(store,repo):inherited?'':validateServiceCommand(command);
 if(configured==='npm run build'){
  await compileNpm(dir,run);
  return '前端编译通过';
 }
 const maven=await present(dir,'pom.xml');
 if(configured){
  if(!maven)throw new FixError('服务根目录缺少 pom.xml，请检查编译命令');
  const args=configured.split(' ');
  if(args.includes('-s')&&!await present(dir,'.ci/settings.xml'))throw new FixError('服务根目录缺少 .ci/settings.xml，请检查编译命令');
  await run(args,'编译服务',dir);
  return '服务编译通过';
 }
 const webChange=files.some(path=>path.startsWith('website/'));
 const requireWeb=!maven||webChange;
 let web:string|undefined;
 if((requireWeb||!files.length)&&await present(dir,'website',true)&&
  (await present(dir,'website/package.json')||await present(dir,'website/pom.xml')))web=join(dir,'website');
 else if(requireWeb&&await present(dir,'package.json'))web=dir;
 if(!web&&requireWeb)throw new FixError('未找到可用的编译入口，请检查服务构建配置');
 if(maven)await run(await mavenCommand(dir,command===undefined?utCommand(store,repo):inherited),'编译服务',dir);
 if(web){
  if(web!==dir&&await present(dir,'website/pom.xml')){
   // runSuite already built this website during this attempt. A retry cannot
   // reuse the earlier build, even if generated dependencies still exist.
   if(!builtWebsite)await run(['mvn','clean','install'],'编译前端',web);
  }else await compileNpm(web,run);
 }
 return maven?web?'服务和前端编译通过':'服务编译通过':'前端编译通过';
}
