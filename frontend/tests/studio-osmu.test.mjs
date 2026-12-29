import test from 'node:test';
import assert from 'node:assert/strict';
import {collectionRange} from '../src/osmu-logs.js';
import {createStudio} from './helpers/studio-harness.mjs';

const api='/api/osmu/jobs';
const environment={id:21,name:'验证环境',url:'https://osmu.example.test'};
const start='2026-12-14 23:59:12',end='2026-12-15 02:00:00';
const job={id:'acdb155a-4f71-4c71-bc46-91767295957c',environmentId:21,environment:environment.name,
 start,end,status:'finished',items:[
  {service:'web-js',state:'skipped',message:'无日志'},
  {service:'gateway',state:'downloaded',message:'日志包已保存',size:1200},
  {service:'other',state:'failed',message:'<b>查询超时</b>'}
 ]};

async function setup(t,{environments=[environment],items=[job],osmuJob,onSubmit=()=>Response.json(job),
 onDelete=()=>new Response(null,{status:204}),onPoll}={}){
 const posts=[],deletes=[];
 const app=await createStudio({route:'container/logs',beforeParse(w){
  if(osmuJob)w.history.replaceState(null,'','/?osmuJob='+encodeURIComponent(osmuJob)+'#/container/logs');
  const fallback=w.fetch;
  w.fetch=async(url,opts)=>{
   if(url==='/api/osmu/environments')return Response.json({items:environments});
   if(url.startsWith(api+'/')){
    if(opts?.method==='DELETE'){deletes.push(url);return onDelete();}
    if(onPoll)return onPoll(url);
   }
   if(url===api){
    if(opts?.method!=='POST')return Response.json({items:typeof items==='function'?await items():items});
    posts.push(JSON.parse(opts.body));
    return onSubmit();
   }
   return fallback(url,opts);
  };
 }});
 t.after(app.close);
 return {...app,posts,deletes};
}

test('最近时段按管理面时间计算，手填区间保持原值和秒精度',()=>{
 const now=Date.parse('2026-12-14T16:12:01Z');
 for(const [i,time] of ['23:42:01','23:12:01','22:12:01'].entries()){
  assert.deepEqual(collectionRange(i,'','',now),{start:'2026-12-14 '+time,end:'2026-12-15 00:12:01'});
 }
 assert.deepEqual(collectionRange(3,'2026-12-14T23:59:12','2026-12-15T02:00'),{start,end});
 assert.throws(()=>collectionRange(3,'',''),/结束时间/);
 assert.throws(()=>collectionRange(3,end,start),/结束时间/);
});

test('日志采集可从侧栏进入，缺失环境禁用提交，历史按服务显示真实结果及原包入口',async t=>{
 const {find,d,posts,errors}=await setup(t,{environments:[]});
 assert.ok(find('[data-page=logs]'));
 assert.match(find('#os-form .os-actions').textContent,/已获客户书面授权.*自动确认授权并下载/);
 assert.match(find('#os-form').textContent,/采集所有匹配的产品，下载后按产品分目录查看/);
 assert.equal(d.querySelector('#os-form input[type=checkbox]'),null);
 assert.ok(find('#os-form [type=submit]').disabled);
 assert.match(find('#os-form [name=env]').textContent,/请先配置/);
 assert.equal(d.querySelectorAll('.os-service').length,3);
 assert.equal(d.querySelectorAll('.os-service a').length,1);
 assert.equal(find('.os-service a').getAttribute('href'),api+'/'+job.id+'/files/1');
 assert.match(find('.os-job').textContent,/跳过 1.*失败 1/);
 assert.equal(d.querySelector('.os-service small b'),null);
 find('[data-os-toggle]').click();
 assert.equal(d.querySelectorAll('.os-service').length,0);
 assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);
});

