import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {runProcess} from '../src/infrastructure/process.js';
import {repositoryKnowledge} from '../src/modules/issues/repository-knowledge.js';

async function git(cwd:string,...args:string[]){
 const result=await runProcess(['git','-c','user.name=test','-c','user.email=test@example.org',...args],cwd,10000);
 assert.equal(result.exitCode,0,result.output);
 return result.output.trim();
}

async function fixture(t:TestContext){
 const parent=await mkdtemp(join(tmpdir(),'issue-docs-'));
 t.after(()=>rm(parent,{recursive:true,force:true}));
 async function create(name:string,docs:Record<string,string>){
  const cwd=join(parent,name);
  await mkdir(cwd);
  await git(cwd,'init','-b','main');
  for(const [path,content] of Object.entries(docs)){
   await mkdir(dirname(join(cwd,path)),{recursive:true});
   await writeFile(join(cwd,path),content);
  }
  await git(cwd,'add','.');
  await git(cwd,'commit','-m','initial');
  return {name,sha:await git(cwd,'rev-parse','HEAD')};
 }
 const search=(bases:{name:string;sha:string}[],query:string,signal=new AbortController().signal)=>
  repositoryKnowledge({parent,bases,query,signal});
 return {parent,create,search};
}

test('按提交逐仓读取入口，依症状跟进服务目录和同名文档，换分支和本地修改不影响引用',async t=>{
 const {parent,create,search}=await fixture(t);
 const front=await create('AssistantWebsite',{
  'AGENTS.md':'# 页面入口\n必须按接口协议提交。\n- [智能诊断请求](docs/guide.md)\n- [报告导出](docs/reports.md)',
  'docs/guide.md':'# 智能诊断请求\n\n一次提交全部网元 ID。\n# 报告导出\n前端无关段落',
  'docs/reports.md':'# 报告导出\n页面按返回顺序展示导出记录。'
 });
 const back=await create('FMEMateService',{
  'AGENTS.md':'# 服务入口\n- [智能诊断与网元查询](diagnosis/AGENTS.md)\n- [报告导出](docs/reports.md)',
  'diagnosis/AGENTS.md':'- [网元查询与超时](../docs/guide.md)\n- [智能诊断](../AGENTS.md)',
  'docs/guide.md':'# 超时排查\n\n核对下游调用次数。\n\n# 网元查询\n\n批量接口上限 20 个。\n# 权限\n后端无关段落',
  'docs/reports.md':'# 报告合并\n导出前按记录标识去重。'
 });
 const cwd=join(parent,back.name);
 await git(cwd,'switch','-c','other');
 await writeFile(join(cwd,'docs/guide.md'),'# 超时排查\n其它分支资料');
 await git(cwd,'commit','-am','other');
 await writeFile(join(cwd,'AGENTS.md'),'# 超时排查\n本地临时资料');
 const before=await git(cwd,'status','--porcelain');
 const rows=await search([front,back],'选择 100 个网元后智能诊断超时');
 assert.deepEqual(rows.map(r=>[r.repository,r.revision,r.status]),[[front.name,front.sha,'ok'],[back.name,back.sha,'ok']]);
 assert.deepEqual(rows[0]!.refs.map(r=>r.location),['AGENTS.md#L2','docs/guide.md#L3']);
 assert.deepEqual(rows[1]!.refs.map(r=>r.location).sort(),['docs/guide.md#L3','docs/guide.md#L7']);
 assert.match(JSON.stringify(rows[1]),/上限 20/);
 assert.doesNotMatch(JSON.stringify(rows),/无关段落|报告|其它分支|临时资料/);
 const reports=await search([front,back],'报告导出出现重复记录');
 for(const result of reports)assert.ok(result.refs.some(r=>r.location==='docs/reports.md#L2'));
 assert.doesNotMatch(JSON.stringify(reports),/guide.md|网元/);
 assert.equal(await git(cwd,'branch','--show-current'),'other');
 assert.equal(await git(cwd,'status','--porcelain'),before);
});

