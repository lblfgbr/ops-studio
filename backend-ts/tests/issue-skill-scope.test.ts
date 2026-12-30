import assert from 'node:assert/strict';
import {link,mkdir,mkdtemp,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {test,type TestContext} from 'node:test';
import issueReadScope from '../src/infrastructure/pi-issue-scope.js';

function load(value:string|undefined,cwd:string){
 const previous=process.env.OPS_ISSUE_READ_ROOTS;
 let check:Parameters<Parameters<typeof issueReadScope>[0]['on']>[1]|undefined;
 try{
  if(value===undefined)delete process.env.OPS_ISSUE_READ_ROOTS;
  else process.env.OPS_ISSUE_READ_ROOTS=value;
  issueReadScope({on(event,handler){assert.equal(event,'tool_call');check=handler;}});
  assert.equal(process.env.OPS_ISSUE_READ_ROOTS,undefined);
 }finally{
  if(previous===undefined)delete process.env.OPS_ISSUE_READ_ROOTS;
  else process.env.OPS_ISSUE_READ_ROOTS=previous;
 }
 assert.ok(check);
 const handler=check;
 return (toolName:string,input:Record<string,unknown>={})=>handler({toolName,input},{cwd})?.block===true;
}

async function fixture(t:TestContext){
 const base=await realpath(await mkdtemp(join(tmpdir(),'issue scope-')));
 t.after(()=>rm(base,{recursive:true,force:true}));
 const repo=join(base,'repo'),logs=join(base,'logs'),skill=join(base,'skill');
 for(const dir of ['repo/src','repo/.git','repo-other','logs/svc','skill/scripts'])await mkdir(join(base,dir),{recursive:true});
 for(const file of ['repo/src/entry.js','repo/.git/config','repo-other/file','logs/svc/现场.log','skill/scripts/test.py']){
  await writeFile(join(base,file),'fixture');
 }
 const config=JSON.stringify([repo,logs,skill]);
 return {base,repo,logs,skill,config,blocked:load(config,repo)};
}

test('只读工具可使用选定仓、日志和包，当前多仓父目录不会自动获得权限',async t=>{
 const {base,repo,logs,skill,config,blocked}=await fixture(t);
 const read={path:'src/entry.js'};
 assert.equal(blocked('read',read),false);
 assert.equal(read.path,join(repo,'src','entry.js'));
 assert.equal(blocked('ls'),false);
 assert.equal(blocked('grep',{path:'src',glob:'**/*.js',pattern:'foo.*bar'}),false);
 assert.equal(blocked('find',{path:relative(repo,logs),pattern:'**/*.log'}),false);
 assert.equal(blocked('read',{path:join(logs,'svc','现场.log')}),false);
 assert.equal(blocked('read',{path:join(skill,'scripts','test.py')}),false);
 const multi=load(config,base);
 assert.ok(multi('ls'));
 assert.ok(multi('grep',{pattern:'test'}));
 assert.equal(multi('ls',{path:'repo'}),false);
 assert.ok(multi('read',{path:'repo-other/file'}));
 assert.equal(multi('skill_script',{name:'scripts/test.py'}),false);
});

test('配置缺失、损坏或包含无效目录时全部拒绝，路径别名及不存在的回退文件也不放行',async t=>{
 const {repo,blocked}=await fixture(t);
 for(const bad of [undefined,'{','null','[]','["."]',JSON.stringify([repo,join(repo,'missing')])]){
  const denied=load(bad,repo);
  for(const tool of ['read','grep','ls','find'])assert.ok(denied(tool,{path:'src/entry.js'}));
 }
 await writeFile(join(repo,'src','quote’.js'),'quote');
 for(const path of ['../repo-other/file','src/../../repo-other/file','@'+join(repo,'src/entry.js'),'~/.ssh/config',
  '\\\\host\\share\\file','//host/share','C:entry.js','src/entry.js:stream','src/quote\'.js','src/entry.js\0','src/\u2009entry.js']){
  assert.ok(blocked('read',{path}));
 }
 assert.ok(blocked('read'));
 assert.ok(blocked('read',{path:'src'}));
});

test('禁止直接访问敏感目录或在其上层模糊搜索，普通源码与服务子目录仍可搜索',async t=>{
 const {repo,blocked}=await fixture(t);
 await writeFile(join(repo,'src','.env.local'),'private');
 for(const path of ['.git/config','src/.env.local'])assert.ok(blocked('read',{path}));
 assert.ok(blocked('ls',{path:'.git'}));
 assert.ok(blocked('grep',{pattern:'token',glob:'**/*'}));
 assert.ok(blocked('find',{pattern:'**/config'}));
 assert.ok(blocked('grep',{path:'src',pattern:'token'}));
 assert.ok(blocked('find',{path:'../logs',pattern:'../*'}));
 assert.ok(blocked('grep',{path:'../logs',pattern:'token',glob:'**/.git/*'}));
 assert.equal(blocked('find',{path:'../logs',pattern:'**/*'}),false);
 assert.equal(blocked('grep',{path:'src/entry.js',pattern:'token'}),false);
});

test('授权目录替换后同名路径不再可信',async t=>{
 const {logs,blocked}=await fixture(t);
 await rename(logs,logs+'-old');
 await mkdir(logs);
 await writeFile(join(logs,'new.log'),'new');
 assert.ok(blocked('read',{path:join(logs,'new.log')}));
 assert.ok(blocked('ls',{path:logs}));
});

test('目录和文件链接不能扩大工具范围',{skip:process.platform==='win32'},async t=>{
 const {repo,base,skill,blocked}=await fixture(t);
 await link(join(base,'repo-other','file'),join(skill,'hardlink'));
 assert.ok(blocked('read',{path:join(skill,'hardlink')}));
 assert.ok(blocked('grep',{path:skill,pattern:'fixture'}));
 await symlink(join(base,'repo-other'),join(repo,'src','link'));
 await symlink(join(repo,'src','entry.js'),join(repo,'alias.js'));
 assert.ok(blocked('ls',{path:'src'}));
 assert.ok(blocked('read',{path:'src/link/file'}));
 assert.ok(blocked('read',{path:'alias.js'}));
 assert.ok(blocked('find',{path:'src',pattern:'*'}));
 assert.ok(blocked('grep',{path:'src',pattern:'test'}));
 await rename(skill,skill+'-old');
 await symlink(join(base,'repo-other'),skill);
 assert.ok(blocked('read',{path:join(skill,'file')}));
});
