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

async function setup(t,{environments=[environment],items=[job],onSubmit=()=>Response.json(job)}={}){
 const posts=[];
 const app=await createStudio({route:'container/logs',beforeParse(w){
  const fallback=w.fetch;
  w.fetch=async(url,opts)=>{
   if(url==='/api/osmu/environments')return Response.json({items:environments});
   if(url===api){
    if(opts?.method!=='POST')return Response.json({items:typeof items==='function'?await items():items});
    posts.push(JSON.parse(opts.body));
    return onSubmit();
   }
   return fallback(url,opts);
  };
 }});
 t.after(app.close);
 return {...app,posts};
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
