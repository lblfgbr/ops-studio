import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import * as agentDisplay from '../src/agent-display.js';
import * as issueViews from '../src/issue-views.js';
import {issueDiagnostics} from '../src/issue-diagnostics.js';
import {issueTarget} from '../src/issue-target.js';
import {createIssueDrawer} from '../src/issue-drawer.js';
import {createAnalysis} from '../src/issue-analysis.js';
import {createRecognition} from '../src/issue-recognition.js';
import {isLocalIssue} from '../src/issue-id.js';
import * as issueLocal from '../src/issue-local.js';
import {issueCategories} from '../../shared/issue-categories.ts';
import {localVersion,version} from '../../shared/issue-version.ts';

const source=(await readFile(new URL('../src/issues.js',import.meta.url),'utf8')).replace(/^import .*?;$/gm,'');
const pause=()=>new Promise(resolve=>setTimeout(resolve,20));
function inbox(items){
 const ids=items.filter(t=>t.developerFix&&!t.closed&&!t.cancelled&&!t.ignored).map(t=>t.id);
 return {items,modules:0,todos:{ids,at:'2026-12-15T10:00:00Z',account:'测试账号',added:0,updated:0}};
}
async function page(t,configured,job,renew,onSync){
 let fetched=false,syncs=0;
 const writes=[],assigned=[],cfg={enabled:false,active:'27B',comments:false,mrs:true,documents:[]};
 const ticket={job,id:'DTS2026121500011',title:'OTDR <img src=x>',severity:'',status:'开发人员实施修改',statusCode:'DTS009',developerFix:true,ignored:false,
  handler:'',projects:[],warnings:[],version:{code:'27B',branch:'master',raw:'MAE-MIE V100R027C10'},module:{name:'',reason:'未启用知识注入',hints:[],candidates:[]}};
 const dom=new JSDOM('<div id="issues-app"></div>',{url:'http://localhost/issues.html#/list',runScripts:'outside-only',pretendToBeVisual:true});
 t.after(()=>dom.window.close());
 const w=dom.window,d=w.document;
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 w.openRetrospective=()=>assert.fail('未请求打开复盘');
 w.fetch=async(url,options)=>{
  const errors=[];
  if(url==='/api/issues/fetch'){
   fetched=true;
   ticket.manualTodoAt='2026-12-15T11:00:00Z';
   if(JSON.parse(options.body).ids.includes('DTS99999'))errors.push({id:'DTS99999',message:'查无此单'});
  }
  if(options.method==='DELETE')fetched=false;
  const list=inbox(fetched?[ticket,...assigned]:assigned);
  if(url==='/api/issues/sync'){
   syncs++;
   if(onSync)return onSync(list.todos);
   return {ok:true,json:async()=>list.todos};
  }
  if(options.method!=='GET')writes.push([url,options.body&&JSON.parse(options.body)]);
  const data={
   '/api/auto-ut/dts-settings/refresh':renew,
   '/api/auto-ut/dts-settings':{configured},'/api/issues':list,'/api/issues/infer':{items:[ticket]},
   '/api/issues/runs':{runs:[],repositories:[],username:'w12345678'},
   '/api/issues/preview':{cards:[{name:'探测',keywords:[{word:'OTDR',level:'P1'}],repositories:[{name:'Demo'}],document:'a'}],
    id:ticket.id,module:'探测',branch:'master',repositories:[{name:'Demo'}],candidates:[{name:'探测',evidence:['OTDR']}],hints:[],reason:'标题命中'},
   '/api/issues/settings':options.method==='PUT'?{modules:['探测'],terms:2}:cfg,
   '/api/knowledge':{folders:[],documents:[{id:'a',status:'ready',name:'业务.md'},{id:'b',status:'disabled',name:'禁用.md'}]},
   '/api/issues/DTS2026121500011':{id:ticket.id},
   '/api/issues/remove':url==='/api/issues/remove'?JSON.parse(options.body):undefined,
   '/api/issues/fetch':{items:[ticket],errors}
  };
  return {ok:true,json:async()=>structuredClone(data[url])};
 };
 Object.assign(w,issueViews,issueLocal,agentDisplay,{createIssueDrawer,createAnalysis,createRecognition,issueCategories,issueDiagnostics,issueTarget,
  isLocalIssue,version,localVersion});
 w.eval(source);await pause();
 return {w,d,writes,ticket,assigned,syncs:()=>syncs,click:key=>d.querySelector('[data-ix="'+key+'"]').click()};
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

function localTicket(ticket){
 return {...ticket,id:'LOCAL000001',source:'local',localRevision:1,title:'设备连接超时',detail:'第一行\n<img src=x>',status:'待处理',statusCode:'',
  manualTodoAt:'2026-12-24T10:00:00Z',b:'27B',version:localVersion('27B','27B'),occurredAt:'2026-12-24 08:00:01',
  environmentLink:{state:'matched',match:'手动关联',id:7,name:'容器 02',type:'CONTAINER'}};
}

test('本地建单无需 DTS Token，只填标题即可保存并从筛选状态回到待处理',async t=>{
 const {w,d,click,ticket,assigned,syncs,writes}=await page(t,false);
 const original=w.fetch,submitted=[];
 const item={...localTicket(ticket),title:'故障 <img src=x>',detail:'',b:'',version:localVersion(''),occurredAt:undefined,environmentLink:{state:'unknown'}};
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/environments')return {ok:true,json:async()=>({items:[]})};
  if(url!=='/api/issues/local')return original(url,options);
  submitted.push([options.method,JSON.parse(options.body)]);
  assigned.push(item);
  return {ok:true,status:201,json:async()=>({item})};
 };
 input(w,d.querySelector('#ixquery'),'已过滤');
 click('newLocal');await pause();
 assert.equal(d.querySelector('#ixdialog[open] #ixhead').textContent,'新建问题单');
 d.querySelector('#ix-local-title').value='   ';
 click('saveLocal');await pause();
 assert.equal(submitted.length,0);
 d.querySelector('#ix-local-title').value='  '+item.title+'  ';
 click('saveLocal');await pause();
 assert.deepEqual(submitted,[['POST',{title:item.title,detail:'',version:'',environmentId:null,occurredAt:''}]]);
 assert.equal(d.querySelector('dialog[open]'),null);
 assert.equal(d.querySelector('#ixquery').value,'');
 assert.equal(d.querySelector('[data-ix=mine]').getAttribute('aria-pressed'),'true');
 for(const action of [null,'refresh']){
  if(action){click(action);await pause();}
  const row=d.querySelector('#ixrows [data-row=LOCAL000001]');
  assert.equal(row.querySelector('.iv-ticket-title').textContent,item.title);
  assert.match(row.textContent,/本地/);
  assert.doesNotMatch(row.textContent,/按号抓取/);
  assert.equal(row.querySelector('img,a[href*="DTSPortal"],[data-ix=refetch]'),null);
  assert.ok(row.querySelector('[data-ix=editLocal]'));
 }
 assert.equal(syncs(),0);
 assert.deepEqual(writes,[]);
});

test('本地建单带图使用浏览器 multipart，上传失败保留草稿，手动重试成功后详情可查看原图',async t=>{
 const {w,d,click,ticket,assigned}=await page(t,false);
 const original=w.fetch,submitted=[];
 const id='ffffffff-1234-4abc-8888-123456789abc',item={...localTicket(ticket),screenshotIds:[id]};
 w.URL.createObjectURL=()=>'blob:test/1';
 w.HTMLImageElement.prototype.decode=async()=>{};
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/environments')return {ok:true,json:async()=>({items:[]})};
  if(url!=='/api/issues/local')return original(url,options);
  submitted.push(options);
  if(submitted.length===1)return {ok:false,status:413,json:async()=>({message:'截图过大'})};
  assigned.push(item);
  return {ok:true,status:201,json:async()=>({item})};
 };
 click('newLocal');await pause();
 const title=d.querySelector('#ix-local-title');
 title.value=item.title;
 const event=new w.Event('paste',{bubbles:true,cancelable:true});
 event.clipboardData={files:[new w.File(['1'],'private.png',{type:'image/png'})],getData:()=>''};
 title.dispatchEvent(event);await pause();
 click('saveLocal');await pause();
 assert.equal(submitted.length,1);
 const {method,headers,body}=submitted[0];
 assert.equal(method,'POST');
 assert.equal(headers,undefined);
 assert.ok(body instanceof w.FormData);
 assert.equal(JSON.parse(body.get('fields')).title,item.title);
 assert.equal(body.getAll('screenshots').length,1);
 assert.ok(d.querySelector('dialog[open] #ixerr').textContent.trim());
 assert.ok(d.querySelector('dialog[open] [data-remove-shot]'));
 click('saveLocal');await pause();
 assert.equal(submitted.length,2);
 d.querySelector('.iv-ticket-title').click();
 assert.equal(d.querySelector('dialog[open] [data-shot] img').getAttribute('src'),'/api/issues/'+item.id+'/screenshots/'+id);
 assert.equal(d.querySelector('dialog[open] [data-remove-shot]'),null);
});

test('本地建单从详情编辑，提交冲突时保留草稿，刷新后重新编辑携带最新版本号',async t=>{
 const {w,d,click,ticket,assigned,writes}=await page(t,false);
 const original=w.fetch,item=localTicket(ticket),updates=[];
 assigned.push(item);
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/environments')return {ok:true,json:async()=>({items:[{id:7,name:'容器 02',type:'CONTAINER'}]})};
  if(url!=='/api/issues/local/'+item.id)return original(url,options);
  const body=JSON.parse(options.body);
  updates.push([options.method,body]);
  if(body.localRevision!==item.localRevision)return {ok:false,status:409,json:async()=>({message:'问题单已更新，请刷新列表后重新编辑'})};
  Object.assign(item,{title:body.title,localRevision:item.localRevision+1});
  return {ok:true,json:async()=>({item})};
 };
 click('refresh');await pause();
 d.querySelector('.iv-ticket-title').click();
 assert.ok(d.querySelector('dialog[open]').textContent.includes(item.detail));
 assert.equal(d.querySelector('dialog[open] img,dialog[open] a[href*="DTSPortal"]'),null);
 d.querySelector('dialog[open] [data-ix=editLocal]').click();await pause();
 const field=key=>d.querySelector('#ix-local-'+key);
 assert.equal(field('detail').value,item.detail);
 assert.equal(field('env').value,'7');
 assert.equal(field('time').value.replace(/\.000$/,''),'2026-12-24T08:00:01');
 assert.equal(field('version').value,'27B');
 const title='修改后的标题';
 field('title').value=title;
 item.localRevision=2;
 item.title='其他页面已修改';
 click('saveLocal');await pause();
 assert.deepEqual(updates,[['PUT',{title,detail:item.detail,version:'27B',occurredAt:item.occurredAt,environmentId:7,localRevision:1}]]);
 assert.ok(d.querySelector('dialog[open] #ixerr').textContent.trim());
 assert.equal(field('title').value,title);
 click('close');click('refresh');await pause();
 click('editLocal');await pause();
 assert.equal(field('title').value,item.title);
 field('title').value=title;
 click('saveLocal');await pause();
 assert.equal(updates.length,2);
 assert.deepEqual(updates[1],['PUT',{...updates[0][1],localRevision:2}]);
 assert.equal(d.querySelector('dialog[open]'),null);
 assert.equal(d.querySelector('.iv-ticket-title').textContent,title);
 assert.deepEqual(writes,[]);
});

test('DTS 仍在同步时可以新建本地单，列表刷新失败也不会重复提交',async t=>{
 const {w,d,click,ticket,assigned}=await page(t,true);
 const original=w.fetch,item=localTicket(ticket);
 const sync=Promise.withResolvers();
 let saves=0,failRefresh=true;
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/sync')return sync.promise;
  if(url==='/api/issues/environments')return Response.json({items:[]});
  if(url==='/api/issues/local'){
   assigned.push(item);saves++;
   return Response.json({item},{status:201});
  }
  if(url==='/api/issues'&&failRefresh){failRefresh=false;throw Error('断开');}
  return original(url,options);
 };
 click('sync');click('newLocal');
 d.querySelector('#ix-local-title').value=item.title;
 click('saveLocal');click('saveLocal');await pause();
 assert.equal(d.querySelector('dialog[open]'),null);
 assert.equal(d.querySelector('.iv-ticket-title').textContent,item.title);
 assert.match(d.body.textContent,/问题单已保存，列表刷新失败/);
 sync.resolve(Response.json({ids:[]}));await pause();
 assert.equal(d.querySelectorAll('[data-row="LOCAL000001"]').length,1);
 assert.equal(saves,1);
});

test('本地单在识别结果中另选环境后可以直接编辑，保存使用更新后的版本和环境',async t=>{
 const {w,d,click,ticket,assigned}=await page(t,false);
 const original=w.fetch,item=localTicket(ticket),env={id:9,name:'新环境',type:'VM'};
 item.information={发生环境:{状态:'已提供',说明:'容器 02'}};
 assigned.push(item);
 let saved;
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/environments')return Response.json({items:[item.environmentLink,env]});
  if(url==='/api/issues/'+item.id+'/environment'){
   item.localRevision++;
   item.environmentLink={...env,match:'手动关联',state:'matched'};
   return Response.json({environmentLink:item.environmentLink});
  }
  if(url==='/api/issues/local/'+item.id){
   saved=JSON.parse(options.body);
   return Response.json({item});
  }
  return original(url,options);
 };
 click('refresh');await pause();click('result');await pause();
 d.querySelector('[data-link-select]').value='9';
 click('link-environment');await pause();
 d.querySelector('dialog [data-ix=editLocal]').click();await pause();
 click('saveLocal');await pause();
 assert.equal(saved.localRevision,2);
 assert.equal(saved.environmentId,9);
});

test('本地建单与 DTS 混选不向远端抓取本地单，单独选择 DTS 仍可重抓',async t=>{
 const {d,click,ticket,assigned,writes}=await page(t,true);
 assigned.push(localTicket(ticket),ticket);
 click('refresh');await pause();
 assert.ok(d.querySelector('[data-row="'+ticket.id+'"] [data-ix=refetch]'));
 d.querySelector('#ixcheckall').click();
 const reload=d.querySelector('#ixbatch [data-ix=reload]');
 assert.ok(!reload||reload.hidden||reload.disabled);
 d.querySelector('[data-pick=LOCAL000001]').click();
 click('reload');
 assert.equal(d.querySelector('.ixchosen li b').textContent,ticket.id);
 click('pull');await pause();
 assert.deepEqual(writes,[['/api/issues/fetch',{ids:[ticket.id],selectedOnly:true}]]);
});

test('未配置 SSO 文件只提示一次，手动保存 Token 后刷新本地状态即可同步',async t=>{
 const renew={enabled:true,problem:'authorization',authorizationIssue:'unconfigured',configured:false};
 const {d,click,syncs}=await page(t,false,undefined,renew);
 const notice=d.querySelector('main .ixnote[role=alert]');
 assert.match(notice.textContent,/后端未配置 SSO 授权文件，DTS 自动刷新已暂停/);
 assert.doesNotMatch(notice.textContent,/过期|失效/);
 assert.equal(notice.querySelector('a').getAttribute('href'),'/index.html#/home/settings?dts');
 assert.equal(notice.querySelector('a').textContent,'打开 DTS 设置');
 assert.equal(d.querySelectorAll('main .ixnote').length,1);
 assert.equal(d.querySelector('[data-ix=sync]').disabled,true);
 Object.assign(renew,{enabled:false,problem:'',configured:true});
 click('refresh');await pause();
 assert.equal(syncs(),0);
 assert.equal(d.querySelector('main .ixnote'),null);
 assert.equal(d.querySelector('[data-ix=sync]').disabled,false);
 click('sync');await pause();
 assert.equal(syncs(),1);
});
const pausedSso={mode:'browser',enabled:true,configured:true,next:0,problem:'authorization',authorizationIssue:'login-required'};
const failedSync=()=>Response.json({message:'待处理同步失败，请检查 DTS 权限及网络。'},{status:424});
const ssoNotice=d=>d.querySelector('main .ixnote[role=alert]');

test('首屏等待自动同步不闪现 SSO 提醒，空列表也算成功，远端失败后恢复，手动同步可消除',async t=>{
 const pending=Promise.withResolvers();
 let sync=()=>pending.promise;
 const {d,click,syncs}=await page(t,true,undefined,pausedSso,todos=>sync(todos));
 assert.equal(syncs(),1);
 assert.equal(d.querySelector('[data-ix=sync]').disabled,true);
 assert.equal(ssoNotice(d),null);
 pending.resolve(Response.json(inbox([]).todos));await pause();
 assert.equal(d.querySelector('[data-ix=sync]').disabled,false);
 assert.equal(ssoNotice(d),null);
 click('refresh');await pause();
 assert.equal(ssoNotice(d),null);
 sync=failedSync;
 click('sync');await pause();
 assert.match(ssoNotice(d).textContent,/SSO 会话已结束/);
 assert.ok(d.querySelector('#ix-sync-error .issue-diagnostic'));
 click('refresh');await pause();
 assert.ok(ssoNotice(d));
 sync=todos=>Response.json(todos);
 click('sync');await pause();
 assert.equal(syncs(),3);
 assert.equal(ssoNotice(d),null);
 assert.equal(d.querySelector('#ix-sync-error').textContent,'');
});

test('按号抓取部分成功隐藏 SSO 提醒并保留失败明细，HTTP 200 全部失败后恢复提醒',async t=>{
 const {d,w,click,ticket}=await page(t,true,undefined,pausedSso,failedSync);
 assert.ok(ssoNotice(d));
 click('fetch');d.querySelector('#ixids').value=ticket.id+' DTS99999';click('go');await pause();
 assert.equal(ssoNotice(d),null);
 assert.match(d.querySelector('.iv-collection').textContent,/查无此单/);
 click('fetch');d.querySelector('#ixids').value='LOCAL000001';click('go');await pause();
 assert.ok(d.querySelector('dialog[open] #ixerr .issue-diagnostic'));
 click('close');
 assert.equal(ssoNotice(d),null);
 const original=w.fetch;
 w.fetch=(url,opts)=>url==='/api/issues/fetch'
  ?Response.json({items:[],errors:[{id:'DTS99999',message:'查询失败，请检查 DTS 权限及网络'}]})
  :original(url,opts);
 click('fetch');d.querySelector('#ixids').value='DTS99999';click('go');await pause();
 assert.match(d.querySelector('dialog[open] #ixerr').textContent,/查询失败/);
 assert.equal(d.querySelector('#ixids').value,'DTS99999');
 click('close');
 assert.match(ssoNotice(d).textContent,/SSO 会话已结束/);
});

test('本地已有单据不消除 SSO 提醒，分批重抓按整次成功数判断，远端失败仍可见',async t=>{
 const {d,w,click,assigned,ticket}=await page(t,true,undefined,pausedSso,failedSync);
 assigned.push(...Array.from({length:21},(_,i)=>({...ticket,id:'DTS'+(20000+i)})));
 click('refresh');await pause();
 assert.ok(ssoNotice(d));
 const original=w.fetch,batches=[];
 w.fetch=(url,opts)=>{
  if(url!=='/api/issues/fetch')return original(url,opts);
  const {ids,selectedOnly}=JSON.parse(opts.body);
  batches.push([ids.length,selectedOnly]);
  if(batches.length===1)return Response.json({items:assigned.slice(0,20),errors:[]});
  if(batches.length===2)return Response.json({items:[],errors:[{id:ids[0],message:'查无此单'}]});
  return failedSync();
 };
 d.querySelector('#ixcheckall').click();click('reload');click('pull');await pause();
 assert.deepEqual(batches,[[20,true],[1,true]]);
 assert.match(d.querySelector('.iv-collection').textContent,/查无此单/);
 assert.equal(ssoNotice(d),null);
 click('refetch');click('pull');await pause();
 assert.deepEqual(batches[2],[1,true]);
 assert.ok(d.querySelector('.iv-collection .issue-diagnostic'));
 assert.match(ssoNotice(d).textContent,/SSO 会话已结束/);
});

test('同步失败时 SSO 会话过期提示重新登录，登录中和恢复后不提示文件',async t=>{
 const renew={...pausedSso};
 const {d,click,syncs}=await page(t,true,undefined,renew,failedSync);
 const notice=()=>d.querySelector('main .ixnote[role=alert]');
 assert.match(notice().textContent,/SSO 会话已结束，DTS 自动刷新已暂停。已保留原 Token。/);
 assert.equal(notice().querySelector('a').textContent,'重新登录 SSO');
 assert.equal(notice().querySelector('a').getAttribute('href'),'/index.html#/home/settings?dts');
 assert.equal(syncs(),1);
 assert.equal(d.querySelector('[data-ix=sync]').disabled,false);
 for(const state of [
  {loginPending:true,busy:true},
  {loginPending:false,busy:false,problem:'',authorizationIssue:'unconfigured',next:Date.now()+3600000}
 ]){
  Object.assign(renew,state);click('refresh');await pause();
  assert.equal(notice(),null);
 }
 for(const [problem,expected] of [['network',/内网/],['storage',/保存失败/]]){
  renew.problem=problem;click('refresh');await pause();
  assert.match(notice().textContent,expected);
  assert.doesNotMatch(notice().textContent,/重新登录|授权文件/);
 }
 assert.equal(syncs(),1);
});
test('已保存的 Token 同步失败时，自动刷新按授权、网络和存储问题显示原因',async t=>{
 const renew={enabled:true,problem:'authorization'};
 const {d,click,syncs}=await page(t,true,undefined,renew,failedSync);
 const message=()=>d.querySelector('main .ixnote[role=alert]')?.textContent;
 assert.match(message(),/SSO 授权不可用，DTS 自动刷新已暂停/);
 assert.equal(syncs(),1);
 for(const [issue,expected] of [
  ['invalid-path',/绝对路径/],['file-missing',/找不到/],['file-unreadable',/无法读取/],
  ['file-permissions',/权限/],['file-format',/格式/],['rejected',/SSO 拒绝了当前会话/],
  ['invalid-response',/未返回有效的 DTS Token/]
 ]){
  renew.authorizationIssue=issue;click('refresh');await pause();
  assert.match(message(),expected);
  assert.match(message(),/DTS 自动刷新已暂停/);
 }
 for(const [problem,expected] of [['network',/内网/],['storage',/保存失败/]]){
  Object.assign(renew,{problem,authorizationIssue:''});click('refresh');await pause();
  assert.match(message(),expected);
  assert.doesNotMatch(message(),/暂停|失效/);
 }
 renew.problem='';click('refresh');await pause();
 assert.equal(message(),undefined);
 assert.equal(syncs(),1);
});
test('选择已就绪的知识资料，保存识别规则，批量查询去重并展示部分失败',async t=>{
 const {d,w,click,writes}=await page(t,true);
 click('settings');await pause();
 const rec=key=>d.querySelector('[data-rec='+key+']').click();
 assert.equal(d.querySelector('[name=active]'),null);
 assert.equal(d.querySelector('[data-rec=docs]'),null);
 d.querySelector('[data-config=base]').click();
 d.querySelector('[name=enabled]').click();rec('docs');
 assert.equal(d.querySelectorAll('[name=doc]').length,1);
 d.querySelector('[name=doc]').click();
 rec('compile');await pause();
 const settings={enabled:true,text:false,vision:false,category:false,comments:false,mrs:true,documents:['a']};
 assert.deepEqual(writes,[['/api/issues/preview',{settings}]]);
 rec('mapping');
 assert.match(d.querySelector('#rec-matches').textContent,/探测.*OTDR.*Demo/s);
 rec('card');assert.match(d.querySelector('#iq-rec').textContent,/业务.md/);
 d.querySelector('[data-config=base]').click();rec('save');await pause();
 assert.equal(writes.length,1);
 assert.ok(d.querySelector('[data-rec=affected]').disabled);
 rec('commit');await pause();
 assert.deepEqual(writes[1],['/api/issues/settings',settings]);
 assert.match(d.querySelector('#ixmsg').textContent,/编译成功/);
 click('back');await pause();click('fetch');
 d.querySelector('#ixids').value='dts2026121500011，DTS2026121500011 DTS99999';
 click('go');await pause();
 assert.deepEqual(writes[2],['/api/issues/fetch',{ids:['DTS2026121500011','DTS99999']}]);
 assert.match(d.querySelector('.iv-collection').textContent,/查无此单/);
 assert.match(d.querySelector('#ixrows').textContent,/master/);
 assert.equal(d.querySelector('#ixrows img'),null);
 click('view');assert.match(d.querySelector('dialog').textContent,/建议分支/);
 assert.equal(w.location.hash,'#/list');
});

test('侧栏一次展开一组，草稿试识别只发送预览请求，保存后可退出受影响范围',async t=>{
 const {w,d,ticket,click,writes}=await page(t,true);
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 input(w,d.querySelector('#ixquery'),'OTDR');
 const list=d.querySelector('[data-section=list]');
 list.click();assert.equal(list.getAttribute('aria-expanded'),'false');
 assert.equal(d.querySelector('#iq-links-list').hidden,true);
 list.click();
 click('trial');await pause();
 assert.equal(d.querySelectorAll('[data-section][aria-expanded=true]').length,1);
 assert.equal(d.querySelector('[data-section=settings]').getAttribute('aria-expanded'),'true');
 assert.equal(d.querySelector('#rec-ticket').value,ticket.id);
 d.querySelector('[data-config=base]').click();
 assert.equal(d.querySelector('[name=category]').disabled,true);
 d.querySelector('[name=text]').click();d.querySelector('[name=category]').click();
 d.querySelector('[data-rec=models]').click();
 assert.ok(d.querySelector('#iq-rec a[href="/index.html#/home/models"]'));
 d.querySelector('[data-config=test]').click();
 d.querySelector('[data-rec=run]').click();await pause();
 const settings={enabled:false,text:true,vision:false,category:true,comments:false,mrs:true,documents:[]};
 assert.deepEqual(writes.slice(1),[['/api/issues/preview',{settings,id:ticket.id,runModels:true}]]);
 assert.match(d.querySelector('#iq-rec').textContent,/按草稿试识别/);
 d.querySelector('[data-config=base]').click();
 d.querySelector('[data-rec=save]').click();await pause();
 d.querySelector('[data-rec=affected]').click();await pause();await pause();
 assert.deepEqual(writes.slice(2),[['/api/issues/settings',settings]]);
 assert.equal(w.location.hash,'#/list');
 assert.match(d.querySelector('.iv-affected').textContent,/1 单/);
 assert.equal(d.querySelector('#ixquery').value,'');
 click('unaffected');
 assert.equal(d.querySelector('#ixquery').value,'OTDR');
 assert.equal(d.querySelector('[data-ix=mine]').getAttribute('aria-pressed'),'true');
});

test('首列保留 DTS 外链，标题单列，删除需确认，重新推断保留手动修正',async t=>{
 const {w,d,click,writes}=await page(t,true);
 const forgotten=[];
 w.openRetrospective.forget=id=>forgotten.push(id);
 click('fetch');d.querySelector('#ixids').value='DTS2026121500011';click('go');await pause();
 const cells=d.querySelector('#ixrows tr').cells,link=cells[0].querySelector('.iv-code a.ixticket');
 assert.equal(link.textContent,'DTS2026121500011');
 assert.equal(link.href,'https://dts-szv.clouddragon.huawei.com/DTSPortal/ticket/DTS2026121500011');
 assert.equal(link.target,'_blank');
 assert.equal(cells[1].querySelector('.iv-ticket-title').textContent,'OTDR <img src=x>');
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
 assert.deepEqual(forgotten,['DTS2026121500011']);
 for(const [scope,count] of [['mine',7],['closed',8],['ignored',7]]){
  click(scope);
  assert.equal(d.querySelector('#ixrows td').colSpan,count);
  assert.equal(d.querySelectorAll('.iv-triage th').length,count);
 }
});

test('复制仅写入当前行单号，剪贴板不可用时尝试兼容复制，失败后选中单号',async t=>{
 const {w,d,click,ticket,assigned,writes}=await page(t,true);
 const id='DTS88888',copied=[],commands=[];
 assigned.push(ticket,{...ticket,id});
 click('refresh');await pause();
 const button=d.querySelector('#ixrows td:first-child .iv-code button.iv-copy-id[data-copy-ticket="'+id+'"]');
 const feedback=()=>d.querySelector('#iv-copy-feedback[role=status]').textContent;
 let fallback=true;
 d.execCommand=command=>{commands.push(command);return fallback;};
 w.navigator.clipboard={writeText:async text=>copied.push(text)};
 button.click();await pause();
 assert.deepEqual(copied,[id]);
 assert.deepEqual(commands,[]);
 assert.equal(feedback(),'已复制问题单编码');
 w.navigator.clipboard.writeText=async()=>{throw Error('denied')};
 button.click();await pause();
 assert.deepEqual(commands,['copy']);
 assert.equal(feedback(),'已复制问题单编码');
 fallback=false;
 button.click();await pause();
 assert.deepEqual(commands,['copy','copy']);
 assert.equal(feedback(),'复制失败，请手动复制单号');
 assert.equal(w.getSelection().toString(),id);
 assert.equal(d.querySelector('[data-pick]:checked,dialog[open]'),null);
 assert.deepEqual(writes,[]);
});

test('按号抓取并入待处理，保留已有待办，刷新与同步不丢失也不重复',async t=>{
 const {d,click,syncs,ticket,assigned}=await page(t,true);
 assert.equal(syncs(),1);
 const scope=()=>d.querySelector('#iq-links-list [aria-pressed=true]').dataset.ix;
 const ids=()=>[...d.querySelectorAll('#ixrows [data-row]')].map(el=>el.dataset.row).sort();
 assert.equal(scope(),'mine');
 assert.match(d.querySelector('.todo-head').textContent,/测试账号/);
 assigned.push({...ticket,id:'DTS88888',title:'当前账号的待办'});
 click('refresh');await pause();
 assert.deepEqual(ids(),['DTS88888']);
 for(let i=0;i<2;i++){
  click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
  assert.equal(scope(),'mine');
  assert.equal(d.querySelector('[data-ix=fetched],[data-ix=local]'),null);
  assert.deepEqual(ids(),[ticket.id,'DTS88888']);
  assert.equal(d.querySelectorAll('#ixrows .iv-by-id').length,1);
 }
 click('closed');assert.deepEqual(ids(),[]);
 click('mine');click('refresh');await pause();
 assert.deepEqual(ids(),[ticket.id,'DTS88888']);
 assert.equal(syncs(),1);
 click('sync');await pause();assert.equal(syncs(),2);
 assert.deepEqual(ids(),[ticket.id,'DTS88888']);
});

