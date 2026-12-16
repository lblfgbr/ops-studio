import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {TaskStore} from '../src/platform/store.js';
import {MrConfiguration} from '../src/modules/autout/mr-settings.js';
import {diagnosis} from '../src/modules/issues/fix-log.js';
import {mrDomain,type MrSnapshot} from '../src/modules/issues/fix-mr.js';
import {fixRoutes,type Run} from '../src/modules/issues/fixes.js';

const seq='aaaaaaaaaaaa',id='DTS10001',iid='9',sha='a'.repeat(40),title='修正默认值',source='main_w00000001_DTS10001';
const project='https://szv.codehub.huawei.com/o/Demo',url=project+'/merge_requests/'+iid,origin=project+'.git';
const roles=(...assignees:string[])=>({reviewers:[],approvers:[],assignees});

async function fixture(t:TestContext,legacy=false){
 t.mock.timers.enable({apis:['setInterval']});
 const root=await mkdtemp(join(tmpdir(),'issue-mr-')),file=join(root,'tasks.db'),dir=join(root,'issues',id,'run-'+seq,'Demo');
 await mkdir(join(dir,'.git'),{recursive:true});
 let store=new TaskStore(file),app=Fastify();
 const mr={members:['other'],override:{},offline:false,updateFailed:false,gate:Promise.resolve(),views:0,calls:0,updates:new Array<string>()};
 const unexpected:string[]=[];
 t.after(async()=>{
  await app.close();store.close();await rm(root,{recursive:true,force:true});
  assert.deepEqual(unexpected,[]);
 });
 store.putRecord('auto-ut-report-config','main',{config:{workspaceRoot:root,username:'w00000001'}});
 const config=new MrConfiguration(store);
 config.save({...config.get(),roles:roles('currentUser'),repositories:[]});
 const seed=(r:Run)=>store.putRecord('issue-fix',r.seq,r,r.created);
 const get=()=>store.getRecord<Run>('issue-fix',seq)!;
 const all=()=>store.records<Run>('issue-fix');
 const run:Run={id,repo:'Demo',branch:'main',seq,title,source,sha,dir,iid,url,created:'2026-01-01T00:00:00Z',
  note:'',files:[],tests:'',summary:'',state:'失败',step:4,attempt:1,message:'配置 MR 合并人失败'};
 run.diagnostic=diagnosis(run,run.message,false,{tool:'codehub-cli',operation:'配置 MR 合并人',exitCode:1});
 if(!legacy){
  const snapshot:MrSnapshot={origin,iid,url,sha,setup:{linked:true,title:true},roles:roles('originalUser','rejectedUser'),
   rejectedRoles:{assignees:['rejectedUser']}};
  store.putRecord(mrDomain,seq,snapshot);run.mrRetry=true;
 }
 seed(run);
 async function start(){
  fixRoutes(app,store,()=>{unexpected.push('重新读取问题单');throw Error();},async(args,cwd)=>{
   mr.calls++;
   const cmd=args.join(' '),ok=(output:string)=>({exitCode:0,output});
   if(cwd!==dir)unexpected.push('工作目录不符');
   if(cmd==='git remote get-url --all origin'||cmd==='git remote get-url --push --all origin')return ok(origin);
   if(cmd==='git branch --show-current')return ok(source);
   if(cmd==='git rev-parse HEAD')return ok(sha);
   if(cmd.startsWith('codehub-cli mr view '+iid+' ')){
    mr.views++;
    await mr.gate;
    if(mr.offline)return {exitCode:1,output:'connection refused private-output'};
   }else if(cmd.startsWith('codehub-cli mr update '+iid+' --assignees ')&&args[6]==='--format'){
    mr.updates.push(args[5]!);
    if(mr.updateFailed)return {exitCode:1,output:'connection refused private-output'};
    mr.members=args[5]!.split(',');
   }else{unexpected.push(cmd);throw Error();}
   return ok(JSON.stringify({iid,web_url:url,sha,state:'opened',source_branch:source,target_branch:'main',title,
    e2e_issues:[{id,title}],approval_merge_request_reviewers:[],approval_merge_request_approvers:[],
    merge_request_assignee_list:mr.members.map(username=>({username})),...mr.override}));
  });
  await app.ready();
 }
 await start();
 async function restart(){
  await app.close();store.close();store=new TaskStore(file);app=Fastify();await start();
 }
 const retry=()=>app.inject({method:'POST',url:'/api/issues/runs/'+seq+'/mr-control',payload:{action:'retry'}});
 const tick=()=>t.mock.timers.tick(60_000);
 async function wait(until:(r:Run)=>boolean){
  for(let i=0;i<300;i++){
   const r=get();
   if(until(r))return r;
   await delay(5);
  }
  assert.fail('等待 MR 核对超时，当前状态 '+get().state+' '+get().message);
 }
 async function done(state='已创建 MR'){
  const r=await wait(r=>r.state===state);
  assert.equal(r.step,5);assert.equal(r.url,url);assert.equal(r.iid,iid);
  assert.equal(r.diagnostic,undefined);assert.equal(r.mrRecovery,undefined);
 }
 return {get,all,seed,mr,restart,retry,tick,wait,done};
}