test('跳过越界、站外、敏感文档、链接和超限文件，脱敏后保留可定位的普通文本',async t=>{
 const {parent,create,search}=await fixture(t);
 const repo=await create('Docs',{
  'AGENTS.md':['../outside.md','%2e%2e/outside.md','/outside.md','https://example.invalid/outside.md','secret.md',
   'oversize.md','link.md','binary.md','valid.md'].map(href=>'[诊断]('+href+')').join('\n'),
  'outside.md':'诊断不可见路径','secret.md':'诊断不可见凭据','oversize.md':'诊断不可见大文件'+'a'.repeat(65536),
  'binary.md':'诊断不可见二进制\0',
  'valid.md':['# 诊断','核对请求耗时','password = 不可见值','Bearer invisible','api_key: abcdef','-----BEGIN PRIVATE KEY-----',
   '不可见私钥','-----END PRIVATE KEY-----','## 账户密码','不可见帐号'].join('\n')
 });
 const cwd=join(parent,repo.name);
 // Record a symlink in the index, including on Windows without symlink privileges.
 const blob=await git(cwd,'rev-parse','HEAD:outside.md');
 await git(cwd,'update-index','--add','--cacheinfo','120000,'+blob+',link.md');
 await git(cwd,'commit','-m','link');
 repo.sha=await git(cwd,'rev-parse','HEAD');
 const rows=await search([repo],'诊断');
 assert.deepEqual(rows[0]!.refs,[{location:'valid.md#L2',excerpt:'诊断 · 核对请求耗时'}]);
 assert.doesNotMatch(JSON.stringify(rows),/不可见|invisible|abcdef/);
});

test('入口缺失时补查 README 和相对路径，逐仓降级并尊重任务取消',async t=>{
 const {create,parent,search}=await fixture(t);
 const docs=await create('Docs',{'README.md':'# 版本\n在研版本默认使用 27B。','docs/E509.md':'检查资源池容量。'});
 const other=await create('Other',{'README.md':'无相关资料'});
 const bases=[docs,other,{name:'Fake',sha:docs.sha},{name:'Docs',sha:'--help'},{name:'../Other',sha:docs.sha}];
 if(process.platform!=='win32'){
  await symlink(join(parent,docs.name),join(parent,'Alias'));
  bases.push({name:'Alias',sha:docs.sha});
 }
 const rows=await search(bases,'在研版本默认使用');
 assert.deepEqual(rows.map(r=>r.status),['ok','empty',...bases.slice(2).map(()=>'unavailable')]);
 assert.equal(rows[0]!.refs[0]!.location,'README.md#L2');
 assert.match(rows[0]!.summary,/补查/);
 assert.equal((await search([docs],'资源异常 E509'))[0]!.refs[0]!.location,'docs/E509.md#L1');
 await assert.rejects(search(bases,'在研版本',AbortSignal.abort()),{name:'AbortError'});
});

test('逐仓独立计时，前仓耗尽预算不影响后仓读取，取消任务仍立即停止',async t=>{
 const {create,parent}=await fixture(t);
 const bases=await Promise.all(['Website','Service'].map(name=>create(name,{'AGENTS.md':'检查诊断耗时。'})));
 const events:unknown[]=[];
 const input={parent,bases,query:'诊断',signal:new AbortController().signal,onFailure:(e:unknown)=>events.push(e)};
 const timeout=AbortSignal.timeout;
 let attempts=0;
 t.mock.method(AbortSignal,'timeout',(ms:number)=>ms===15000&&++attempts===1?AbortSignal.abort():timeout(ms));
 const rows=await repositoryKnowledge(input);
 assert.deepEqual(rows.map(r=>r.status),['unavailable','ok']);
 assert.equal(rows[1]!.refs[0]?.location,'AGENTS.md#L1');
 assert.equal(attempts,2);
 assert.equal(events.length,1);
 assert.partialDeepStrictEqual(events[0],{repository:'Website',reason:'REPOSITORY_TIMEOUT'});
 await assert.rejects(repositoryKnowledge({...input,signal:AbortSignal.abort()}),{name:'AbortError'});
 assert.equal(events.length,1);
});