test('待处理取开发修改节点与待办编号交集，已忽略优先于待处理与已处理，解决任务不受影响',async t=>{
 const {w,d,click,ticket}=await page(t,false);
 const other={...ticket,status:'验证通过',statusCode:'',developerFix:false};
 const closed={...other,status:'已关闭',closed:true};
 const items=[
  ticket,{...ticket,id:'DTS11111',status:'开发人员修改',statusCode:''},
  {...other,id:'DTS22222'},{...closed,id:'DTS33333',handled:true},{...closed,id:'DTS33334'},
  {...ticket,id:'DTS44444',ignored:true,restoreScope:'mine'},
  {...closed,id:'DTS55555',handled:true,ignored:true,restoreScope:'closed'},
  {...other,id:'DTS66666',ignored:true,restoreScope:'none',status:'撤销',cancelled:true},
  {...other,id:'DTS77777',status:'已撤销',cancelled:true},
  {...ticket,id:'DTS88888'}
 ];
 // 旧快照仍包含已流转、已忽略的单号，最后一单只有本地记录。
 const list=inbox(items);
 list.todos.ids=items.slice(0,-1).map(t=>t.id);
 const run={id:'DTS44444',title:'已忽略的任务',state:'分析中',seq:'112233445566',repo:'Demo',branch:'master',step:1};
 const original=w.fetch;
 w.fetch=async(url,options)=>{
  if(url==='/api/issues')return {ok:true,json:async()=>structuredClone(list)};
  if(url==='/api/issues/runs')return {ok:true,json:async()=>({runs:[run],repositories:[]})};
  return original(url,options);
 };
 const ids=()=>[...d.querySelectorAll('#ixrows [data-row]')].map(el=>el.dataset.row).sort();
 const row=id=>d.querySelector('#ixrows [data-row='+id+']');
 click('refresh');await pause();
 assert.deepEqual(ids(),['DTS11111',ticket.id]);
 assert.equal(row(ticket.id).cells.length,7);
 assert.equal(d.querySelector('#ixrows .iv-dts-cell,#ixrows .iv-dts-state'),null);
 assert.deepEqual(['mine','closed','ignored'].map(k=>d.querySelector('#iq-links-list [data-ix='+k+'] span').textContent),['2','1','3']);
 assert.equal(d.querySelector('[data-state=""] b').textContent,'2');
 click('closed');assert.deepEqual(ids(),['DTS33333']);
 const done=row('DTS33333');
 assert.equal(d.querySelector('.iv-triage th:nth-child(3)').textContent,'DTS 状态');
 assert.equal(done.cells.length,8);
 assert.equal(done.cells[0].querySelector('[data-copy-ticket]').dataset.copyTicket,'DTS33333');
 assert.ok(done.cells[2].matches('.iv-dts-cell'));
 assert.equal(done.cells[2].querySelector('.iv-dts-state .iv-prefix').textContent,'DTS');
 assert.equal(done.cells[2].querySelector('.iv-dts-state').textContent,'DTS 已关闭');
 click('ignored');assert.deepEqual(ids(),['DTS44444','DTS55555','DTS66666']);
 assert.equal(w.location.hash,'#/list?scope=ignored');
 assert.equal(row('DTS55555').cells.length,7);
 assert.equal(row('DTS55555').cells[0].querySelector('[data-copy-ticket]').dataset.copyTicket,'DTS55555');
 assert.equal(d.querySelector('#ixrows .iv-dts-cell,#ixrows .iv-dts-state'),null);
 assert.match(row('DTS44444').textContent,/待处理/);
 assert.match(row('DTS55555').textContent,/已处理/);
 assert.match(row('DTS66666').textContent,/暂不列入/);
 assert.equal(d.querySelector('#ixcheckall,[data-pick],#ixbatch,[data-ix=target],[data-fx=start],[data-mode=board]'),null);
 d.querySelector('[data-fx=runs]').click();await pause();
 const cells=d.querySelector('#fxrows tr').cells;
 assert.deepEqual([...d.querySelectorAll('.ir-table th')].map(el=>el.textContent),
  ['问题单编码','问题标题','DTS 状态','代码仓 / 分支','执行记录','任务状态','下一步']);
 assert.equal(cells[0].querySelector('[data-ix=view]').textContent,'DTS44444');
 assert.equal(cells[1].querySelector('[data-fx=detail]').textContent,run.title);
 assert.match(cells[2].textContent,/开发人员实施修改/);
 assert.match(cells[5].textContent,/分析中/);
 const copied=[];
 w.navigator.clipboard={writeText:async id=>copied.push(id)};
 cells[0].querySelector('[data-copy-ticket]').click();await pause();
 assert.deepEqual(copied,['DTS44444']);
 assert.equal(d.querySelector('dialog[open],[data-fxpick]:checked'),null);
});

test('DTS 转出开发或 MR 合入后，全部记录仍可查看和归档任务，原单不自动进入已处理',async t=>{
 const {w,d,ticket,assigned,click,writes}=await page(t,false);
 const runs=['待验证','已解决','已关闭','开发人员实施修改'].map((status,i)=>{
  const id='DTS1000'+i;
  assigned.push({...ticket,id,status,statusCode:'',developerFix:i===3,closed:i===2});
  return {id,title:'任务 '+id,seq:'11223344556'+i,repo:'Demo',branch:'master',files:[],
   ...(i<2?{state:'失败',step:1}:{state:'已合入',step:5,iid:String(i),url:'https://example.com/merge_requests/'+i})};
 });
 const original=w.fetch;
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/runs')return Response.json({runs,repositories:[]});
  if(url==='/api/issues/experience/decisions')return Response.json({items:[]});
  return original(url,options);
 };
 click('refresh');await pause();
 assert.equal(d.querySelector('#iq-links-list [data-ix=closed] span').textContent,'0');
 d.querySelector('[data-fx=runs]').click();await pause();
 const range=d.querySelector('#ir-range');
 assert.equal(range.value,'all');
 const visible=()=>[...d.querySelectorAll('#fxrows [data-run]')].map(row=>row.dataset.run);
 assert.deepEqual(visible(),runs.map(r=>r.seq));
 for(const [i,row] of [...d.querySelectorAll('#fxrows [data-run]')].entries()){
  assert.ok(row.cells[2].textContent.includes(assigned[i].status));
  assert.ok(row.querySelector('[data-fx=archive]'));
  if(i>=2)assert.match(row.cells[5].textContent,/已合入/);
 }
 range.value='mine';range.dispatchEvent(new w.Event('change',{bubbles:true}));
 assert.deepEqual(visible(),[runs[3].seq]);
 assert.deepEqual(writes,[]);
});

test('已处理行、搜索和识别详情按手动修正、归档识别、当前识别逐项展示，未归档不使用归档值',async t=>{
 const {w,d,click,ticket,assigned,writes}=await page(t,false);
 const archivedRecognition={module:'历史探测 <img src=x>',category:'功能单'};
 const done={...ticket,handled:true,closed:true,status:'待验证',statusCode:'',developerFix:false,archivedRecognition};
 const current={module:{name:'重新匹配'},ai:{category:{result:{分类:'建议单'}}}};
 assigned.push({...ticket,archivedRecognition},
  {...done,id:'DTS11111',fixBlocked:'请先识别或手动确认业务模块'},
  {...done,id:'DTS22222',...current,manual:{module:'人工核对',category:'性能单'}},
  {...done,id:'DTS33333',...current,archivedRecognition:{module:'部分识别'}},
  {...done,id:'DTS44444',...current,archivedRecognition:undefined});
 click('refresh');await pause();
 const ids=()=>[...d.querySelectorAll('#ixrows [data-row]')].map(row=>row.dataset.row);
 const search=term=>input(w,d.querySelector('#ixquery'),term);
 assert.deepEqual(ids(),[ticket.id]);
 search('历史探测');assert.deepEqual(ids(),[]);
 search('');click('closed');
 assert.ok(d.querySelector('#ixcheckall')&&d.querySelector('[data-pick]')&&d.querySelector('#ixbatch[hidden]'));
 assert.deepEqual([...d.querySelectorAll('#ixrows [data-row]')].map(row=>[row.cells[4].textContent,row.cells[5].textContent]),[
  [archivedRecognition.module,'功能单'],['人工核对','性能单'],['部分识别','建议单'],['重新匹配','建议单']
 ]);
 assert.equal(d.querySelector('#ixrows img'),null);
 search('人工核对');assert.deepEqual(ids(),['DTS22222']);
 search('建议单');assert.deepEqual(ids(),['DTS33333','DTS44444']);
 search('历史探测');assert.deepEqual(ids(),['DTS11111']);
 search('功能单');assert.deepEqual(ids(),['DTS11111']);
 d.querySelector('#ixrows .iv-ticket-title').click();
 d.querySelector('#ixdialog [data-ix=result]').click();
 const detail=d.querySelector('#ixdialog');
 assert.match(detail.textContent,/业务模块 · 历史探测 <img src=x>/);
 assert.match(detail.textContent,/问题类型\s+功能单/);
 assert.doesNotMatch(detail.textContent,/请先识别或手动确认业务模块/);
 assert.equal(detail.querySelector('img,[data-ix=work]'),null);
 assert.deepEqual(writes,[]);
});

test('手工待办按 DTS 节点归类，MR 合入不影响归属，验证通过移出待处理，关闭后未归档不进已处理，重新进入开发节点恢复',async t=>{
 const {w,d,click,ticket,writes}=await page(t,false);
 Object.assign(ticket,{manualTodoAt:'2026-12-15T11:00:00Z',closed:false});
 const other={...ticket,id:'DTS88888',status:'撤销',statusCode:'',developerFix:false,cancelled:true,title:'撤销单'};
 const run={id:ticket.id,state:'已合入',seq:'112233445566',repo:'Demo',branch:'master',step:5};
 const original=w.fetch;
 w.fetch=async(url,options)=>{
  if(url==='/api/issues')return {ok:true,json:async()=>structuredClone({items:[ticket,other],modules:0,
   todos:ticket.closed?null:{ids:[ticket.id],at:ticket.manualTodoAt,synced:false}})};
  if(url==='/api/issues/runs')return {ok:true,json:async()=>({runs:[run],repositories:[]})};
  return original(url,options);
 };
 const refresh=async()=>{click('refresh');await pause();};
 const ids=()=>[...d.querySelectorAll('#ixrows [data-row]')].map(el=>el.dataset.row);
 await refresh();
 assert.deepEqual(ids(),[ticket.id]);
 assert.match(d.querySelector('.todo-head').textContent,/尚未同步/);
 assert.equal(d.querySelector('[data-state=mr] b').textContent,'1');
 assert.equal(d.querySelector('#ixrows .iv-experience'),null);
 d.querySelector('[data-pick]').click();
 Object.assign(ticket,{status:'验证通过',statusCode:'',developerFix:false});
 await refresh();
 assert.deepEqual(ids(),[]);
 assert.equal(d.querySelector('#iq-links-list [data-ix=closed] span').textContent,'0');
 Object.assign(ticket,{status:'关闭',closed:true,experience:'待合入'});
 await refresh();
 assert.deepEqual(ids(),[]);
 assert.equal(d.querySelector('#iq-links-list [data-ix=closed] span').textContent,'0');
 click('closed');
 assert.deepEqual(ids(),[]);
 assert.equal(w.location.hash,'#/list?scope=closed');
 assert.match(d.querySelector('thead').textContent,/经验状态/);
 assert.equal(d.querySelector('#ixrows .iv-experience,#ixrows [data-pick]'),null);
 assert.match(d.querySelector('.ixbar').textContent,/仅显示已在「解决任务」中归档的问题单/);
 assert.equal(d.querySelector('[data-ix=all],[data-ix=target],[data-fx=start],[data-mode=board],#ixbatch [data-ix=reload],#ixbatch [data-ix=ignore]'),null);
 Object.assign(ticket,{status:'开发人员实施修改',statusCode:'DTS009',developerFix:true,closed:false,experience:undefined});
 await refresh();
 assert.deepEqual(ids(),[]);
 click('mine');
 assert.deepEqual(ids(),[ticket.id]);
 assert.equal(d.querySelector('[data-pick]').checked,false);
 assert.deepEqual(writes,[]);
});

test('可见的空闲列表仅检查本地版本，回查关闭和重新打开后自动切换单据归属',async t=>{
 const {d,w,ticket,click,syncs}=await page(t,true);
 let poll;
 const timeout=w.setTimeout.bind(w);
 w.setTimeout=(fn,ms,...args)=>{
  if(ms===60000){poll=fn;return 0;}
  return timeout(fn,ms,...args);
 };
 const calls=[],original=w.fetch;
 w.fetch=async(url,opts)=>{
  if(url.startsWith('/api/issues?since='))calls.push([url,opts.method]);
  if(url.split('?')[0]==='/api/issues')return {ok:true,json:async()=>structuredClone({
   ...inbox([ticket]),revision:ticket.closed?'closed':'open'
  })};
  return original(url,opts);
 };
 click('refresh');await pause();
 const select=d.querySelector('#ixfilter');
 select.value='27B';select.dispatchEvent(new w.Event('change',{bubbles:true}));
 Object.assign(ticket,{status:'关闭',statusCode:'',developerFix:false,closed:true,experience:'待确认'});
 await poll();
 assert.equal(d.querySelector('#ixrows [data-row]'),null);
 assert.equal(select.options.length,1);
 click('closed');
 assert.equal(d.querySelector('#ixrows [data-row]'),null);
 Object.assign(ticket,{status:'开发人员实施修改',statusCode:'DTS009',developerFix:true,closed:false,experience:undefined});
 await poll();
 assert.equal(d.querySelector('#ixrows [data-row]'),null);
 assert.equal(d.querySelector('#iq-links-list [data-ix=mine] span').textContent,'1');
 assert.deepEqual(calls,[['/api/issues?since=open','GET'],['/api/issues?since=closed','GET']]);
 assert.equal(syncs(),1);
});

test('直接抓取仅归档单进入已处理，未归档的关闭单计入其他状态，成功结果与失败单号提示同时可见',async t=>{
 const {d,click,ticket}=await page(t,true);
 Object.assign(ticket,{status:'已关闭',statusCode:'',developerFix:false,closed:true,experience:'待确认'});
 click('fetch');
 assert.match(d.querySelector('#ixdialog').textContent,/解决任务归档后，问题单才会进入已处理。已忽略的单据不会自动恢复。/);
 d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 assert.equal(d.querySelector('#iq-links-list [aria-pressed=true]').dataset.ix,'mine');
 assert.match(d.querySelector('.ixfoot').textContent,/其他状态 1 单/);
 assert.equal(d.querySelector('#iq-links-list [data-ix=closed] span').textContent,'0');
 ticket.handled=true;
 click('fetch');d.querySelector('#ixids').value=ticket.id+' DTS99999';click('go');await pause();
 assert.equal(d.querySelector('#iq-links-list [aria-pressed=true]').dataset.ix,'closed');
 assert.equal(d.querySelector('#ixrows [data-row]').dataset.row,ticket.id);
 assert.match(d.querySelector('.iv-collection').textContent,/查无此单/);
 click('mine');assert.equal(d.querySelector('#ixrows [data-row]'),null);
});

test('按号抓取区分其他状态与已忽略，重复抓取不会自动恢复',async t=>{
 const {d,click,ticket}=await page(t,true);
 const fetchTicket=async()=>{
  click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 };
 Object.assign(ticket,{status:'等待验证',statusCode:'',developerFix:false});
 await fetchTicket();
 assert.equal(d.querySelector('#ixrows [data-row]'),null);
 assert.match(d.querySelector('.ixfoot').textContent,/其他状态 1 单/);
 assert.doesNotMatch(d.querySelector('.ixfoot').textContent,/撤销或作废/);
 Object.assign(ticket,{ignored:true,restoreScope:'none'});
 await fetchTicket();
 assert.equal(d.querySelector('#iq-links-list [aria-pressed=true]').dataset.ix,'ignored');
 assert.equal(d.querySelector('#ixrows [data-row]').dataset.row,ticket.id);
 assert.match(d.querySelector('.ixfoot').textContent,/已忽略 1 单/);
 assert.doesNotMatch(d.querySelector('.ixfoot').textContent,/其他状态 1 单/);
 click('mine');assert.equal(d.querySelector('#ixrows [data-row]'),null);
});

test('混合抓取成功后列表读取失败，按响应区分开发、归档、已关闭与已忽略，其他节点和撤销单不进待处理且不重发抓取',async t=>{
 const {w,d,click,ticket}=await page(t,true,undefined,pausedSso,failedSync);
 const other={...ticket,statusCode:'',developerFix:false};
 const items=[ticket,{...other,id:'DTS22222',status:'关闭',closed:true},{...other,id:'DTS33333',status:'撤销',cancelled:true},
  {...other,id:'DTS66666',status:'撤销',cancelled:true,closed:true,handled:true},
  {...other,id:'DTS44444',status:'待验证'},{...ticket,id:'DTS55555',ignored:true,restoreScope:'mine'}];
 const fetch=w.fetch;
 let posts=0;
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/fetch'){
   posts++;
   return {ok:true,json:async()=>({items,errors:[]})};
  }
  if(url==='/api/issues')throw Error('连接中断');
  return fetch(url,options);
 };
 click('fetch');d.querySelector('#ixids').value=items.map(t=>t.id).join(' ');click('go');await pause();
 const ids=()=>[...d.querySelectorAll('#ixrows [data-row]')].map(el=>el.dataset.row);
 assert.deepEqual(ids(),[ticket.id]);
 assert.match(d.querySelector('main').textContent,/抓取已完成，列表刷新失败/);
 assert.equal(ssoNotice(d),null);
 assert.match(d.querySelector('.ixfoot').textContent,/待处理 1 单/);
 assert.match(d.querySelector('.ixfoot').textContent,/已忽略 1 单/);
 assert.match(d.querySelector('.ixfoot').textContent,/已处理 1 单/);
 assert.match(d.querySelector('.ixfoot').textContent,/撤销或作废 1 单/);
 assert.match(d.querySelector('.ixfoot').textContent,/其他状态 2 单/);
 click('closed');assert.deepEqual(ids(),['DTS66666']);
 click('ignored');assert.deepEqual(ids(),['DTS55555']);
 assert.equal(posts,1);
});

test('后台任务刷新单元格和进度，保留搜索条件和编辑弹窗内容',async t=>{
 const {w,d,click,ticket}=await page(t,true,{stage:'queued',batch:'sample',module:true,category:true});
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 assert.match(d.querySelector('#ixprogress').textContent,/0 \/ 1/);
 assert.match(d.querySelector('#ixrows').textContent,/排队中/);
 assert.equal(d.querySelector('[data-ix=again]').disabled,true);
 const search=d.querySelector('#ixquery');
 search.value='OTDR';search.dispatchEvent(new w.Event('input',{bubbles:true}));
 click('edit');d.querySelector('#ixmodule').value='保留输入';
 ticket.job.stage='category';ticket.job.module=false;ticket.module.name='近端探测';
 d.dispatchEvent(new w.Event('visibilitychange'));await pause();
 assert.match(d.querySelector('#ixrows').textContent,/近端探测/);
 assert.match(d.querySelector('#ixrows').textContent,/分类中/);
 ticket.job.stage='done';ticket.job.category=false;
 d.dispatchEvent(new w.Event('visibilitychange'));await pause();
 assert.match(d.querySelector('#ixprogress').textContent,/推断完成/);
 assert.equal(search.value,'OTDR');
 assert.equal(d.querySelector('#ixmodule').value,'保留输入');
 assert.equal(d.querySelector('#ixdialog').open,true);
});

test('手动刷新跨列表和看板切换仍应用结果，等待解决任务后再提示，不重复同步',async t=>{
 const {d,w,click,ticket,syncs}=await page(t,true);
 const original=w.fetch;
 let listReply,taskReply;
 w.fetch=(url,opts)=>{
  if(url==='/api/issues')return new Promise(resolve=>{listReply=()=>resolve({ok:true,json:async()=>inbox([{...ticket,title:'新的记录'}])});});
  if(url==='/api/issues/runs')return new Promise(resolve=>{taskReply=()=>resolve({ok:true,json:async()=>({runs:[]})});});
  return original(url,opts);
 };
 click('refresh');click('closed');click('mine');
 d.querySelector('[data-mode=board]').click();
 assert.equal(d.querySelector('[data-ix=refresh]').disabled,true);
 listReply();await pause();
 assert.ok(taskReply);
 assert.equal(d.querySelector('[data-ix=refresh]').getAttribute('aria-busy'),'true');
 taskReply();await pause();
 assert.match(d.querySelector('.iv-board').textContent,/新的记录/);
 assert.equal(d.querySelector('[data-ix=refresh]').disabled,false);
 assert.match(d.querySelector('#ix-refresh-status').textContent,/本地列表已刷新.+未请求 DTS/);
 assert.equal(syncs(),1);
});

test('刷新期间回到前台不发起并发轮询，旧轮询失败不覆盖新结果',async t=>{
 const {d,w,click,ticket}=await page(t,true,{stage:'queued',batch:'sample',module:true,category:true});
 click('fetch');d.querySelector('#ixids').value=ticket.id+' DTS99999';click('go');await pause();
 let index=0,rejectPoll,release;
 const original=w.fetch;
 w.fetch=(url,opts)=>{
  if(url!=='/api/issues')return original(url,opts);
  index++;
  if(index===1)return new Promise((_,reject)=>{rejectPoll=reject;});
  return new Promise(resolve=>{release=()=>resolve({ok:true,json:async()=>inbox([{...ticket,job:{stage:'done'},title:'推断已完成'}])});});
 };
 d.dispatchEvent(new w.Event('visibilitychange'));await pause();
 click('refresh');
 d.dispatchEvent(new w.Event('visibilitychange'));await pause();
 assert.equal(index,2);
 release();await pause();
 rejectPoll(Error('过期的进度请求失败'));await pause();
 assert.match(d.querySelector('#ixrows').textContent,/推断已完成/);
 assert.equal(d.querySelector('#ix-sync-error').textContent,'');
 assert.match(d.querySelector('.iv-collection').textContent,/查无此单/);
});

test('本地刷新保留 DTS 错误，记录与任务均无变更时明确提示，失败时不报成功',async t=>{
 const {d,w,click}=await page(t,true);
 const original=w.fetch;
 let fail='';
 w.fetch=async(url,opts)=>{
  if(url==='/api/issues/sync'||url===fail)return {ok:false,status:503,json:async()=>({message:'服务暂不可用'})};
  return original(url,opts);
 };
 click('sync');await pause();
 const failure=d.querySelector('#ix-sync-error').textContent;
 assert.ok(failure);
 click('refresh');await pause();
 assert.equal(d.querySelector('#ix-sync-error').textContent,failure);
 assert.match(d.querySelector('#ix-refresh-status').textContent,/记录和任务暂无变化/);
 click('dismiss-refresh');
 assert.equal(d.querySelector('#ix-refresh-status').textContent,'');
 for(const url of ['/api/issues/runs','/api/issues']){
  fail=url;click('refresh');await pause();
  assert.doesNotMatch(d.querySelector('#ix-refresh-status').textContent,/本地列表已刷新/);
  assert.ok(d.querySelector(url.endsWith('runs')?'#ix-fix-error':'#ix-refresh-status').querySelector('.issue-diagnostic'));
  assert.equal(d.querySelector('[data-ix=refresh]').disabled,false);
 }
});

test('按当前选择批量忽略，已处理单支持单独忽略，每次只提交一次并刷新，逐单恢复按最新状态归类',async t=>{
 const {d,w,click,ticket,assigned,writes}=await page(t,false);
 const closed={...ticket,id:'DTS33333',status:'已关闭',statusCode:'',closed:true,handled:true,developerFix:false};
 assigned.push({...ticket,id:'DTS11111'},{...ticket,id:'DTS22222'},closed,{...ticket,id:'DTS44444'});
 click('refresh');await pause();
 const original=w.fetch,requests=[];
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/ignore'){
   const body=JSON.parse(options.body);
   requests.push([url,options.method,body]);
   for(const item of assigned.filter(t=>body.ids.includes(t.id))){
    item.ignored=body.ignored;
    item.restoreScope=body.ignored?(item.handled?'closed':'mine'):undefined;
   }
   return {ok:true,json:async()=>body};
  }
  if(url==='/api/issues')requests.push([url,options.method]);
  return original(url,options);
 };
 const change=async(selector,ids,ignored)=>{
  d.querySelector(selector).click();await pause();
  assert.deepEqual(requests.splice(0),[['/api/issues/ignore','POST',{ids,ignored}],['/api/issues','GET']]);
 };
 const ids=()=>[...d.querySelectorAll('#ixrows [data-row]')].map(el=>el.dataset.row).sort();
 d.querySelector('[data-pick=DTS11111]').click();
 d.querySelector('[data-pick=DTS22222]').click();
 await change('#ixbatch [data-ix=ignore][data-bulk="1"]',['DTS11111','DTS22222'],true);
 assert.deepEqual(ids(),['DTS44444']);
 assert.equal(d.querySelector('[data-pick]:checked'),null);
 click('closed');
 await change('#ixrows .iv-menu [data-ix=ignore]',['DTS33333'],true);
 assert.deepEqual(ids(),[]);
 click('ignored');assert.deepEqual(ids(),['DTS11111','DTS22222','DTS33333']);
 await change('[data-row=DTS11111] [data-ix=restore]',['DTS11111'],false);
 click('mine');assert.deepEqual(ids(),['DTS11111','DTS44444']);
 click('ignored');
 await change('[data-row=DTS33333] [data-ix=restore]',['DTS33333'],false);
 click('closed');assert.deepEqual(ids(),['DTS33333']);
 click('ignored');assert.deepEqual(ids(),['DTS22222']);
 Object.assign(assigned[1],{status:'已关闭',statusCode:'',developerFix:false,closed:true});
 await change('[data-row=DTS22222] [data-ix=restore]',['DTS22222'],false);
 assert.match(d.querySelector('.ixfoot').textContent,/已恢复 DTS22222 · 暂不列入/);
 click('closed');assert.deepEqual(ids(),['DTS33333']);
 assert.deepEqual(writes,[]);
});

async function closedIssues(t){
 const ctx=await page(t,false),{w,d,ticket,assigned,click}=ctx;
 const items=['DTS11111','DTS22222','DTS33333'].map((id,i)=>({...ticket,id,
  status:'已关闭',closed:true,handled:true,developerFix:false,statusCode:'',title:i<2?'筛选 <img src=x> '+i:'保留'}));
 assigned.push(...items,{...ticket,id:'DTS44444'},{...items[0],id:'DTS55555',ignored:true},{...items[0],id:'DTS66666',handled:false});
 const requests=[],fetch=w.fetch;
 const ids=()=>[...d.querySelectorAll('#ixrows [data-row]')].map(row=>row.dataset.row);
 const mock={};
 w.fetch=async(url,opts)=>{
  if(!url.endsWith('?scope=closed'))return fetch(url,opts);
  const targets=opts.method==='DELETE'?[url.split('/').at(-1).split('?')[0]]:JSON.parse(opts.body).ids;
  requests.push([opts.method,url,targets]);
  if(mock.response)return mock.response;
  for(const id of targets)assigned.splice(assigned.findIndex(row=>row.id===id),1);
  return Response.json(opts.method==='DELETE'?{id:targets[0]}:{ids:targets});
 };
 click('refresh');await pause();click('closed');
 assert.deepEqual(ids(),items.map(row=>row.id));
 return {...ctx,ids,requests,mock};
}

test('已处理单删需确认，取消不请求，成功后同步计数、保留相邻记录和其他分组',async t=>{
 const {d,click,ids,requests}=await closedIssues(t);
 const remove=()=>d.querySelector('[data-row="DTS22222"] [data-ix=remove]').click();
 remove();
 const dialog=d.querySelector('#ixdialog[open]');
 assert.match(dialog.textContent,/手动复盘及手动录入的经验.*DTS 原单和历史解决任务会保留/);
 assert.equal(dialog.querySelector('.ixchosen b').textContent,'DTS22222');
 assert.equal(dialog.querySelector('img'),null);
 click('close');assert.deepEqual(requests,[]);
 remove();click('delete');await pause();
 assert.deepEqual(requests,[['DELETE','/api/issues/DTS22222?scope=closed',['DTS22222']]]);
 assert.deepEqual(ids(),['DTS11111','DTS33333']);
 assert.equal(d.querySelector('#iq-links-list [data-ix=closed] span').textContent,'2');
 click('mine');assert.deepEqual(ids(),['DTS44444']);
 click('ignored');assert.deepEqual(ids(),['DTS55555']);
 assert.equal(d.querySelector('#ixcheckall,[data-pick],#ixbatch,[data-ix=remove]'),null);
});

test('已处理批删仅对当前筛选勾选项生效，取消及切换分组清空选择，双击不重复提交',async t=>{
 const {d,w,click,ids,requests}=await closedIssues(t);
 const all=()=>d.querySelector('#ixcheckall');
 all().click();click('clear');
 assert.equal(d.querySelector('[data-pick]:checked'),null);
 d.querySelector('[data-pick]').click();assert.ok(all().indeterminate);
 click('mine');click('closed');
 assert.equal(d.querySelector('[data-pick]:checked'),null);
 all().click();
 input(w,d.querySelector('#ixquery'),'筛选');
 assert.equal(d.querySelector('#ixselected').textContent,'已选 2 单');
 assert.deepEqual([...d.querySelectorAll('#ixbatch button')].map(btn=>btn.dataset.ix),['discard','clear']);
 click('discard');
 assert.deepEqual([...d.querySelectorAll('.ixchosen b')].map(b=>b.textContent),['DTS11111','DTS22222']);
 click('close');assert.deepEqual(requests,[]);
 click('discard');click('drop');click('drop');await pause();
 assert.deepEqual(requests,[['POST','/api/issues/remove?scope=closed',['DTS11111','DTS22222']]]);
 assert.deepEqual(ids(),['DTS33333']);
 assert.equal(d.querySelector('#ixselected').textContent,'已选 0 单');
 assert.ok(d.querySelector('#ixbatch').hidden);
 all().click();click('discard');click('drop');await pause();
 assert.deepEqual(ids(),[]);
 assert.match(d.querySelector('#ixrows').textContent,/暂无已处理的问题单/);
 assert.equal(all().disabled,true);
});