for(const legacy of [false,true])test('每分钟只补齐 MR 人员，'+(legacy?'旧任务使用当前配置':'沿用原快照与排除记录'),async t=>{
 const f=await fixture(t,legacy);
 t.mock.timers.tick(59_999);await delay(5);assert.equal(f.mr.calls,0);
 t.mock.timers.tick(1);await f.done();
 assert.deepEqual(f.mr.updates,[legacy?'other,currentUser':'other,originalUser']);
 const calls=f.mr.calls;f.tick();await delay(5);assert.equal(f.mr.calls,calls);
});

for(const merged of [false,true])test(merged?'已合入的 MR 直接完成，不补人':'远端人员已齐全，只读核对后完成',async t=>{
 const f=await fixture(t);
 if(merged)f.mr.override={state:'merged'};
 else f.mr.members.push('originalUser');
 f.tick();await f.done(merged?'已合入':'已创建 MR');
 assert.ok(f.mr.views>0);assert.deepEqual(f.mr.updates,[]);
});

for(const override of [{state:'closed'},{sha:'b'.repeat(40)},{source_branch:'other'},{target_branch:'release'},
 {title:'手动修改的标题'},{e2e_issues:[]}])test('远端 MR 异常时暂停，不写入 '+Object.keys(override)[0],async t=>{
 const f=await fixture(t);f.mr.override=override;
 f.tick();
 const r=await f.wait(r=>r.state==='失败'&&!!r.mrRecovery?.paused);
 assert.equal(r.diagnostic?.code,'MR_SETUP_FAILED');assert.ok(r.mrRecovery?.lastError);
 assert.ok(f.mr.views>0);assert.deepEqual(f.mr.updates,[]);
});

test('自动核对失败最多三轮，重启保留次数和原始诊断，暂停后仍可手动恢复',async t=>{
 const f=await fixture(t),original=f.get().diagnostic;f.mr.offline=true;
 for(let attempt=1;attempt<=3;attempt++){
  f.tick();
  const r=await f.wait(r=>r.state==='失败'&&r.mrRecovery?.attempts===attempt);
  assert.equal(r.mrRecovery?.paused,attempt===3);
  assert.ok(r.mrRecovery?.lastError);assert.doesNotMatch(JSON.stringify(r),/private-output/);
  assert.deepEqual(r.diagnostic,original);assert.equal(f.mr.views,attempt);
  if(attempt===1)await f.restart();
 }
 const paused=f.get(),calls=f.mr.calls;
 await f.restart();f.mr.offline=false;
 f.tick();await delay(10);assert.equal(f.mr.calls,calls);assert.deepEqual(f.get(),paused);assert.deepEqual(f.mr.updates,[]);
 assert.equal((await f.retry()).statusCode,200);await f.done();
 assert.deepEqual(f.mr.updates,['other,originalUser']);
});

test('自动补人结果未知，重启后只核对，远端生效后恢复',async t=>{
 const f=await fixture(t);f.mr.updateFailed=true;
 f.tick();
 const failed=await f.wait(r=>r.state==='失败'&&r.mrRecovery?.attempts===1);
 assert.equal(failed.mrRecovery?.readOnly,true);assert.deepEqual(f.mr.updates,['other,originalUser']);
 await f.restart();f.mr.updateFailed=false;
 f.tick();await f.wait(r=>r.state==='失败'&&r.mrRecovery?.attempts===2);
 f.mr.members.push('originalUser');f.tick();await f.done();
 assert.deepEqual(f.mr.updates,['other,originalUser']);
});

for(const manual of [false,true])test((manual?'手动':'自动')+'核对进行中时，两种入口均不重复执行',async t=>{
 const f=await fixture(t);
 let release!:()=>void;f.mr.gate=new Promise<void>(resolve=>{release=resolve;});
 try{
  if(manual)assert.equal((await f.retry()).statusCode,200);
  else f.tick();
  await f.wait(()=>f.mr.views===1);
  f.tick();assert.equal((await f.retry()).statusCode,409);
  await delay(5);assert.equal(f.mr.views,1);
 }finally{release();}
 await f.done();assert.deepEqual(f.mr.updates,['other,originalUser']);
});

test('自动核对忽略有更新任务、已替代、缺少 MR 地址和其他失败的任务',async t=>{
 const f=await fixture(t),r=f.get();
 f.seed({...r,seq:'bbbbbbbbbbbb',created:'2026-01-02T00:00:00Z',state:'已创建 MR',step:5});
 f.seed({...r,seq:'cccccccccccc',id:'DTS10002',superseded:true});
 f.seed({...r,seq:'dddddddddddd',id:'DTS10003',url:''});
 f.seed({...r,seq:'eeeeeeeeeeee',id:'DTS10004',diagnostic:diagnosis({...r,step:1},'修改失败')});
 const before=f.all();f.tick();await delay(10);
 assert.equal(f.mr.calls,0);assert.deepEqual(f.all(),before);
});