test('问题单未选择产品时隐藏下载，选择后显示产品和对应服务的原包入口',async t=>{
 const products=['MAE-1','MAE-2'];
 const {d,find}=await setup(t,{items:[{...job,products,awaitingProduct:true},
  {...job,id:'cancelled',products},
  {...job,id:'selected',products,product:'MAE-2'},
  {...job,id:'incomplete',items:job.items.map(item=>({...item,downloadable:false}))}]});
 assert.match(find('.os-job-head').textContent,/待选择日志产品/);
 assert.equal(find('.os-job-head').querySelector('[data-os-delete]'),null);
 assert.ok(find('[data-os-delete="cancelled"]'));
 assert.equal(d.querySelector('.os-service a'),null);
 find('[data-os-toggle="incomplete"]').click();
 assert.equal(d.querySelector('.os-service a'),null);
 find('[data-os-toggle="selected"]').click();
 assert.match(find('[data-os-toggle="selected"]').closest('.os-job-head').textContent,/日志产品 MAE-2/);
 assert.equal(d.querySelectorAll('.os-service a').length,1);
 assert.equal(find('.os-service a').getAttribute('href'),api+'/selected/files/1');
});

test('解决任务的原包链接定位到指定历史记录，记录失效时不展开其他任务',async t=>{
 const {find,d,posts}=await setup(t,{osmuJob:job.id,items:[{...job,id:'newer'},job]});
 assert.equal(d.querySelectorAll('.os-service a').length,1);
 assert.equal(find('.os-service a').getAttribute('href'),api+'/'+job.id+'/files/1');
 assert.deepEqual(posts,[]);
 const missing=await setup(t,{osmuJob:'expired'});
 assert.equal(missing.d.querySelector('.os-service a'),null);
 assert.match(missing.find('[data-os-read-error]').textContent,/已删除或不可用/);
});

test('删除历史需确认本地日志包范围，取消不请求，完成和中断记录可分别删除',async t=>{
 const interrupted={...job,id:'interrupted',status:'interrupted'};
 const {d,find,click,deletes,errors}=await setup(t,{items:[job,interrupted]});
 await click('[data-os-delete]');
 const prompt=find('#studio-confirm-message').textContent;
 assert.ok(prompt.includes(environment.name)&&prompt.includes(start)&&prompt.includes(end));
 assert.match(prompt,/本地日志包.*删除.*无法恢复.*OSMU 管理面.*不受影响/);
 await click('[data-studio-cancel]');
 assert.deepEqual(deletes,[]);
 await click('[data-os-delete="interrupted"]');
 await click('[data-studio-confirm]');
 assert.equal(d.querySelectorAll('.os-job').length,1);
 assert.equal(find('[data-os-delete]').dataset.osDelete,job.id);
 assert.ok(find('.os-service a'));
 await click('[data-os-delete]');
 await click('[data-studio-confirm]');
 assert.deepEqual(deletes,[api+'/interrupted',api+'/'+job.id]);
 assert.match(find('[data-os-list]').textContent,/暂无采集记录/);
 assert.equal(find('#global-toast').textContent,'采集记录已删除');
 assert.deepEqual(errors,[]);
});

test('进行中及排队记录无删除入口，删除失败保留记录、展示错误且不重试',async t=>{
 const pending=Promise.withResolvers();
 const items=['queued','running','unexpected'].map(status=>({...job,id:status,status}));
 const {d,find,click,wait,deletes,errors}=await setup(t,{items:[...items,job],onDelete:()=>pending.promise});
 assert.equal(d.querySelectorAll('[data-os-delete]').length,1);
 await click('[data-os-delete]');
 await click('[data-studio-confirm]');
 assert.ok(find('[data-os-delete]').disabled);
 find('[data-os-delete]').click();
 pending.resolve(Response.json({message:'采集任务尚未结束，无法删除'},{status:409}));
 await wait();
 assert.equal(find('[data-os-delete-error]').textContent,'采集任务尚未结束，无法删除');
 assert.ok(!find('[data-os-delete]').disabled);
 assert.deepEqual(deletes,[api+'/'+job.id]);
 assert.deepEqual(errors,[]);
});