test('已处理批删遇到并发状态变化时显示错误，保留选择且不自动重试',async t=>{
 const {d,click,ids,requests,mock}=await closedIssues(t);
 d.querySelector('#ixcheckall').click();
 mock.response=Response.json({message:'单据已不在已处理列表，请刷新后重新选择'},{status:409});
 click('discard');click('drop');await pause();
 assert.match(d.querySelector('#ixdialog[open] #ixerr').textContent,/已处理列表/);
 assert.equal(requests.length,1);
 click('close');
 assert.equal(d.querySelectorAll('[data-pick]:checked').length,3);
 assert.deepEqual(ids(),['DTS11111','DTS22222','DTS33333']);
});

test('刷新保留勾选和筛选，批量删除须确认且只处理可见项',async t=>{
 const {d,w,click,ticket,writes,syncs}=await page(t,true);
 const forgotten=[];
 w.openRetrospective.forget=id=>forgotten.push(id);
 const other={...ticket,id:'DTS88888',title:'另一张单'};
 const fetch=w.fetch;
 w.fetch=async(url,options)=>url==='/api/issues'?{ok:true,json:async()=>inbox([other,ticket])}:fetch(url,options);
 click('refresh');await pause();
 d.querySelector('[data-pick]').click();
 assert.ok(d.querySelector('#ixcheckall').indeterminate);
 d.querySelector('#ixcheckall').click();
 assert.equal(d.querySelectorAll('[data-pick]:checked').length,2);
 const q=d.querySelector('#ixquery');
 q.value='OTDR';q.dispatchEvent(new w.Event('input',{bubbles:true}));
 click('refresh');await pause();
 assert.equal(d.querySelector('#ixquery').value,'OTDR');
 assert.equal(d.querySelector('[data-pick]:checked').dataset.pick,ticket.id);
 assert.equal(syncs(),1);
 click('discard');click('close');assert.equal(writes.length,0);
 click('discard');click('drop');await pause();
 assert.deepEqual(writes[0],['/api/issues/remove',{ids:[ticket.id]}]);
 assert.deepEqual(forgotten,[ticket.id]);
});

test('多选跳过后台任务，重新抓取按20单分组，批量推断锁定确认名单',async t=>{
 const {d,w,click,ticket,writes}=await page(t,true);
 const items=Array.from({length:22},(_,i)=>({...ticket,id:'DTS'+(10000+i)}));
 items[0].job={stage:'queued',batch:'test'};
 const fetch=w.fetch;
 w.fetch=async(url,options)=>{
  if(url==='/api/issues')return {ok:true,json:async()=>inbox(items)};
  if(url==='/api/issues/fetch'){
   const data=JSON.parse(options.body);
   writes.push([url,data]);
   return {ok:true,json:async()=>({items:data.ids.map(id=>({id})),errors:[]})};
  }
  return fetch(url,options);
 };
 click('refresh');await pause();
 d.querySelector('#ixcheckall').click();
 click('reload');assert.equal(d.querySelectorAll('.ixchosen li').length,21);
 click('pull');await pause();
 assert.deepEqual(writes.map(([,v])=>v.ids.length),[20,1]);
 assert.ok(writes.every(([,v])=>v.selectedOnly));
 assert.equal(d.querySelector('[data-pick]:checked').dataset.pick,items[0].id);
 d.querySelector('#ixcheckall').click();
 click('picked');items[0].job.stage='done';click('run');await pause();
 assert.deepEqual(writes[2][1].ids,items.slice(1).map(t=>t.id));
});

test('解决任务逐单确认仓库和分支，提交后展示 MR 与 UT 证据',async t=>{
 const {d,w,click,ticket}=await page(t,true);
 ticket.module.name='探测';
 ticket.ai={category:{result:{分类:'功能单'}}};
 const fetch=w.fetch,submitted=[];
 w.fetch=async(url,options)=>{
  if(url!=='/api/issues/runs')return fetch(url,options);
  if(options.method==='POST'){
   submitted.push(JSON.parse(options.body));
   return {ok:true,json:async()=>({ids:['123456abcdef']})};
  }
  const r={id:ticket.id,seq:'123456abcdef',repo:'Demo',title:ticket.title,source:'fix/dts',step:5,branch:'main',state:'已创建 MR',files:['Demo.java'],iid:'7',tests:'全量通过 8 条',url:'https://example.com/merge_requests/7'};
  return {ok:true,json:async()=>({repositories:['Demo'],runs:submitted.length?[r]:[]})};
 };
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 d.querySelector('#ixcheckall').click();
 d.querySelector('#ixbatch [data-fx=start]').click();await pause();
 assert.equal(d.querySelector('[name=branch]').value,'master');
 d.querySelector('[name=repo]').value='Demo';d.querySelector('[name=branch]').value='main';
 d.querySelector('#fixForm button.primary').click();await pause();await pause();
 assert.deepEqual(submitted,[{items:[{id:ticket.id,repo:'Demo',branch:'main'}],note:'',review:true}]);
 assert.equal(w.location.hash,'#/list');
 assert.equal(d.querySelector('dialog[open] [data-fix-detail]').dataset.fixDetail,'123456abcdef');
 assert.equal(d.querySelector('dialog img'),null);
 assert.match(d.querySelector('dialog').textContent,/全量通过 8 条/);
 assert.doesNotMatch(d.querySelector('dialog').textContent,/定向与全量测试通过|定向 UT/);
});

test('缺少类型、识别中或待复核不可单独启动，混选整批禁用',async t=>{
 const {d,w,click,ticket}=await page(t,true);
 const fetch=w.fetch;
 w.fetch=async(url,options)=>{
  if(!['/api/issues/fetch','/api/issues'].includes(url))return fetch(url,options);
  const ready={...ticket,module:{name:'探测'},ai:{category:{result:{分类:'功能单'}}}};
  const items=[ready,{...ready,module:{name:''}},{...ready,ai:{}},{...ready,review:true},{...ready,job:{stage:'category',batch:'test',category:true}}]
   .map((item,i)=>({...item,id:'DTS1234'+i}));
  return {ok:true,json:async()=>url==='/api/issues'?inbox(items):{items,errors:[]}};
 };
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 assert.deepEqual([...d.querySelectorAll('#ixrows [data-fx=start]:enabled')].map(b=>b.dataset.id),['DTS12340']);
 const review=[...d.querySelectorAll('#ixrows .ixops [data-ix=result]')];
 assert.deepEqual(review.map(b=>b.textContent),['复核归属','复核归属','复核归属','查看进度']);
 review[0].click();
 assert.match(d.querySelector('#ixdialog').textContent,/请先完成业务模块/);
 click('close');
 d.querySelector('#ixcheckall').click();
 const batch=d.querySelector('#ixbatch [data-fx=start]');
 assert.equal(batch.disabled,true);
 assert.match(d.querySelector('#ixselected').textContent,/4 单识别未完成/);
 click('only-ready');
 assert.deepEqual([...d.querySelectorAll('[data-pick]:checked')].map(el=>el.dataset.pick),['DTS12340']);
 assert.equal(batch.disabled,false);
});

test('经验确认按解决任务隔离，跳过后可补录，删除后回到待确认且原 MR 保留',async t=>{
 const {w,d,ticket,assigned,click,writes}=await page(t,false);
 const run={id:ticket.id,title:ticket.title,seq:'abcdef123456',state:'已合入',repo:'Demo',files:[],step:5,
  branch:'main',iid:'23',url:'https://example.com/merge_requests/23'};
 assigned.push(ticket);
 const original=w.fetch,opens=[];
 let items=[{id:ticket.id,decision:'confirmed'},{id:ticket.id,seq:'123456abcdef',decision:'skipped'}];
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/experience/decisions')return Response.json({items});
  if(url==='/api/issues/runs')return Response.json({runs:[run]});
  if(url.endsWith('/input'))return Response.json({input:{}});
  return original(url,options);
 };
 w.openRetrospective=(item,options)=>opens.push([item.id,options]);
 click('refresh');await pause();
 d.querySelector('[data-fx=runs]').click();await pause();
 const view=()=>d.querySelector('#ixdialog [data-fix-detail]');
 const row=()=>d.querySelector('#fxrows [data-run]');
 assert.doesNotMatch(row().textContent,/经验已/);
 row().querySelector('[data-ix=finishExperience]').click();
 const [id,options]=opens.pop();
 assert.equal(id,ticket.id);assert.equal(options.lastStep,true);assert.equal(options.seq,run.seq);
 assert.equal(writes.length,0);
 items=[{id,seq:run.seq,decision:'skipped'}];
 options.onFinish({decision:items[0]});await pause();
 assert.match(row().textContent,/经验已跳过/);
 assert.equal(row().querySelector('.ixops a').href,run.url);
 row().querySelector('.ir-title').click();await pause();
 assert.equal(view().querySelector('.iq-track li:last-child b').getAttribute('aria-label'),'经验已跳过');
 view().querySelector('[data-ix=finishExperience][data-seq]').click();
 assert.equal(opens.at(-1)[1].seq,run.seq);
 items=[{id,seq:run.seq,decision:'confirmed'}];
 opens.pop()[1].onFinish({decision:items[0]});await pause();
 assert.match(view().textContent,/经验已确认/);
 assert.match(row().textContent,/经验已确认/);
 items=[];
 d.dispatchEvent(new w.Event('visibilitychange'));await pause();
 assert.equal(view().querySelector('.iq-track [aria-current=step]').textContent,'6经验确认');
 assert.equal(view().querySelector('.it-callout a').href,run.url);
 assert.ok(row().querySelector('[data-ix=finishExperience]'));
 assert.equal(writes.length,0);
});

test('没有发布任务也能从列表恢复复盘入口，后台状态不能覆盖已接管的当前进度',async t=>{
 const {w,d,ticket,assigned,click,writes}=await page(t,false);
 const original=w.fetch,other={...ticket,id:'DTS88888'};
 let reviewing=[ticket.id,other.id],entry;
 w.fetch=async(url,options)=>url==='/api/issues/experience/decisions'?
  Response.json({items:[],reviewing}):original(url,options);
 w.openRetrospective=(item,options)=>{entry=options;};
 assigned.push(ticket,other);click('refresh');await pause();
 const badge=id=>d.querySelector('[data-row="'+id+'"] .rv-badge');
 assert.equal(badge(ticket.id).textContent,'复盘中');
 badge(ticket.id).click();await pause();
 assert.equal(d.querySelector('#ixdialog .rv-open').textContent,'复盘中');
 entry.onStatus('working');reviewing=[];
 d.dispatchEvent(new w.Event('visibilitychange'));await pause();
 assert.equal(badge(other.id).hidden,true);
 assert.equal(badge(ticket.id).textContent,'复盘中');
 entry.onStatus('done');
 assert.equal(badge(ticket.id).textContent,'查看复盘');
 assert.equal(writes.length,0);
});

test('详情顶部直接复盘和确认或补充经验，解决记录中不再重复，切换标签保留状态且不要求 MR',async t=>{
 const {w,d,ticket,assigned,click,writes}=await page(t,false);
 const calls=[];
 let phase;
 w.openRetrospective=(item,options)=>{
  calls.push([item.id,options.lastStep,options.seq]);
  phase=options.onStatus;
 };
 assigned.push(ticket,{...ticket,id:'DTS88888'});click('refresh');await pause();
 const row=d.querySelector('[data-row="'+ticket.id+'"]'),drawer=d.querySelector('#ixdialog');
 row.querySelector('.iv-ticket-title').click();
 assert.equal(row.querySelector('.rv-badge').hidden,true);
 drawer.querySelector('.rv-open').click();
 phase('working');
 assert.equal(row.querySelector('.rv-badge').textContent,'复盘中');
 assert.equal(row.querySelector('.rv-badge').hidden,false);
 assert.equal(d.querySelector('[data-row="DTS88888"] .rv-badge').hidden,true);
 switchIssueTab(d,'records');
 assert.equal(drawer.querySelector('.rv-open').textContent,'复盘中');
 assert.equal(drawer.querySelector('.iq-ticket-info > .ixline [data-ix=retrospective]:not([role])'),null);
 const pane=drawer.querySelector('.iq-ticket');
 pane.scrollTop=66;
 const notes=drawer.querySelector('.rv-notes');
 notes.focus();
 phase('done');
 assert.equal(pane.scrollTop,66);
 assert.equal(d.activeElement,notes);
 assert.equal(drawer.querySelector('.rv-open').textContent,'查看复盘');
 assert.equal(drawer.querySelector('.iv-menu [data-ix=retrospective]').textContent,'查看复盘');
 assert.equal(row.querySelector('.rv-badge').textContent,'查看复盘');
 notes.click();
 assert.deepEqual(calls,[[ticket.id,false,undefined],[ticket.id,true,undefined]]);
 assert.equal(drawer.querySelector('[data-ticket-view]').dataset.ticketView,'records');
 phase('failed');
 assert.equal(row.querySelector('.rv-badge').textContent,'复盘失败');
 drawer.querySelector('[data-ix=close]').click();await pause();
 row.querySelector('.rv-badge').click();
 assert.equal(drawer.open,true);
 assert.equal(drawer.querySelector('[data-ticket-view]').dataset.id,ticket.id);
 assert.deepEqual(calls[2],[ticket.id,false,undefined]);
 phase('idle');
 assert.equal(row.querySelector('.rv-badge').hidden,true);
 assert.equal(writes.length,0);
});

async function runList(t,states){
 const {d,w,ticket,click}=await page(t,false);
 const original=w.fetch,writes=[];
 const data={runs:states.map((state,i)=>({
  id:'DTS'+(10000+i),seq:(i+1).toString(16).padStart(12,'0'),title:ticket.title,repo:'Demo',branch:'master',
  state,step:state==='已创建 MR'?5:2,files:[]
 }))};
 let poll;
 const timeout=w.setTimeout.bind(w);
 w.setTimeout=(fn,ms,...args)=>{
  // The Pi reader can also schedule a two-second reconnect on slow runs.
  if(ms===2000&&fn.name==='loadFixes'){poll=fn;return 0;}
  return timeout(fn,ms,...args);
 };
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/runs')return {ok:true,json:async()=>({runs:structuredClone(data.runs),repositories:[]})};
  if(url==='/api/issues/runs/remove'){
   const {seqs}=JSON.parse(options.body);
   writes.push([options.method,seqs]);
   if(data.fail)throw Error('响应中断');
   data.runs=data.runs.filter(r=>!seqs.includes(r.seq));
   return {ok:true,json:async()=>({removed:seqs})};
  }
  return original(url,options);
 };
 d.querySelector('[data-fx=runs]').click();await pause();
 return {d,w,writes,data,click,poll:()=>poll(),action:key=>d.querySelector('[data-fx='+key+']').click()};
}

test('解决任务行尾始终显示删除按钮，批量模式只切换选择栏和复选框',async t=>{
 const {d,w,action,click,writes,data}=await runList(t,['失败','待核对']);
 const first=data.runs[0].seq;
 const style=d.createElement('style');
 style.textContent=await readFile(new URL('../src/issue-tasks.css',import.meta.url),'utf8');
 d.head.append(style);
 const visible=selector=>w.getComputedStyle(d.querySelector(selector)).display!=='none';
 function check(batch){
  assert.equal(visible('.ir-selection'),batch);
  assert.equal(visible('#fxrows [data-fxpick]'),batch);
  assert.ok(visible('#fxrows [data-fx=remove]:enabled'));
  assert.ok(visible('#fxrows [data-fx=remove]:disabled'));
 }
 check(false);
 action('batch');check(true);
 action('batch');check(false);
 action('remove');click('close');
 assert.equal(writes.length,0);
 action('remove');action('confirmRemove');await pause();
 assert.deepEqual(writes,[['POST',[first]]]);
});

test('解决任务按编号单删，取消保留选择，删除最后一条后同步计数和空态',async t=>{
 const {d,writes,data,click,action}=await runList(t,['已创建 MR','UT 失败']);
 const [newer,older]=data.runs;
 older.superseded=true;
 d.querySelector('[data-fx=batch]').click();
 d.querySelector('#fxall').click();
 action('remove');
 assert.equal(d.querySelectorAll('dialog .ixchosen li').length,1);
 assert.equal(d.querySelector('dialog img'),null);
 assert.match(d.querySelector('dialog').textContent,/本地详情、受管工作目录、日志包和采集记录.*无法恢复.*原问题单、远端分支和 MR 不受影响.*旧版.*共享目录保留/);
 click('close');
 assert.equal(writes.length,0);
 assert.equal(d.querySelectorAll('[data-fxpick]:checked').length,2);
 action('remove');
 const button=d.querySelector('[data-fx=confirmRemove]');
 button.click();button.click();await pause();
 assert.deepEqual(writes,[['POST',[newer.seq]]]);
 assert.equal(d.querySelector('[data-fxpick]:checked').dataset.fxpick,older.seq);
 action('detail');
 assert.equal(d.querySelector('[data-fx=retry]'),null);
 click('close');
 action('removeMany');action('confirmRemove');await pause();
 assert.deepEqual(writes[1],['POST',[older.seq]]);
 assert.equal(d.querySelector('[data-fx=runs] .kc-count').textContent,'0');
 assert.match(d.querySelector('.ixfoot').textContent,/暂无解决任务/);
 assert.equal(d.querySelector('#fxrows'),null);
});

test('批删仅选可删任务，进度轮询及新增任务不改变已确认的编号',async t=>{
 const {data,d,writes,poll,action}=await runList(t,['执行中','待核对','排队中','失败','已中断']);
 assert.equal(d.querySelectorAll('[data-fx=remove]:disabled').length,3);
 d.querySelector('[data-fx=batch]').click();
 d.querySelector('#fxall').click();
 assert.equal(d.querySelectorAll('[data-fxpick]:checked').length,2);
 const seqs=data.runs.slice(3).map(r=>r.seq);
 action('removeMany');
 data.runs[0].state='失败';
 data.runs.unshift({...data.runs[0],id:'DTS99000',seq:'aaaaaaaaaaaa'});
 await poll();
 assert.equal(d.querySelectorAll('dialog .ixchosen li').length,2);
 assert.equal(d.querySelector('#fxall').indeterminate,true);
 action('confirmRemove');await pause();
 assert.deepEqual(writes,[['POST',seqs]]);
 assert.equal(d.querySelectorAll('#fxrows tr').length,4);
 assert.equal(d.querySelector('[data-fx=removeMany]').hidden,true);
});

test('删除响应中断保留提示并仅刷新，迟到的旧列表不能恢复已删除记录',async t=>{
 const {data,d,w,writes,poll,action,click}=await runList(t,['失败','UT 失败']);
 data.fail=true;
 action('remove');action('confirmRemove');await pause();
 assert.match(d.querySelector('#fxerr').textContent,/响应中断/);
 assert.equal(d.querySelector('[data-fx=confirmRemove]'),null);
 await poll();
 assert.equal(writes.length,1);
 click('close');
 data.fail=false;
 const current=w.fetch,stale=structuredClone(data.runs);
 let release;
 w.fetch=()=>new Promise(resolve=>{release=()=>resolve({ok:true,json:async()=>({runs:stale,repositories:[]})});});
 const pending=poll();
 w.fetch=current;
 action('remove');action('confirmRemove');await pause();
 release();await pending;
 assert.equal(writes.length,2);
 assert.equal(d.querySelectorAll('#fxrows tr').length,1);
});

test('只读分析支持调整版本、暂缓与确认，UT 通过后直接打开 MR',async t=>{
 const {d,w,click,ticket}=await page(t,true);
 ticket.module.name='探测';
 ticket.ai={category:{result:{分类:'功能单'}}};
 const original=w.fetch,requests=[],seq='cb01a23456ff';
 const plan={version:1,cause:'渲染结果为空',solution:'修正字段映射',files:['src/main/java/A.java','src/test/java/ATest.java'],baseSha:'1234567890',risks:'保持结果顺序',validation:'执行定向测试与全量回归',evidence:['A.java · 第 7 行','<img src=x>']};
 const r={id:ticket.id,title:ticket.title,seq,repo:'Demo',branch:'main',step:1,state:'待确认',review:true,plan,files:[]};
 let launched=false;
 w.fetch=async(url,options)=>{
  if(!url.startsWith('/api/issues/runs'))return original(url,options);
  if(options.method==='GET')return {ok:true,json:async()=>({repositories:['Demo'],runs:launched?[structuredClone(r)]:[]})};
  const body=JSON.parse(options.body);
  requests.push([url,body]);
  if(url.endsWith('/runs'))launched=true;
  if(url.endsWith('/revise')){
   r.previousPlan={...r.plan};
   r.plan={...r.plan,version:2,solution:'保留空记录'};
   r.note=body.note;
  }
  if(url.endsWith('/hold'))r.state='已暂缓';
  if(url.endsWith('/approve')&&body.command==='invalid-editor-text')return Response.json(
   {message:'请检查方案版本及编译命令，仅支持 Maven 编译或 npm run build'},{status:400});
  if(url.endsWith('/approve'))Object.assign(r,{state:'已创建 MR',step:5,tests:'定向通过 2 条，全量通过 13 条',iid:'32',url:'https://example.com/merge_requests/32'});
  return {ok:true,json:async()=>({ids:[seq]})};
 };
 const action=key=>d.querySelector('[data-fx='+key+']').click();
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 d.querySelector('#ixrows [data-fx=start]').click();await pause();
 d.querySelector('[name=repo]').value='Demo';d.querySelector('[name=branch]').value='main';d.querySelector('#fixForm .primary').click();await pause();
 assert.equal(requests.length,1);
 assert.equal(requests[0][1].review,true);
 assert.match(d.querySelector('.ip-review').textContent,/第 7 行/);
 assert.match(d.querySelector('.ip-decision').textContent,/业务代码运行适用的全量 UT，有测试文件时先运行定向测试。文案、配置等执行文件校验/);
 assert.equal(d.querySelector('.ip-review img'),null);
 action('adjust');d.querySelector('#ip-note').value='保留空记录';action('revise');await pause();
 assert.deepEqual(requests.at(-1),['/api/issues/runs/'+seq+'/revise',{version:1,note:'保留空记录'}]);
 assert.match(d.querySelector('.ip-revised').textContent,/修正字段映射/);
 action('hold');await pause();
 assert.equal(requests.at(-1)[0],'/api/issues/runs/'+seq+'/hold');
 assert.match(d.querySelector('#ixrows').textContent,/已暂缓/);
 action('plan');
 const command=d.querySelector('[data-publish-command]');
 assert.match(d.querySelector('.iq-compile-field').textContent,/Demo 根目录执行/);
 input(w,command,'invalid-editor-text');
 action('approve');await pause();
 assert.match(d.querySelector('#ip-alert').textContent,/请检查方案版本及编译命令，仅支持 Maven 编译或 npm run build/);
 assert.doesNotMatch(d.querySelector('#ip-alert').textContent,/invalid-editor-text/);
 assert.equal(d.activeElement,command);
 assert.equal(command.disabled,false);
 input(w,command,'mvn test-compile');
 const approve=d.querySelector('[data-fx=approve]');approve.click();approve.click();await pause();
 assert.equal(requests.length,5);
 assert.deepEqual(requests.at(-1),['/api/issues/runs/'+seq+'/approve',{version:2,command:'mvn test-compile'}]);
 assert.equal(d.querySelectorAll('.it-step.done').length,5);
 assert.equal(d.querySelector('.it-callout a').href,r.url);
 assert.match(d.querySelector('.it-info').textContent,/通过 13 条/);
 click('close');click('back');await pause();
 assert.equal(d.querySelector('#ixrows .ixops a').textContent,'查看 MR');
 assert.equal(d.querySelector('#ixrows .ixops [data-fx=start]'),null);
});

test('仅文案修复按实际文件校验结果显示进度和证据，不把跳过测试显示为 UT 通过',async t=>{
 const {d,data,action,poll}=await runList(t,['执行中']);
 action('detail');
 assert.match(d.querySelector('.it-track').textContent,/变更验证/);
 assert.doesNotMatch(d.querySelector('.it-track').textContent,/先执行定向测试/);
 const tests='已通过文件校验（含 1 个国际化资源），未运行 UT';
 Object.assign(data.runs[0],{state:'已创建 MR',step:5,files:['i18n/messages.properties'],tests});
 await poll();
 for(const section of ['.it-track','.it-info'])assert.ok(d.querySelector(section).textContent.includes(tests));
 assert.match(d.querySelector('#fxrows').textContent,/验证通过/);
 assert.doesNotMatch(d.querySelector('#fxrows').textContent+d.querySelector('.it-view').textContent,/UT 通过|定向|全量|单元测试/);
});

test('任务明细保留展开的执行信息，未知 MR 状态仅提示核对且过滤危险链接',async t=>{
 const {d,data,action,poll}=await runList(t,['执行中']);
 action('detail');
 const info=d.querySelector('.it-info details');info.open=true;
 Object.assign(data.runs[0],{state:'待核对',step:4,source:'feature/branch',url:'javascript:alert(1)',message:'请核对 <img src=x>'});
 await poll();
 assert.ok(d.querySelector('.it-info details').open);
 assert.equal(d.querySelectorAll('.it-step.done').length,4);
 assert.equal(d.querySelectorAll('.it-view img,.it-view a,#fxrows a[href^="javascript:"],[data-fx=retry]').length,0);
 assert.ok(d.querySelector('[data-fix-locate]'));
 assert.match(d.querySelector('.it-info').textContent,/feature\/branch/);
});

