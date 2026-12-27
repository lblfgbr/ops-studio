import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {TaskStore} from '../src/platform/store.js';
import {discussCode,reviewCode,type Execute} from '../src/modules/issues/fix-code.js';
import {fixRoutes} from '../src/modules/issues/fixes.js';

const base='/api/issues/runs',path='src/CustomerServiceConfigurationRefreshPermissionValidationController.ts';
const repositories=['Service','Client'];
const sha=(repo:string)=>(repo==='Service'?'a':'b').repeat(40);
const remote=(repo:string)=>'https://szv.codehub.huawei.com/o/'+repo+'.git';
const original=(repo:string)=>'export const defaultLimit = '+(repo==='Service'?5:8)+';';
const final=(repo:string)=>'export const defaultLimit = '+(repo==='Service'?10:12)+';';
function proposal(repository:string){
 const change={title:'修正初始上限',symbol:'defaultLimit',where:'初始化入口',old:'未设置时采用旧上限',
  rule:'用户指定的上限保持不变',verify:'分别测试默认值和自定义值',tests:[1]};
 const design={
  boundary:'确认上限由哪个组件决定',verification:[['默认设置','重放空请求','核对初值']],
  options:[['修改初值','统一默认行为','改动范围小']],scope:'仅调整 '+repository+' 的默认值',
  rules:[['未指定','采用新上限','沿用用户输入']],scenarios:[['初始化','未指定','采用默认值','仅读取一次']],
  steps:['读取设置','未指定时使用新上限'],flow:'读取输入后按是否缺省分发',
  exceptions:[['参数非法','保留报错','不能静默纠正']],checks:[['缺省值','不传参数','命中新上限']],
  release:'核对版本',monitor:'观察限额变化',rollback:'恢复旧上限',
  changes:[{...change,edit:1},{...change,edit:2,title:'确认最终取值'}]
 };
 const intermediate='export const defaultLimit = 999;';
 return {repository,cause:'初始上限过低',solution:'调整 '+repository+' 初始值',design,edits:[
  {path,before:original(repository),after:intermediate},{path,before:intermediate,after:final(repository)}
 ]};
}
type Plan={version:number;hasDesign:boolean};
type Snapshot={seq:string;version:number;repo:string;baseSha:string;design:ReturnType<typeof proposal>['design'];
 files:{path:string;hunks:{lines:string[];edits:number[]}[]}[]};