test('删除请求跨页后只刷新历史，旧列表不能恢复已删记录',async t=>{
 const pending=Promise.withResolvers(),history=Promise.withResolvers();
 let reads=0;
 const {find,click,route,wait,deletes,errors}=await setup(t,{
  items:()=>[[job],history.promise,[]][reads++],onDelete:()=>pending.promise
 });
 await click('[data-os-delete]');
 await click('[data-studio-confirm]');
 await route('container/dashboard');
 await route('container/logs');
 pending.resolve(new Response(null,{status:204}));
 await wait();
 assert.equal(reads,3);
 history.resolve([job]);
 await wait();
 assert.match(find('[data-os-list]').textContent,/暂无采集记录/);
 assert.deepEqual(deletes,[api+'/'+job.id]);
 assert.deepEqual(errors,[]);
});

test('删除早于在途进度查询返回时，进度仍更新原任务',async t=>{
 const poll=Promise.withResolvers(),started=Promise.withResolvers();
 const running={...job,id:'pending',status:'running'};
 const {d,find,click,wait,errors}=await setup(t,{
  items:[job,running],onPoll:url=>{started.resolve(url);return poll.promise;}
 });
 assert.equal(await started.promise,api+'/pending');
 await click('[data-os-delete]');
 await click('[data-studio-confirm]');
 poll.resolve(Response.json({...running,status:'finished'}));
 await wait();
 assert.equal(d.querySelectorAll('.os-job').length,1);
 assert.equal(find('[data-os-delete]').dataset.osDelete,running.id);
 assert.ok(!find('#os-form [type=submit]').disabled);
 assert.deepEqual(errors,[]);
});

test('独立采集校验时间和服务、按序去重、提交中禁止连点，拒绝后不自动重复创建',async t=>{
 const pending=Promise.withResolvers();
 const {find,click,input,posts,wait,errors}=await setup(t,{items:[],onSubmit:()=>pending.promise});
 const submit=()=>find('#os-form [type=submit]').click();
 const alert=()=>find('#os-form [role=alert]').textContent;
 await input('[name=names]','../svc');
 submit();assert.match(alert(),/服务名/);
 await input('[name=names]','web-js，gateway web-js,测试.1');
 await click('[data-os-range="3"]');
 await input('[name=start]','2026-12-14T23:59:12');
 await input('[name=end]','2026-12-14T10:00');
 submit();assert.match(alert(),/结束时间/);assert.deepEqual(posts,[]);
 await input('[name=end]','2026-12-15T02:00');
 await click('[data-os-range="0"]');
 await click('[data-os-range="3"]');
 submit();submit();
 assert.equal(find('#os-form [type=submit]').disabled,true);
 assert.deepEqual(posts,[{environmentId:21,services:['web-js','gateway','测试.1'],start,end}]);
 pending.resolve(Response.json({message:'已有日志采集任务正在运行'},{status:409}));
 await wait(60);
 assert.match(alert(),/已有日志采集任务/);
 assert.equal(posts.length,1);assert.deepEqual(errors,[]);
});

test('切页时提交结果只能触发只读同步，较旧的历史请求不能覆盖新记录',async t=>{
 const submit=Promise.withResolvers(),history=Promise.withResolvers();
 let reads=0;
 const {find,route,wait,posts,errors,input}=await setup(t,{
  items:()=>[[],history.promise,[job]][reads++],onSubmit:()=>submit.promise
 });
 await input('[name=names]','web-js gateway other');
 find('#os-form [type=submit]').click();
 await route('container/dashboard');
 await route('container/logs');
 assert.equal(reads,2);
 submit.resolve(Response.json(job,{status:202}));
 await wait(50);
 assert.equal(reads,3);
 assert.ok(find('.os-job'));
 history.resolve([]);
 await wait(50);
 assert.ok(find('.os-job'));
 assert.equal(posts.length,1);
 assert.deepEqual(errors,[]);
});

function batch(id,status='queued'){
 return {...job,id,status,items:[{service:id,state:status==='finished'?'downloaded':status,message:id+' · '+status}]};
}