test('确认方案可拖选默认编译命令，混合项目清空自定义后恢复两步且不覆盖 UT 配置',async t=>{
 const {w,get,open,poll,runs,set,api,writes,path}=await discussionPage(t,{state:'分析中',turns:[]});
 const command='mvn -B -ntp -U test-compile -DskipTests -Djacoco.skip=true';
 Object.assign(runs[0],{compileCommand:command.replace(' -U',' -U -s .ci/settings.xml'),compileFromUt:true,
  compileDefaults:[{dir:'.',command},{dir:'website',command:'mvn clean install'}]});
 set(0,'待确认',[],discussionPlan(1));
 await poll();await open();
 const field=get('textarea[data-publish-command]'),extra=get('.iq-compile-extra');
 assert.equal(field.value,command);
 assert.ok(field.hasAttribute('data-inherited'));
 assert.doesNotMatch(get('.iq-compile-field').textContent,/编译命令示例|复制命令|留空沿用/);
 assert.match(extra.textContent,/website\//);
 assert.equal(extra.querySelector('textarea[readonly]').value,'mvn clean install');
 input(w,field,'mvn test-compile');
 assert.ok(!field.hasAttribute('data-inherited')&&extra.hidden);
 input(w,field,'');
 assert.ok(field.hasAttribute('data-inherited')&&!extra.hidden);
 assert.equal(field.value,command);
 assert.equal(field.selectionEnd,command.length);
 field.blur();
 field.dispatchEvent(new w.PointerEvent('pointerdown',{pointerType:'mouse',button:0}));
 assert.equal(field.selectionEnd,0);
 field.setSelectionRange(0,3);
 assert.equal(field.value.slice(field.selectionStart,field.selectionEnd),'mvn');
 api.post=()=>set(0,'执行中',[]);
 get('[data-fx=approve]').click();await pause();
 assert.deepEqual(writes,[[path+'/approve',{version:1}]]);
});

test('发布前只读核对允许取消，确认后只投递一次原任务并展示编译结果',async t=>{
 const {w,d,data,action,poll}=await runList(t,['待核对']);
 const run=Object.assign(data.runs[0],{step:4,sha:'e'.repeat(40),diagnostic:{code:'MR_RESULT_UNKNOWN',hint:'CodeHub 拒绝推送，上传参数数量超过 64 个'}});
 const get=selector=>d.querySelector(selector),original=w.fetch,writes=[],base='/api/issues/runs/'+run.seq;
 const token='proof.never-in-html',command='mvn -B -ntp -U -s .ci/settings.xml test-compile -DskipTests -Djacoco.skip=true';
 w.fetch=async(url,options)=>{
  if(options.method==='GET')return original(url,options);
  writes.push([url,options.method,JSON.parse(options.body)]);
  if(url===base+'/publish-check')return Response.json({action:'upload',token,title:run.title,description:'简短修复 <img>',command:'mvn test-compile'});
  Object.assign(run,{state:'已创建 MR',step:5,compilation:'服务编译通过',tests:'文件校验通过',iid:'123',publishRetry:false});
  return Response.json({ids:[run.seq]});
 };
 await poll();action('detail');await pause();
 assert.equal(get('[data-fx=publish-check]'),null);
 run.publishRetry=true;await poll();
 assert.match(get('.issue-diagnostic').textContent,/上传参数数量超过 64 个/);
 const retry=get('[data-fx=publish-check]');retry.click();retry.click();await pause();
 assert.deepEqual(writes,[[base+'/publish-check','POST',{}]]);
 assert.equal(get('.iq-publish img'),null);
 assert.ok(get('.iq-publish').textContent.includes(run.title));
 assert.ok(get('.iq-publish').textContent.includes(run.id));
 assert.ok(!d.body.innerHTML.includes(token));
 assert.equal(get('[data-publish-command]').value,'mvn test-compile');
 assert.equal(get('[data-publish-confirm]').textContent,'编译并重试上传');
 get('[data-publish-close]').click();await pause();
 assert.equal(writes.length,1);
 action('publish-check');await pause();
 input(w,get('[data-publish-command]'),' '+command+' ');
 const confirm=get('[data-publish-confirm]');confirm.click();confirm.click();await pause();
 assert.deepEqual(writes.slice(1),[[base+'/publish-check','POST',{}],[base+'/publish-retry','POST',{token,command}]]);
 assert.equal(get('[data-fx=publish-check]'),null);
 assert.equal(get('[data-fix-detail]').dataset.fixDetail,run.seq);
 assert.match(get('.it-info').textContent,/服务编译通过/);
 assert.match(get('.it-callout').textContent,/MR !123 已创建/);
});

test('历史 MR 已关闭可确认编译后新建，拒绝错误编号，取消和重复点击不重复上传',async t=>{
 const {w,d,data,action,poll}=await runList(t,['待核对']);
 const run=Object.assign(data.runs[0],{step:4,sha:'a'.repeat(40),publishRetry:true});
 const get=selector=>d.querySelector(selector),original=w.fetch,retries=[];
 let closedIids;
 const command='mvn test-compile';
 w.fetch=async(url,options)=>{
  if(options.method==='GET')return original(url,options);
  if(url.endsWith('/publish-check'))return Response.json({action:'recreate',closedIids,token:'test',title:run.title,description:'修复',command:''});
  retries.push(JSON.parse(options.body));
  Object.assign(run,{state:'已创建 MR',step:5,iid:'2001',publishRetry:false});
  return Response.json({ids:[run.seq]});
 };
 await poll();action('detail');
 for(const ids of [undefined,[],['<img>'],['2000','2000']]){
  closedIids=ids;
  action('publish-check');await pause();
  assert.equal(get('[data-publish-confirm]'),null);
  assert.equal(get('.iq-publish img'),null);
  get('[data-publish-close]').click();await pause();
 }
 closedIids=['2000'];
 action('publish-check');await pause();
 assert.match(get('.iq-publish').textContent,/MR !2000 已关闭/);
 assert.match(get('.iq-publish').textContent,/用原提交 a{12} 推送修复分支，再创建 MR/);
 assert.match(get('.iq-publish').textContent,/MR !2000 保持关闭/);
 assert.equal(get('[data-publish-confirm]').textContent,'编译并新建 MR');
 get('[data-publish-close]').click();await pause();
 assert.deepEqual(retries,[]);
 action('publish-check');await pause();
 input(w,get('[data-publish-command]'),command);
 const button=get('[data-publish-confirm]');button.click();button.click();await pause();
 assert.deepEqual(retries,[{token:'test',command}]);
 assert.match(get('.it-callout').textContent,/MR !2001 已创建/);
});

test('接续已推送分支必须核对完整提交，只确认创建 MR，未改默认命令不写服务配置',async t=>{
 const {w,d,data,action,poll}=await runList(t,['待核对']);
 const run=Object.assign(data.runs[0],{step:4,sha:'a'.repeat(40),publishRetry:true});
 const get=selector=>d.querySelector(selector),original=w.fetch,retries=[];
 const check={action:'create',token:'checked',title:run.title,description:'修复',command:'',
  compileDefaults:[{dir:'.',command:'npm run build'}],compileFromUt:false};
 let result;
 w.fetch=async(url,options)=>{
  if(options.method==='GET')return original(url,options);
  if(url.endsWith('/publish-check'))return Response.json(result);
  retries.push(JSON.parse(options.body));
  return Response.json({ids:[run.seq]});
 };
 await poll();action('detail');
 for(const fields of [{},{sha:'a'.repeat(12)},{sha:'a'.repeat(39)+'b'},{sha:run.sha,closedIids:['bad']}]){
  result={...check,...fields};
  action('publish-check');await pause();
  assert.equal(get('[data-publish-confirm]'),null);
  get('[data-publish-close]').click();await pause();
 }
 result={...check,sha:run.sha};
 action('publish-check');await pause();
 assert.match(get('.iq-publish').textContent,/提交 a{12} 一致/);
 assert.doesNotMatch(get('.iq-publish').textContent,/保持关闭/);
 get('[data-publish-close]').click();await pause();
 result.closedIids=['2000'];
 action('publish-check');await pause();
 assert.match(get('.iq-publish').textContent,/不重复推送。MR !2000 保持关闭/);
 assert.equal(get('.iq-publish textarea[data-publish-command][data-inherited]').value,'npm run build');
 const button=get('[data-publish-confirm]');
 assert.equal(button.textContent,'编译并继续创建 MR');
 button.click();button.click();await pause();
 assert.deepEqual(retries,[{token:'checked'}]);
});

test('核对命中原 MR 时不编译上传，冲突或回包不全时禁止提交，中断不重放',async t=>{
 const {w,d,data,action,poll}=await runList(t,['待核对']);
 const run=Object.assign(data.runs[0],{step:4,sha:'a'.repeat(40),publishRetry:true});
 const get=selector=>d.querySelector(selector),original=w.fetch,retries=[];
 let result;
 w.fetch=async(url,options)=>{
  if(options.method==='GET')return original(url,options);
  if(url.endsWith('/publish-check'))return result;
  retries.push(JSON.parse(options.body));
  throw Error('response lost');
 };
 await poll();action('detail');
 for(const response of [
  Response.json({message:'远端已有修复分支，未查到对应 MR，请人工核对'},{status:409}),
  Response.json({action:'upload',title:run.title,description:'简短修复'}),
  Response.json({action:'attach',token:'bad',title:run.title})
 ]){
  result=response;action('publish-check');await pause();
  assert.match(get('.iq-publish').textContent,/暂不能重试/);
  if(response.status===409)assert.match(get('.iq-publish').textContent,/远端已有修复分支/);
  assert.equal(get('[data-publish-confirm]'),null);
  get('[data-publish-close]').click();await pause();
 }
 for(const [kind,label] of [['merged','同步已合入状态'],['attach','关联并同步标题']]){
  result=Response.json({action:kind,title:run.title,token:kind,iid:'23',command:'npm run build'});
  action('publish-check');await pause();
  assert.match(get('.iq-publish').textContent,/MR !23/);
  assert.equal(get('[data-publish-command]'),null);
  assert.equal(get('[data-publish-confirm]').textContent,label);
  get('[data-publish-confirm]').click();await pause();
  assert.match(get('#fxerr').textContent,/publish-retry/);
 }
 await poll();
 assert.deepEqual(retries,[{token:'merged'},{token:'attach'}]);
 run.superseded=true;await poll();
 assert.equal(get('[data-fx=publish-check]'),null);
});

test('本地建单的 MR 预检仅核对原标题和人员，不关联 DTS 或同步远端单号标题',async t=>{
 const {w,d,data,action,poll}=await runList(t,['待核对']);
 const run=Object.assign(data.runs[0],{id:'LOCAL000001',step:4,sha:'a'.repeat(40),publishRetry:true});
 const original=w.fetch;
 w.fetch=async(url,options)=>url.endsWith('/publish-check')?
  Response.json({action:'attach',title:run.title,token:'checked',iid:'23'}):original(url,options);
 await poll();
 assert.equal(d.querySelector('#fxrows a[href*="DTSPortal"]'),null);
 action('detail');action('publish-check');await pause();
 const panel=d.querySelector('.iq-publish');
 assert.match(panel.textContent,/本地单号\s+LOCAL000001/);
 assert.doesNotMatch(panel.textContent,/关联问题单|关联单号|同步标题/);
 assert.equal(panel.querySelector('[data-publish-confirm]').textContent,'核对并补齐人员配置');
 panel.querySelector('[data-publish-close]').click();await pause();
});

test('编译失败保留修改或原提交，继续提交可以清空该服务编译命令',async t=>{
 const {w,d,data,action,poll}=await runList(t,['失败']);
 const run=Object.assign(data.runs[0],{step:2,publishRetry:true,diagnostic:{code:'COMPILE_FAILED',stage:'服务编译'}});
 const get=selector=>d.querySelector(selector),original=w.fetch,retries=[];
 w.fetch=async(url,options)=>{
  if(options.method==='GET')return original(url,options);
  if(url.endsWith('/publish-check'))return Response.json({action:'commit',token:'checked',title:run.title,description:'简短修复',
   command:'mvn test-compile',compileFromUt:false,compileDefaults:[{dir:'.',command:'npm run build'}]});
  retries.push(JSON.parse(options.body));return Response.json({ids:[run.seq]});
 };
 await poll();action('detail');
 assert.match(get('.issue-diagnostic').textContent,/服务编译失败[\s\S]*尚未提交/);
 action('publish-check');await pause();
 assert.equal(get('[data-publish-confirm]').textContent,'编译并继续提交');
 assert.equal(get('[data-publish-command]').value,'mvn test-compile');
 input(w,get('[data-publish-command]'),'');
 assert.equal(get('[data-publish-command][data-inherited]').value,'npm run build');
 get('[data-publish-confirm]').click();await pause();
 assert.deepEqual(retries,[{token:'checked',command:''}]);
 action('publish-check');await pause();
 get('[data-publish-confirm]').click();await pause();
 assert.deepEqual(retries.at(-1),{token:'checked'});
 run.sha='e'.repeat(40);await poll();
 assert.match(get('.issue-diagnostic').textContent,/本地提交已保留，本轮未上传/);
 assert.doesNotMatch(get('.issue-diagnostic').textContent,/尚未提交|本次未提交/);
});

const failedMr={state:'失败',step:4,iid:'821',url:'https://example.com/group/demo/merge_requests/821',
 diagnostic:{code:'MR_SETUP_FAILED',stage:'完善 MR 信息',operation:'配置 MR 合并人',reason:'配置 MR 合并人失败，退出码 1',exitCode:1}};

test('原 MR 配置失败可删除或手动重试，重复点击只提交一次并原地轮询同一任务',async t=>{
 const {w,d,data,action,poll}=await runList(t,['失败']);
 const run=Object.assign(data.runs[0],failedMr,{mrRetry:true});
 const original=w.fetch,writes=[];
 let release;
 w.fetch=async(url,options)=>{
  if(url.endsWith('/input'))return {ok:true,json:async()=>({input:{title:'原始标题'}})};
  if(options.method==='GET')return original(url,options);
  writes.push([url,options.method,JSON.parse(options.body)]);
  return new Promise(resolve=>{release=()=>resolve({ok:true,json:async()=>({ids:[run.seq]})})});
 };
 await poll();action('detail');await pause();
 assert.equal(d.querySelector('#fxrows [data-fx=remove]').disabled,false);
 assert.equal(d.querySelector('#fxrows .ixticket[href*="merge_requests"]').href,run.url);
 assert.match(d.querySelector('.it-step.failed').textContent,/配置 MR 合并人（assignees）/);
 assert.equal(d.querySelector('.ir-followup a').href,run.url);
 assert.equal(d.querySelector('[data-fx=reanalyze],[data-fx=retry],[data-fix-locate]'),null);
 const field=d.querySelector('.issue-inputs textarea');
 assert.match(field.value,/MR_SETUP_FAILED/);
 input(w,field,'脱敏草稿');
 assert.equal(writes.length,0);
 const retry=d.querySelector('[data-action=retry]'),apply=d.querySelector('[data-action=apply-settings]');
 assert.equal(retry.textContent,'重试当前步骤');
 assert.equal(apply.textContent,'应用最新人员配置');
 retry.click();retry.click();apply.click();
 assert.ok(retry.disabled&&apply.disabled);
 assert.deepEqual(writes,[['/api/issues/runs/'+run.seq+'/mr-control','POST',{action:'retry'}]]);
 run.state='排队中';delete run.diagnostic;
 release();await pause();
 assert.match(d.querySelector('.it-callout').textContent,/MR 配置已排队/);
 assert.equal(d.querySelector('[data-fx=mr-control]'),null);
 assert.equal(d.querySelector('#fxrows [data-fx=remove]').disabled,true);
 run.state='执行中';await poll();
 assert.match(d.querySelector('.it-step.active').textContent,/完善 MR 信息/);
 assert.doesNotMatch(d.querySelector('.it-view').textContent,/正在向 CodeHub 提交/);
 assert.equal(d.querySelector('.it-callout a').href,run.url);
 run.state='已创建 MR';run.step=5;delete run.mrRetry;await poll();
 assert.equal(d.querySelector('[data-fix-detail]').dataset.fixDetail,run.seq);
 assert.match(d.querySelector('.it-callout').textContent,/MR !821 已创建/);
 assert.equal(d.querySelector('.it-callout a').href,run.url);
 assert.equal(d.querySelector('.issue-inputs textarea').value,'脱敏草稿');
 assert.equal(writes.length,1);
});

test('旧任务只应用最新人员配置，写请求中断不重放，过期或不可信 MR 禁止恢复',async t=>{
 const {w,d,data,action,poll}=await runList(t,['失败']);
 const run=Object.assign(data.runs[0],failedMr),original=w.fetch,writes=[];
 w.fetch=async(url,options)=>{
  if(options.method==='GET')return original(url,options);
  writes.push([url,options.method,JSON.parse(options.body)]);
  throw Error('响应中断');
 };
 await poll();action('detail');
 assert.equal(d.querySelector('[data-action=retry]'),null);
 assert.equal(d.querySelector('.ir-followup a').href,run.url);
 d.querySelector('[data-action=apply-settings]').click();await pause();
 assert.match(d.querySelector('#fxerr').textContent,/mr-control/);
 await poll();
 assert.deepEqual(writes,[['/api/issues/runs/'+run.seq+'/mr-control','POST',{action:'apply-settings'}]]);
 run.superseded=true;await poll();
 assert.equal(d.querySelector('[data-fx=mr-control]'),null);
 run.superseded=false;run.url='javascript:alert(1)';await poll();
 assert.equal(d.querySelector('.ir-followup a,[data-fx=mr-control],[data-fx=reanalyze]'),null);
 run.url=failedMr.url;run.state='待核对';run.diagnostic={code:'MR_RESULT_UNKNOWN'};await poll();
 assert.ok(d.querySelector('.issue-diagnostic.is-uncertain'));
 assert.equal(d.querySelector('[data-fx=mr-control]'),null);
 assert.equal(d.querySelector('#fxrows [data-fx=remove]').disabled,true);
});

test('自动核对沿用原任务，刷新进度不丢脱敏稿，已合入后可查看和删除原 MR 记录',async t=>{
 const {w,d,data,action,poll,click}=await runList(t,['失败']);
 const run=Object.assign(data.runs[0],failedMr,{mrRetry:true,mrRecovery:{attempts:0,paused:false}});
 const original=w.fetch,methods=[];
 w.fetch=async(url,options)=>{
  methods.push(options.method);
  if(url.endsWith('/input'))return {ok:true,json:async()=>({input:{title:'原始单据'}})};
  return original(url,options);
 };
 await poll();action('detail');await pause();
 assert.equal(d.querySelectorAll('[data-fx=mr-control]').length,2);
 assert.match(d.querySelector('.issue-inputs textarea').value,/0 \/ 3 次/);
 run.mrRecovery={attempts:1,paused:false,lastError:'连接超时'};
 await poll();await pause();
 const field=d.querySelector('.issue-inputs textarea');
 assert.match(field.value,/1 \/ 3 次.*连接超时/);
 input(w,field,'脱敏稿');field.focus();
 run.mrRecovery={attempts:2,paused:false,readOnly:true,lastError:'权限不足'};
 await poll();
 assert.match(d.querySelector('.issue-diagnostic dl').textContent,/2 \/ 3 次.*权限不足/);
 assert.equal(d.activeElement,field);
 assert.equal(field.value,'脱敏稿');
 run.state='排队中';run.mrRecovery.attempts=3;
 await poll();
 assert.match(d.querySelector('.it-callout').textContent,/第 3 \/ 3 次自动核对已排队/);
 assert.equal(d.querySelector('[data-fx=mr-control]'),null);
 run.state='执行中';await poll();
 assert.match(d.querySelector('.it-callout').textContent,/仅核对远端状态/);
 assert.doesNotMatch(d.querySelector('.it-track').textContent,/补齐|正在向 CodeHub 提交/);
 run.state='已合入';run.step=5;run.message='自动核对确认原 MR 已合入，未修改远端配置。';
 delete run.diagnostic;delete run.mrRecovery;delete run.mrRetry;
 await poll();
 assert.match(d.querySelector('.it-callout').textContent,/MR !821 已合入/);
 assert.doesNotMatch(d.querySelector('.it-view').textContent,/等待评审|已关联/);
 assert.equal(d.querySelector('.it-callout a').href,run.url);
 assert.equal(d.querySelector('.issue-inputs textarea').value,'脱敏稿');
 assert.equal(d.querySelector('.issue-diagnostic'),null);
 assert.equal(d.querySelector('[data-fx=remove]').disabled,false);
 click('close');
 d.querySelector('[data-group=mr]').click();
 assert.match(d.querySelector('#fxrows').textContent,/已合入/);
 assert.ok(methods.every(method=>method==='GET'));
});

function drawerGesture(d,start=900,end=900,cancel=false){
 const dialog=d.querySelector('#ixdialog[open]');
 dialog.getBoundingClientRect=()=>({left:0,right:666,top:0,bottom:800});
 const fire=(type,x)=>dialog.dispatchEvent(new d.defaultView.MouseEvent(type,{bubbles:true,clientX:x,clientY:50}));
 fire('pointerdown',start);
 if(cancel)fire('pointercancel',start);
 fire('click',end);
}

test('任务详情等待退出动画结束，重复收起不重绘菜单或表格，缺少本地单据可打开 DTS',async t=>{
 const {d,w,action}=await runList(t,['失败']);
 const menu=d.querySelector('#iq-sections'),row=d.querySelector('#fxrows tr');
 assert.match(row.querySelector('a.ixticket').href,/ticket\/DTS10000$/);
 assert.match(row.cells[2].textContent,/状态未知/);
 action('detail');
 const dialog=d.querySelector('#ixdialog');
 let finish;
 const finished=new Promise(resolve=>{finish=resolve});
 dialog.getAnimations=()=>[{transitionProperty:'transform',finished}];
 drawerGesture(d);
 dialog.dispatchEvent(new w.Event('cancel',{cancelable:true}));
 assert.ok(dialog.open);
 finish();await pause();
 assert.equal(dialog.open,false);
 assert.ok(menu.isConnected&&row.isConnected);
});

test('查看进度仅在遮罩上完整点击时收起，任务仍刷新且完成时不重开',async t=>{
 const {d,action,data,poll,writes}=await runList(t,['分析中','失败']);
 action('detail');
 drawerGesture(d,8,8);
 drawerGesture(d,11,900);
 drawerGesture(d,900,11);
 drawerGesture(d,900,900,true);
 assert.ok(d.querySelector('#ixdialog[open] [data-fix-detail]'));
 drawerGesture(d);
 assert.equal(d.querySelector('#ixdialog[open]'),null);
 const [run]=data.runs;
 run.state='待确认';
 run.plan={version:1,baseSha:'1234567890',cause:'原因',solution:'修复',files:['website/demo.ts'],evidence:[]};
 await poll();
 assert.equal(d.querySelector('#ixdialog[open]'),null);
 action('plan');
 assert.ok(d.querySelector('#ixdialog[open] .ip-review'));
 drawerGesture(d);await pause();
 assert.equal(d.querySelector('#ixdialog[open]'),null);
 d.querySelector('[data-fx=remove]:enabled').click();
 drawerGesture(d);
 assert.ok(d.querySelector('#ixdialog[open] [data-fx=confirmRemove]'));
 assert.deepEqual(writes,[]);
});

test('同步在查看详情期间完成，收起后保留菜单且更新列表',async t=>{
 const {d,w,click,ticket,assigned}=await readyTicket(t);
 const original=w.fetch;
 let finish;
 w.fetch=(url,options)=>url==='/api/issues/sync'?new Promise(resolve=>{
  finish=()=>resolve({ok:true,json:async()=>({})});
 }):original(url,options);
 click('sync');
 const menu=d.querySelector('#iq-sections'),dialog=d.querySelector('#ixdialog');
 click('view');
 assigned.push({...ticket,id:'DTS98765'});
 finish();await pause();
 assert.ok(dialog.open);
 drawerGesture(d);
 dialog.dispatchEvent(new w.Event('close'));
 assert.ok(menu.isConnected);
 assert.ok(d.querySelector('#ixrows tr[data-row=DTS98765]'));
 assert.equal(d.querySelector('[data-ix=sync]').disabled,false);
});

test('问题识别进度可点遮罩收起，手动修正时保留输入',async t=>{
 const {d,click,ticket}=await page(t,true,{stage:'queued',batch:'sample',module:true,category:true});
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 const menu=d.querySelector('#iq-sections');
 click('result');
 assert.ok(d.querySelector('#ixdialog[open] [data-ticket-view]'));
 drawerGesture(d);
 assert.ok(menu.isConnected);
 assert.equal(d.querySelector('#ixdialog[open]'),null);
 click('edit');d.querySelector('#ixmodule').value='保留输入';
 drawerGesture(d);
 assert.equal(d.querySelector('#ixdialog[open] #ixmodule').value,'保留输入');
});

test('开始分析可点遮罩取消，提交中锁定，提交后收起进度不重复发起任务',async t=>{
 const {w,d,ticket,runs,submitted,refresh}=await moduleTickets(t);
 await refresh();
 const start=()=>d.querySelector('#ixrows [data-fx=start]').click();
 start();await pause();
 drawerGesture(d);
 assert.equal(d.querySelector('#ixdialog[open]'),null);
 assert.equal(submitted.length,0);
 start();await pause();
 runs.push({id:ticket.id,title:ticket.title,seq:'abcdef123456',repo:'Demo',branch:'master',state:'分析中',step:1,review:true});
 const fetch=w.fetch;
 let finish;
 w.fetch=(url,options)=>options.method==='POST'&&url==='/api/issues/runs'
  ?new Promise(resolve=>{finish=()=>resolve(fetch(url,options))}):fetch(url,options);
 d.querySelector('#fixForm .primary').click();
 drawerGesture(d);
 assert.ok(d.querySelector('#ixdialog[open] #fixForm .primary:disabled'));
 finish();await pause();
 assert.ok(d.querySelector('#ixdialog[open] [data-fix-detail]'));
 drawerGesture(d);
 assert.equal(d.querySelector('#ixdialog[open]'),null);
 assert.equal(submitted.length,1);
});

test('审阅方案时可点遮罩返回，调整方案时保留输入',async t=>{
 const {d,ticket,runs,refresh}=await moduleTickets(t);
 runs.push({id:ticket.id,title:ticket.title,seq:'abcdef123456',repo:'IncidentRCA',branch:'master',state:'待确认',step:1,
  plan:{version:1,baseSha:'1234567890',cause:'原因',solution:'修复',files:['Demo.java'],evidence:[]}});
 await refresh();
 d.querySelector('#ixrows [data-fx=plan]').click();
 d.querySelector('[data-fx=adjust]').click();
 d.querySelector('#ip-note').value='保留输入';
 drawerGesture(d);
 assert.equal(d.querySelector('#ixdialog[open] #ip-note').value,'保留输入');
 d.querySelector('[data-fx=cancel-adjust]').click();
 drawerGesture(d);await pause();
 assert.equal(d.querySelector('#ixdialog[open]'),null);
});

test('仅在当前任务结束只读分析时自动打开方案，其他任务刷新不打断详情',async t=>{
 const {d,data,action,poll,click}=await runList(t,['分析中','执行中']);
 action('detail');
 const [run,other]=data.runs;
 run.state='待确认';run.step=1;
 run.plan={version:1,baseSha:'1234567890',cause:'原因',solution:'修复',files:['website/demo.ts'],evidence:[]};
 await poll();
 assert.ok(d.querySelector('.ip-review'));
 action('leave-plan');await pause();
 d.querySelector('[data-run="'+other.seq+'"] .ir-title').click();
 run.state='已暂缓';
 await poll();
 assert.ok(d.querySelector('dialog[open] .it-view'));
 assert.equal(d.querySelector('[data-fix-detail]').dataset.fixDetail,other.seq);
 assert.equal(d.querySelector('.ip-review'),null);
 click('close');
});

const discussionPlan=version=>({version,repo:'Demo',baseSha:'1234567890',cause:'入口未校验',
 solution:version===1?'限制前端入口':'后端校验授权',files:['Demo.java'],evidence:['Demo.java · 第 1 行']});
function discussionTurn(id,version,status,fields={}){
 const turn={id,version,status,message:'',start:id*2-1,startedAt:'2026-12-18T01:02:03Z',...fields};
 if(status!=='running')Object.assign(turn,{end:fields.end??id*2,endedAt:'2026-12-18T01:02:06Z'});
 return turn;
}

// Supply the server's state explicitly. Only a later GET can expose the next plan.
async function discussionPage(t,...histories){
 const {w,d,ticket,assigned,click}=await page(t,false);
 const original=w.fetch,base='/api/issues/runs',writes=[],sources=[],api={};
 const runs=histories.map((_,i)=>{
  const id='DTS'+(10000+i),seq=String(i+1).padStart(12,'0'),title='问题 '+id;
  assigned.push({...ticket,id,title,module:{...ticket.module,name:'探测'},ai:{category:{result:{分类:'功能单'}}}});
  return {id,seq,title,step:1,review:true,repo:'Demo',repositories:['Demo'],branch:'master',files:[]};
 });
 const transcripts=[];
 function set(i,state,turns,plan=turns.findLast(row=>row.plan)?.plan){
  transcripts[i]=turns;
  Object.assign(runs[i],{state,plan,discussion:{turn:turns.at(-1)?.id??0,canSend:true,canStop:state==='分析中'}});
 }
 histories.forEach(({state,turns,plan},i)=>set(i,state,turns,plan));
 let poll;
 const timer=w.setTimeout.bind(w);
 w.setTimeout=(fn,ms,...args)=>{
  if(ms===2000){poll=fn;return 0;}
  return timer(fn,ms,...args);
 };
 w.EventSource=class extends w.EventTarget{
  constructor(url){super();this.url=url;sources.push(this)}
  close(){this.closed=true}
  emit(sequence,title,body){
   const row={sequence,title,body,time:'2026-12-18T01:02:04Z',version:1,kind:'tool',tool:'read'};
   this.onmessage({data:JSON.stringify(row)});
  }
 };
 w.fetch=async(url,options={})=>{
  if(!url.startsWith(base))return original(url,options);
  if(url===base){await api.list?.();return Response.json({runs,repositories:['Demo']});}
  const i=runs.findIndex(r=>url.startsWith(base+'/'+r.seq+'/')),run=runs[i];
  if(options.method==='POST'){
   writes.push([url,JSON.parse(options.body)]);
   await api.post?.();
   return Response.json({ids:[run.seq]});
  }
  if(url.endsWith('/input'))return Response.json({input:{title:run.title,detail:'原始描述',note:''}});
  if(url.endsWith('/discussion')){
   const response=Response.json({...run.discussion,turns:transcripts[i]});
   await api.read?.(i);
   return response;
  }
  return original(url,options);
 };
 click('refresh');await pause();
 d.querySelector('[data-fx=runs]').click();await pause();
 const get=selector=>d.querySelector('#ixdialog[open] '+selector);
 const field=()=>get('.cd-box textarea');
 const type=text=>input(w,field(),text);
 const open=async()=>{
  d.querySelector('#fxrows .ir-title').click();await pause();
 };
 return {w,d,api,runs,assigned,set,sources,writes,get,open,field,type,poll:async()=>{await poll();await pause()},
  path:base+'/'+runs[0].seq,send:()=>get('.cd-box [data-cd=send]'),stop:()=>get('.cd-box [data-cd=stop]')};
}

test('归档单次提交，留在当前筛选和批量视图，历史任务不再激活，原单保留 DTS 状态',async t=>{
 const failed={state:'失败',turns:[]};
 const {w,d,assigned,runs,get,poll,path}=await discussionPage(t,failed,failed);
 const [first,other]=runs;
 const history={...first,seq:'111111111111',superseded:true};
 runs.push(history);
 await poll();
 const original=w.fetch,calls=[];
 w.fetch=async(url,options)=>{
  if(!url.endsWith('/finish'))return original(url,options);
  calls.push([url,options.method,JSON.parse(options.body)]);
  Object.assign(assigned[0],{handled:true,closed:true});
  runs.shift();
  return Response.json({removed:[first.seq],id:first.id});
 };
 const action=key=>d.querySelector('[data-fx='+key+']');
 d.querySelector('[data-group=error]').click();
 input(w,d.querySelector('#ir-query'),'Demo');
 action('batch').click();d.querySelector('#fxall').click();
 const archive=action('archive'),remove=action('remove');
 assert.equal(archive.textContent,'归档');
 assert.ok(archive.querySelector('svg'));
 assert.equal(remove.title,'删除本地任务');
 assert.equal(remove.getAttribute('aria-label'),remove.title);
 assert.ok(remove.querySelector('svg'));
 archive.click();
 assert.match(get('#ixhead').textContent,/归档任务并移至已处理/);
 assert.match(d.querySelector('dialog[open]').textContent,/不修改远端 DTS 状态、代码分支或 MR.*\s+.*日志包和采集记录.*无法恢复/);
 get('[data-ix=close]').click();
 assert.deepEqual(calls,[]);
 action('archive').click();
 const submit=get('[data-fx=confirmArchive]');
 submit.click();submit.click();await pause();
 assert.deepEqual(calls,[[path+'/finish','POST',{}]]);
 assert.equal(w.location.hash,'#/runs');
 assert.equal(d.querySelector('dialog[open]'),null);
 assert.equal(d.querySelector('#ir-query').value,'Demo');
 assert.equal(d.querySelector('[data-group=error]').getAttribute('aria-pressed'),'true');
 assert.equal(action('batch').getAttribute('aria-pressed'),'true');
 assert.equal(d.querySelector('[data-fxpick]:checked').dataset.fxpick,other.seq);
 assert.match(d.querySelector('#iv-copy-feedback').textContent,/已归档至「已处理」/);
 d.querySelector('[data-group=all]').click();await poll();
 assert.deepEqual([...d.querySelectorAll('#fxrows [data-run]')].map(el=>el.dataset.run),[other.seq]);
 assert.equal(d.querySelector('[data-fx=runs] .kc-count').textContent,'1');
 d.querySelector('[data-ix=back]').click();await pause();
 assert.equal(d.querySelector('[data-row='+first.id+']'),null);
 d.querySelector('[data-ix=closed]').click();
 for(const refresh of [false,true]){
  if(refresh){d.querySelector('[data-ix=refresh]').click();await pause();}
  const row=d.querySelector('[data-row='+first.id+']');
  assert.equal(row.querySelector('.iv-dts-state').textContent,'DTS 开发人员实施修改');
  assert.equal(row.querySelector('.iv-tag').textContent,'本地已处理');
  assert.ok(row.querySelector('[data-ix=records]'));
 }
});

test('最后一条任务已归档但文件清理失败，轮询保留错误提示且只重读原单',async t=>{
 const {w,d,runs,assigned,poll,get,path}=await discussionPage(t,{state:'失败',turns:[]});
 const original=w.fetch,calls=[];
 w.fetch=async(url,options)=>{
  if(options.method!=='POST')return original(url,options);
  calls.push(url);
  runs.length=0;
  Object.assign(assigned[0],{closed:true,handled:true});
  return Response.json({message:'本地任务记录已删除，部分文件未能清理'},{status:409});
 };
 d.querySelector('[data-fx=archive]').click();get('[data-fx=confirmArchive]').click();
 await pause();await poll();
 assert.match(get('#fxerr').textContent,/部分文件未能清理/);
 assert.equal(get('[data-fx=confirmArchive]'),null);
 get('[data-ix=close]').click();
 assert.equal(d.querySelector('#fxrows'),null);
 d.querySelector('[data-ix=back]').click();await pause();
 d.querySelector('[data-ix=closed]').click();
 assert.equal(d.querySelector('#ixrows .iv-tag').textContent,'本地已处理');
 assert.deepEqual(calls,[path+'/finish']);
});

test('运行中、待核对和历史任务隐藏归档，响应中断只重读，不重复提交',async t=>{
 const states=['分析中','排队中','执行中','待核对','失败','UT 失败','已中断'];
 const {w,d,runs,poll,get}=await discussionPage(t,...states.map(state=>({state,turns:[]})));
 runs[4].superseded=true;
 runs[5].osmu={pending:true,items:[]};
 await poll();
 assert.deepEqual([...d.querySelectorAll('#fxrows [data-fx=archive]')].map(el=>el.dataset.seq),[runs[6].seq]);
 const original=w.fetch,calls=[];
 w.fetch=async(url,options)=>{
  if(!url.endsWith('/finish'))return original(url,options);
  calls.push(url);throw Error('响应中断');
 };
 d.querySelector('[data-fx=archive]').click();get('[data-fx=confirmArchive]').click();
 await pause();await poll();
 assert.match(get('#fxerr').textContent,/响应中断/);
 assert.equal(get('[data-fx=confirmArchive]'),null);
 assert.equal(d.querySelectorAll('#fxrows [data-run]').length,states.length);
 assert.equal(calls.length,1);
 assert.equal(w.location.hash,'#/runs');
});

for(const wide of [false,true])test((wide?'展开审阅':'普通分析')+'模式下 Enter 只发送一次，换行和输入法选词不提交',async t=>{
 const plan=wide?discussionPlan(1):undefined,version=plan?.version??0;
 const first=wide?discussionTurn(1,0,'planned',{plan}):discussionTurn(1,0,'running');
 const {w,get,open,field,type,stop,send,api,set,writes,path}=await discussionPage(t,{state:wide?'待确认':'分析中',turns:[first]});
 await open();
 if(wide)get('[data-pi=expand]').click();
 const enter=(options={})=>{
  const event=new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...options});
  field().dispatchEvent(event);
  return event.defaultPrevented;
 };
 assert.equal(field().getAttribute('enterkeyhint'),'send');
 assert.equal(enter(),true);
 type('  \n');
 assert.equal(enter(),true);
 if(!wide)assert.ok(stop()&&!stop().disabled);
 const message='核对授权条件\n保留通用问答';
 type(message);
 for(const options of [{shiftKey:true},{ctrlKey:true},{metaKey:true},{altKey:true},{isComposing:true},{keyCode:229}]){
  assert.equal(enter(options),false);
 }
 assert.equal(enter({repeat:true}),true);
 assert.deepEqual(writes,[]);
 assert.equal(field().value,message);
 const gate=Promise.withResolvers();
 api.post=()=>gate.promise;
 assert.equal(enter(),true);
 assert.ok(send().disabled);
 type('下一条草稿');
 enter();
 set(0,'分析中',[wide?first:discussionTurn(1,0,'continued'),discussionTurn(2,version,'running',{message})],plan);
 gate.resolve();await pause();
 assert.deepEqual(writes,[[path+'/discussion',{turn:1,version,message}]]);
 assert.equal(field().value,'下一条草稿');
});