test('仓内知识读取隔离用户 Git 配置，仓库配置错误时仅记录受控诊断',async t=>{
 const {create,parent}=await fixture(t);
 const base=await create('Demo',{'AGENTS.md':'必须核对网元查询结果。'});
 const previous=process.env.GIT_CONFIG_GLOBAL;
 t.after(()=>{if(previous===undefined)delete process.env.GIT_CONFIG_GLOBAL;else process.env.GIT_CONFIG_GLOBAL=previous;});
 const badConfig=join(parent,'private.gitconfig');
 await writeFile(badConfig,'[invalid-section');
 process.env.GIT_CONFIG_GLOBAL=badConfig;
 const events:unknown[]=[];
 const run=()=>repositoryKnowledge({parent,bases:[base],query:'网元查询',signal:new AbortController().signal,
  onFailure:e=>events.push(e)});
 assert.equal((await run())[0]?.status,'ok');
 assert.equal(events.length,0);
 await writeFile(join(parent,base.name,'.git','config'),'[invalid-section');
 assert.equal((await run())[0]?.status,'unavailable');
 assert.equal(events.length,1);
 assert.partialDeepStrictEqual(events[0],{repository:'Demo',operation:'ls-tree',reason:'GIT_CONFIG_ERROR',exitCode:128});
 assert.doesNotMatch(JSON.stringify(events),/invalid-section|private|网元查询|issue-docs-|fatal/);
});

test('无效提交产生受控 Git 退出码和阶段，不记录命令、路径、提交号或正文',async t=>{
 const {create,parent}=await fixture(t);
 const base=await create('Demo',{'AGENTS.md':'私有资料'});
 const events:unknown[]=[];
 const rows=await repositoryKnowledge({parent,bases:[{...base,sha:'1'.repeat(40)}],query:'内部详细描述',
  signal:new AbortController().signal,onFailure:e=>events.push(e)});
 assert.equal(rows[0]?.status,'unavailable');
 assert.equal(events.length,1);
 assert.partialDeepStrictEqual(events[0],{operation:'ls-tree',reason:'GIT_FAILED',exitCode:128,repository:'Demo'});
 assert.doesNotMatch(JSON.stringify(events),/1111111111|fatal|issue-docs-|私有资料|内部详细描述|AGENTS\.md|--git-dir/);
});

test('普通相对路径支持中英文标识并限制每仓、每段与完整资料的长度',async t=>{
 const {create,search}=await fixture(t);
 const base=await create('Docs',{
  'AGENTS.md':'getBatchResult 错误排查见 `docs/查询.md`',
  'docs/查询.md':Array.from({length:8},(_,i)=>'# getBatchResult '+i+'\n'+'调查'.repeat(300)).join('\n')
 });
 const rows=await search(Array(8).fill(base),'getBatchResult');
 assert.equal(rows.flatMap(r=>r.refs).length,24);
 assert.ok(rows.every(r=>r.refs.length<=4&&r.refs.length>0&&r.refs.every(ref=>ref.excerpt.length<=480&&ref.location.startsWith('docs/查询.md#L'))));
});

test('笼统入口可按章节锚点命中服务资料，长行优先截取错误码附近的片段',async t=>{
 const {create,search}=await fixture(t);
 const base=await create('Docs',{
  'AGENTS.md':'[业务资料](service/)',
  'service/AGENTS.md':'[服务限流](guide.md#并发限制)\n[排查错误码](errors.md)',
  'service/guide.md':'# 总览\n其它说明\n# 并发限制\n同时允许五个请求。',
  'service/errors.md':'# 排查错误码\n'+'常规排查。'.repeat(170)+'E_BATCH_404 对应索引过期。'
 });
 const limits=await search([base],'服务限流');
 assert.equal(limits[0]!.refs[0]?.location,'service/guide.md#L4');
 assert.match(limits[0]!.refs[0]!.excerpt,/五个请求/);
 const rows=await search([base],'排查错误码 E_BATCH_404');
 assert.match(rows[0]!.refs[0]!.excerpt,/E_BATCH_404/);
 assert.doesNotMatch(JSON.stringify(rows),/guide.md/);
});