test('不同任务可连续提交，读取进度时提交的新任务保留，两个任务并行、其余排队',async t=>{
 const first=Promise.withResolvers(),second=Promise.withResolvers(),last=Promise.withResolvers();
 const queries=[],ids=['a','b','c'];
 const started=[null,Promise.withResolvers(),Promise.withResolvers(),Promise.withResolvers()];
 let reads=0;
 const {d,find,input,click,wait,posts,errors}=await setup(t,{
  items:()=>{
   started[reads]?.resolve();
   return [[],first.promise,second.promise,last.promise][reads++];
  },
  onSubmit:()=>Response.json(batch(ids.shift()),{status:202}),
  onPoll:url=>{queries.push(url);return Response.json(job);}
 });
 const submit='#os-form [type=submit]';
 assert.match(find('.os-actions').textContent,/同时最多执行 2 个采集任务.*第 3 个起.*自动排队/);
 await input('[name=names]','a');
 await click(submit);
 assert.ok(find(submit).disabled);
 await input('[name=names]','a，a');
 assert.equal(find(submit).textContent,'已提交');
 await click(submit);
 await started[1].promise;
 assert.equal(reads,2);
 await input('[name=names]','b');
 assert.equal(find(submit).textContent,'开始采集');
 await click(submit);
 await input('[name=names]','c');
 assert.equal(find(submit).textContent,'加入队列');
 await click(submit);
 assert.deepEqual(posts.map(p=>p.services),[['a'],['b'],['c']]);
 assert.equal(d.querySelectorAll('.os-service').length,3);
 assert.equal(reads,2);
 await click('[data-os-toggle="b"]');
 first.resolve([batch('a','running')]);
 await started[2].promise;
 assert.equal(reads,3);
 assert.equal(d.querySelectorAll('.os-job').length,3);
 second.resolve([batch('c'),batch('b','running'),batch('a','running')]);
 await wait();
 assert.match(find('[data-os-count]').textContent,/进行中 2 \/ 2.*排队中 1/);
 assert.match(find('.os-job').textContent,/排队中.*轮到后自动开始/);
 assert.equal(d.querySelectorAll('.os-job-head .running').length,2);
 assert.equal(find('[data-os-toggle="b"]').getAttribute('aria-expanded'),'false');
 assert.equal(d.querySelectorAll('[data-os-delete]').length,0);
 await input('[name=names]','a');
 assert.ok(find(submit).disabled);
 last.resolve([batch('c','running'),batch('b','running'),batch('a','finished')]);
 await started[3].promise;
 await wait();
 assert.equal(reads,4);
 assert.match(find('[data-os-count]').textContent,/进行中 2 \/ 2.*排队中 0/);
 assert.ok(!find(submit).disabled);
 assert.equal(find('[data-os-delete]').dataset.osDelete,'a');
 assert.match(find('.os-job').textContent,/进行中.*c · running/s);
 assert.deepEqual(queries,[]);
 assert.deepEqual(errors,[]);
});

test('多任务进度同步不会恢复已删记录或重复插入先于提交响应返回的任务',async t=>{
 const snapshot=Promise.withResolvers(),submit=Promise.withResolvers(),started=Promise.withResolvers();
 const old=[batch('a','running'),batch('b','running'),job];
 let reads=0;
 const {d,find,input,click,wait,posts,deletes,errors}=await setup(t,{
  items:()=>{
   if(!reads++)return old;
   started.resolve();
   return snapshot.promise;
  },onSubmit:()=>submit.promise
 });
 await input('[name=names]','c');
 await click('#os-form [type=submit]');
 await started.promise;
 assert.equal(reads,2);
 await click('[data-os-delete]');
 await click('[data-studio-confirm]');
 snapshot.resolve([batch('c','running'),batch('b','running'),batch('a','finished'),job]);
 await wait();
 submit.resolve(Response.json(batch('c'),{status:202}));
 await wait();
 assert.equal(posts.length,1);
 assert.deepEqual(deletes,[api+'/'+job.id]);
 assert.equal(d.querySelectorAll('.os-job').length,3);
 assert.equal(d.querySelectorAll('[data-os-toggle="c"]').length,1);
 assert.equal(find('[data-os-toggle="c"]').getAttribute('aria-expanded'),'true');
 assert.equal(d.querySelectorAll('.os-job-head .queued').length,0);
 assert.equal(find('[data-os-delete]').dataset.osDelete,'a');
 assert.deepEqual(errors,[]);
});