test('SDD 按方案版本读取合并后的真实差异，切换仓库保留旧版快照，讨论和事件不携带源码',async t=>{
 const root=await mkdtemp(join(tmpdir(),'issue-design-'));
 const app=Fastify(),store=new TaskStore(':memory:');
 t.after(async()=>{await app.close();store.close();await rm(root,{recursive:true,force:true});});
 store.putRecord('auto-ut-report-config','main',{config:{workspaceRoot:root,username:'w00000001'}});
 const dependencies=repositories.map(name=>({name,url:remote(name),role:'',shared:false}));
 const replies=[proposal('Service'),proposal('Client'),{answer:'仅缺省时使用新值。'}];
 const logs:unknown[]=[];
 fixRoutes(app,store,()=>({title:'初始上限过低',context:'{}',dependencies}),async(args,cwd)=>{
  const ok=(output:string)=>({exitCode:0,output});
  if(args[0]==='pi'){
   const reply=replies.shift();
   assert.ok(reply,'不应重复请求模型');
   return ok(JSON.stringify(reply));
  }
  assert.equal(args[0],'git');
  const repo=basename(cwd);
  switch(args[1]){
   case 'clone':{
    const name=args.at(-1)!;
    await mkdir(join(cwd,name,'.git'),{recursive:true});
    await mkdir(join(cwd,name,'src'));
    await writeFile(join(cwd,name,path),original(name)+'\n');
    return ok('');
   }
   case 'branch':return ok('main');
   case 'remote':return ok(remote(repo));
   case 'rev-parse':return ok(sha(repo));
   case 'ls-remote':return ok(sha(repo)+'\trefs/heads/main');
   case 'status':return ok('');
   default:assert.fail('审阅前不允许提交或发布');
  }
 },{task:(_category,_id,event)=>logs.push(event)});
 const post=async(suffix:string,payload:object)=>{
  const res=await app.inject({method:'POST',url:base+suffix,payload});
  assert.equal(res.statusCode,200,res.body);
  return res;
 };
 const item={id:'DTS10001',branch:'main',repositories};
 const started=await post('',{items:[item],review:true});
 const {ids:[seq]}=started.json<{ids:[string]}>();
 const url=base+'/'+seq;
 const hidden=/defaultLimit|确认上限由哪个组件决定|"edits"|"hunks"/;
 async function wait(version:number){
  for(let i=0;i<500;i++){
   const res=await app.inject(base);
   assert.doesNotMatch(res.body,hidden);
   const [run]=res.json<{runs:[{state:string;plan?:Plan;message:string}]}>().runs;
   if(['排队中','分析中'].includes(run.state)){await delay(10);continue;}
   assert.equal(run.state,'待确认',run.message);
   assert.equal(run.plan?.version,version,run.message);
   assert.equal(run.plan.hasDesign,true);
   return;
  }
  assert.fail('等待方案超时');
 }
 const fetchDesign=(version:string|number)=>app.inject(url+'/plans/'+version+'/design');
 async function snapshot(version:number,repo:string){
  const res=await fetchDesign(version);
  assert.equal(res.statusCode,200,res.body);
  assert.equal(res.headers['cache-control'],'no-store');
  assert.doesNotMatch(res.body,/defaultLimit = 999|"edits":\[\{|"before"|"after"|"signature"/);
  const data=res.json<Snapshot>();
  assert.deepEqual([data.seq,data.version,data.repo,data.baseSha],[seq,version,repo,sha(repo)]);
  assert.deepEqual(data.design,proposal(repo).design);
  assert.deepEqual(data.files.map(file=>file.path),[path]);
  const {hunks}=data.files[0]!;
  assert.deepEqual(hunks.map(h=>h.edits),[[1,2]]);
  const lines=hunks.flatMap(h=>h.lines);
  assert.deepEqual(lines.filter(line=>/^[-+]/.test(line)),['-'+original(repo),'+'+final(repo)]);
  return data;
 }
 await wait(1);
 const first=await snapshot(1,'Service');
 assert.equal((await fetchDesign(2)).statusCode,404);
 assert.equal((await fetchDesign('1x')).statusCode,400);
 await post('/'+seq+'/discussion',{turn:1,version:1,message:'改在 Client 处理'});
 await wait(2);
 const second=await snapshot(2,'Client');
 await post('/'+seq+'/discussion',{turn:2,version:2,message:'什么时候使用新值？'});
 await wait(2);
 assert.equal(replies.length,0);
 assert.equal((await fetchDesign(3)).statusCode,404);
 const history=await app.inject(url+'/discussion');
 const {turns}=history.json<{turns:{plan?:Plan}[]}>();
 assert.deepEqual(turns.map(row=>row.plan?.hasDesign),[true,true,undefined]);
 for(const res of [history,await app.inject(url+'/progress'),await app.inject(url+'/events'),await app.inject(url+'/input')]){
  assert.equal(res.statusCode,200,res.body);
  assert.doesNotMatch(res.body,hidden);
 }
 assert.doesNotMatch(JSON.stringify(logs),hidden);
 const parent=join(root,'issues',item.id,'run-'+seq);
 for(const name of repositories)assert.equal(await readFile(join(parent,'code',name,path),'utf8'),original(name)+'\n');
 // History must survive checkout cleanup and must never read the current workspace.
 await rm(parent,{recursive:true});
 assert.deepEqual(await snapshot(1,'Service'),first);
 assert.deepEqual(await snapshot(2,'Client'),second);
 // Old snapshots discarded the hunks when the path looked like a long token.
 const legacy='[路径已脱敏]';
 const update=store.db.prepare('UPDATE issue_fix_designs SET payload=? WHERE run=? AND version=?');
 for(const data of [first,second]){
  const files=[{...data.files[0],path:legacy,redacted:true,hunks:[]}];
  const payload=JSON.stringify({...data,files});
  update.run(payload,seq,data.version);
  const recovered=(await fetchDesign(data.version)).json<Snapshot>();
  assert.equal(recovered.files[0]?.path,path);
  assert.equal(Object.hasOwn(recovered.files[0]!,'redacted'),false);
  assert.deepEqual(recovered.files[0]?.hunks,[]);
  assert.equal(store.db.prepare('SELECT payload FROM issue_fix_designs WHERE run=? AND version=?').get(seq,data.version)?.payload,payload);
  for(const change of [{repo:'Other'},{baseSha:'f'.repeat(40)},{version:3},{files:[...files,...files]}]){
   update.run(JSON.stringify({...data,files,...change}),seq,data.version);
   assert.equal((await fetchDesign(data.version)).json<Snapshot>().files[0]?.path,legacy);
  }
  update.run(payload,seq,data.version);
 }
 const saved=store.getRecord<{plan:{files:string[]}}>('issue-fix',seq)!;
 store.putRecord('issue-fix',seq,{...saved,plan:{...saved.plan,files:['../outside.ts']}});
 assert.equal((await fetchDesign(2)).json<Snapshot>().files[0]?.path,legacy);
 store.putRecord('issue-fix',seq,saved);
 const stored=()=>store.db.prepare('SELECT version FROM issue_fix_designs WHERE run=? ORDER BY version').all(seq).map(r=>r.version);
 assert.deepEqual(stored(),[1,2]);
 await post('/remove',{seqs:[seq]});
 assert.deepEqual(stored(),[]);
 for(const version of [1,2])assert.equal((await fetchDesign(version)).statusCode,404);
});

test('初版与讨论保留有效设计和用例编号，忽略不完整的说明且不改变草稿',async t=>{
 const root=await mkdtemp(join(tmpdir(),'issue-design-format-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const file='guide.md',edits=[{path:file,before:'旧标题',after:'新标题'}];
 await writeFile(join(root,file),'旧标题\n');
 const design={
  verification:'格式不规范',rules:[['须更新','原文匹配','不可落盘']],
  checks:[['缺少断言'],['核对标题','打开文档','只有一个新标题']],
  changes:[{edit:1,title:'更正标题',tests:['T02',2,3,0]},{edit:1,title:'重复项'},{edit:2,title:'越界项'}],
  steps:['保留文档结构','sessionId=private-session','passphrase=private-text','"apiKey":"private-key"','<think>private-think</think>'],
  flow:'核对标题 https://example.invalid/secret-link'
 };
 const output={cause:'标题不准确',solution:'修正文档',edits,design};
 let calls=0;
 const run:Execute=async(_args,_label,_cwd,prompt)=>{
  calls++;
  assert.match(prompt??'',/详细设计（SDD）/);
  assert.match(prompt??'',/changes 逐条对应 edits/);
  return JSON.stringify(output);
 };
 for(const review of [await reviewCode(root,run,''),await discussCode(root,run,()=>'', ['Docs'])]){
  assert.ok('detail' in review);
  const {detail,draft}=review;
  assert.deepEqual(detail.design.rules,design.rules);
  assert.deepEqual(detail.design.checks[1],design.checks[1]);
  assert.deepEqual(detail.design.changes.map(item=>[item.title,item.tests]),[['更正标题',[2]]]);
  assert.deepEqual(draft.proposal.edits,edits);
  assert.ok(!Object.hasOwn(draft.proposal,'design'));
  assert.doesNotMatch(JSON.stringify(detail),/private-|secret-link|example.invalid/);
  assert.deepEqual(detail.files[0]?.hunks[0]?.lines,['-旧标题','+新标题']);
 }
 assert.equal(calls,2);
 assert.equal(await readFile(join(root,file),'utf8'),'旧标题\n');
 const valid=JSON.stringify(output);
 for(const invalid of [valid.replace('"edit":1','"edit":2,"edit":1'),valid.replace('"edit":1','"edit":1,"edits":[]')])
  await assert.rejects(discussCode(root,async()=>invalid,()=>'', ['Docs']),/单一有效/);
});
