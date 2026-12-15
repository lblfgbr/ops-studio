import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const source=(await readFile(new URL('../src/issues.js',import.meta.url),'utf8')).replace(/^import .*?;$/gm,'');
const pause=()=>new Promise(resolve=>setTimeout(resolve,20));
async function page(t,configured){
 let fetched=false,syncs=0;
 const writes=[],cfg={enabled:false,active:'27B',comments:false,mrs:true,documents:[]};
 const ticket={id:'DTS2026121500011',title:'OTDR <img src=x>',severity:'',status:'待处理',handler:'',projects:[],warnings:[],version:{code:'27B',branch:'master',raw:'MAE-MIE V100R027C10'},module:{name:'',reason:'未启用知识注入',hints:[],candidates:[]}};
 const dom=new JSDOM('<div id="issues-app"></div>',{url:'http://localhost/issues.html#/list',runScripts:'outside-only'});
 t.after(()=>dom.window.close());
 const w=dom.window,d=w.document;
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/sync'){
   syncs++;
   return {ok:true,json:async()=>({ids:[]})};
  }
  if(options.method!=='GET')writes.push([url,options.body&&JSON.parse(options.body)]);
  if(url==='/api/issues/fetch')fetched=true;
  if(options.method==='DELETE')fetched=false;
  const data={
   '/api/auto-ut/dts-settings':{configured},'/api/issues':{items:fetched?[ticket]:[],modules:0,todos:{ids:[],at:'2026-12-15T10:00:00Z',account:'测试账号',added:0,updated:0}},'/api/issues/infer':{items:[ticket]},
   '/api/issues/settings':options.method==='PUT'?{modules:['探测'],terms:2}:cfg,
   '/api/knowledge':{folders:[],documents:[{id:'a',status:'ready',name:'业务.md'},{id:'b',status:'disabled',name:'禁用.md'}]},
   '/api/issues/DTS2026121500011':{id:ticket.id},
   '/api/issues/fetch':{items:[ticket],errors:[{id:'DTS99999',message:'查无此单'}]}
  };
  return {ok:true,json:async()=>data[url]};
 };
 w.eval(source);await pause();
 return {w,d,writes,syncs:()=>syncs,click:key=>d.querySelector('[data-ix="'+key+'"]').click()};
}

test('未配置 Token 时指向首页配置中心，不在业务页输入凭据',async t=>{
 const {d,click,writes,syncs}=await page(t,false);
 assert.equal(syncs(),0);
 click('fetch');
 assert.equal(d.querySelector('dialog a').hash,'#/home/settings');
 assert.equal(d.querySelector('[type=password]'),null);
 assert.equal(d.querySelector('#ixids'),null);
 assert.equal(writes.length,0);
});
test('选择已就绪的知识资料，保存识别规则，批量查询去重并展示部分失败',async t=>{
 const {d,w,click,writes}=await page(t,true);
 click('settings');await pause();
 assert.equal(d.querySelectorAll('[name=doc]').length,1);
 d.querySelector('[name=enabled]').click();d.querySelector('[name=doc]').click();
 d.querySelector('#ixconfig button').click();await pause();
 assert.deepEqual(writes[0],['/api/issues/settings',{active:'27B',enabled:true,text:false,vision:false,category:false,comments:false,mrs:true,documents:['a']}]);
 assert.match(d.querySelector('#ixmsg').textContent,/编译成功/);
 click('back');await pause();click('fetch');
 d.querySelector('#ixids').value='dts2026121500011，DTS2026121500011 DTS99999';
 click('go');await pause();
 assert.deepEqual(writes[1],['/api/issues/fetch',{ids:['DTS2026121500011','DTS99999']}]);
 assert.match(d.querySelector('.ixfoot').textContent,/查无此单/);
 assert.match(d.querySelector('#ixrows').textContent,/master/);
 assert.equal(d.querySelector('#ixrows img'),null);
 click('view');assert.match(d.querySelector('dialog').textContent,/建议分支/);
 assert.equal(w.location.hash,'#/list');
});

test('单号独立首列，删除需确认，重新推断保留手动修正',async t=>{
 const {d,click,writes}=await page(t,true);
 click('fetch');d.querySelector('#ixids').value='DTS2026121500011';click('go');await pause();
 assert.equal(d.querySelector('#ixrows td').textContent,'DTS2026121500011');
 const link=d.querySelector('#ixrows td a');
 assert.equal(link.href,'https://dts-szv.clouddragon.huawei.com/DTSPortal/ticket/DTS2026121500011');
 assert.equal(link.target,'_blank');
 assert.equal(d.querySelector('#ixrows td:nth-child(2)').textContent,'OTDR <img src=x>');
 click('remove');click('close');assert.equal(writes.length,1);
 click('again');
 assert.equal(d.querySelector('#ixoverride').checked,false);
 assert.equal(d.querySelector('#ixm').disabled,true);
 click('run');await pause();
 assert.deepEqual(writes[1],['/api/issues/infer',{ids:['DTS2026121500011'],version:true,module:false,category:false,overwrite:false}]);
 assert.equal(d.querySelector('dialog').open,false);
 click('remove');click('delete');await pause();
 assert.equal(writes.length,3);
 assert.equal(writes[2][0],'/api/issues/DTS2026121500011');
 assert.equal(d.querySelector('#ixrows td').colSpan,8);
});

test('首次打开按当前账号同步，按单号抓取进入全部记录，切换不重复请求',async t=>{
 const {d,click,syncs}=await page(t,true);
 assert.equal(syncs(),1);
 assert.equal(d.querySelector('[data-ix=mine]').getAttribute('aria-pressed'),'true');
 assert.match(d.querySelector('.todo-head').textContent,/测试账号/);
 click('fetch');d.querySelector('#ixids').value='DTS2026121500011';click('go');await pause();
 assert.equal(d.querySelector('[data-ix=local]').getAttribute('aria-pressed'),'true');
 assert.match(d.querySelector('#ixrows').textContent,/OTDR/);
 click('mine');assert.doesNotMatch(d.querySelector('#ixrows').textContent,/OTDR/);
 click('local');assert.equal(syncs(),1);
 click('sync');await pause();assert.equal(syncs(),2);
 assert.match(d.querySelector('#ixrows').textContent,/当前没有待处理/);
});
