import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudio} from './helpers/studio-harness.mjs';

const api='/api/environment-probes';
const ssh={environmentId:7,environmentName:'构建 <img src=x>',type:'BUILD',channel:'ssh',message:'<b>连接失败</b>',
 state:'paused',configured:true,lastCheckedAt:'2026-12-19T02:03:00.000Z'};
const web={...ssh,environmentId:8,type:'VM',environmentName:'实验室',channel:'management'};
const submit='[data-ep-retry="7/ssh"]';

async function setup(t,{read=()=>Response.json({items:[ssh]}),retry=()=>Response.json(ssh)}={}){
 const posts=[],reads=[];
 const app=await createStudio({beforeParse(w){
  const fallback=w.fetch;
  w.fetch=async(url,options={})=>{
   if(url===api){reads.push(url);return read();}
   if(url.startsWith(api+'/')){posts.push([url,options.method]);return retry();}
   return fallback(url,options);
  };
 }});
 t.after(app.close);
 return {...app,posts,reads};
}

test('工具中心仅提示暂停和不安全地址，展示探测通道并按环境类型跳转，搜索不会重复请求',async t=>{
 const items=[ssh,web,{...web,channel:'business',state:'unconfigured',requiresHttps:true,configured:false,message:'请改用 HTTPS 地址'},
  {...web,environmentId:9,state:'unconfigured'}, {...web,environmentId:10,state:'healthy'}, {...web,environmentId:11,state:'running'}];
 const {find,reads,posts,errors,input,click,d,w}=await setup(t,{read:()=>Response.json({items})});
 await input('#pr-search','质量');
 await click('.ep-trigger');
 assert.equal(find('.ep-count').textContent,'3');
 assert.equal(find('.ep-panel').hidden,false);
 assert.match(find('.ep-list').textContent,/后台 · SSH/);
 assert.match(find('.ep-list').textContent,/前台 · 管理面/);
 assert.match(find('.ep-list').textContent,/前台 · 业务面/);
 assert.match(find('.ep-list').textContent,/请改用 HTTPS/);
 assert.match(find('.ep-list').textContent,/<b>连接失败<\/b>/);
 assert.equal(d.querySelector('.ep-list b,.ep-list img'),null);
 assert.equal(d.querySelectorAll('[data-ep-retry]').length,2);
 assert.equal(find('.ep-link').getAttribute('href'),'#/environments/build');
 assert.ok(find('.ep-link[href="#/environments/vm"]'));
 assert.equal(reads.length,1);
 find('.ep-trigger').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 assert.equal(find('.ep-panel').hidden,true);
 await click('.ep-trigger');await click('#pr-search');
 assert.equal(find('.ep-panel').hidden,true);
 assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);
});

test('处理时保留计数，拒绝连点，复测成功才清除告警',async t=>{
 const pending=Promise.withResolvers();
 const {find,click,posts,errors,wait}=await setup(t,{retry:()=>pending.promise});
 await click('.ep-trigger');
 find(submit).click();find(submit).click();
 assert.equal(find(submit).disabled,true);
 assert.equal(find('.ep-count').textContent,'1');
 assert.deepEqual(posts,[[api+'/7/ssh/retry','POST']]);
 pending.resolve(Response.json({...ssh,state:'healthy'}));await wait();
 assert.equal(find('.ep-count').hidden,true);
 assert.match(find('.ep-result').textContent,/恢复每小时探测/);
 assert.match(find('.ep-list').textContent,/暂无待处理/);
 assert.deepEqual(errors,[]);
});

test('复测失败、探测忙和通信中断均保留告警且不会自动重试',async t=>{
 let n=0;
 const {find,click,posts,errors}=await setup(t,{retry(){
  n++;
  if(n===1)return Response.json({...ssh,message:'仍然失败'});
  if(n===2)return Response.json({}, {status:409});
  throw Error('network error');
 }});
 await click('.ep-trigger');
 await click(submit);assert.match(find('.ep-result').textContent,/复测失败/);assert.match(find('.ep-list').textContent,/仍然失败/);
 await click(submit);assert.match(find('.ep-result').textContent,/稍后再试/);
 await click(submit);assert.match(find('.ep-result').textContent,/无法确认/);
 assert.equal(find('.ep-count').textContent,'1');
 assert.equal(posts.length,3);assert.deepEqual(errors,[]);
});

test('读取失败不会显示一切正常，离开首页不会在其它页面发起复测或保留定时读取',async t=>{
 const {find,click,posts,errors,d,w,reads,route}=await setup(t,{read:()=>Response.json({}, {status:503})});
 await click('.ep-trigger');assert.match(find('.ep-result').textContent,/读取失败/);
 assert.doesNotMatch(find('.ep-list').textContent,/暂无待处理/);
 await route('home/settings');
 assert.equal(d.querySelector('.ep-alerts'),null);
 const before=reads.length;
 d.dispatchEvent(new w.Event('visibilitychange'));
 assert.equal(reads.length,before);
 assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);
});

test('切页期间复测完成后仅读取新状态，不再提交',async t=>{
 const pending=Promise.withResolvers();
 let active=true;
 const {d,find,click,posts,errors,wait,route}=await setup(t,{
  read:()=>Response.json({items:active?[ssh]:[]}),retry:()=>pending.promise
 });
 await click('.ep-trigger');await click(submit);
 await route('home/settings');await route('home/tools');
 active=false;pending.resolve(Response.json({...ssh,state:'healthy'}));await wait();
 await click('.ep-trigger');
 assert.equal(d.querySelector(submit),null);assert.match(find('.ep-list').textContent,/暂无待处理/);
 assert.equal(posts.length,1);assert.deepEqual(errors,[]);
});