test('普通模式可直接对话，快捷定位切回输出并聚焦，展开和返回共享草稿',async t=>{
 const first=discussionTurn(1,0,'planned',{plan:discussionPlan(1)});
 const {d,w,api,set,get,open,field,type,send,stop,writes,path}=await discussionPage(t,{state:'待确认',turns:[first]});
 await open();
 const visible=wide=>{
  assert.equal(!!get('[data-pi-wide]'),wide);
  assert.equal(get('.iq-activity').dataset.outputView,'output');
  assert.equal(get('.cd-composer').hidden,false);
  assert.equal(get('.iq-panel').querySelectorAll('.cd-box textarea').length,1);
  assert.equal(get('.cd-box').querySelectorAll('button').length,1);
  assert.ok(!field().disabled&&!field().readOnly);
 };
 visible(false);assert.equal(stop(),null);assert.ok(send().disabled);
 const message='如何验证授权续期？';
 type(message);
 get('[data-pi=steps]').click();
 assert.equal(get('.iq-activity').dataset.outputView,'steps');
 const scrolled=[];
 w.HTMLElement.prototype.scrollIntoView=function(){scrolled.push(this)};
 get('[data-cd=open]').click();
 visible(false);
 assert.ok(scrolled.some(node=>node.contains(field())));
 assert.equal(d.activeElement,field());
 assert.equal(field().value,message);
 get('[data-pi=expand]').click();
 visible(true);assert.equal(field().value,message);
 get('[data-pi=back]').click();
 visible(false);assert.equal(field().value,message);
 get('[data-pi=zoom]').click();
 visible(true);
 const gate=Promise.withResolvers();
 api.post=()=>gate.promise;
 send().click();
 const draft='下一条尚未发送';
 field().focus();type(draft);field().setSelectionRange(1,3);
 set(0,'待确认',[first,discussionTurn(2,1,'answered',{message,reply:'续期后重新发起问答。'})]);
 gate.resolve();await pause();
 visible(true);
 assert.equal(field().value,draft);
 assert.equal(d.activeElement,field());
 assert.deepEqual([field().selectionStart,field().selectionEnd],[1,3]);
 get('[data-pi=back]').click();
 visible(false);
 assert.equal(field().value,draft);
 assert.deepEqual(writes,[[path+'/discussion',{turn:1,version:1,message}]]);
});

test('普通模式空输入才停止，补充消息接续分析并保留前序事件，首版转审阅保留草稿',async t=>{
 const first=discussionTurn(1,0,'running');
 const {api,d,set,get,open,field,type,send,stop,poll,writes,path,sources}=await discussionPage(t,{state:'分析中',turns:[first]});
 await open();
 assert.equal(get('[data-pi-wide]'),null);
 assert.ok(get('.cd-box[data-busy]'));
 assert.equal(get('.cd-composer').hidden,false);
 assert.equal(get('.cd-box').querySelectorAll('button').length,1);
 assert.equal(stop().textContent.trim(),'停止');
 assert.ok(!field().disabled&&!field().readOnly);
 type('临时要求');assert.equal(send().textContent.trim(),'发送');
 assert.equal(stop(),null);
 assert.match(get('.cd-actions span').textContent,/接着分析|继续分析/);
 assert.doesNotMatch(get('.cd-box').textContent+field().placeholder,/打断|中断/);
 type(' \n ');assert.ok(stop());
 const gate=Promise.withResolvers();
 api.post=()=>gate.promise;
 const button=stop();button.click();button.click();
 assert.deepEqual(writes,[[path+'/stop',{turn:1,version:0}]]);
 const stopped=discussionTurn(1,0,'stopped');
 set(0,'等待补充',[stopped]);gate.resolve();await pause();
 assert.match(get('.iq-panel').textContent,/已停止|等待补充/);
 assert.equal(get('.cd-plan'),null);
 assert.equal(get('[data-fx=approve]'),null);
 assert.equal(get('.cd-box[data-busy]'),null);
 assert.ok(send().disabled);
 const message='继续',next='改为后端统一校验授权';
 const running=discussionTurn(2,0,'running',{message});
 api.post=()=>set(0,'分析中',[stopped,running]);
 type(message);send().click();await pause();
 assert.ok(stop());assert.equal(field().value,'');
 sources.at(-1).emit(3,'查看入口','已核对页面入口');
 sources.at(-1).emit(4,'确认状态','授权已过期');
 const continued=discussionTurn(2,0,'continued',{message});
 const followup=discussionTurn(3,0,'running',{message:next});
 api.post=()=>set(0,'分析中',[stopped,continued,followup]);
 type(next);send().focus();send().click();await pause();
 assert.equal(d.activeElement,field());
 assert.equal(field().value,'');
 assert.ok(stop());
 sources.at(-1).emit(5,'读取服务','已检查授权服务');
 sources.at(-1).emit(6,'读取异常','确认服务端返回值');
 assert.deepEqual(writes.slice(1),[
  [path+'/discussion',{turn:1,version:0,message}],
  [path+'/discussion',{turn:2,version:0,message:next}]
 ]);
 const previous=get('.cd-trace[data-trace="2"]'),current=get('.cd-trace[data-trace="3"]');
 assert.match(previous.textContent,/分析过程.*已核对页面入口.*授权已过期/s);
 assert.doesNotMatch(previous.textContent,/打断|中断|停止|已检查授权服务/);
 assert.match(current.textContent,/已检查授权服务/);
 assert.doesNotMatch(current.textContent,/已核对页面入口/);
 assert.equal(get('.cd-plan'),null);
 field().focus();type('尚未发送的追问');field().setSelectionRange(2,4);
 const plan={...discussionPlan(1),solution:'后端统一校验授权'};
 set(0,'待确认',[stopped,continued,discussionTurn(3,0,'planned',{message:next,plan})]);
 await poll();
 assert.ok(get('.ip-review .cd-composer:not([hidden])'));
 assert.equal(get('[data-pi-wide]'),null);
 assert.match(get('.cd-trace[data-trace="2"]').textContent,/已核对页面入口/);
 assert.match(get('.cd-trace[data-trace="3"]').textContent,/已检查授权服务/);
 assert.equal(get('.iq-panel').querySelectorAll('.cd-plan').length,1);
 assert.match(get('.cd-plan').textContent,/V1.*后端统一校验授权/s);
 assert.doesNotMatch(get('.iq-panel').textContent,/方案 V0|方案 V2/);
 assert.equal(field().value,'尚未发送的追问');
 assert.equal(d.activeElement,field());
 assert.deepEqual([field().selectionStart,field().selectionEnd],[2,4]);
 assert.equal(get('[data-fx=approve]').disabled,false);
 assert.equal(writes.length,3);
});

function correctionFailure(){
 const cause='未找到原代码片段，请核对文件内容和前序修改';
 return {code:'ANALYSIS_FAILED',stage:'只读分析',reason:cause,at:'2026-12-22T01:02:03Z',
  correction:{repository:'Demo',path:'src/Flow.java',index:2,matches:0,attempts:2,cause}};
}

test('独立诊断卡随轮询出现，复制仅含诊断，继续后清除卡片并进入首版审阅',async t=>{
 const {w,get,open,runs,api,set,poll,type,send,writes,path}=await discussionPage(t,{state:'分析中',turns:[discussionTurn(1,0,'running')]});
 await open();
 const failed=discussionTurn(1,0,'failed',{reply:'待核对的分析草案'});
 runs[0].diagnostic=correctionFailure();
 set(0,'等待补充',[failed]);await poll();
 assert.equal(get('.iq-primary').querySelectorAll('.issue-diagnostic').length,1);
 assert.equal(get('.issue-diagnostic h3').textContent.trim(),'方案待修正');
 assert.equal(get('[data-fx=approve]'),null);
 assert.match(get('.cd-reply').textContent,/待核对的分析草案/);
 assert.equal(get('.cd-trace[data-status=draft] summary b').textContent,'分析过程');
 const copied=[];
 w.navigator.clipboard={writeText:async value=>copied.push(value)};
 get('.issue-copy summary').click();
 assert.ok(get('.issue-copy details').open);
 const preview=get('.issue-copy textarea');
 assert.ok(preview.readOnly);
 assert.match(preview.value,/src\/Flow\.java[\s\S]*第 2 处修改[\s\S]*匹配 0 处[\s\S]*已自动纠正 2 次/);
 assert.doesNotMatch(preview.value,/原始描述|待核对的分析草案/);
 assert.ok(get('.issue-inputs textarea').value.includes(preview.value));
 get('[data-issue-copy]').click();await pause();
 assert.deepEqual(copied,[preview.value]);
 assert.deepEqual(writes,[]);
 const message='继续';
 api.post=()=>set(0,'分析中',[failed,discussionTurn(2,0,'running',{message})]);
 type(message);send().click();await pause();
 assert.equal(get('.issue-diagnostic'),null);
 delete runs[0].diagnostic;
 set(0,'待确认',[failed,discussionTurn(2,0,'planned',{message,plan:discussionPlan(1)})]);await poll();
 assert.equal(get('.issue-diagnostic'),null);
 assert.doesNotMatch(get('.issue-inputs textarea').value,/方案待修正|src\/Flow\.java/);
 assert.equal(get('.cd-trace[data-trace="1"] summary b').textContent,'分析过程');
 assert.match(get('.ip-review .iq-plan-text').textContent,/V1/);
 assert.equal(get('[data-fx=approve]').disabled,false);
 assert.deepEqual(writes,[[path+'/discussion',{turn:1,version:0,message}]]);
});

test('没有保留草案的失败回合仍显示分析失败，不展示独立诊断卡',async t=>{
 const {get,open}=await discussionPage(t,{state:'等待补充',turns:[discussionTurn(1,0,'failed')]});
 await open();
 assert.equal(get('.cd-trace[data-status=failed] summary b').textContent,'分析失败');
 assert.equal(get('.issue-diagnostic'),null);
});

for(const state of ['待确认','已暂缓'])test('新草案校验失败时独立诊断卡保留在'+state+'方案上方，仅可批准原版本',async t=>{
 const plan=discussionPlan(3),message='检查授权续期';
 const {get,open,runs,api,set,type,send,writes,path}=await discussionPage(t,{state,turns:[],plan});
 await open();
 const failed=discussionTurn(1,3,'failed',{message,reply:'调整后的草案未通过'});
 api.post=()=>{
  runs[0].diagnostic=correctionFailure();
  set(0,state,[failed],plan);
 };
 type(message);send().click();await pause();
 const primary=get('.ip-review .iq-primary');
 assert.equal(primary.querySelectorAll('.issue-diagnostic').length,1);
 assert.match(get('.iq-track [aria-current=step]').textContent,/方案审阅/);
 assert.equal(primary.querySelector('.issue-diagnostic,.iq-plan-text'),primary.querySelector('.issue-diagnostic'));
 assert.match(primary.querySelector('.iq-plan-text').textContent,/V3/);
 assert.doesNotMatch(primary.textContent,/V4/);
 assert.equal(get('[data-fx=approve]').disabled,false);
 api.post=()=>{delete runs[0].diagnostic;set(0,'执行中',[failed],plan)};
 get('[data-fx=approve]').click();await pause();
 assert.deepEqual(writes,[[path+'/discussion',{turn:0,version:3,message}],[path+'/approve',{version:3}]]);
});

test('分析中从普通及展开模式连续补充，沿用同一事件流并隐藏没有事件的空过程',async t=>{
 const {open,get,set,api,send,stop,type,path,sources,writes}=await discussionPage(t,{state:'分析中',turns:[discussionTurn(1,0,'running')]});
 await open();
 const stream=sources[0],message='先检查接口授权',extra='再核对续期场景';
 stream.emit(1,'核实授权','授权已到期');
 stream.emit(2,'查看入口','定位到接口');
 const first=discussionTurn(1,0,'continued');
 api.post=()=>set(0,'分析中',[first,discussionTurn(2,0,'running',{message})]);
 type(message);send().click();await pause();
 assert.ok(stop());assert.equal(get('[data-pi-wide]'),null);
 get('[data-pi=expand]').click();
 assert.ok(get('[data-pi-wide] .cd-box[data-busy]'));
 const second=discussionTurn(2,0,'continued',{message,end:2});
 api.post=()=>set(0,'分析中',[first,second,discussionTurn(3,0,'running',{message:extra,start:3})]);
 type(extra);send().click();await pause();
 assert.ok(stop());assert.equal(sources.length,1);assert.ok(!stream.closed);
 stream.emit(3,'检查续期','读取续期逻辑');
 assert.match(get('.cd-trace[data-trace="1"]').textContent,/授权已到期.*定位到接口/s);
 assert.equal(get('.cd-trace[data-trace="2"]'),null);
 assert.match(get('.cd-trace[data-trace="3"]').textContent,/读取续期逻辑/);
 assert.deepEqual([...get('.cd-transcript').querySelectorAll('.cd-own p')].map(p=>p.textContent),[message,extra]);
 assert.deepEqual(writes,[[path+'/discussion',{turn:1,version:0,message}],[path+'/discussion',{turn:2,version:0,message:extra}]]);
});

test('展开后追问不自动批准或升版，更新后只可批准最新方案，消息和回复均按纯文本展示',async t=>{
 const first=discussionTurn(1,0,'planned',{plan:discussionPlan(1)});
 const {api,get,open,type,send,writes,set,path}=await discussionPage(t,{state:'待确认',turns:[first]});
 await open();
 get('[data-pi=expand]').click();
 assert.ok(get('[data-pi-wide] .cd-composer:not([hidden])'));
 type('  \n');assert.ok(send().disabled);send().click();assert.equal(writes.length,0);
 const gate=Promise.withResolvers(),message='为什么只改前端？<img src=x>',reply='接口仍可调用 <script>demo</script>';
 api.post=()=>gate.promise;
 type(message);
 const button=send();button.click();button.click();
 assert.ok(get('[data-fx=approve]').disabled);
 get('[data-fx=approve]').click();
 assert.deepEqual(writes,[[path+'/discussion',{turn:1,version:1,message}]]);
 const answer=discussionTurn(2,1,'answered',{message,reply});
 set(0,'待确认',[first,answer]);gate.resolve();await pause();
 assert.ok(get('.cd-own').textContent.includes(message));
 assert.ok(get('.cd-reply').textContent.includes(reply));
 assert.equal(get('.cd-own img'),null);assert.equal(get('.cd-reply script'),null);
 assert.equal(get('.iq-panel').querySelectorAll('.cd-plan').length,1);
 const change='改为后端统一校验授权';
 const revised=discussionTurn(3,1,'planned',{message:change,plan:discussionPlan(2)});
 api.post=()=>set(0,'待确认',[first,answer,revised]);
 type(change);send().click();await pause();
 assert.deepEqual(writes[1],[path+'/discussion',{turn:2,version:1,message:change}]);
 const plans=get('.iq-panel').querySelectorAll('.cd-plan');
 assert.equal(plans.length,2);
 assert.match(plans[1].textContent,/对比 V1 和 V2/);
 assert.equal(writes.length,2);
 get('[data-pi=back]').click();
 assert.match(get('.ip-review .iq-plan-text').textContent,/后端校验授权/);
 api.post=()=>set(0,'执行中',[first,answer,revised]);
 get('[data-fx=approve]').click();await pause();
 assert.deepEqual(writes.slice(2),[[path+'/approve',{version:2}]]);
});

test('保留旧打断记录，缺失早期事件时仅可回放仍有事件的轮次',async t=>{
 const turns=[discussionTurn(1,0,'interrupted'),discussionTurn(2,0,'planned',{plan:discussionPlan(1)})];
 const {open,get,sources,writes}=await discussionPage(t,{state:'待确认',turns});
 await open();
 sources.at(-1).emit(4,'验证完成','仅保留这条记录');await pause();
 const old=get('.cd-trace[data-trace="1"]'),latest=get('.cd-trace[data-trace="2"]');
 assert.match(old.textContent,/已打断/);
 assert.match(old.textContent,/仅保留最近的记录/);
 assert.ok(old.querySelector('[data-cd=play]').hidden);
 assert.match(latest.textContent,/仅保留最近的记录.*仅保留这条记录/s);
 assert.equal(latest.querySelector('[data-cd=play]').hidden,false);
 assert.deepEqual(writes,[]);
});

test('已有旧方案从第零轮开始讨论，停止更新后保留原方案版本和暂缓状态',async t=>{
 const plan=discussionPlan(3),message='补充续期校验';
 const {open,get,api,set,type,send,stop,path,writes}=await discussionPage(t,{state:'已暂缓',turns:[],plan});
 await open();
 api.post=()=>set(0,'分析中',[discussionTurn(1,3,'running',{message})],plan);
 type(message);send().click();await pause();
 assert.deepEqual(writes,[[path+'/discussion',{turn:0,version:3,message}]]);
 assert.ok(!get('[data-fx=approve]')||get('[data-fx=approve]').disabled);
 api.post=()=>set(0,'已暂缓',[discussionTurn(1,3,'stopped',{message})],plan);
 stop().click();await pause();
 assert.deepEqual(writes.slice(1),[[path+'/stop',{turn:1,version:3}]]);
 assert.match(get('.ip-review .iq-head').textContent,/已暂缓/);
 assert.match(get('.ip-review .iq-plan-text').textContent,/V3/);
 assert.doesNotMatch(get('.iq-panel').textContent,/方案 V4/);
 assert.equal(get('[data-fx=approve]').disabled,false);
});

test('按轮次区间展示同版本分析过程，回放不重开事件流或发起写请求',async t=>{
 const turns=[discussionTurn(1,0,'planned',{plan:discussionPlan(1)}),
  discussionTurn(2,1,'answered',{message:'为什么？',reply:'已核对'})];
 const {open,get,sources,writes}=await discussionPage(t,{state:'待确认',turns});
 await open();
 const stream=sources.at(-1);
 stream.emit(1,'读取入口','核对前端入口');
 stream.emit(2,'查看组件','组件检查结束');
 stream.emit(3,'查看接口','服务端授权');
 stream.emit(4,'读取授权','授权检查结束');
 stream.emit(4,'重复记录','重复内容');
 await pause();
 const first=get('.cd-trace[data-trace="1"]'),second=get('.cd-trace[data-trace="2"]');
 assert.match(first.textContent,/入口/);
 assert.doesNotMatch(first.textContent,/授权/);
 assert.match(second.textContent,/授权/);
 assert.doesNotMatch(second.textContent,/入口|重复/);
 const count=sources.length;
 const replay=second.querySelector('[data-cd=play]');
 replay.click();
 assert.match(second.textContent,/结束回放/);
 second.querySelector('[data-cd=play]').click();await pause();
 assert.match(get('.cd-trace[data-trace="2"]').textContent,/授权/);
 assert.equal(sources.length,count);
 assert.deepEqual(writes,[]);
});

test('切换解决任务后旧对话迟到不串单，草稿仅随当前任务返回审阅再打开',async t=>{
 const first=discussionTurn(1,0,'planned',{plan:discussionPlan(1),reply:'第一单迟到的回复'});
 const other=discussionTurn(1,0,'planned',{plan:discussionPlan(1),reply:'第二单独立回复'});
 const {d,get,api,runs,field,type,writes}=await discussionPage(t,{state:'待确认',turns:[first]},{state:'已暂缓',turns:[other]});
 const pending=Promise.withResolvers(),reads=[];
 api.read=i=>{reads.push(i);if(i===0)return pending.promise};
 d.querySelector('#fxrows .ir-title').click();await pause();
 get('[data-cd=open]').click();await pause();
 assert.ok(reads.includes(0));
 get('[data-neighbor="'+runs[1].seq+'"]').click();await pause();
 get('[data-cd=open]').click();await pause();
 type('第二单尚未发送的要求');
 pending.resolve();await pause();
 assert.match(get('.iq-activity').textContent,/第二单独立回复/);
 assert.doesNotMatch(get('.iq-activity').textContent,/第一单迟到的回复/);
 assert.equal(field().value,'第二单尚未发送的要求');
 get('[data-pi=expand]').click();
 get('[data-pi=back]').click();get('[data-cd=open]').click();await pause();
 assert.equal(field().value,'第二单尚未发送的要求');
 get('[data-neighbor="'+runs[0].seq+'"]').click();await pause();
 get('[data-cd=open]').click();await pause();
 assert.equal(field().value,'');
 assert.match(get('.iq-activity').textContent,/第一单迟到的回复/);
 assert.doesNotMatch(get('.iq-activity').textContent,/第二单独立回复/);
 assert.deepEqual(writes,[]);
});

test('对话读取失败可手动重试，发送断线保留输入且不自动重发或审批',async t=>{
 const first=discussionTurn(1,0,'planned',{plan:discussionPlan(1)});
 const {open,api,get,field,type,send,writes,path}=await discussionPage(t,{state:'待确认',turns:[first]});
 let reads=0;
 api.read=()=>{if(++reads===1)throw Error('读取中断')};
 await open();
 assert.ok(get('[data-fx=approve]').disabled);
 assert.ok(get('.cd-feedback[role=alert]'));
 get('[data-cd=retry]').click();await pause();
 assert.equal(reads,2);assert.equal(get('[data-fx=approve]').disabled,false);
 const message='补充续期测试';
 api.post=()=>{throw Error('连接中断')};
 type(message);send().click();await pause();
 assert.ok(get('.cd-feedback[role=alert]').textContent.trim());
 assert.equal(field().value,message);
 assert.deepEqual(writes,[[path+'/discussion',{turn:1,version:1,message}]]);
});

test('修改要求已受理但列表刷新失败，冻结旧版审批，手动重读不重复发送',async t=>{
 const first=discussionTurn(1,0,'planned',{plan:discussionPlan(1)});
 const {api,set,open,get,type,send,stop,path,writes}=await discussionPage(t,{state:'待确认',turns:[first]});
 await open();
 assert.equal(get('[data-fx=approve]').disabled,false);
 const message='更新后端授权有效期校验';
 api.post=()=>set(0,'分析中',[first,discussionTurn(2,1,'running',{message})]);
 let reads=0;
 api.list=()=>{if(++reads===1)throw Error('列表刷新中断')};
 type(message);send().click();await pause();
 assert.equal(reads,1);
 assert.ok(get('[data-fx=approve]').disabled);
 assert.ok(get('[data-fx=hold]').disabled);
 type('另一条新要求');assert.ok(send().disabled);
 type('');
 get('[data-cd=retry]').click();await pause();
 assert.ok(reads>=2);
 assert.equal(stop().disabled,false);
 assert.equal(get('[data-fx=approve]'),null);
 assert.deepEqual(writes,[[path+'/discussion',{turn:1,version:1,message}]]);
});

test('Agent 详情按原序号展示逐图摘要，发送内容只展示本次请求节选并转义所有输入',async t=>{
 const {w,d,data,action}=await runList(t,['分析中']);
 const run=data.runs[0],original=w.fetch,reads=[];
 const unsafe='<img src=x onerror="alert(1)">';
 const title='原始问题 '+unsafe,detail='当时的描述 <script>demo</script>',note='先核实状态 '+unsafe;
 const summary='设备离线 '+unsafe+'\n\n界面信息\n状态栏显示 <b>离线</b>';
 const status='已识别 1 张 · 识别失败 1 张 · 已跳过 1 张';
 const input={title:title+' 仅原文',detail:detail+' 仅原文',note:note+' 仅原文',images:{status,notes:[summary+' 仅存于原始快照'],items:[
  {state:'failed',reason:'仅供排查的错误原因'},
  {state:'recognized',previewId:'941bfbdc-c31a-417b-b62a-80e3eb7841f1'},
  {state:'skipped',reason:'图片无法解码'}
 ]}};
 const agent={instruction:'核对截图摘要 '+unsafe,excerpt:{单据:{title,detail},截图摘要:{状态:status,逐图:[
  {序号:1,状态:'识别失败'},{序号:2,状态:'已识别',摘要:summary},{序号:3,状态:'已跳过'}
 ]},要求:note}};
 w.fetch=async(url,options)=>{
  if(!url.endsWith('/input'))return original(url,options);
  reads.push([url,options.method,new Headers(options.headers).get('x-ops-agent-input')]);
  return Response.json({input,agent});
 };
 action('detail');await pause();
 const drawer=d.querySelector('#ixdialog[open]');
 drawer.querySelector('[data-pi=zoom]').click();
 const context=drawer.querySelector('[data-pi-wide] .iq-pi-context');
 assert.ok(context.matches('.ev-card')||context.querySelector('.ev-card'));
 const details=context.querySelector('.ev-details');
 for(const text of [title,detail,note,run.repo,run.branch])assert.ok(details.textContent.includes(text),text);
 assert.doesNotMatch(details.textContent,/OTDR|仅原文/);
 const missing=context.querySelectorAll('.ev-missing');
 assert.equal(missing.length,2);
 assert.match(missing[0].textContent,/截图\s*1.*识别失败.*无摘要/s);
 assert.match(missing[1].textContent,/截图\s*3.*已跳过.*无摘要/s);
 const shots=context.querySelectorAll('.ev-shot > summary');
 assert.equal(shots.length,1);
 assert.match(shots[0].textContent,/截图\s*2.*设备离线/s);
 shots[0].click();
 assert.match(context.querySelector('.ev-shot[open]').textContent,/状态栏显示 <b>离线<\/b>/);
 assert.equal(context.querySelector('img,script'),null);
 context.querySelector('[data-ev-preview]').click();
 const preview=d.querySelector('.ev-preview[open]');
 assert.ok(preview.textContent.includes(agent.instruction));
 assert.deepEqual(JSON.parse(preview.querySelector('pre').textContent),agent.excerpt);
 assert.equal(preview.querySelector('img,script'),null);
 assert.doesNotMatch(preview.textContent,/previewId|仅供排查的错误原因|图片无法解码|仅存于原始快照/);
 preview.querySelector('[data-ev-close]').click();
 assert.equal(d.querySelector('.ev-preview[open]'),null);
 assert.ok(drawer.open);
 assert.deepEqual(reads,[['/api/issues/runs/'+run.seq+'/input','GET','1']]);
});

for(const edited of [false,true])test('转入审阅时保留发送预览和展开的截图，'+(edited?'保留排查草稿':'更新排查原文'),async t=>{
 const {w,d,data,action,poll}=await runList(t,['分析中']);
 const run=data.runs[0],original=w.fetch,refresh=Promise.withResolvers();
 const input={title:'原始标题',detail:'分析描述',note:''};
 const agent={instruction:'核对截图',excerpt:{单据:{title:input.title,detail:input.detail},要求:'',
  截图摘要:{状态:'已识别 1 张',逐图:[{序号:1,状态:'已识别',摘要:'截图中的原始状态'}]}}};
 let reads=0;
 w.fetch=async(url,options)=>{
  if(!url.endsWith('/input'))return original(url,options);
  if(++reads>1)await refresh.promise;
  return Response.json({input,agent});
 };
 action('detail');await pause();
 const dialog=d.querySelector('#ixdialog[open]'),get=selector=>dialog.querySelector(selector);
 if(edited){
  const editor=get('.issue-inputs textarea');
  editor.value='已编辑的排查信息';editor.dispatchEvent(new w.Event('input',{bubbles:true}));
 }
 get('[data-pi=zoom]').click();
 get('.ev-shot > summary').click();
 get('[data-ev-preview]').click();
 const preview=get('.ev-preview[open]');
 preview.querySelector('.ev-inner').scrollTop=75;
 preview.querySelector('[data-ev-close]').focus();
 run.state='待确认';run.step=1;
 run.plan={version:1,baseSha:'1234567890',cause:'原因',solution:'修复',files:['Demo.java'],evidence:[]};
 await poll();
 assert.equal(reads,2);
 const check=()=>{
  assert.equal(get('.ev-preview[open]'),preview);
  assert.equal(preview.querySelector('.ev-inner').scrollTop,75);
  assert.equal(d.activeElement,preview.querySelector('[data-ev-close]'));
  assert.match(get('.ip-review [data-pi-wide] .ev-shot[open]').textContent,/截图中的原始状态/);
 };
 check();
 refresh.resolve();await pause();
 check();
 if(edited)assert.equal(get('.issue-inputs textarea').value,'已编辑的排查信息');
 else assert.match(get('.issue-inputs textarea').value,/修复方案\s*V1/);
 preview.querySelector('[data-ev-close]').click();
 preview.dispatchEvent(new w.Event('close'));
 assert.equal(d.activeElement,get('[data-ev-preview]'));
 assert.equal(get('.ev-preview'),null);
 assert.ok(dialog.open);
});

test('提前打开执行详情，开始定位时补读发送内容并保留编辑中的排查稿',async t=>{
 const {w,d,data,action,poll}=await runList(t,['分析中']);
 const run=data.runs[0],original=w.fetch;
 const input={title:'授权到期后仍能问答',detail:'##基本信息## 【版本信息】R27B 【问题描述】问答入口仍能使用【测试分析】',note:''};
 const agent={instruction:'核对截图',excerpt:{单据:{title:input.title,detail:input.detail},要求:''}};
 let reads=0;
 w.fetch=async(url,options)=>url.endsWith('/input')?Response.json({input,agent:++reads===1?null:agent}):original(url,options);
 action('detail');await pause();
 assert.equal(d.querySelector('[data-ev-preview]'),null);
 const editor=d.querySelector('.issue-inputs textarea');
 editor.value='自定义排查稿';editor.dispatchEvent(new w.Event('input',{bubbles:true}));
 run.message='Agent 定位并生成修改';
 await poll();await pause();
 assert.equal(d.querySelector('.issue-inputs textarea').value,'自定义排查稿');
 assert.equal(d.querySelector('.ev-details summary span').textContent,'问答入口仍能使用');
 assert.ok(d.querySelector('[data-ev-preview]'));
 run.message='Agent 修正返回格式';
 await poll();await pause();
 assert.equal(reads,2);
});

test('切换任务后迟到的 Agent 输入不覆盖旧任务快照，旧摘要不推测原图编号或发送内容',async t=>{
 const {w,d,data,action}=await runList(t,['失败','失败']);
 const [first,second]=data.runs,original=w.fetch,pending=Promise.withResolvers(),reads=[];
 const old={title:'第二单原始标题',detail:'第二单原始描述',note:'',images:{status:'已识别 1 张',notes:['历史记录的设备状态']}};
 w.fetch=async(url,options)=>{
  if(url.endsWith('/input'))reads.push(url);
  if(url.endsWith(first.seq+'/input'))return pending.promise;
  if(url.endsWith(second.seq+'/input'))return Response.json({input:old});
  return original(url,options);
 };
 action('detail');
 d.querySelector('[data-neighbor="'+second.seq+'"]').click();await pause();
 d.querySelector('#ixdialog [data-pi=zoom]').click();
 assert.deepEqual(reads,[first,second].map(r=>'/api/issues/runs/'+r.seq+'/input'));
 const ticket={title:'第一单标题',detail:'第一单描述'};
 pending.resolve(Response.json({input:{...ticket,note:''},agent:{instruction:'第一单指令',excerpt:{
  单据:ticket,截图摘要:{状态:'已识别 1 张',逐图:[{序号:1,状态:'已识别',摘要:'第一单摘要'}]},要求:''
 }}}));
 await pause();
 const context=d.querySelector('#ixdialog [data-pi-wide] .iq-pi-context');
 assert.ok(context.textContent.includes(old.detail));
 assert.ok(context.textContent.includes(old.images.notes[0]));
 assert.doesNotMatch(context.textContent,/第一单|截图\s*1\b/);
 assert.equal(d.querySelector('#ixdialog [data-ev-preview]'),null);
});

test('拖动任务抽屉并展开 Agent 后，分析结束保留宽度和记录，回到审阅可调整方案',async t=>{
 const {w,d,data,poll,action}=await runList(t,['分析中']);
 const run=data.runs[0],sources=[];
 const original=w.fetch;
 w.fetch=async(url,options)=>url.endsWith('/input')?
  {ok:true,json:async()=>({input:{title:'原始问题',detail:'分析时的描述 <img>',note:''}})}:original(url,options);
 w.EventSource=class extends w.EventTarget {
  constructor(url){super();this.url=url;sources.push(this)}
  close(){this.closed=true}
 };
 action('detail');await pause();
 const dialog=d.querySelector('#ixdialog'),get=selector=>dialog.querySelector(selector);
 assert.match(get('.iq-track').textContent,/Agent 分析/);
 assert.equal(get('[data-pi=zoom]').textContent,'Agent 详情');
 Object.defineProperty(dialog,'offsetWidth',{get:()=>parseInt(dialog.style.getPropertyValue('--drawer-width'))||960});
 dialog.setPointerCapture=()=>{};
 const pointer=(name,target,x)=>{
  const event=new w.MouseEvent(name,{bubbles:true,clientX:x,button:0});
  Object.assign(event,{pointerId:1,isPrimary:true});
  target.dispatchEvent(event);
 };
 const key=key=>get('.iq-resize').dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true}));
 pointer('pointerdown',get('.iq-resize'),956);
 pointer('pointermove',dialog,696);pointer('lostpointercapture',dialog,696);
 assert.equal(get('.iq-resize').getAttribute('aria-valuenow'),'700');
 key('Home');assert.equal(dialog.offsetWidth,480);
 key('End');assert.equal(dialog.offsetWidth,w.innerWidth);
 key('ArrowLeft');assert.equal(dialog.offsetWidth,w.innerWidth-24);
 get('[data-pi=expand]').click();
 assert.ok(get('[data-pi-wide]'));
 assert.ok(get('.iq-pi-context').textContent.includes('分析时的描述 <img>'));
 assert.equal(get('.iq-pi-context img'),null);
 assert.equal(get('[data-ev-preview]'),null);
 const event={sequence:1,kind:'tool',tool:'read',title:'读取相关代码',body:'已读取 Demo.java',time:new Date().toISOString(),version:1};
 sources[0].onmessage({data:JSON.stringify(event)});
 get('.iq-tool-group').open=true;
 run.state='待确认';run.step=1;
 run.plan={version:1,baseSha:'1234567890',cause:'原因',solution:'修复',files:['Demo.java'],evidence:['Demo.java · 第 1 行']};
 await poll();
 assert.equal(sources.length,1);
 assert.ok(get('.ip-review [data-pi-wide] .iq-tool-group[open]'));
 assert.equal(get('.iq-resize').getAttribute('aria-valuenow'),String(w.innerWidth-24));
 get('[data-pi=back]').click();
 assert.equal(get('.iq-lead').textContent,'修复');
 assert.equal(get('[data-pi-wide]'),null);
 action('leave-plan');await pause();
 assert.ok(sources[0].closed);
 d.querySelector('#fxrows .ir-title').click();
 assert.ok(get('.ip-review .iq-locate'));
 assert.equal(get('.iq-resize').getAttribute('aria-valuenow'),String(w.innerWidth-24));
});

async function readyTicket(t){
 const ctx=await page(t,true);
 const {ticket,d,click}=ctx;
 ticket.module.name='探测';ticket.projects=['Demo'];
 ticket.ai={category:{result:{分类:'功能单'}}};
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 return ctx;
}
function input(w,el,value){
 el.value=value;
 el.dispatchEvent(new w.Event('input',{bubbles:true}));
}

async function moduleTickets(t){
 const ctx=await readyTicket(t);
 const {ticket,w,d,click}=ctx,original=w.fetch;
 ticket.projects=['MrOnly'];
 ticket.module.repositories=[{name:'ProbeWebsite',role:'前端'},{name:'IncidentRCA',role:'后端'},{name:'QueryCommon',shared:true}];
 const submitted=[],runs=[],items=[ticket];
 w.fetch=async(url,options)=>{
  if(url==='/api/issues')return {ok:true,json:async()=>structuredClone({...inbox(items),modules:1,repositories:[{name:'探测',repos:['OldRepo']}]})};
  if(url!=='/api/issues/runs')return original(url,options);
  if(options.method==='POST'){
   submitted.push(JSON.parse(options.body));
   return {ok:true,json:async()=>({ids:['abcdef123456']})};
  }
  return {ok:true,json:async()=>structuredClone({runs,repositories:['GlobalOnly']})};
 };
 const refresh=async()=>{click('refresh');await pause();};
 const submit=async()=>{d.querySelector('#fixForm .primary').click();await pause();};
 return {...ctx,items,runs,submitted,refresh,submit};
}

function switchIssueTab(d,key){
 const drawer=d.querySelector('#ixdialog[open]');
 drawer.querySelector('.iv-tabs [data-ix='+key+']').click();
 assert.equal(drawer.open,true);
 assert.equal(drawer.querySelector('.iv-tabs [aria-pressed=true]')?.dataset.ix,key);
}

test('处理问题可往返其余三个标签，轮询和切换保留单仓、分支与补充要求，仅显式生成时提交',async t=>{
 const {w,d,ticket,items,refresh,submit,submitted}=await moduleTickets(t);
 const other={...ticket,id:'DTS12345',title:'另一单'};
 items.push(other);
 const original=w.fetch;
 w.fetch=(url,options)=>url==='/api/issues/analysis/preview'?Response.json({services:[],available:[]}):original(url,options);
 await refresh();
 d.querySelector('[data-row="'+ticket.id+'"] .iv-ticket-title').click();
 const drawer=d.querySelector('#ixdialog[open]'),tab=key=>switchIssueTab(d,key);
 tab('work');
 assert.deepEqual([...drawer.querySelectorAll('.iv-tabs [aria-pressed]')].map(b=>b.textContent),['问题详情','识别结果','解决记录','处理问题']);
 assert.deepEqual([...drawer.querySelectorAll('.rv-group button')].map(b=>b.textContent),['AI 复盘','确认或补充经验']);
 drawer.querySelector('[data-fx=single-repo]').click();
 input(w,drawer.querySelector('[name=repo]'),'ProbeWebsite');
 input(w,drawer.querySelector('[name=branch]'),'release/27A');
 input(w,drawer.querySelector('[name=note]'),'保留兼容性');
 other.title='另一单已刷新';
 d.dispatchEvent(new w.Event('visibilitychange'));await pause();
 assert.equal(d.querySelector('[data-row="'+other.id+'"] .iv-ticket-title').textContent,other.title);
 assert.equal(drawer.querySelector('.iv-tabs [aria-pressed=true]').dataset.ix,'work');
 for(const [key,content] of [['view','.ir-target'],['result','.ixtrace'],['records','[data-ix=retrospective]']]){
  tab(key);
  assert.ok(drawer.querySelector(content));
  tab('work');
  const fields=drawer.querySelector('#fixForm').elements;
  assert.equal(fields.repo.value,'ProbeWebsite');
  assert.equal(fields.branch.value,'release/27A');
  assert.equal(fields.note.value,'保留兼容性');
 }
 assert.deepEqual(submitted,[]);
 await submit();
 assert.deepEqual(submitted,[{items:[{id:ticket.id,repo:'ProbeWebsite',branch:'release/27A'}],note:'保留兼容性',review:true}]);
});

test('处理草稿不带入相邻单据，关闭抽屉后再打开使用本单默认值',async t=>{
 const {w,d,ticket,items,refresh,submitted}=await moduleTickets(t);
 const other={...ticket,id:'DTS12345',title:'另一单',targetBranch:'release/27B'};
 items.push(other);
 await refresh();
 const tab=key=>switchIssueTab(d,key),form=()=>d.querySelector('#ixdialog[open] #fixForm');
 const open=row=>d.querySelector('[data-row="'+row.id+'"] .iv-ticket-title').click();
 open(ticket);tab('work');
 input(w,form().elements.note,'仅第一单');
 tab('view');
 d.querySelector('[data-neighbor="'+other.id+'"]').click();await pause();
 tab('work');
 assert.equal(form().querySelector('.fxitem').dataset.id,other.id);
 assert.equal(form().elements.note.value,'');
 assert.equal(form().elements.branch.value,other.targetBranch);
 input(w,form().elements.note,'仅第二单');
 tab('records');
 d.querySelector('#ixdialog [data-ix=close]').click();
 assert.equal(d.querySelector('#ixdialog[open]'),null);
 open(other);tab('work');await pause();
 assert.equal(form().elements.note.value,'');
 assert.equal(form().elements.branch.value,other.targetBranch);
 assert.deepEqual(submitted,[]);
});

async function planLogCase(t,{batch=false,fromTicket=false,backgroundOsmu=false}={}){
 const {w,d,ticket,items,submitted,submit,refresh}=await moduleTickets(t);
 const env={id:7,name:'容器 02'},services=['网元查询','探测服务'];
 const environmentLink={...env,state:'matched',type:'CONTAINER'};
 Object.assign(ticket,{occurredAt:'2026-12-15 10:00:00',environmentLink});
 if(batch)items.push({...ticket,id:'DTS12346',module:{name:'另一业务',repositories:[]}});
 const collect='/api/issues/analysis/osmu',logId='3b81fe08-a70a-4402-9462-3151713d9049';
 const selection={environmentId:7,start:'2026-12-15 09:00:00',end:'2026-12-15 11:00:00'};
 const target={id:ticket.id,branch:'master',repositories:['ProbeWebsite','IncidentRCA','QueryCommon'],materials:{services}};
 const original=w.fetch,calls=[],result=Promise.withResolvers(),summary=Promise.withResolvers();
 const job={...selection,id:logId,environment:env.name,status:'running',items:services.map(service=>({service,state:'running'}))};
 const log={source:'osmu',service:services[0],environment:env.name,start:selection.start,end:selection.end,summary:'超时 3 次'};
 const timeout=w.setTimeout.bind(w);
 w.setTimeout=(fn,ms,...args)=>timeout(fn,ms===1000?0:ms,...args);
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/analysis/preview')return Response.json({moduleName:'探测',version:'27B',services,
   available:services,canCollect:true,canFetch:true,canUpload:true,backgroundOsmu,environmentLink,repositoryEnabled:true,logStatus:'未获取'});
  if(url==='/api/osmu/environments')return Response.json({items:[env]});
  if(url===collect||url===collect+'/summary'){
   calls.push([url,options.method,JSON.parse(options.body)]);
   if(url===collect)return Response.json({job},{status:202});
   await summary.promise;
   return Response.json({logId,log});
  }
  if(url==='/api/osmu/jobs/'+logId){
   const ready=await result.promise;
   return Response.json({...job,status:'finished',items:services.map((service,i)=>ready&&i===0
    ?{service,state:'downloaded',summary:log.summary}:{service,state:'failed',message:'采集超时'})});
  }
  return original(url,options);
 };
 await refresh();
 if(fromTicket){
  d.querySelector('.iv-ticket-title').click();switchIssueTab(d,'work');
 }else{
  if(batch)d.querySelector('#ixcheckall').click();
  d.querySelector((batch?'#ixbatch':'#ixrows')+' [data-fx=start]').click();
 }
 await pause();
 const form=d.querySelector('#fixForm'),generate=form.querySelector('.ixactions .primary');
 assert.ok(form.querySelector('[data-evidence=osmuEnv]'));
 assert.equal(form.querySelector('[data-osmu-collect],[data-log-product]'),null);
 assert.deepEqual(calls,[]);
 assert.deepEqual(submitted,[]);
 return {w,form,generate,submit,submitted,collect,logId,services,selection,target,calls,result,summary};
}

test('从处理问题查看识别结果后保留本地日志选择，不提前上传或采集',async t=>{
 const {w,form,calls,submitted}=await planLogCase(t,{fromTicket:true});
 const d=w.document,original=w.fetch,uploads=[];
 w.fetch=(url,options)=>{
  if(url==='/api/issues/analysis/upload')uploads.push(options.body);
  return original(url,options);
 };
 form.querySelector('[data-log-mode=upload]').click();
 const files=form.querySelector('[data-log-files=directory]');
 Object.defineProperty(files,'files',{value:[new w.File(['ERROR timeout'],'private.log')]});
 files.dispatchEvent(new w.Event('change',{bubbles:true}));
 switchIssueTab(d,'result');switchIssueTab(d,'work');await pause();
 assert.ok(d.querySelector('#fixForm [data-log-mode=upload][aria-pressed=true]'));
 assert.equal(d.querySelectorAll('#fixForm [data-remove-log]').length,1);
 assert.deepEqual(uploads,[]);assert.deepEqual(calls,[]);assert.deepEqual(submitted,[]);
});

test('识别结果改关联环境后沿用知识服务和补充要求，生成方案只提交新环境日志',async t=>{
 const {w,d,ticket,refresh,submit,submitted}=await moduleTickets(t);
 const envs=[{id:7,name:'容器 01',type:'CONTAINER'},{id:8,name:'容器 02',type:'CONTAINER'}];
 const linked=env=>({...env,state:'matched',match:'手动关联'});
 Object.assign(ticket,{occurredAt:'2026-12-15 10:00:00',environmentLink:linked(envs[0]),information:{发生环境:{状态:'已提供'}}});
 const osmuServices=ticket.module.repositories.map(repo=>repo.name.toLowerCase());
 const original=w.fetch,timeout=w.setTimeout.bind(w),jobs=[],collect='/api/issues/analysis/osmu';
 w.setTimeout=(fn,ms,...args)=>timeout(fn,ms===1000?0:ms,...args);
 w.fetch=async(url,options)=>{
  const body=options.body&&JSON.parse(options.body);
  if(url==='/api/issues/environments'||url==='/api/osmu/environments')return Response.json({items:envs});
  if(url==='/api/issues/'+ticket.id+'/environment'){
   ticket.environmentLink=linked(envs.find(e=>e.id===body.environmentId));
   return Response.json({environmentLink:ticket.environmentLink});
  }
  if(url==='/api/issues/analysis/preview')return Response.json({moduleName:'探测',version:'27B',
   available:['网元查询','探测服务'],services:body.materials?.services??[],osmuServices,
   canCollect:true,canUpload:true,repositoryEnabled:true,environmentLink:ticket.environmentLink});
  if(url===collect){
   const env=envs.find(e=>e.id===body.selection.environmentId);
   const job={...body.selection,id:crypto.randomUUID(),environment:env.name,status:'running',
    items:osmuServices.map(service=>({service,state:'running'}))};
   jobs.push(job);
   return Response.json({job},{status:202});
  }
  if(url.startsWith('/api/osmu/jobs/')){
   const job=jobs.find(j=>url.endsWith(j.id));
   return Response.json({...job,status:'finished',items:job.items.map(item=>({...item,state:'downloaded',summary:'超时 1 次'}))});
  }
  if(url===collect+'/summary'){
   const {id,environment,start,end}=jobs.find(j=>j.id===body.jobId);
   return Response.json({logId:id,log:{source:'osmu',environment,start,end,service:osmuServices.join('、'),summary:'超时 1 次'}});
  }
  return original(url,options);
 };
 await refresh();
 const field=selector=>d.querySelector('#fixForm '+selector),note='仅修复探测超时';
 d.querySelector('.iv-ticket-title').click();switchIssueTab(d,'work');await pause();
 field('[data-service][value=探测服务]').click();input(w,field('[name=note]'),note);await pause();
 assert.equal(field('[data-osmu-collect]'),null);
 assert.deepEqual(jobs,[]);
 switchIssueTab(d,'result');await pause();
 const select=d.querySelector('[data-link-select]');
 select.value='8';select.dispatchEvent(new w.Event('change',{bubbles:true}));
 switchIssueTab(d,'work');
 assert.equal(field('[data-evidence=osmuEnv]').value,'7');
 assert.equal(field('[data-summary]').textContent,'');
 switchIssueTab(d,'result');await pause();
 assert.equal(d.querySelector('[data-link-select]').value,'8');
 d.querySelector('[data-ix=link-environment]').click();await pause();
 switchIssueTab(d,'work');
 await t.waitFor(()=>assert.equal(field('[data-evidence=osmuEnv]')?.value,'8'));
 assert.equal(field('[data-summary]').textContent,'');
 assert.equal(field('[name=note]').value,note);
 assert.ok(field('[data-service][value=探测服务]').checked);
 assert.equal(jobs.length,0);
 await submit();
 await t.waitFor(()=>assert.equal(submitted.length,1));
 assert.deepEqual(jobs.map(j=>j.environmentId),[8]);
 assert.deepEqual(submitted[0].items[0].materials,{services:['探测服务'],logId:jobs[0].id});
 assert.equal(submitted[0].note,note);
});

test('批量生成先校验每单仓库与分支，后续单据无效时首单也不采集',async t=>{
 const {form,submit,submitted,calls}=await planLogCase(t,{batch:true});
 const second=form.querySelector('[data-id="DTS12346"]');
 second.querySelector('[name=repo]').value='bad/repo';
 await submit();
 assert.match(form.querySelector('#fxerr').textContent,/代码仓名称/);
 second.querySelector('[name=repo]').value='Demo';
 second.querySelector('[name=branch]').value='release/../feature';
 await submit();
 assert.match(form.querySelector('#fxerr').textContent,/目标分支格式/);
 assert.deepEqual(calls,[]);
 assert.deepEqual(submitted,[]);
});

test('后台采集随解决任务一次提交，生成不创建前台采集任务，连点也只提交一次',async t=>{
 const {form,generate,submitted,services,selection,target,calls}=await planLogCase(t,{backgroundOsmu:true});
 assert.match(form.querySelector('[data-collect-note]').textContent,/生成修复方案.*后台.*采集到多个产品.*选择一个/);
 generate.click();generate.click();await pause();
 assert.equal(form.isConnected,false);
 assert.deepEqual(calls,[]);
 assert.deepEqual(submitted,[{items:[{...target,materials:{services,osmu:{selection,autoCollect:true}}}],note:'',review:true}]);
});

test('切换容器环境只改自动采集参数，不请求产品或提前创建采集任务',async t=>{
 const {w,form,generate,submitted,services,target,calls}=await planLogCase(t,{backgroundOsmu:true});
 const original=w.fetch,lookups=[];
 w.fetch=async(url,options)=>{
  if(url.includes('osmu'))lookups.push(url);
  return original(url,options);
 };
 const env=form.querySelector('[data-evidence=osmuEnv]');
 for(const value of ['','7']){
  env.value=value;env.dispatchEvent(new w.Event('change',{bubbles:true}));await pause();
  assert.equal(form.querySelector('[data-osmu-collect],[data-log-product],[data-evidence=osmuProduct]'),null);
  assert.deepEqual(calls,[]);
  assert.deepEqual(lookups,[]);
 }
 generate.click();await pause();
 assert.deepEqual(submitted,[{items:[{...target,materials:{services,osmu:{selection:{environmentId:7,start:'2026-12-15 09:00:00',end:'2026-12-15 11:00:00'},autoCollect:true}}}],note:'',review:true}]);
 assert.deepEqual(lookups,[]);
});

test('旧版服务开始分析只预览，连点生成只采集一次，等摘要就绪再提交服务及日志编号',async t=>{
 const {form,generate,submitted,collect,logId,services,selection,target,calls,result,summary}=await planLogCase(t);
 form.elements.note.value='保留兼容性';
 generate.click();generate.click();await pause();
 assert.ok(generate.matches(':disabled'));
 assert.match(generate.textContent,/采集服务日志/);
 assert.deepEqual(calls,[[collect,'POST',{...target,selection,autoCollect:true}]]);
 assert.deepEqual(submitted,[]);
 result.resolve(true);await pause();
 assert.ok(generate.matches(':disabled'));
 assert.deepEqual(calls[1],[collect+'/summary','POST',{...target,jobId:logId}]);
 assert.deepEqual(submitted,[]);
 summary.resolve();await pause();
 assert.equal(calls.length,2);
 assert.deepEqual(submitted,[{items:[{...target,materials:{services,logId}}],note:'保留兼容性',review:true}]);
});

test('自动采集没有可用摘要仍继续生成，仅带采集任务编号供后端核对，不携带摘要凭据',async t=>{
 const {generate,submitted,collect,selection,target,calls,result,logId}=await planLogCase(t);
 generate.click();await pause();
 assert.deepEqual(submitted,[]);
 result.resolve(false);await pause();
 assert.deepEqual(calls,[[collect,'POST',{...target,selection,autoCollect:true}]]);
 assert.deepEqual(submitted,[{items:[{...target,materials:{...target.materials,osmuJobId:logId}}],note:'',review:true}]);
});

test('生成方案只显示自动采集和本地上传，缺环境提交跳过原因，悬停不发起请求',async t=>{
 const {w,form,target,submitted,submit,calls}=await planLogCase(t);
 const modes=[...form.querySelectorAll('[data-log-mode]')];
 assert.deepEqual(modes.map(btn=>btn.textContent),['自动采集','上传本地日志']);
 assert.equal(modes[0].getAttribute('aria-pressed'),'true');
 assert.equal(form.querySelector('[data-evidence=logSource],[data-gateway]'),null);
 const env=form.querySelector('[data-evidence=osmuEnv]');
 env.value='';env.dispatchEvent(new w.Event('change',{bubbles:true}));
 assert.match(form.querySelector('[data-collect-note]').textContent,/未选择容器环境/);
 env.dispatchEvent(new w.MouseEvent('mouseover',{bubbles:true}));
 await submit();
 assert.deepEqual(calls,[]);
 assert.deepEqual(submitted,[{items:[{...target,materials:{...target.materials,logSkip:'environment'}}],note:'',review:true}]);
});

test('本地日志在生成时才上传，空选择和上传失败不提交，重试只传日志回执',async t=>{
 const {w,form,submit,submitted,generate,calls,target,logId}=await planLogCase(t);
 const original=w.fetch,uploads=[],result=Promise.withResolvers();
 w.fetch=async(url,options)=>{
  if(url!=='/api/issues/analysis/upload')return original(url,options);
  uploads.push(options.body);
  if(uploads.length===1)return Response.json({message:'没有可用的日志'},{status:400});
  await result.promise;
  return Response.json({logId,log:{source:'upload',files:1,skipped:0,summary:'超时 1 行'}});
 };
 const pick=mode=>form.querySelector('[data-log-mode='+mode+']').click();
 pick('upload');await submit();
 assert.match(form.querySelector('.ia-upload [role=alert]').textContent,/请选择日志文件或文件夹/);
 assert.equal(generate.matches(':disabled'),false);
 const files=form.querySelector('[data-log-files=directory]');
 Object.defineProperty(files,'files',{value:[new w.File(['ERROR timeout'],'private.log')]});
 files.dispatchEvent(new w.Event('change',{bubbles:true}));
 pick('osmu');pick('upload');
 assert.equal(form.querySelectorAll('[data-remove-log]').length,1);
 assert.equal(uploads.length,0);
 await submit();
 assert.equal(uploads.length,1);
 assert.equal(submitted.length,0);
 assert.ok(form.querySelector('.ia-upload [role=alert]').textContent);
 generate.click();generate.click();await pause();
 assert.ok(generate.matches(':disabled'));
 assert.match(generate.textContent,/处理本地日志/);
 assert.equal(uploads.length,2);
 assert.deepEqual(JSON.parse(uploads[1].get('target')),target);
 assert.equal(uploads[1].get('files').name,'log-1.log');
 result.resolve();await pause();
 assert.deepEqual(calls,[]);
 assert.deepEqual(submitted,[{items:[{...target,materials:{...target.materials,logId}}],note:'',review:true}]);
});

test('批量生成先核对全部本地文件选择，未选文件不会提前采集其他单据',async t=>{
 const {form,submit,calls,submitted}=await planLogCase(t,{batch:true});
 const second=form.querySelector('[data-id="DTS12346"]');
 second.querySelector('[name=repo]').value='Demo';
 second.querySelector('[data-log-mode=upload]').click();
 await submit();
 assert.match(second.querySelector('.ia-upload [role=alert]').textContent,/请选择日志/);
 assert.deepEqual(calls,[]);assert.deepEqual(submitted,[]);
});

test('按模块带出全部仓库，搜索和看板使用关联仓，提交不混入 MR、全局或旧配置',async t=>{
 const {w,d,click,ticket,refresh,submit,submitted}=await moduleTickets(t);
 await refresh();
 input(w,d.querySelector('#ixquery'),'querycommon');
 d.querySelector('[data-mode=board]').click();
 assert.equal(d.querySelector('.iv-card-foot span').textContent,'3 个关联仓');
 click('target');
 assert.match(d.querySelector('#iv-target-dialog .iv-context').textContent,/3 个关联仓/);
 d.querySelector('#iv-target-dialog [data-ix=close]').click();
 click('view');
 assert.equal(d.querySelectorAll('#ixdialog .fxrepos li').length,3);
 click('close');
 d.querySelector('#ixrows [data-fx=start]').click();await pause();
 const form=d.querySelector('#fixForm');
 assert.match(form.textContent,/探测 · 3 个关联仓/);
 assert.equal(form.querySelector('[name=repo]'),null);
 assert.deepEqual([...form.querySelectorAll('.fxrepos li')].map(li=>li.textContent),['ProbeWebsite前端','IncidentRCA后端','QueryCommon共享']);
 form.elements.branch.value='release/27A';form.elements.note.value='只修复空结果';
 const toggle=form.querySelector('[data-fx=single-repo]');
 toggle.click();form.elements.repo.value='Other';toggle.click();
 assert.equal(form.querySelector('[name=repo]'),null);
 await submit();
 assert.deepEqual(submitted,[{items:[{id:ticket.id,branch:'release/27A',repositories:['ProbeWebsite','IncidentRCA','QueryCommon']}],note:'只修复空结果',review:true}]);
});

test('批量分析逐单切换手动单仓，有映射的单仓仍按模块提交，无映射时须指定',async t=>{
 const {d,ticket,items,submitted,refresh,submit}=await moduleTickets(t);
 items.push({...ticket,id:'DTS12345',module:{name:'另一业务',repositories:[{name:'OnlyRepo',role:'<img src=x>'}]}},
  {...ticket,id:'DTS12346',module:{name:'探测',repositories:[]}});
 await refresh();
 d.querySelector('#ixcheckall').click();
 d.querySelector('#ixbatch [data-fx=start]').click();await pause();
 const [first,second,third]=d.querySelectorAll('.fxitem');
 assert.equal(second.querySelector('img,[name=repo]'),null);
 assert.match(third.textContent,/未关联代码仓/);
 assert.equal(third.querySelector('[name=repo]').value,'');
 first.querySelector('[data-fx=single-repo]').click();
 const repo=first.querySelector('[name=repo]');
 repo.value='https://example.com/example.git';await submit();
 assert.match(d.querySelector('#fxerr').textContent,/代码仓名称/);
 repo.value='Manual';await submit();
 assert.match(d.querySelector('#fxerr').textContent,/请选择或填写代码仓/);
 third.querySelector('[name=repo]').value='Picked';await submit();
 assert.deepEqual(submitted,[{items:[{id:ticket.id,repo:'Manual',branch:'master'},
  {id:'DTS12345',repositories:['OnlyRepo'],branch:'master'},{id:'DTS12346',repo:'Picked',branch:'master'}],note:'',review:true}]);
});

test('任务显示实际分析范围，定位前不猜目标仓，审阅时明确唯一拟修改仓',async t=>{
 const {w,d,ticket,runs,refresh,click}=await moduleTickets(t);
 const run={id:ticket.id,title:ticket.title,seq:'abcdef123456',repo:'',branch:'main',repositories:['ProbeWebsite','IncidentRCA'],
  state:'分析中',step:1,review:true};
 runs.push(run);await refresh();
 d.querySelector('[data-mode=board]').click();
 assert.equal(d.querySelector('.iv-card-foot span').textContent,'2 个关联仓');
 d.querySelector('[data-fx=runs]').click();await pause();
 input(w,d.querySelector('#ir-query'),'probewebsite');
 assert.match(d.querySelector('#fxrows').textContent,/2 个关联仓/);
 d.querySelector('#fxrows [data-fx=detail]').click();
 assert.match(d.querySelector('.it-info').textContent,/ProbeWebsite、IncidentRCA/);
 assert.match(d.querySelector('.it-info').textContent,/尚未定位/);
 click('close');
 Object.assign(run,{state:'待确认',repo:'IncidentRCA',plan:{version:1,baseSha:'1234567890',cause:'原因',solution:'修复',files:['Demo.java'],evidence:[]}});
 click('back');await pause();
 assert.equal(d.querySelector('.iv-card-foot span').textContent,'IncidentRCA');
 d.querySelector('[data-fx=plan]').click();
 assert.equal(d.querySelectorAll('.ip-review .fxrepos li').length,2);
 assert.doesNotMatch(d.querySelector('.ip-review').textContent,/QueryCommon/);
 assert.match(d.querySelector('.ip-review').textContent,/拟修改仓库\s+IncidentRCA/);
 assert.equal(d.querySelector('[data-fx=approve]').disabled,false);
});

test('失败后重新分析默认使用当前模块关联仓，沿用原分支和补充要求',async t=>{
 const {d,ticket,runs,refresh,submit,submitted}=await moduleTickets(t);
 runs.push({id:ticket.id,title:ticket.title,seq:'abcdef123456',repo:'OldRepo',branch:'main',note:'保持兼容',state:'失败',step:1,review:true});
 await refresh();
 d.querySelector('#ixrows [data-fx=detail]').click();
 d.querySelector('[data-fx=reanalyze]').click();
 assert.equal(d.querySelector('#fixForm [name=repo]'),null);
 await submit();
 assert.deepEqual(submitted,[{items:[{id:ticket.id,branch:'main',repositories:['ProbeWebsite','IncidentRCA','QueryCommon']}],note:'保持兼容',review:true}]);
});

test('MR 配置失败时问题单与任务详情均锁定目标分支，不提供重新分析',async t=>{
 const {d,ticket,runs,refresh}=await moduleTickets(t);
 runs.push({...failedMr,id:ticket.id,title:ticket.title,seq:'abcdef123456',repo:'Demo',branch:'main'});
 await refresh();
 assert.match(d.querySelector('#ixrows').textContent,/MR 配置失败/);
 d.querySelector('#ixrows [data-fx=detail]').click();
 assert.ok(d.querySelector('#ixrows .iv-locked'));
 assert.ok(d.querySelector('.it-info .iv-locked'));
 assert.equal(d.querySelector('[data-ix=target],[data-fx=reanalyze]'),null);
 assert.ok(d.querySelector('[data-action=apply-settings]'));
});

test('列表和看板低频读取 MR 自动核对进度，暂停后停止，旧任务仍可手动应用最新配置',async t=>{
 const {d,w,ticket,runs,refresh,click}=await moduleTickets(t);
 const run={...failedMr,id:ticket.id,title:ticket.title,seq:'abcdef123456',repo:'Demo',branch:'main',mrRecovery:{attempts:0,paused:false}};
 runs.push(run);
 const timers=[],timeout=w.setTimeout.bind(w);
 w.setTimeout=(fn,ms,...args)=>{
  if(ms===15000){timers.push(fn);return 0;}
  return timeout(fn,ms,...args);
 };
 await refresh();
 assert.equal(timers.length,1);
 d.querySelector('[data-mode=board]').click();
 d.querySelector('.iv-card [data-fx=detail]').click();
 assert.equal(d.querySelector('[data-action=retry]'),null);
 assert.match(d.querySelector('.issue-diagnostic dl').textContent,/使用当前仓库的人员配置/);
 run.mrRecovery={attempts:1,paused:false,lastError:'连接超时'};
 await timers.shift()();
 assert.equal(timers.length,1);
 assert.match(d.querySelector('.issue-diagnostic dl').textContent,/连接超时/);
 run.mrRecovery={attempts:3,paused:true,lastError:'权限不足'};
 await timers.shift()();
 assert.equal(timers.length,0);
 assert.match(d.querySelector('.issue-diagnostic dl').textContent,/已暂停.*3 \/ 3 次.*权限不足/);
 assert.ok(d.querySelector('[data-action=apply-settings]'));
 assert.equal(d.querySelector('[data-action=retry]'),null);
 click('close');
 run.state='已合入';run.step=5;delete run.mrRecovery;delete run.diagnostic;
 await refresh();
 assert.equal(d.querySelector('.iv-card .iv-tag').textContent,'已合入');
 assert.ok(d.querySelector('.iv-card .iv-locked'));
 assert.equal(d.querySelector('.iv-card-foot a').href,run.url);
});

test('默认使用原始列表，切换看板保留筛选、选中项和问题版本',async t=>{
 const {w,d,click,syncs}=await readyTicket(t);
 assert.equal(d.querySelector('[data-mode=list]').getAttribute('aria-pressed'),'true');
 assert.deepEqual([...d.querySelectorAll('.iv-wide th')].map(el=>el.textContent),
  ['问题单编码','问题标题','版本 / 目标分支','业务模块','问题类型','自动化状态','下一步']);
 assert.equal(d.querySelector('#iq-links-list').hidden,false);
 input(w,d.querySelector('#ixquery'),'OTDR');
 input(w,d.querySelector('#ixfilter'),'27B');
 d.querySelector('[data-state=ready]').click();
 d.querySelector('#ixcheckall').click();
 d.querySelector('[data-mode=board]').click();
 assert.equal(d.querySelectorAll('.iv-board > section').length,4);
 assert.equal(d.querySelectorAll('.iv-board [data-pick]:checked').length,1);
 assert.equal(d.querySelector('#ixbatch [data-fx=start]').disabled,false);
 assert.equal(d.querySelector('#ixquery').value,'OTDR');
 assert.equal(d.querySelector('#ixfilter').value,'27B');
 assert.equal(d.querySelector('#ixstate [aria-pressed=true]').dataset.state,'ready');
 assert.match(d.querySelector('.iv-card').textContent,/27B/);
 d.querySelector('[data-mode=list]').click();
 assert.equal(d.querySelector('#ixcheckall').checked,true);
 click('version');
 assert.match(d.querySelector('#ixdialog').textContent,/MAE-MIE V100R027C10/);
 click('close');
 d.querySelector('[data-state=mr]').click();
 assert.equal(d.querySelectorAll('[data-pick]').length,0);
 d.querySelector('[data-mode=board]').click();
 click('reset');assert.equal(d.querySelectorAll('.iv-card').length,1);
 assert.equal(d.querySelector('#ixbatch').hidden,true);
 assert.equal(syncs(),1);
});

test('目标分支可校验、持久保存和恢复，保留问题版本，开始分析沿用手动选择',async t=>{
 const {w,d,ticket,click}=await readyTicket(t);
 const original=w.fetch,changes=[];
 w.fetch=async(url,opt)=>{
  if(url!=='/api/issues/'+ticket.id+'/target')return original(url,opt);
  const body=JSON.parse(opt.body);
  changes.push([opt.method,body]);
  ticket.targetBranch=body.branch;
  return {ok:true,json:async()=>({id:ticket.id,targetBranch:body.branch})};
 };
 click('target');
 const form=d.querySelector('#iv-target-form');
 const set=branch=>input(w,form.elements.target,branch);
 const save=form.querySelector('[type=submit]');
 assert.equal(save.disabled,true);
 set('bad//branch');save.click();
 assert.ok(form.querySelector('[data-issue-copy]'));
 assert.equal(form.elements.target.getAttribute('aria-invalid'),'true');
 assert.equal(changes.length,0);
 set('release/27A');
 assert.equal(form.querySelector('#iv-source').textContent,'release/27A_w12345678_'+ticket.id);
 assert.equal(form.querySelector('[data-issue-copy]'),null);
 save.click();save.click();await pause();
 assert.deepEqual(changes,[['PUT',{branch:'release/27A'}]]);
 click('refresh');await pause();
 assert.match(d.querySelector('#ixrows .iv-version').textContent,/27B/);
 assert.match(d.querySelector('#ixrows .iv-target').textContent,/release\/27A/);
 d.querySelector('#ixrows [data-fx=start]').click();await pause();
 assert.equal(d.querySelector('#fixForm [name=branch]').value,'release/27A');
 click('close');click('target');click('restore-target');
 assert.equal(d.querySelector('#iv-target-form [name=target]').value,'master');
 d.querySelector('#iv-target-form [type=submit]').click();await pause();
 assert.deepEqual(changes.at(-1),['PUT',{branch:null}]);
 assert.match(d.querySelector('#ixrows .iv-target').textContent,/master/);
});

test('待审方案换分支时提交当前版本，只重新分析一次，正在执行的分支锁定',async t=>{
 const {w,d,ticket,click}=await readyTicket(t);
 const original=w.fetch,requests=[];
 const r={id:ticket.id,seq:'123abc456def',title:ticket.title,repo:'Demo',branch:'master',state:'待确认',step:1,review:true,
  plan:{version:3,cause:'原因',solution:'方案',files:[],evidence:[],baseSha:'1234567890'}};
 const runs=[r];
 w.fetch=async(url,opt)=>{
  if(url==='/api/issues/runs')return {ok:true,json:async()=>structuredClone({runs,username:'w12345678'})};
  if(url.startsWith('/api/issues/runs/')){
   requests.push([url,opt.method,JSON.parse(opt.body)]);
   const next={...r,seq:'789abc456def',branch:'release/R27',state:'分析中',plan:undefined};
   r.superseded=true;r.state='已中断';runs.unshift(next);
   return {ok:true,json:async()=>({ids:[next.seq]})};
  }
  return original(url,opt);
 };
 click('refresh');await pause();
 d.querySelector('#ixrows [data-fx=plan]').click();
 d.querySelector('.ip-review [data-ix=target]').click();
 const form=d.querySelector('#iv-target-form');
 input(w,form.elements.target,'release/R27');
 const confirm=form.querySelector('[type=submit]');
 assert.match(confirm.textContent,/重新分析/);
 assert.equal(requests.length,0);
 confirm.click();confirm.click();await pause();
 assert.deepEqual(requests,[['/api/issues/runs/'+r.seq+'/retarget','POST',{branch:'release/R27',version:3}]]);
 assert.equal(d.querySelector('[data-fx=approve]'),null);
 assert.match(d.querySelector('.it-view').textContent,/release\/R27/);
 assert.equal(d.querySelector('.it-view [data-ix=target]'),null);
 click('close');click('back');await pause();
 assert.equal(d.querySelector('#ixrows [data-ix=target]'),null);
 assert.ok(d.querySelector('#ixrows [data-ix=remove]').disabled);
 assert.match(d.querySelector('#ixrows .iv-locked').textContent,/release\/R27/);
});

test('解决任务按状态和仓库筛选，勾选只作用于可见项，侧栏前后切换',async t=>{
 const {d,w,data}=await runList(t,['UT 失败','执行中','已创建 MR']);
 d.querySelector('[data-fx=batch]').click();
 d.querySelector('#fxall').click();
 d.querySelector('[data-group=error]').click();
 assert.equal(d.querySelectorAll('#fxrows tr').length,1);
 assert.equal(d.querySelectorAll('[data-fxpick]:checked').length,1);
 d.querySelector('[data-group=all]').click();
 assert.equal(d.querySelectorAll('[data-fxpick]:checked').length,1);
 input(w,d.querySelector('#ir-query'),'demo');
 d.querySelector('[data-fx=detail]').click();
 d.querySelector('[aria-label=下一单]').click();
 assert.equal(d.querySelector('[data-fix-detail]').dataset.fixDetail,data.runs[1].seq);
 d.querySelector('[aria-label=上一单]').click();await pause();
 assert.equal(d.querySelector('[data-fix-detail]').dataset.fixDetail,data.runs[0].seq);
 d.querySelector('#ixdialog [data-ix=close]').click();
 input(w,d.querySelector('#ir-query'),'unrelated');
 assert.equal(d.querySelectorAll('[data-fxpick]').length,0);
 d.querySelector('[data-group=reset]').click();
 assert.equal(d.querySelectorAll('[data-fxpick]:checked').length,0);
});

test('另一窗口已发起任务时显示冲突诊断，旧分支表单不可再次提交',async t=>{
 const {d,w,click,ticket}=await readyTicket(t);
 const fetch=w.fetch;
 let count=0;
 w.fetch=async(url,opt)=>{
  if(!url.endsWith('/target'))return fetch(url,opt);
  count++;
  return {ok:false,status:409,json:async()=>({message:'任务状态或方案版本已改变，请刷新后重试'})};
 };
 click('target');
 const form=d.querySelector('#iv-target-form');
 input(w,form.elements.target,'release/R27');
 form.querySelector('[type=submit]').click();await pause();
 assert.equal(count,1);
 assert.ok(form.elements.target.disabled);
 assert.equal(form.querySelector('[type=submit]'),null);
 const report=form.querySelector('.issue-copy textarea').value;
 assert.ok(report.includes(ticket.id));
 assert.match(report,/HTTP_409/);
 assert.doesNotMatch(report,/w12345678/);
 assert.ok(report.includes('PUT'));
 assert.match(form.textContent,/核对任务/);
});

test('排查信息按任务加载，切换任务后忽略迟到响应，轮询保留脱敏编辑',async t=>{
 const {w,d,data,action,poll,writes}=await runList(t,['失败','失败']);
 const [first,second]=data.runs;
 const original=w.fetch,reads=[];
 let release;
 const response=title=>({ok:true,json:async()=>({input:{title,detail:'描述',images:{status:'已识别 1 张',notes:['图中报错']},note:'用户补充'}})});
 w.fetch=async(url,options)=>{
  if(!url.endsWith('/input'))return original(url,options);
  reads.push(url);assert.equal(options.method,'GET');
  if(url.endsWith(first.seq+'/input'))return new Promise(resolve=>{release=()=>resolve(response('过期标题'))});
  return response('当时的标题');
 };
 let copied;
 Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>{copied=text}}});
 action('detail');
 d.querySelector('[data-neighbor="'+second.seq+'"]').click();await pause();
 release();await pause();
 const box=d.querySelector('.issue-inputs'),editor=box.querySelector('textarea');
 const full=editor.value;
 assert.match(full,/当时的标题/);assert.match(full,/图中报错/);
 assert.ok(full.includes(second.seq)&&!full.includes(first.seq)&&!full.includes('过期标题'));
 box.querySelector('[data-issue-report-copy]').click();await pause();
 assert.equal(copied,full);
 box.querySelector('details').open=true;
 editor.value='已手动脱敏';editor.dispatchEvent(new w.Event('input',{bubbles:true}));editor.focus();
 second.superseded=true;await poll();
 assert.equal(d.activeElement,editor);
 assert.equal(d.querySelector('.issue-inputs details').open,true);
 d.querySelector('[data-issue-report-copy]').click();await pause();
 assert.equal(copied,'已手动脱敏');
 d.querySelector('[data-issue-report-reset]').click();
 assert.equal(editor.value,full);
 assert.deepEqual(reads,[first,second].map(r=>'/api/issues/runs/'+r.seq+'/input'));
 assert.deepEqual(writes,[]);
});

test('自动化状态保留当前任务入口，完整度提示缺项并直达同一单的信息初判，轮询同步更新',async t=>{
 const {w,d,ticket,runs,refresh}=await moduleTickets(t);
 runs.push({id:ticket.id,seq:'abcdef123456',title:ticket.title,state:'分析中',repo:'ProbeWebsite',branch:'master',step:1});
 const info=ticket.ai.category.result.信息初判={
  发生环境:{状态:'已提供'},发生时间:{状态:'未提供'},问题描述:{状态:'清晰'},
  复现条件:{状态:'已提供'},影响范围:{状态:'待核实'},详情文本:{状态:'部分清晰'},详情截图:{状态:'部分清晰'}
 };
 await refresh();
 const cell=()=>d.querySelector('#ixrows .iv-status').closest('td');
 const link=()=>cell().querySelector('button.iv-completeness[data-ix=result]');
 const summary=()=>d.querySelector('#ixdialog[open] [data-initial] .iv-completeness-summary');
 assert.equal(cell().querySelector('[data-ix=work]').textContent,'分析中');
 assert.equal(link().dataset.completeness,'error');
 assert.match(link().textContent,/43%/);
 assert.match(link().title,/发生时间.*未提供.*影响范围.*待核实.*详情截图.*部分清晰/s);
 link().click();
 assert.equal(d.querySelector('[data-ticket-view=result]').dataset.id,ticket.id);
 assert.match(summary().textContent,/43%.*3\/7/s);
 info.发生时间.状态='已提供';
 d.dispatchEvent(new w.Event('visibilitychange'));await pause();
 assert.equal(link().dataset.completeness,'warm');
 assert.match(link().textContent,/57%/);
 assert.doesNotMatch(link().title,/发生时间/);
 assert.match(summary().textContent,/57%.*4\/7/s);
});

test('识别结果依次展示信息初判、资料矛盾和补充建议，所有内容只作纯文本',async t=>{
 const {d,ticket,click}=await page(t,true);
 const unsafe='<img src=x onerror="alert(1)">';
 ticket.information={建议补充:['旧记录']};
 ticket.ai={category:{result:{分类:'功能单',信息初判:{
  发生环境:{状态:'已提供',说明:'详情 · 深圳实验室'},
  发生时间:{状态:'未提供',说明:'没有故障时间。'},
  问题描述:{状态:'清晰',说明:'已说明操作及预期曲线。'},
  复现条件:{状态:'已提供',说明:'执行探测后刷新结果。'},
  影响范围:{状态:'待核实',说明:'需确认受影响的端口。'},
  详情文本:{状态:unsafe,说明:unsafe},
  详情截图:{状态:'部分清晰',说明:'图 1 错误码模糊，图 2 识别失败。'},
  资料矛盾:['标题称所有端口，正文只提到端口 1。',unsafe],
  建议补充:['请确认发生时间。',unsafe]
 }}}};
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 click('view');
 assert.equal(d.querySelector('[data-initial]'),null);
 d.querySelector('#ixdialog .iv-tabs [data-ix=result]').click();
 const panel=d.querySelector('#ixdialog[open] [data-initial]');
 assert.match(panel.nextElementSibling.textContent,/业务模块/);
 assert.match(panel.textContent,/信息初判.*建议补充 2 项/s);
 assert.deepEqual([...panel.querySelectorAll('dt')].map(el=>el.textContent),['发生环境','发生时间','问题描述','复现条件','影响范围','详情文本','详情截图']);
 assert.deepEqual([...panel.querySelectorAll('dd b')].map(el=>el.textContent),['已提供','未提供','清晰','已提供','待核实',unsafe,'部分清晰']);
 assert.match(panel.textContent,/深圳实验室.*执行探测后刷新结果.*需确认受影响的端口.*图 1 错误码模糊.*图 2 识别失败/s);
 assert.match(panel.textContent,/资料待核实.*标题称所有端口，正文只提到端口 1。.*建议向提单人确认.*1\. 请确认发生时间。/s);
 assert.equal(panel.textContent.split(unsafe).length-1,4);
 assert.doesNotMatch(panel.textContent,/旧记录/);
 assert.equal(panel.querySelector('img,[onerror]'),null);
});

test('旧单使用后端提供的信息初判，未评估截图不显示为模糊，无建议时不显示补充提示',async t=>{
 const {d,ticket,click}=await page(t,true);
 ticket.ai={category:{result:{分类:'性能单'}}};
 ticket.information={详情截图:{状态:'未评估',说明:'已有摘要未注明清晰度。'},建议补充:[]};
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 click('result');
 const panel=d.querySelector('#ixdialog[open] [data-initial]');
 assert.match(panel.textContent,/详情截图.*未评估.*已有摘要未注明清晰度/s);
 assert.doesNotMatch(panel.textContent,/不清晰|资料待核实|建议补充|建议向提单人确认/);
});

test('发生环境支持添加后重新匹配、切换手动关联与恢复自动，选择项用纯文本且不预选其他环境',async t=>{
 const {w,d,ticket,assigned,click}=await page(t,false);
 ticket.information={发生环境:{状态:'未提供',说明:'未找到明确的故障环境。'},建议补充:['请确认问题发生时所用的环境。']};
 ticket.environmentLink={state:'missing'};assigned.push(ticket);
 const fetch=w.fetch,posts=[],items=[{id:1,name:'虚机<img>',type:'VM',version:'27B',host:'192.0.2.1'}];
 const automatic={state:'matched',id:2,name:'深圳实验室',type:'CONTAINER',match:'管理面地址'};
 w.fetch=async(url,opts)=>{
  if(url==='/api/issues/environments')return Response.json({items});
  if(url==='/api/issues/'+ticket.id+'/environment'){
   const body=JSON.parse(opts.body);
   posts.push(body);
   ticket.environmentLink=body.environmentId?{...items[0],state:'matched',match:'手动关联'}:automatic;
   return Response.json({environmentLink:ticket.environmentLink});
  }
  return fetch(url,opts);
 };
 click('refresh');await pause();click('result');await pause();
 const field=()=>d.querySelector('[data-environment-link]'),select=()=>field().querySelector('select');
 assert.equal(field().querySelector('a').getAttribute('href'),'/index.html?addEnvironment=1#/environments/container');
 assert.equal(select().value,'');
 assert.equal(field().querySelector('img'),null);
 items.push(automatic);ticket.environmentLink=automatic;
 click('rematch');await pause();
 assert.match(field().textContent,/已关联 · 深圳实验室.*按管理面地址匹配/s);
 assert.doesNotMatch(d.querySelector('[data-initial]').textContent,/未找到明确的故障环境|请确认问题发生时所用的环境/);
 assert.equal(posts.length,0);
 select().value='1';click('link-environment');click('link-environment');await pause();
 assert.equal(select().value,'1');assert.match(field().textContent,/虚机<img>.*手动关联/s);assert.equal(field().querySelector('img'),null);
 select().value='';click('link-environment');await pause();
 assert.deepEqual(posts,[{environmentId:1},{environmentId:null}]);
 assert.match(field().textContent,/已关联 · 深圳实验室/);
});

test('忽略写入成功后刷新失败不重复写入，保留本地分组和选择建议',async t=>{
 const {w,d,assigned,ticket,click}=await page(t,false);
 assigned.push(ticket);click('refresh');await pause();
 const fetch=w.fetch;let posts=0;
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/ignore'){posts++;return Response.json({ids:[ticket.id],ignored:true});}
  if(url==='/api/issues')throw Error('offline');
  return fetch(url,options);
 };
 const trigger=d.querySelector('#ixrows [data-ix=ignore]');trigger.click();trigger.click();await pause();
 assert.equal(posts,1);assert.equal(d.querySelector('#ixrows [data-row]'),null);
 assert.match(d.body.textContent,/操作已保存，列表刷新失败/);
 click('ignored');assert.match(d.querySelector('#ixrows [data-row]').textContent,/待处理/);
});

test('重新推断期间隐藏上次的信息初判和补充建议',async t=>{
 const {d,ticket,click}=await page(t,true,{stage:'category',batch:'sample',category:true});
 ticket.information={建议补充:['旧建议']};
 ticket.ai={category:{result:{分类:'功能单',信息初判:ticket.information}}};
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 assert.equal(d.querySelector('#ixrows .iv-completeness'),null);
 click('result');
 const drawer=d.querySelector('#ixdialog[open]');
 assert.match(drawer.textContent,/后台推断/);
 assert.equal(drawer.querySelector('[data-initial]'),null);
 assert.doesNotMatch(drawer.textContent,/旧建议/);
});

test('从解决任务打开当前问题详情，后台识图完成后轮询在原抽屉显示原图和摘要',async t=>{
 const {w,d,ticket,assigned,click,writes}=await page(t,false,{stage:'category',batch:'sample',category:true});
 ticket.hasScreenshots=true;assigned.push(ticket);
 const previous=w.fetch,reads=[];
 const run={id:ticket.id,seq:'bc1122334455',state:'失败',step:1,repo:'Demo',branch:'master',files:[]};
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/runs')return Response.json({runs:[run]});
  reads.push(url);
  return previous(url,options);
 };
 click('refresh');await pause();
 d.querySelector('[data-fx=runs]').click();await pause();
 d.querySelector('#fxrows [data-ix=view]').click();
 const drawer=d.querySelector('#ixdialog[open]');
 assert.equal(drawer.querySelector('[data-ticket-view=view]').dataset.id,ticket.id);
 assert.equal(drawer.querySelector('[data-shot]'),null);
 const previewId='941bfbdc-c31a-417b-b62a-80e3eb7841f1';
 ticket.job.stage='done';ticket.job.category=false;
 ticket.ai={images:{status:'已识别 1 张',notes:['检测结果为空'],items:[{state:'recognized',previewId}]}};
 reads.length=0;
 d.dispatchEvent(new w.Event('visibilitychange'));await pause();
 assert.deepEqual(reads,['/api/issues']);
 assert.equal(drawer,d.querySelector('#ixdialog[open]'));
 assert.match(drawer.textContent,/检测结果为空/);
 assert.equal(drawer.querySelector('[data-shot] img').getAttribute('src'),'/api/issues/'+ticket.id+'/screenshots/'+previewId);
 assert.deepEqual(writes,[]);
});

function openShot(button){
 const d=button.ownerDocument,w=d.defaultView;
 w.ResizeObserver=class {observe(){} disconnect(){}};
 button.focus();button.click();
 const viewer=d.querySelector('dialog.ix-viewer[open]'),frame=viewer.querySelector('.ix-frame');
 const lens=key=>viewer.querySelector('[data-lens="'+key+'"]');
 const image=()=>frame.querySelector('img');
 // JSDOM 不解码图片也不计算布局，显式模拟画布和原图的像素尺寸。
 Object.defineProperties(frame,{clientWidth:{value:800},clientHeight:{value:400}});
 function loaded(img=image()){
  Object.defineProperties(img,{
   naturalWidth:{value:1200},naturalHeight:{value:800},
   width:{get:()=>parseInt(img.style.width)||1200},height:{get:()=>img.width*2/3}
  });
  img.dispatchEvent(new w.Event('load'));
 }
 function key(key,options={}){
  const event=new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options});
  frame.dispatchEvent(event);
  return event.defaultPrevented;
 }
 function close(){
  lens('close').click();assert.equal(viewer.open,false);
  viewer.dispatchEvent(new w.Event('close'));
  assert.equal(viewer.isConnected,false);
  assert.equal(d.activeElement,button);
  assert.ok(d.querySelector('#ixdialog[open]'));
 }
 return {viewer,frame,lens,image,loaded,key,close};
}

test('原图加载后以 100% 显示，适应窗口等比缩放，按钮与键盘缩放均可复原',async t=>{
 const {d,ticket,click,assigned}=await page(t,false);
 ticket.ai={images:{status:'已识别 1 张',notes:['设备状态'],items:[
  {state:'recognized',previewId:'941bfbdc-c31a-417b-b62a-80e3eb7841f1'}
 ]}};
 assigned.push(ticket);click('refresh');await pause();click('view');
 const {lens,image,frame,loaded,key,close}=openShot(d.querySelector('#ixdialog [data-shot]'));
 assert.equal(d.activeElement,frame);
 assert.ok(lens('prev').hidden&&lens('next').hidden);
 for(const name of ['percent','fit','in','out'])assert.ok(lens(name).disabled,name);
 loaded();
 const size=(percent,width)=>{
  assert.equal(lens('percent').textContent,percent+'%');
  assert.equal(image().style.width,width+'px');
 };
 size(100,1200);
 lens('fit').click();size(50,600);assert.equal(lens('fit').textContent,'实际大小');
 lens('fit').click();size(100,1200);assert.equal(lens('fit').textContent,'适应窗口');
 lens('in').click();size(125,1500);
 lens('out').click();size(100,1200);
 assert.equal(key('+',{ctrlKey:true}),false);size(100,1200);
 assert.ok(key('-'));size(80,960);
 assert.ok(key('0'));size(100,1200);
 assert.ok(key('+'));size(125,1500);
 lens('percent').click();size(100,1200);
 for(let i=0;i<10;i++)lens('in').click();
 size(400,4800);assert.ok(lens('in').disabled);
 for(let i=0;i<20;i++)lens('out').click();
 size(10,120);assert.ok(lens('out').disabled);
 close();
});

test('原图切换跳过无图项并保留截图序号，快切迟到的加载和错误不影响新图',async t=>{
 const {w,d,ticket,click,assigned}=await page(t,false);
 ticket.ai={images:{status:'已识别 1 张 · 已跳过 1 张 · 识别失败 1 张',notes:['设备状态'],items:[
  {state:'recognized',previewId:'941bfbdc-c31a-417b-b62a-80e3eb7841f1'},
  {state:'skipped',reason:'无法解码'},
  {state:'failed',reason:'模型超时',previewId:'61465a27-5054-4560-915c-ef4643667a92'}
 ]}};
 assigned.push(ticket);click('refresh');await pause();click('view');
 const buttons=d.querySelectorAll('#ixdialog [data-shot]');
 assert.equal(buttons.length,2);
 const {viewer,frame,lens,image,loaded,key,close}=openShot(buttons[1]);
 const last=image();
 assert.equal(last.src,buttons[1].querySelector('img').src);
 assert.match(viewer.querySelector('header').textContent,/截图\s*3\s*\/\s*3/);
 assert.ok(lens('next').disabled&&!lens('prev').disabled);
 assert.ok(key('ArrowLeft'));
 const first=image();
 assert.equal(first.src,buttons[0].querySelector('img').src);
 assert.match(viewer.querySelector('header').textContent,/截图\s*1\s*\/\s*3/);
 assert.ok(lens('prev').disabled&&!lens('next').disabled);
 loaded(last);assert.ok(lens('in').disabled);
 loaded();lens('in').click();assert.equal(lens('percent').textContent,'125%');
 assert.ok(key('ArrowRight'));
 assert.equal(d.activeElement,frame);
 const current=image();loaded();
 assert.equal(current.src,last.src);
 assert.equal(lens('percent').textContent,'100%');
 first.dispatchEvent(new w.Event('error'));
 assert.equal(image(),current);
 assert.equal(frame.querySelector('[role=alert]'),null);
 lens('prev').click();image().dispatchEvent(new w.Event('error'));
 assert.equal(frame.querySelector('[role=alert]').textContent,'原图加载失败');
 assert.ok(lens('fit').disabled);
 lens('next').click();loaded();
 assert.equal(image().src,last.src);assert.equal(lens('in').disabled,false);
 assert.equal(frame.querySelector('[role=alert]'),null);
 close();
});

test('当前原图加载失败保留抽屉，解决任务的原图预览仅使用历史快照',async t=>{
 const {w,d,ticket,click}=await page(t,true);
 const previewId='941bfbdc-c31a-417b-b62a-80e3eb7841f1';
 ticket.ai={images:{status:'识别失败 1 张',notes:[],items:[{state:'failed',previewId,reason:'模型超时'}]}};
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 click('view');
 const drawer=d.querySelector('#ixdialog[open]'),thumb=drawer.querySelector('[data-shot] img');
 assert.equal(drawer.querySelector('.ix-shot-text').textContent,'模型超时');
 assert.equal(thumb.getAttribute('src'),'/api/issues/'+ticket.id+'/screenshots/'+previewId);
 const {viewer,image,lens,close}=openShot(thumb.closest('[data-shot]'));
 assert.equal(image().src,thumb.src);
 image().dispatchEvent(new w.Event('error'));
 assert.equal(viewer.querySelector('[role=alert]').textContent,'原图加载失败');
 assert.ok(lens('in').disabled);
 close();
 thumb.dispatchEvent(new w.Event('error'));
 assert.equal(drawer.querySelector('[data-shot]'),null);
 assert.match(drawer.querySelector('.ix-shot').textContent,/模型超时.*原图加载失败/);
 click('close');
 const previous=w.fetch,seq='bc1122334455',historic='61465a27-5054-4560-915c-ef4643667a92';
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/runs')return {ok:true,json:async()=>({runs:[{id:ticket.id,seq,state:'失败',step:1,repo:'Demo',branch:'master',files:[]}]})};
  if(url.endsWith(seq+'/input'))return {ok:true,json:async()=>({input:{title:'分析时的标题',
   images:{status:'已识别 1 张',notes:['历史截图'],items:[{state:'recognized',previewId:historic}]}}})};
  return previous(url,options);
 };
 d.querySelector('[data-fx=runs]').click();await pause();
 d.querySelector('#fxrows [data-fx=detail]').click();await pause();
 const box=d.querySelector('.issue-inputs');
 assert.equal(box.querySelector('.ix-shot-text').textContent,'历史截图');
 assert.equal(box.querySelector('[data-shot] img').getAttribute('src'),'/api/issues/'+ticket.id+'/screenshots/'+historic);
 assert.doesNotMatch(box.textContent,/模型超时/);
 const past=openShot(box.querySelector('[data-shot]'));
 past.loaded();past.key('ArrowRight');
 assert.equal(past.image().src,box.querySelector('[data-shot] img').src);
 assert.notEqual(past.image().src,thumb.src);
 assert.ok(past.lens('prev').hidden&&past.lens('next').hidden);
 past.close();
});

test('读取失败允许手动重试，旧任务只回填当前单据的描述和截图并注明来源',async t=>{
 const {w,d,ticket,click}=await page(t,true);
 ticket.detail='目前的描述';ticket.ai={images:{notes:['新截图摘要'],status:'已识别 1 张'}};
 click('fetch');d.querySelector('#ixids').value=ticket.id;click('go');await pause();
 const previous=w.fetch;
 const run={id:ticket.id,seq:'ba9876543210',state:'失败',step:1,review:true,title:'原任务标题',note:'原要求',branch:'master',repo:'Demo',files:[]};
 let reads=0;
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/runs')return {ok:true,json:async()=>({runs:[run]})};
  if(url.endsWith('/input')){
   if(++reads===1)throw Error('本机连接中断');
   return {ok:true,json:async()=>({input:null})};
  }
  return previous(url,options);
 };
 d.querySelector('[data-fx=runs]').click();await pause();
 d.querySelector('[data-fx=detail]').click();await pause();
 assert.equal(d.querySelector('.issue-inputs'),null);
 assert.ok(d.querySelector('[data-issue-copy]'));
 d.querySelector('[data-input-reload]').click();await pause();
 const report=d.querySelector('.issue-inputs textarea').value;
 for(const expected of ['原任务标题','原要求','目前的描述','新截图摘要','来自当前单据'])assert.ok(report.includes(expected),expected);
 assert.ok(!report.includes(ticket.title));
 d.querySelector('#ixdialog [data-pi=zoom]').click();
 const wide=d.querySelector('#ixdialog [data-pi-wide]');
 assert.doesNotMatch(wide.querySelector('.iq-pi-context')?.textContent||'',/目前的描述|新截图摘要|OTDR/);
 assert.equal(wide.querySelector('[data-ev-preview]'),null);
 assert.equal(reads,2);
});

test('分析中编辑复制稿时保留原稿，恢复原文会包含刚刚出现的失败诊断',async t=>{
 const {w,d,action,data,poll}=await runList(t,['分析中']);
 const original=w.fetch;
 w.fetch=async(url,options)=>url.endsWith('/input')?
  {ok:true,json:async()=>({input:{title:'原始标题',detail:'问题内容',note:''}})}:original(url,options);
 action('detail');await pause();
 const field=d.querySelector('.issue-inputs textarea');
 field.value='保留编辑稿';field.dispatchEvent(new w.Event('input',{bubbles:true}));
 Object.assign(data.runs[0],{state:'失败',step:1,review:true,diagnostic:{stage:'只读分析',code:'ANALYSIS_FAILED'}});
 await poll();
 assert.equal(d.querySelector('.issue-inputs textarea').value,'保留编辑稿');
 d.querySelector('[data-issue-report-reset]').click();await pause();
 const current=d.querySelector('.issue-inputs textarea').value;
 assert.match(current,/ANALYSIS_FAILED/);
 assert.match(current,/原始标题/);
});

test('解决任务每单显示最新记录，异常类型、任务编号和批量删除按可见项联动',async t=>{
 const {w,d,ticket,runs,refresh}=await moduleTickets(t);
 const run={id:ticket.id,seq:'cd0000000002',title:ticket.title,repo:'Demo',branch:'master',state:'失败',step:1,diagnostic:{code:'ANALYSIS_FAILED'}};
 runs.push(run,{...run,seq:'cd0000000001',superseded:true},{...run,id:'DTS20001',seq:'ef0000000001',state:'待核对',step:4});
 await refresh();d.querySelector('[data-fx=runs]').click();await pause();
 assert.equal(d.querySelectorAll('#fxrows tr').length,2);
 assert.match(d.querySelector('#fxrows [data-ix=records]').textContent,/历史 1 次/);
 d.querySelector('[data-group=error]').click();
 const select=d.querySelector('#ir-failure');
 assert.equal(select.hidden,false);
 select.value='verify';select.dispatchEvent(new w.Event('change',{bubbles:true}));
 assert.equal(d.querySelectorAll('#fxrows tr').length,1);
 d.querySelector('[data-fx=batch]').click();
 assert.equal(d.querySelector('#fxall').disabled,true);
 d.querySelector('[data-group=all]').click();
 assert.equal(select.hidden,true);assert.equal(select.value,'');
 input(w,d.querySelector('#ir-query'),run.seq);
 assert.equal(d.querySelectorAll('#fxrows tr').length,1);
 d.querySelector('#fxall').click();
 assert.equal(d.querySelector('[data-fxpick]:checked').dataset.fxpick,run.seq);
 d.querySelector('[data-fx=batch]').click();
 assert.equal(d.querySelectorAll('[data-fxpick]:checked').length,0);
});

test('批量分析限定本次任务，逐单审阅仅批准当前方案，返回后保留问题单搜索条件',async t=>{
 const {w,d,items,runs,ticket,refresh,submit}=await moduleTickets(t);
 items.push({...ticket,id:'DTS987654',title:'OTDR 第二单'});
 const plan={version:1,cause:'原因',solution:'修复',files:['Demo.java'],evidence:[],baseSha:'1234567890'};
 const run={seq:'ee0000000001',repo:'ProbeWebsite',branch:'master',step:1,state:'待确认',review:true,plan};
 runs.push({...run,id:'DTS77777',title:'历史遗留任务'});
 const original=w.fetch,approvals=[];
 w.fetch=async(url,options)=>{
  if(url==='/api/issues/runs'&&options.method==='POST'){
   const started=JSON.parse(options.body).items.map(({id},i)=>({...run,id,title:items.find(item=>item.id===id).title,seq:'aa000000000'+i}));
   runs.unshift(...started);
   return {ok:true,json:async()=>({ids:started.map(r=>r.seq)})};
  }
  if(url.endsWith('/approve')){
   const r=runs.find(r=>url.includes(r.seq));
   approvals.push([r.id,JSON.parse(options.body)]);r.state='执行中';
   return {ok:true,json:async()=>({ids:[r.seq]})};
  }
  return original(url,options);
 };
 await refresh();input(w,d.querySelector('#ixquery'),'OTDR');
 d.querySelector('#ixcheckall').click();d.querySelector('#ixbatch [data-fx=start]').click();await pause();
 await submit();
 assert.equal(w.location.hash,'#/runs');
 assert.equal(d.querySelectorAll('#fxrows tr').length,2);
 assert.doesNotMatch(d.querySelector('#fxrows').textContent,/历史遗留任务/);
 d.querySelector('#fxrows [data-fx=plan]').click();
 const next=d.querySelector('[data-fx=approve-next]');next.click();next.click();await pause();
 assert.deepEqual(approvals,[[ticket.id,{version:1}]]);
 assert.match(d.querySelector('.ip-review #ixhead').textContent,/第二单/);
 d.querySelector('[data-fx=leave-plan]').click();await pause();
 d.querySelector('[data-fx=analysis]').click();
 assert.equal(d.querySelectorAll('#fxrows tr').length,3);
 d.querySelector('.kc-heading [data-ix=back]').click();await pause();
 assert.equal(d.querySelector('#ixquery').value,'OTDR');
 assert.equal(d.querySelectorAll('[data-pick]:checked').length,0);
});

test('在研版本变更导致建议分支变化时不能直接批准，先核对新分支',async t=>{
 const {d,ticket,runs,refresh}=await moduleTickets(t);
 runs.push({id:ticket.id,seq:'cd0000000001',title:ticket.title,repo:'ProbeWebsite',branch:'release/27B',suggestedBranch:'release/27B',state:'待确认',step:1,review:true,
  plan:{version:1,baseSha:'1234567890',cause:'原因',solution:'方案',files:[],evidence:[]}});
 await refresh();d.querySelector('#ixrows [data-fx=plan]').click();
 assert.equal(d.querySelector('[data-fx=approve]'),null);
 assert.match(d.querySelector('#ip-alert').textContent,/在研版本.*master/);
 d.querySelector('[data-fx=check-target]').click();
 assert.equal(d.querySelector('#iv-target-form [name=target]').value,'master');
 assert.equal(d.querySelector('#iv-target-form [type=submit]').disabled,false);
});

test('历史任务可以切回当前方案，展示人工修正的类型并隐藏已过期的模型依据',async t=>{
 const {w,d,ticket,runs,refresh}=await moduleTickets(t);
 ticket.manual={category:'性能单'};
 ticket.ai.category.result.分析依据=['旧分类依据'];
 const run={id:ticket.id,seq:'ab0000000002',title:ticket.title,repo:'ProbeWebsite',branch:'master',state:'待确认',step:1,review:true,
  plan:{version:1,baseSha:'1234567890',cause:'原因',solution:'方案',files:[],evidence:[]}};
 runs.push(run,{...run,seq:'ab0000000001',state:'已中断',superseded:true,message:'Pi 定位并生成修改',
  diagnostic:{at:'2026-12-15T01:23:17Z',stage:'Pi 分析',reason:'请检查 Pi CLI 的登录状态'}});
 await refresh();
 d.querySelector('[data-fx=runs]').click();await pause();
 input(w,d.querySelector('#ir-query'),'ProbeWebsite');
 d.querySelector('#fxrows [data-ix=records]').click();
 assert.equal(d.querySelectorAll('.iv-record').length,2);
 assert.match(d.querySelector('.iv-record[data-seq="ab0000000001"]').textContent,/Agent 定位并生成修改/);
 assert.match(d.querySelector('.iv-log').textContent,/Agent 分析 · 请检查 Agent 的登录状态/);
 d.querySelector('.iv-record[data-seq="ab0000000001"]').click();
 assert.equal(d.querySelector('[data-fix-detail]').dataset.fixDetail,'ab0000000001');
 const tab=key=>d.querySelector('.iv-tabs [data-ix='+key+']').click();
 tab('work');
 assert.match(d.querySelector('.ip-review').textContent,/性能单（手动修正）/);
 assert.doesNotMatch(d.querySelector('.ip-review').textContent,/旧分类依据|功能单/);
 tab('view');
 assert.equal(d.querySelector('[data-ticket-view]').dataset.ticketView,'view');
 tab('result');
 assert.match(d.querySelector('#ixdialog').textContent,/性能单/);
 tab('work');
 assert.match(d.querySelector('.ip-controls').textContent,/ab0000000002/);
 d.querySelector('[data-fx=leave-plan]').click();await pause();
 assert.equal(d.querySelector('#ir-query').value,'ProbeWebsite');
});

test('识别配置变更后核对范围并重新分析，旧方案不能直接批准，同一分支可继续使用',async t=>{
 const {w,d,ticket,items,runs,refresh,submit}=await moduleTickets(t);
 const run={id:ticket.id,seq:'ac0000000001',title:ticket.title,repo:'ProbeWebsite',branch:'master',state:'待确认',step:1,review:true,
  recognitionStamp:'before',plan:{version:2,baseSha:'1234567890',cause:'原因',solution:'方案',files:[],evidence:[]}};
 runs.push(run);
 const original=w.fetch,posts=[];
 w.fetch=async(url,options)=>{
  if(url==='/api/issues')return {ok:true,json:async()=>structuredClone({...inbox(items),modules:1,recognitionStamp:'after'})};
  if(url==='/api/issues/analysis/preview'){
   assert.equal(JSON.parse(options.body).id,ticket.id);
   return {ok:true,json:async()=>({repositoryEnabled:true,services:[],available:[]})};
  }
  if(options.method==='POST'){
   posts.push([url,JSON.parse(options.body)]);
   return {ok:true,json:async()=>({ids:['ab0000000002']})};
  }
  return original(url,options);
 };
 await refresh();
 d.querySelector('#ixrows [data-fx=plan]').click();
 assert.equal(d.querySelector('[data-fx=approve]'),null);
 assert.match(d.querySelector('#ip-alert').textContent,/识别配置已变更/);
 d.querySelector('[data-fx=replace-plan]').click();
 assert.match(d.querySelector('#fixForm').textContent,/原方案 V2 将失效/);
 assert.equal(posts.length,0);
 await submit();
 assert.deepEqual(posts,[['/api/issues/runs/'+run.seq+'/reanalyze',{version:2,item:{id:ticket.id,branch:'master',
  repositories:['ProbeWebsite','IncidentRCA','QueryCommon']},note:''}]]);
});

test('后台采集可关闭重开，监控进度不重复读取输入，同状态采集结束也重取摘要',async t=>{
 const {w,d,runs,open,get,poll,sources}=await discussionPage(t,{state:'排队中',turns:[]});
 const run=runs[0],original=w.fetch,jobId='3b81fe08-a70a-4402-9462-3151713d9049';
 delete run.discussion;
 const items=[{service:'Probe <img src=x>',state:'queued'},{service:'Web',state:'queued'}];
 run.workspaceVersion=2;
 run.osmu={items,pending:true};
 let reads=0;
 w.fetch=async(url,opts)=>{
  if(!url.endsWith('/input'))return original(url,opts);
  reads++;
  const input={title:run.title,detail:'描述',collection:run.osmu.pending?{source:'osmu',reason:'unknown'}:
   {source:'osmu',included:true,items:items.map(item=>({...item,included:item.state==='downloaded'}))}};
  return Response.json({input});
 };
 await poll();await open();
 assert.match(d.querySelector('#fxrows').textContent,/采集日志 0 \/ 2.*等待采集/s);
 assert.equal(get('.ia-report').dataset.outcome,'running');
 assert.equal(get('.ia-report img'),null);
 assert.equal(get('.ia-report a'),null);
 assert.equal(get('.iq-pi-status').textContent,'等待日志');
 get('.iq-actions [data-ix=close]').click();await pause();
 assert.equal(d.querySelector('#ixdialog[open]'),null);
 assert.ok(sources[0].closed);
 run.osmu.jobId=jobId;run.osmu.queued=true;run.osmu.environment='容器 <img src=x>';
 await poll();await open();
 assert.match(d.querySelector('#fxrows').textContent,/采集日志 0 \/ 2.*等待采集/s);
 assert.equal(get('.iq-head .iv-tag').textContent,'等待采集');
 assert.equal(get('.ia-report a').getAttribute('href'),'/?osmuJob='+jobId+'#/container/logs');
 run.osmu.queued=false;items[0].state='running';
 await poll();
 assert.equal(get('.iq-head .iv-tag').textContent,'采集中');
 assert.match(get('.ia-report').textContent,/采集中.*等待采集/s);
 items[0].state='downloaded';items[1].state='authorization';
 await poll();
 assert.equal(reads,2);
 assert.equal(get('.ia-report progress').value,1);
 assert.match(get('.ia-report').textContent,/已处理 1 \/ 2.*等待授权/s);
 items[1].state='failed';run.osmu.pending=false;
 await poll();
 assert.equal(reads,3);
 assert.equal(d.querySelectorAll('.ia-report').length,1);
 assert.equal(get('.ia-report').dataset.outcome,'partial');
 assert.match(get('.ia-report').textContent,/已附 1 \/ 2.*采集失败.*logs\//s);
 assert.equal(get('.ia-report img'),null);
 assert.equal(get('.ia-report a').getAttribute('href'),'/?osmuJob='+jobId+'#/container/logs');
 delete run.osmu;
 await poll();
 assert.equal(get('.ia-report a'),null);
 assert.equal(get('.ia-report').dataset.outcome,'partial');
 runs.length=0;await poll();
 assert.equal(d.querySelector('#ixdialog[open]'),null);assert.ok(sources.at(-1).closed);
});

test('后台采完才选一个产品，重开可选，连点只提交一次并刷新已选摘要',async t=>{
 const {w,d,runs,open,get,poll}=await discussionPage(t,{state:'排队中',turns:[]});
 const run=runs[0],original=w.fetch,jobId='3b81fe08-a70a-4402-9462-3151713d9049';
 const items=[{service:'Demo',state:'running'}],writes=[],response=Promise.withResolvers();
 run.discussion={canStop:false,canSend:false,turn:0};
 run.osmu={jobId,items,pending:true};
 w.fetch=async(url,opts)=>{
  if(url.endsWith('/input'))return Response.json({input:{title:run.title,detail:'描述',collection:
   run.osmu.pending?{source:'osmu',reason:'unknown'}:{source:'osmu',included:true,product:run.osmu.product,items:[{...items[0],included:true}]}}});
  if(url.endsWith('/product')){
   writes.push([url,opts.method,JSON.parse(opts.body)]);
   await response.promise;
   return Response.json({id:jobId,product:run.osmu.product});
  }
  return original(url,opts);
 };
 await poll();await open();
 assert.equal(get('[data-log-product]'),null);
 assert.match(get('.iq-pi-working').textContent,/多个产品的日志将分别保存.*分析仅使用所选产品的日志资料/);
 items[0].state='downloaded';
 run.osmu.products=['MAE-1','MAE-2'];run.discussion.canStop=true;
 await poll();
 assert.match(d.querySelector('#fxrows').textContent,/已采集 2 个产品.*待选择日志产品/s);
 assert.equal(get('.iq-head .iv-tag').textContent,'待选择日志产品');
 assert.equal(get('.iq-pi-status').textContent,'待选择日志产品');
 assert.match(get('.ia-report [role=status]').textContent,/请选择一个.*递归解压该产品各服务的日志包/);
 assert.equal(get('.ia-report a'),null);
 get('.iq-actions [data-ix=close]').click();await pause();await open();
 assert.deepEqual([...d.querySelectorAll('[data-log-product]')].map(btn=>btn.textContent),run.osmu.products);
 assert.deepEqual(writes,[]);
 get('[data-log-product="MAE-2"]').click();get('[data-log-product="MAE-1"]').click();
 assert.deepEqual(writes,[['/api/osmu/jobs/'+jobId+'/product','POST',{seq:run.seq,product:'MAE-2'}]]);
 assert.equal(get('[data-log-product]:enabled'),null);
 run.osmu={jobId,items,product:'MAE-2',pending:false};
 response.resolve();
 await t.waitFor(()=>assert.match(get('.ia-report').textContent,/MAE-2.*已附 1 \/ 1/));
 assert.equal(get('[data-log-product]'),null);
 assert.doesNotMatch(get('.ia-report').textContent,/MAE-1/);
 assert.equal(writes.length,1);
});

test('选择日志产品响应丢失只刷新，不重发，按服务端结果继续',async t=>{
 const {w,runs,open,get,poll}=await discussionPage(t,{state:'排队中',turns:[]});
 const run=runs[0],original=w.fetch,jobId='3b81fe08-a70a-4402-9462-3151713d9049';
 let posts=0;
 run.osmu={jobId,items:[{service:'Demo',state:'downloaded'}],pending:true,products:['A','B']};
 w.fetch=async(url,opts)=>{
  if(url.endsWith('/product')){
   posts++;run.osmu={jobId,items:run.osmu.items,pending:false,product:'A'};run.state='分析中';
   throw Error('连接中断');
  }
  return original(url,opts);
 };
 await poll();await open();
 get('[data-log-product="A"]').click();
 await t.waitFor(()=>assert.equal(get('[data-log-product]'),null));
 assert.equal(get('.iq-head .iv-tag').textContent,'分析中');
 assert.equal(posts,1);
});

test('日志结果随本次分析输入展示，轮询、方案审阅和调整保留逐服务展开状态',async t=>{
 const {w,d,runs,open,get,poll}=await discussionPage(t,{state:'分析中',turns:[]});
 const run=runs[0],original=w.fetch,reads=[];
 delete run.discussion;
 await poll();
 const input={title:'原始标题',detail:'分析描述',collection:{source:'osmu',included:true,items:[
  {service:'查询 <img src=x>',state:'downloaded',included:true},
  {service:'导出',state:'downloaded',included:false},
  {service:'前端',state:'skipped',included:false},
  {service:'同步',state:'failed',included:false}
 ]}};
 w.fetch=async(url,options)=>{
  if(!url.endsWith('/input'))return original(url,options);
  reads.push(url);
  return Response.json({input});
 };
 await open();
 const report=()=>d.querySelector('.iq-primary>.ia-report:first-child');
 assert.equal(report().dataset.outcome,'partial');
 assert.match(report().querySelector('summary').textContent,/部分成功.*已附 1 \/ 4 个服务的摘要/);
 assert.equal(report().querySelector('img'),null);
 assert.deepEqual([...report().querySelectorAll('li span')].map(el=>el.textContent),['已采集 · 已附摘要','已采集 · 未附摘要','已跳过','采集失败']);
 report().querySelector('summary').click();
 await poll();
 assert.ok(report().open);
 assert.equal(reads.length,1);
 Object.assign(run,{state:'待确认',step:1,plan:{version:1,baseSha:'1234567890',cause:'原因',solution:'修复',files:['Demo.java'],evidence:[]}});
 await poll();await pause();
 assert.ok(report().closest('.ip-review'));
 assert.ok(report().open);
 get('[data-fx=adjust]').click();
 assert.ok(report().open);
 get('[data-fx=cancel-adjust]').click();
 assert.ok(report().open);
 assert.equal(d.querySelectorAll('.ia-report').length,1);
 assert.equal(reads.length,2);
});

test('日志结果区分上传、本次未使用、采集中断、缺少条件与历史记录，未收到快照不推断成败',async t=>{
 const {w,d,action,click}=await runList(t,['失败']);
 const original=w.fetch;
 let input;
 w.fetch=async(url,options)=>url.endsWith('/input')?Response.json({input}):original(url,options);
 for(const [collection,label] of [
  [{source:'upload',included:true,files:3,skipped:0},/本地日志 · 上传成功.*3 个文件.*已附统计摘要/],
  [{source:'upload',included:true,files:2,skipped:1},/部分成功.*已处理 2 个文件.*跳过 1 个/],
  [{source:'osmu',included:false,reason:'time'},/已跳过.*采集时段/],
  [{source:'osmu',included:false,reason:'unknown'},/未确认.*不含日志/],
  [{source:'osmu',included:false,reason:'interrupted',items:[{state:'failed'}]},/已中断.*不含日志/],
  [{source:'osmu',included:false,items:[{state:'failed'}]},/采集 · 失败.*不含日志/],
  [{source:'osmu',included:false,items:[{state:'skipped'}]},/已跳过.*不含日志/],
  [{source:'osmu',included:false,items:[{state:'downloaded'}]},/已采集.*不含日志/],
  [{source:'osmu',included:true,items:[{state:'downloaded',included:true}]},/采集 · 成功.*1 \/ 1/],
  [{source:'gateway',included:true},/已附日志网关摘要/],
  [null,null]
 ]){
  input=collection?{collection}:null;
  action('detail');await pause();
  const report=d.querySelector('.ia-report');
  if(label)assert.match(report.textContent,label);
  else assert.equal(report,null);
  click('close');
 }
 input={materials:{repositories:[],knowledge:[],log:{service:'服务',environment:'测试',summary:'统计',minutes:5}}};
 action('detail');await pause();
 assert.equal(d.querySelector('.ia-report').textContent,'服务日志已附日志摘要');
});

test('处理问题按本单勾选 Skill，可恢复默认或全部取消，更换目标分支不丢失本单临时选择',async t=>{
 const {w,d,ticket,refresh,submitted,submit}=await moduleTickets(t);
 const original=w.fetch;
 const skills=[
  {id:'auto',title:'通用指导',version:'1.0',origin:'全局默认'},
  {id:'module',title:'探测排查',version:'1.1',origin:'模块默认'},
  {id:'manual',title:'查看 <img src=x>',desc:'<script>不执行</script>',version:'1.0',origin:'本单指定'}
 ];
 w.fetch=(url,opts)=>url==='/api/issues/analysis/preview'?Response.json({moduleName:'探测',skills}):original(url,opts);
 await refresh();
 d.querySelector('[data-row="'+ticket.id+'"] .iv-ticket-title').click();
 switchIssueTab(d,'work');
 await pause();
 const $=sel=>d.querySelector(sel);
 const selected=()=>[...d.querySelectorAll('[data-skill-id]:checked')].map(el=>el.dataset.skillId);
 assert.deepEqual(selected(),['auto','module']);
 assert.equal($('[data-skill-id=manual]'),null);
 $('[data-skill-id=auto]').click();$('[data-skill-id=module]').click();
 assert.deepEqual(selected(),[]);
 $('[data-restore-skills]').click();assert.deepEqual(selected(),['auto','module']);
 $('[data-skill-id=auto]').click();
 $('[data-add-skills]').click();
 const more=$('dialog.ia-skill-dialog[open]');
 assert.ok(more);
 assert.equal(more.querySelector('img,script'),null);
 more.querySelector('[value=manual]').click();more.querySelector('.primary').click();
 assert.deepEqual(selected(),['module','manual']);
 input(w,$('#fixForm [name=branch]'),'release/27B');
 await new Promise(resolve=>setTimeout(resolve,350));
 assert.deepEqual(selected(),['module','manual']);
 // Disabling the manual Skill elsewhere must not leave an invisible ID on submission.
 skills.pop();
 input(w,$('#fixForm [name=branch]'),'release/27C');
 await new Promise(resolve=>setTimeout(resolve,350));
 assert.deepEqual(selected(),['module']);
 assert.match($('[data-issue-skills]').textContent,/已选 1 个/);
 await submit();
 assert.equal(submitted.length,1);
 assert.deepEqual(submitted[0].items[0].skillIds,['module']);
 assert.doesNotMatch(JSON.stringify(submitted),/通用指导|探测排查|查看/);
});
