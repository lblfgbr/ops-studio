import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
const models=['agent-display','model-settings'].map(name=>readFileSync(new URL('../src/'+name+'.js',import.meta.url),'utf8').replace(/^import .*;$/gm,'').replace(/^export /gm,'')).join('\n');
const experience=readFileSync(new URL('../src/issue-experience.js',import.meta.url),'utf8').replace('export function','function');
const skills=readFileSync(new URL('../src/skill-library.js',import.meta.url),'utf8').replace('export function','function');
const source=models+experience+skills+readFileSync(new URL('../src/knowledge-center.js',import.meta.url),'utf8').replace(/^import .*;$/gm,'');
const tick=()=>new Promise(r=>setTimeout(r,20));
async function waitForQuestion(d){
 for(let attempt=0;attempt<100;attempt++){
  await tick();
  if(d.querySelector('.kc-composer [type=submit]:enabled'))return;
 }
 assert.fail('Question did not finish');
}
test('tool loads real data, navigates nested directories and escapes untrusted filenames',async()=>{const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html',runScripts:'outside-only'});try{const {window:w}=dom;w.fetch=async()=>({ok:true,json:async()=>({folders:[{id:'a',parentId:null,name:'业务'},{id:'b',parentId:'a',name:'FMEMate'}],documents:[{id:'d',folderId:'b',name:'<img src=x onerror=alert(1)>.pdf',status:'ready',updatedAt:'2026-12-07'}]})});w.eval(source);await tick();assert.ok(w.document.querySelector('.kc-sidebar'));assert.ok(w.document.querySelector('.kc-home-hero'));assert.ok(w.document.querySelector('.kc-home-summary'));assert.ok(w.document.querySelector('.kc-home-folder-grid'));assert.equal(w.document.querySelectorAll('.kc-tabs [data-action=page]').length,5);assert.equal(w.document.querySelector('.kc-brand').getAttribute('href'),'/index.html#/home/tools');assert.match(w.document.body.textContent,/业务/);assert.equal(w.document.querySelectorAll('img').length,0);w.document.querySelector('[data-action="folder"][data-value="a"]').click();assert.match(w.location.hash,/library/);assert.ok(w.document.querySelector('[data-action="folder"][data-value="b"]'));w.document.querySelector('[data-action="folder"][data-value="b"]').click();assert.match(w.document.body.textContent,/全部资料 \/ 业务 \/ FMEMate/);assert.match(w.document.body.textContent,/可检索/);}finally{dom.window.close();}});

test('upload filters dropped files and archives Markdown with its folder path',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,calls=[];
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  w.fetch=async(url,options)=>{
   if(options.method==='POST')calls.push([url,options.body]);
   return {ok:true,json:async()=>url.endsWith('/folders')?{id:'folder',name:'资料',parentId:null}:{folders:[],documents:[]}};
  };
  w.eval(source);
  await tick();
  d.querySelector('[data-action=upload]').click();
  assert.match(d.querySelector('#files').accept,/\.md/);
  const file=new w.File(['# 说明'],'说明.MD');
  Object.defineProperty(file,'webkitRelativePath',{value:'资料/说明.MD'});
  const drop=new w.Event('drop',{bubbles:true,cancelable:true});
  drop.dataTransfer={files:[file,file,new w.File(['x'],'bad.exe'),new w.File(['x'],'extra.pdf')]};
  d.querySelector('#kc-drop').dispatchEvent(drop);
  assert.match(d.querySelector('[role=alert]').textContent,/已在清单中.*暂不支持/);
  assert.equal(d.querySelectorAll('[data-remove]').length,2);
  d.querySelector('[data-remove="extra.pdf"]').click();
  d.querySelector('.kc-import [type=submit]').click();
  await tick();
  assert.equal(calls.length,2);
  assert.equal(calls[0][0],'/api/knowledge/folders');
  assert.equal(calls[1][0],'/api/knowledge/documents');
  assert.equal(calls[1][1].get('folderId'),'folder');
  assert.equal(calls[1][1].get('file').name,'说明.MD');
 }finally{dom.window.close();}
});

test('模型配置显示 Agent，兼容旧连接错误并保留测试协议和自定义模型 ID',async t=>{
 const dom=new JSDOM('<dialog></dialog>',{url:'http://localhost/',runScripts:'outside-only'});
 t.after(()=>dom.window.close());
 const w=dom.window,d=w.document,checks=[];
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.fetch=async(url,opts)=>{
  if(url.endsWith('/models/test')){
   checks.push(JSON.parse(opts.body));
   return {ok:false,json:async()=>({message:'模型调用失败，请检查 Pi CLI 登录与模型配置'})};
  }
  return {ok:true,json:async()=>({
   text:{active:false,model:'Pi CLI',url:'https://text.example/v1/chat/completions'},
   vision:{active:false,model:'',url:''}
  })};
 };
 w.eval(models);
 await w.openModels(d.querySelector('dialog'),()=>{});
 const summary=kind=>d.querySelector('[data-summary='+kind+']').textContent;
 assert.equal(summary('text'),'Agent');
 assert.equal(summary('vision'),'未启用');
 assert.equal(d.querySelector('[data-mfield=active] option:checked').textContent,'Agent');
 assert.match(d.querySelector('.km-default').textContent,/使用本机 Agent 的模型/);
 d.querySelector('[data-kmodel=check]').click();await tick();
 assert.deepEqual(checks[0],{kind:'pi'});
 assert.equal(d.querySelector('.km-notice').textContent,'模型调用失败，请检查 Agent 登录与模型配置');
 const select=d.querySelector('[data-mfield=active]');
 select.value='api';select.dispatchEvent(new w.Event('input',{bubbles:true}));
 assert.equal(summary('text'),'Pi CLI');
 assert.equal(d.querySelector('[data-mfield=model]').value,'Pi CLI');
 d.querySelector('[data-kmodel=check]').click();await tick();
 assert.equal(checks[1].kind,'text');
 assert.equal(checks[1].provider.model,'Pi CLI');
});

test('知识问答识别旧版 Agent 名称和提示，不改用户输入、回答或含 Pi 的自定义模型 ID',async t=>{
 for(const text of ['Pi CLI','Pi-3.1']){
  const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#chat',runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,d=w.document,requests=[];
  w.fetch=async(url,opts)=>{
   if(url.endsWith('/ask')){
    requests.push(JSON.parse(opts.body));
    if(requests.length===1&&text==='Pi CLI')return {ok:false,json:async()=>({message:'模型调用失败，请检查 Pi 登录与模型配置'})};
    return {ok:true,json:async()=>({answer:'请阅读 Pi CLI 说明。',sources:[]})};
   }
   return {ok:true,json:async()=>url.endsWith('/capabilities')?{text}:{folders:[],documents:[]}};
  };
  w.eval(source);await tick();
  assert.equal(d.querySelector('.kc-compose-foot span').textContent,text==='Pi CLI'?'回答 · Agent':'回答 · Pi-3.1');
  const ask=async()=>{d.querySelector('[data-form=ask]').requestSubmit();await waitForQuestion(d);};
  const question='Pi CLI 是什么？';
  d.querySelector('[name=question]').value=question;
  await ask();
  if(text==='Pi CLI'){
   assert.equal(d.querySelector('[role=alert]').textContent,'模型调用失败，请检查 Agent 登录与模型配置');
   assert.equal(d.querySelector('[name=question]').value,question);
   await ask();
  }
  assert.equal(requests.at(-1).question,question);
  assert.match(d.querySelector('#kc-thread').textContent,/请阅读 Pi CLI 说明/);
 }
});

test('separate model settings preserve masked keys and enable image questions',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  let saved,asked,checked;
  w.URL.createObjectURL=()=>"blob:picker";w.URL.revokeObjectURL=()=>{};
  w.fetch=async(url,opts)=>{
   if(url.endsWith('/models/test'))checked=JSON.parse(opts.body);
   if(opts.method==='PUT')saved=JSON.parse(opts.body);
   if(url.endsWith('/ask'))asked=JSON.parse(opts.body);
   return {ok:true,json:async()=>url.endsWith('/capabilities')?{images:true}:url.endsWith('/models')?{
    text:{active:true,model:'t',contextWindow:32768,maxOutputTokens:4096,url:'https://text.example/v1/chat/completions',hasKey:true},
    vision:{active:false,model:'',url:'',hasKey:false,docs:true,images:true}
   }:{folders:[],documents:[],answer:'结果',sources:[]}};
  };
  w.eval(source);await tick();
  assert.equal(d.querySelector('.kc-top a[href$="/home/models"]').textContent,'配置中心');
  await w.openModels(d.querySelector('#dialog'),()=>{});
  assert.equal(d.querySelector('[data-mfield=key]').value,'');
  assert.match(d.querySelector('#km-budget').textContent,/28,672/);
  d.querySelector('[data-kmodel=vision]').click();
  function field(k,v){
   const el=d.querySelector('[data-mfield='+k+']');el.value=v;
   el.dispatchEvent(new w.Event('input',{bubbles:true}));
  }
  field('active','api');field('url','https://vision.example/v1/chat/completions');field('model','v');field('key','demo-key');
  field('contextWindow','16384');field('maxOutputTokens','16384');
  d.querySelector('[data-kmodel=save]').click();
  assert.match(d.querySelector('.km-notice').textContent,/必须小于/);
  assert.equal(saved,undefined);
  field('maxOutputTokens','1.5');
  assert.match(d.querySelector('#km-budget').textContent,/正整数/);
  field('maxOutputTokens','2048');
  assert.match(d.querySelector('#km-budget').textContent,/14,336/);
  d.querySelector('[data-kmodel=check]').click();await tick();
  assert.equal(checked.provider.maxOutputTokens,2048);
  assert.equal(checked.provider.contextWindow,16384);
  d.querySelector('[data-kmodel=save]').click();await tick();
  assert.equal(saved.text.contextWindow,32768);
  assert.equal(saved.text.maxOutputTokens,4096);
  assert.equal(saved.vision.contextWindow,16384);
  assert.equal(saved.vision.maxOutputTokens,2048);
  assert.equal(saved.text.key,undefined);
  assert.equal(saved.vision.key,'demo-key');
  assert.equal(saved.vision.model,'v');
  assert.equal(saved.text.model,'t');
  const pic=d.querySelector('#kc-picture');
  Object.defineProperty(pic,'files',{value:[new w.File(['abc'],'sample.png',{type:'image/png'})]});
  pic.dispatchEvent(new w.Event('change',{bubbles:true}));
  d.querySelector('[name=question]').value='图片内容？';
  d.querySelector('.kc-home-ask [type=submit]').click();await waitForQuestion(d);
  assert.equal(asked.image,'YWJj');
  assert.equal(asked.question,'图片内容？');
  assert.ok(d.querySelector('.kc-chat-layout #kc-picture'));
 }finally{dom.window.close();}
});

test('paste works on home and chat, preserves drafts and releases replaced previews',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,requests=[],released=[];
  let seq=0;
  w.URL.createObjectURL=()=>'blob:preview-'+(++seq);
  w.URL.revokeObjectURL=url=>released.push(url);
  w.fetch=async(url,opts)=>{
   if(url.endsWith('/ask')){
    requests.push(JSON.parse(opts.body));
    if(requests.length===2)return {ok:false,json:async()=>({message:'测试失败'})};
   }
   return {ok:true,json:async()=>({folders:[],documents:[],images:true,answer:'回答',sources:[]})};
  };
  w.eval(source);await tick();
  const input=()=>d.querySelector('[name=question]');
  const preview=()=>d.querySelector('.kc-paste-card img');
  const send=()=>d.querySelector('[data-form=ask] [type=submit]').click();
  function paste(file,items=false){
   const e=new w.Event('paste',{bubbles:true,cancelable:true});
   const data=items?{items:[{kind:'file',type:file.type,getAsFile:()=>file}]}:{files:file?[file]:[]};
   Object.defineProperty(e,'clipboardData',{value:data});
   input().dispatchEvent(e);
   return e.defaultPrevented;
  }
  const first=new w.File(['one'],'abc.png',{type:'image/png'});
  const second=new w.File(['two'],'two.jpg',{type:'image/jpeg'});
  input().value='请解释';
  assert.equal(paste(null),false);
  assert.equal(paste(first),true);
  assert.equal(preview().src,'blob:preview-1');
  assert.equal(input().value,'请解释');
  paste(second,true);
  assert.equal(preview().src,'blob:preview-2');
  assert.deepEqual(released,['blob:preview-1']);
  d.querySelector('[data-action=remove-picture]').click();
  assert.equal(preview(),null);
  assert.equal(input().value,'请解释');
  assert.ok(input().required);
  paste(first);send();await waitForQuestion(d);
  assert.equal(requests[0].image,'b25l');
  assert.equal(requests[0].question,'请解释');
  assert.equal(d.querySelector('.kc-sent-picture').src,'blob:preview-3');
  assert.equal(preview(),null);
  paste(second);send();await waitForQuestion(d);
  assert.equal(requests[1].question,'请帮我解读这张图片。');
  assert.equal(requests[1].image,'dHdv');
  assert.equal(requests[1].history[0].picture,undefined);
  assert.ok(preview());
  assert.equal(requests.length,2);
  input().value='再试一下';send();await waitForQuestion(d);
  assert.equal(requests[2].image,'dHdv');
  assert.equal(preview(),null);
  d.querySelector('[data-action=new-chat]').click();
  d.querySelector('[data-action=history]').click();
  assert.equal(d.querySelector('.kc-sent-picture').src,'blob:preview-3');
  d.querySelector('[data-action=new-chat]').click();
  assert.equal(d.querySelector('.kc-sent-picture'),null);
 }finally{dom.window.close();}
});

test('library previews worksheet values safely, pages rows and asks about only this file',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#library',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  const file={id:'a',folderId:null,name:'数据.csv',status:'ready',updatedAt:'2026-12-13'};
  let asked;
  w.fetch=async(url,options)=>{
   if(url.endsWith('/ask'))asked=JSON.parse(options.body);
   return {ok:true,json:async()=>url.endsWith('/preview')?{size:100,sheets:[
    {name:'明细',rows:[['标题'],...Array.from({length:101},(_,i)=>[String(i)])]},
    {name:'汇总',rows:[['名称'],['<img src=x>']]}
   ]}:{folders:[],documents:[file],answer:'完成',sources:[]}};
  };
  w.eval(source);
  await tick();
  assert.equal(d.querySelector('.kv-download').getAttribute('href'),'/api/knowledge/documents/a/download');
  d.querySelector('.kv-actions [data-action=preview]').click();
  await tick();
  assert.equal(d.querySelector('.kn-head a').download,file.name);
  d.querySelector('[data-kv-page="1"]').click();
  assert.equal(d.querySelector('.kv-grid td').textContent,'100');
  d.querySelector('[data-kv-part="1"]').click();
  assert.equal(d.querySelector('.kv-grid td').textContent,'<img src=x>');
  assert.equal(d.querySelector('.kv-grid img'),null);
  d.querySelector('[data-action=ask-doc]').click();
  d.querySelector('[name=question]').value='有几条记录';
  d.querySelector('[data-form=ask]').requestSubmit();
  await tick();
  assert.equal(asked.documentId,'a');
 }finally{dom.window.close();}
});
test('five tabs, global search, nested folder creation, local favorites and legacy routes',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#chat',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  const file={id:'doc',folderId:'a',name:'流程.md',updatedAt:'2026-12-10',status:'ready'};
  w.fetch=async()=>({ok:true,json:async()=>({folders:[{id:'a',parentId:null,name:'业务'}],documents:[file]})});
  w.eval(source);await tick();
  assert.deepEqual([...d.querySelectorAll('.kc-tabs button')].map(el=>el.dataset.value),['home','chat','library','skills','experience']);
  assert.ok(d.querySelector('#scope'));
  d.querySelector('.kc-tabs [data-value=home]').click();
  assert.equal(d.querySelector('[data-action=new-folder]'),null);
  d.querySelector('[name=q]').value='流程';
  d.querySelector('[data-form=search]').requestSubmit();
  assert.equal(d.querySelector('#search').value,'流程');
  d.querySelector('[data-action=favorite]').click();
  d.querySelector('[data-action=page][data-value=home]').click();
  assert.match(d.querySelector('.kc-home-lower section:last-child').textContent,/流程.md/);
  d.querySelector('[data-action=page][data-value=library]').click();
  d.querySelector('[data-node=a] .add-child').click();
  assert.equal(d.querySelector('[name=parentId]').value,'a');
  w.location.hash='maintenance';await tick();
  assert.equal(d.querySelector('#status-filter').value,'failed');
 }finally{dom.window.close();}
});

test('TXT and DOC accepted together, empty folder deletion requires confirmation',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#library?folder=f',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,removed=[];
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.fetch=async(url,opts)=>{
   if(opts.method==='DELETE')removed.push(url);
   return {ok:true,json:async()=>({folders:removed.length?[]:[{id:'f',parentId:null,name:'空目录'}],documents:[]})};
  };
  w.eval(source);await tick();
  d.querySelector('.kn-head [data-action=folder-menu]').click();
  d.querySelector('[data-action=delete-folder]').click();
  assert.equal(removed.length,0);
  d.querySelector('[data-form=delete-folder]').requestSubmit();await tick();
  assert.deepEqual(removed,['/api/knowledge/folders/f']);
  assert.equal(d.querySelector('[data-action=delete-folder]'),null);
  d.querySelector('[data-action=upload]').click();
  const picker=d.querySelector('#files');
  for(const ext of ['.txt','.doc'])assert.ok(picker.accept.split(',').includes(ext));
  Object.defineProperty(picker,'files',{value:[new w.File(['a'],'日志.TXT'),new w.File(['b'],"Root Cause Analysis for can't delete NIC task.doc")]});
  picker.dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(d.querySelectorAll('[data-remove]').length,2);
 }finally{dom.window.close();}
});

test('directory questions, follow-ups and citations stay with their own conversation',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,requests=[];
  const file={id:'doc',folderId:'a',name:'案例.txt',updatedAt:'2026-12-10',status:'ready'};
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.fetch=async(url,opts)=>{
   if(url.endsWith('/ask'))requests.push(JSON.parse(opts.body));
   return {ok:true,json:async()=>({folders:[{id:'a',parentId:null,name:'业务'}],documents:[file],
    answer:'<img src=x>',sources:[{documentId:'doc',name:'案例.txt',location:'正文'}],size:10,sections:[]})};
  };
  w.eval(source);await tick();
  const click=s=>d.querySelector(s).click();
  const send=async q=>{d.querySelector('[name=question]').value=q;d.querySelector('[data-form=ask]').requestSubmit();await tick();};
  click('[data-action=folder][data-value=a]');click('[data-action=ask-folder]');
  await send('问题');await send('追问');
  assert.equal(requests[0].folderId,'a');
  assert.deepEqual(requests[1].history,[{role:'user',text:'问题'},{role:'assistant',text:'<img src=x>'}]);
  assert.equal(d.querySelector('.kc-answer img'),null);
  click('.kc-source-card');await tick();
  assert.equal(d.querySelector('#kv-title').textContent,file.name);
  click('[data-action=ask-doc]');await send('单文件');
  assert.deepEqual(requests[2].history,[]);
  assert.equal(requests[2].documentId,'doc');
  click('[data-action=history][data-value="1"]');
  assert.equal(d.querySelector('#scope').value,'a');
  click('.kc-tabs [data-value=home]');click('[data-kc-prompt]');await tick();
  assert.equal(requests[3].folderId,null);
  assert.deepEqual(requests[3].history,[]);
  assert.equal(w.location.hash,'#chat');
 }finally{dom.window.close();}
});

test('chat keeps a bounded history and preserves the selected scope across tab changes',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#chat',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,requests=[];
  w.fetch=async(url,opts)=>{
   if(url.endsWith('/ask'))requests.push(JSON.parse(opts.body));
   return {ok:true,json:async()=>({folders:[{id:'team',name:'研发',parentId:null}],documents:[],answer:'完成',sources:[]})};
  };
  w.eval(source);await tick();
  const scope=d.querySelector('#scope');
  scope.value='team';scope.dispatchEvent(new w.Event('change',{bubbles:true}));
  const send=async i=>{
   d.querySelector('[name=question]').value='问题'+i;
   d.querySelector('[data-form=ask]').requestSubmit();
   await tick();
  };
  for(let i=0;i<7;i++)await send(i);
  assert.equal(requests[6].history.length,10);
  assert.equal(requests[6].history[0].text,'问题1');
  d.querySelector('.kc-tabs [data-value=library]').click();
  d.querySelector('.kc-tabs [data-value=chat]').click();
  assert.equal(d.querySelector('#scope').value,'team');
  for(let i=7;i<27;i++){
   d.querySelector('[data-action=new-chat]').click();
   await send(i);
  }
  assert.equal(d.querySelectorAll('.kc-history-item').length,20);
  assert.equal(requests.at(-1).folderId,null);
  assert.deepEqual(requests.at(-1).history,[]);
  assert.equal(d.querySelector('.kc-history-item').textContent,'问题26');
 }finally{dom.window.close();}
});

test('Enter submits both question forms once and ignores composition, Shift, repeats and search',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,requests=[];
  let finish;
  w.fetch=async(url,opts)=>{
   if(url.endsWith('/ask')){
    requests.push(JSON.parse(opts.body));
    await new Promise(resolve=>{finish=resolve;});
   }
   return {ok:true,json:async()=>({folders:[],documents:[],answer:'完成',sources:[]})};
  };
  w.eval(source);await tick();
  const enter=(target,init={})=>target.dispatchEvent(new w.KeyboardEvent('keydown',{
   key:'Enter',bubbles:true,cancelable:true,...init
  }));
  assert.ok(enter(d.querySelector('[name=q]')));
  for(const [i,page] of ['home','chat'].entries()){
   const input=d.querySelector('[name=question]');
   assert.equal(input.tagName,'TEXTAREA');
   input.value=page+'\n追问';
   assert.ok(enter(input,{shiftKey:true}));
   assert.ok(enter(input,{isComposing:true}));
   assert.ok(enter(input,{keyCode:229}));
   assert.equal(enter(input,{repeat:true}),false);
   assert.equal(requests.length,i);
   assert.equal(enter(input),false);
   enter(d.querySelector('[name=question]'));
   assert.equal(requests.length,i+1);
   assert.equal(requests[i].question,input.value);
   finish();await tick();
  }
 }finally{dom.window.close();}
});

test('tree mixes folders and documents by saved rank and sends a relative move to the server',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#library',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,moves=[];
  const folder={id:'a',parentId:null,name:'团队'};
  const file={id:'d',folderId:null,name:'规范.txt',updatedAt:'2026-12-14',status:'ready'};
  w.fetch=async(url,opts)=>{
   if(url.endsWith('/position')){
    moves.push(JSON.parse(opts.body));
    file.folderId='a';
   }
   return {ok:true,json:async()=>({folders:[folder],documents:[file],positions:[
    {id:'d',parentId:null,rank:0},{id:'a',parentId:null,rank:1}
   ],sections:[],size:1})};
  };
  w.eval(source);await tick();
  assert.deepEqual([...d.querySelectorAll('.kn-row')].map(r=>r.dataset.node),['','d','a']);
  const target=d.querySelector('[data-node=a]');
  Object.defineProperty(target,'offsetHeight',{value:36});
  const drag=new w.Event('dragstart',{bubbles:true});
  Object.defineProperty(drag,'dataTransfer',{value:{setData(){}}});
  d.querySelector('[data-node=d]').dispatchEvent(drag);
  target.dispatchEvent(new w.MouseEvent('drop',{bubbles:true,clientY:18}));
  await tick();
  assert.deepEqual(moves,[{id:'d',parentId:'a',placement:'end',anchorId:null}]);
  assert.equal(d.querySelector('.kn-row.on').dataset.node,'d');
  assert.match(w.location.hash,/doc=d/);
  assert.match(d.querySelector('.kn-crumb').textContent,/团队/);
  assert.equal(JSON.parse(w.localStorage.getItem('ops-studio.knowledge.tree.v1')).selected,'d');
 }finally{dom.window.close();}
});

test('slow preview cannot overwrite the next document or open a modal',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#library',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  let finish;
  w.fetch=async url=>{
   if(url.includes('/one/preview'))await new Promise(resolve=>{finish=resolve;});
   return {ok:true,json:async()=>url.endsWith('/preview')?
    {size:4,sections:[{location:'正文',text:url.includes('/one/')?'旧内容':'最新正文'}]}:
    {folders:[],documents:['one','two'].map(id=>({id,folderId:null,name:id+'.txt',status:'ready',updatedAt:'2026-12-14'}))}};
  };
  w.eval(source);await tick();
  for(const id of ['one','two'])d.querySelector('[data-node='+id+'] .kn-name').click();
  await tick();finish();await tick();
  assert.equal(d.querySelector('.kn-article pre').textContent,'最新正文');
  assert.equal(d.querySelector('dialog[open]'),null);
  d.querySelector('[data-node=two]').dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true}));
  assert.equal(d.querySelector('.kn-pop [data-action=ask-doc]').dataset.value,'two');
 }finally{dom.window.close();}
});

test('folder names toggle nested branches without losing selection, reading pane or saved collapse',async()=>{
 const folders=[{id:'a',parentId:null,name:'业务'},{id:'b',parentId:'a',name:'设计'}];
 const documents=[{id:'f',folderId:'b',name:'流程.txt',status:'ready',updatedAt:'2026-12-14'}];
 async function open(hash,saved){
  const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html'+hash,runScripts:'outside-only'});
  const w=dom.window;
  if(saved)w.localStorage.setItem('ops-studio.knowledge.tree.v1',saved);
  w.fetch=async url=>({ok:true,json:async()=>url.endsWith('/preview')?
   {size:6,sections:[{location:'正文',text:'资料内容'}]}:{folders,documents}});
  w.eval(source);await tick();return dom;
 }
 let dom=await open('#library');
 try{
  const find=s=>dom.window.document.querySelector(s);
  const click=id=>find('[data-node='+id+'] .kn-name').click();
  click('a');assert.ok(find('[data-node=b]'));
  click('a');assert.equal(find('[data-node=b]'),null);
  click('a');click('b');click('f');await tick();
  const paper=find('.kv-paper');
  assert.match(paper.textContent,/资料内容/);
  click('a');assert.equal(find('[data-node=b]'),null);
  click('a');assert.ok(find('[data-node=f]'));
  assert.equal(find('.kv-paper'),paper);
  find('[data-node=b] [data-action=toggle]').click();
  assert.equal(find('[data-node=f]'),null);
  const {hash}=dom.window.location;
  const saved=dom.window.localStorage.getItem('ops-studio.knowledge.tree.v1');
  dom.window.close();dom=await open(hash,saved);
  assert.equal(find('[data-node=f]'),null);
  assert.match(find('.kv-paper').textContent,/资料内容/);
  const search=find('#search');
  search.value='流程';search.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  assert.ok(find('[data-node=f]'));
  click('a');assert.equal(find('[data-node=f]'),null);
  click('a');assert.ok(find('[data-node=f]'));
  assert.equal(find('#search').value,'流程');
 }finally{dom.window.close();}
});

test('the library shares the knowledge header, sidebar and tab strip across route changes',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#library',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  w.fetch=async()=>({ok:true,json:async()=>({folders:[],documents:[]})});
  w.eval(source);await tick();
  for(const tab of ['library','home','chat','library']){
   d.querySelector('.kc-tabs [data-value='+tab+']').click();
   for(const selector of ['.kc-sidebar','.kc-top','.kc-heading','.kc-tabs','main','#dialog','[data-action=upload]','.kc-top a[href$="/home/models"]']){
    assert.equal(d.querySelectorAll(selector).length,1,selector);
   }
   assert.equal(d.querySelector('.kc-tabs [aria-current=page]').dataset.value,tab);
   assert.equal(!!d.querySelector('.kc-content > .kn .kn-layout'),tab==='library');
  }
 }finally{dom.window.close();}
});

test('original preview keeps inline images, literal TXT and selectable PDF pages',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#library?doc=word',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  const documents=['word','txt','pdf'].map(id=>({id,name:id+'.'+(id==='word'?'docx':id),folderId:null,status:'ready',updatedAt:'2026-12-14'}));
  const views={word:{html:'<p>前<img alt="图">后</p>'},txt:{text:'\n\t<em>\n  '},pdf:{pages:2}};
  w.fetch=async url=>({ok:true,json:async()=>url.endsWith('/preview')?
   {size:23,...views[url.split('/').at(-2)]}:{folders:[],documents}});
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.onclose();};
  w.eval(source);await tick();
  const find=s=>d.querySelector(s);
  assert.equal(find('.word-flow p').textContent,'前后');
  find('.word-flow img').click();
  find('.kv-zoom button').click();
  assert.equal(find('.kv-zoom'),null);
  find('[data-node=txt] .kn-name').click();await tick();
  assert.equal(find('.kv-paper pre').textContent,views.txt.text);
  find('[data-node=pdf] .kn-name').click();await tick();
  find('[data-kv-part="1"]').click();
  assert.match(find('.kv-page-image').src,/\/pdf\/preview\/pages\/2$/);
 }finally{dom.window.close();}
});

test('原件阅读器接收文档字节和所点引用，关闭后不影响对话',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div><dialog id="dialog"></dialog>',{url:'http://localhost/knowledge.html#chat',runScripts:'outside-only'});
 const w=dom.window,d=w.document;
 const file={id:'word',folderId:null,name:'方案.docx',status:'ready',updatedAt:'2026-12-15'};
 const refs=['首页','目标章节'].map((text,i)=>({documentId:file.id,name:file.name,location:'第 '+(i+1)+' 页',text}));
 let received;
 try{
  w.URL.createObjectURL=()=> 'blob:local';
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  w.reader={mountReader:async(host,options)=>{received=options;host.textContent='原文';}};
  w.fetch=async url=>{
   if(url.endsWith('/download'))return new Response('example');
   return Response.json(url.endsWith('/ask')?{answer:'引用',sources:refs}:{documents:[file],folders:[]});
  };
  w.eval(source.replace("import('./reader/index.js')",'Promise.resolve(window.reader)'));
  await tick();
  d.querySelector('textarea').value='说明';
  d.querySelector('.kc-composer').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await waitForQuestion(d);
  d.querySelectorAll('.kc-source-card')[1].click();await tick();
  assert.equal(received.source.text,'目标章节');
  assert.equal(received.bytes.byteLength,7);
  d.querySelector('[data-dismiss]').click();
  assert.equal(d.querySelectorAll('.kc-source-card').length,2);
 }finally{w.close();}
});

test('XLSX 解析失败显示原因并保留下载入口，不再请求旧表格预览',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#library',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,requests=[];
  const file={id:'a',folderId:null,name:'数据.XLSX',status:'ready',updatedAt:'2026-12-15'};
  w.fetch=async url=>{
   requests.push(url);
   return url.endsWith('/download')?new Response('invalid'):Response.json({folders:[],documents:[file]});
  };
  w.reader={mountReader:async()=>{throw Object.assign(Error(),{previewReason:'工作簿中没有可显示的工作表'});}};
  w.eval(source.replace("import('./reader/index.js')",'Promise.resolve(window.reader)'));
  await tick();
  d.querySelector('[data-action=preview]').click();
  await tick();
  assert.match(d.querySelector('.kv-content').textContent,/没有可显示的工作表/);
  assert.equal(d.querySelector('.kn-head a').download,file.name);
  assert.equal(requests.some(url=>url.endsWith('/preview')),false);
 }finally{dom.window.close();}
});

function experienceFixture(){
 return {
  id:'DTS100003',title:'导出记录重复',status:'已关闭',ticket:'导出同一网元的记录',solution:'联合去重',
  group:'draft',label:'待确认',busy:false,reason:'',version:'27B',module:'故障助手',type:'功能单',branch:'master',
  revision:'r1',rev:1,cycle:1,previous:[],history:['DTS 已关闭'],adoption:'部分采纳',
  mrs:[
   {repo:'Repo',iid:3,merged:true,url:'https://codehub.example.com/Repo/merge_requests/3',sha:'f26eb12',branch:'master',file:'a.ts',diff:'- old\n+ <img src=x>'},
   {repo:'Repo2',iid:5,merged:true,url:'javascript:alert(1)',sha:'sha256:123',branch:'master',file:'b.ts',diff:'+ test'}
  ],
  compare:[['单键去重','调整','联合去重']],
  notes:[
   {kind:'正向',stage:'问题解决',source:'!3',text:'按网元和编号去重',take:true},
   {kind:'负向',stage:'类型判断',source:'DTS 修正',text:'不要直接判为性能问题',take:true}
  ]
 };
}
async function openExperience(t,hash,respond){
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html'+hash,runScripts:'outside-only',pretendToBeVisual:true});
 t.after(()=>dom.window.close());
 const w=dom.window,d=w.document,calls=[];
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
 w.fetch=async(url,opts)=>{
  if(url.startsWith('/api/knowledge'))return {ok:true,json:async()=>({folders:[],documents:[]})};
  const body=opts.body?JSON.parse(opts.body):undefined;
  calls.push([opts.method,url,body]);
  const {status=200,...data}=await respond(url,body,opts.method);
  return {ok:status===200,status,json:async()=>structuredClone(data)};
 };
 w.eval(source);await tick();
 function change(i,part,value){
  const input=d.querySelector(`[data-note="${i}"][data-part="${part}"]`);
  input.value=value;
  input.dispatchEvent(new w.Event(part==='text'?'input':'change',{bubbles:true}));
 }
 return {w,d,calls,change,click:key=>d.querySelector(`[data-kx="${key}"]`).click()};
}
const publishedUrl='/api/issues/experience?confirmed=1',manualUrl='/api/issues/experience/retrospectives';
function published(){
 return {...experienceFixture(),group:'confirmed',label:'已确认'};
}
function manualEntry(id='LOCAL000027'){
 return {id,title:'本地问题单 <img src=x>',module:'日志采集',version:'27B',revision:'m1',origin:'人工方案 + 人工补充',stale:false,
  notes:[{kind:'补充知识',stage:'问题解决',text:'核对时区',scope:'仅跨日'},
   {kind:'人工补充',stage:'模块识别',text:'观察采集服务 <img src=x>',scope:'仅限本模块'}]};
}
test('经验库只列出已确认的 DTS 和人工录入，按单号筛选，回查退回的单据不再显示',async t=>{
 const statuses=['待验证','验证通过','待关闭','已撤销','DTS999','开发人员实施修改','关闭','已关闭'];
 const items=statuses.map((status,i)=>({...published(),id:'DTS30000'+i,status}));
 items.push(experienceFixture());
 const {d,w,calls}=await openExperience(t,'#experience',url=>({items:url===manualUrl?[manualEntry()]:items}));
 assert.deepEqual(calls.map(c=>c[1]),[publishedUrl,manualUrl]);
 assert.deepEqual([...d.querySelectorAll('.kx-ticket')].map(b=>b.dataset.id),['LOCAL000027','DTS300006','DTS300007']);
 assert.equal(d.querySelector('.kc-tabs [data-value=experience] .kc-count'),null);
 assert.equal(d.querySelector('#kx-count').textContent,'已录入 3 单');
 assert.equal(d.querySelector('#kx img'),null);
 assert.match(d.querySelector('.kx-review').textContent,/仅跨日/);
 const query=d.querySelector('#kx-query');
 query.value='dts';query.dispatchEvent(new w.Event('input',{bubbles:true}));
 assert.equal(d.querySelectorAll('.kx-ticket').length,2);
 items[6].status='退回开发';
 d.dispatchEvent(new w.Event('visibilitychange'));await tick();
 assert.equal(d.querySelector('#kx-count').textContent,'已录入 1 单');
 assert.equal(d.querySelector('[data-id=DTS300006]'),null);
 assert.equal(d.querySelector('.kx-detail').dataset.id,'DTS300007');
});
test('问题单经验按单号打开，按实际合入核对部分采纳，逐条确认、撤回和恢复',async t=>{
 let row=experienceFixture();
 const other={...row,id:'DTS100002',group:'tracking',label:'待合入',status:'关闭',notes:[]};
 const {d,calls,click,change}=await openExperience(t,'#experience?id='+row.id,(url,body)=>{
  if(!body)return {items:[other,row]};
  const group={confirm:'confirmed',skip:'ignored',edit:'draft'}[body.action];
  row={...row,group,label:{draft:'待确认',confirmed:'已确认',ignored:'已忽略'}[group],notes:body.notes??row.notes,revision:row.revision+'x'};
  return {item:row};
 });
 assert.equal(d.querySelector('.kx-detail').dataset.id,row.id);
 assert.ok(d.querySelector('#kx a[href="/issues.html#/list?scope=closed"]'));
 assert.match(d.querySelector('.kc-heading').textContent,/确认录入的经验/);
 assert.equal(d.querySelector('[data-action=upload]'),null);
 assert.equal(d.querySelector('.kc-tabs [data-value=experience] .kc-count'),null);
 assert.equal(d.querySelector('.kx-adopt').textContent,'部分采纳');
 d.querySelector('#kx-rules').click();
 assert.match(d.querySelector('.kx-rules').textContent,/已关闭并核实合入/);
 assert.match(d.querySelector('.kx-rules').textContent,/刷新跟踪不会恢复/);
 d.querySelector('[data-kx-evidence] summary').click();
 assert.equal(d.querySelectorAll('.kx-source a').length,1);
 assert.equal(d.querySelector('.kx-source a').href,row.mrs[0].url);
 const text=d.querySelector('.kx-evidence').textContent;
 assert.match(text,/合入提交 f26eb12/);assert.match(text,/变更摘要 sha256:123/);assert.match(text,/单键去重/);
 assert.equal(d.querySelector('#kx img'),null);
 change(0,'text','首次写入 </textarea><img src=x>');
 d.querySelector('[data-note="1"][data-part=take]').click();
 click('negative');
 assert.equal(d.querySelector('#kx img'),null);
 assert.ok(d.querySelector('[data-kx-evidence]').open);
 assert.ok(d.querySelector('[data-kx=confirm]').disabled);
 change(2,'stage','模块识别');change(2,'text','先查结果订阅');
 assert.equal(d.querySelector('.kx-ticket'),null);
 assert.doesNotMatch(d.querySelector('#kx').textContent,/DTS100002/);
 d.querySelector('#kx-rules').click();
 assert.equal(d.querySelector('textarea[data-note="2"]').value,'先查结果订阅');
 assert.equal(calls.length,1);
 click('confirm');await tick();
 assert.deepEqual(calls[1],['POST','/api/issues/experience/'+row.id+'/review',{
  revision:'r1',action:'confirm',notes:[
   {...experienceFixture().notes[0],text:'首次写入 </textarea><img src=x>'},
   {...experienceFixture().notes[1],take:false},
   {kind:'负向',stage:'模块识别',source:'用户补充',text:'先查结果订阅',take:true}
  ]
 }]);
 assert.equal(d.querySelectorAll('.kx-review .kx-entry').length,2);
 assert.equal(d.querySelector('.kc-tabs [data-value=experience] .kc-count'),null);
 assert.match(d.querySelector('[data-kx-usage]').textContent,/需避免 · 先查结果订阅/);
 assert.doesNotMatch(d.querySelector('[data-kx-usage]').textContent,/不要直接判为性能问题/);
 assert.equal(d.querySelector('#kx img'),null);
 click('edit');await tick();
 assert.equal(d.querySelector('[data-kx-usage]'),null);
 assert.equal(d.querySelectorAll('textarea[data-note]').length,3);
 click('skip');await tick();
 assert.match(d.querySelector('.kx-review').textContent,/本单未收录/);
 click('edit');await tick();
 assert.ok(d.querySelector('[data-kx=confirm]'));
 assert.deepEqual(calls.slice(2).map(c=>c[2]),[{revision:'r1x',action:'edit'},{revision:'r1xx',action:'skip'},{revision:'r1xxx',action:'edit'}]);
});
test('确认冲突后只读刷新，新轮次不会沿用过期草稿或再次提交',async t=>{
 let row=experienceFixture();
 const {d,calls,click,change}=await openExperience(t,'#experience?id='+row.id,(_url,body)=>{
  if(!body)return {items:row?[row]:[]};
  row=null;
  return {status:409,message:'单据或合入证据已变化'};
 });
 change(0,'text','作废的修改');click('confirm');await tick();
 assert.deepEqual(calls.map(c=>c[0]),['GET','POST','GET']);
 assert.match(d.querySelector('#kx [role=alert]').textContent,/单据或合入证据已变化/);
 assert.equal(d.querySelector('.kx-detail'),null);
 assert.equal(d.querySelector('.kc-tabs [data-value=experience] .kc-count'),null);
 assert.equal(d.querySelector('[data-kx=confirm]'),null);
 assert.equal(d.querySelector('[data-kx-usage]'),null);
 assert.doesNotMatch(d.querySelector('#kx').textContent,/作废的修改/);
 row={...experienceFixture(),cycle:2,revision:'r3',previous:experienceFixture().notes};
 click('reload');await tick();
 assert.match(d.querySelector('.kx-history').textContent,/上一轮经验 · 已停用/);
 assert.equal(d.querySelector('textarea[data-note="0"]').value,row.notes[0].text);
 assert.equal(calls.filter(c=>c[0]==='POST').length,1);
});
test('知识首页不加载待确认草稿，仅指定任务才展示回查与重新生成',async t=>{
 const row={...experienceFixture(),group:'tracking',label:'待核实',reason:'总结失败，请单独回查本单后重新生成。',notes:[]};
 let busy=false;
 const {w,d,calls,click}=await openExperience(t,'#home',(url,body)=>{
  if(body?.id)busy=true;
  return {items:[{...row,busy}]};
 });
 assert.deepEqual(calls,[]);
 assert.equal(d.querySelector('.kc-tabs [data-value=experience] .kc-count'),null);
 w.history.replaceState({},'','#experience?id='+row.id);
 w.dispatchEvent(new w.Event('popstate'));await tick();
 assert.equal(calls[0][1],'/api/issues/experience');
 assert.equal(d.querySelector('[data-kx=refreshOne]').textContent,'重试总结');
 assert.equal(d.querySelector('[data-kx=confirm]'),null);
 click('refresh');await tick();click('refreshOne');await tick();
 assert.deepEqual(calls.filter(c=>c[0]==='POST'),[['POST','/api/issues/experience/refresh',{}],['POST','/api/issues/experience/refresh',{id:row.id}]]);
 assert.equal(d.querySelector('[data-kx=refreshOne]'),null);
 assert.equal(d.querySelector('[data-kx=confirm]'),null);
});
test('失效深链不会误选其他问题单，加载失败可重试',async t=>{
 let online=false;
 const {d,click}=await openExperience(t,'#experience?id=DTS40404',url=>online?{items:url===manualUrl?[]:[published()]}:{status:503,message:'服务不可用'});
 assert.match(d.querySelector('#kx [role=alert]').textContent,/服务不可用/);
 online=true;click('reload');await tick();
 assert.match(d.querySelector('.kx-empty').textContent,/未找到问题单 DTS40404/);
 assert.equal(d.querySelector('[data-kx=confirm]'),null);
 d.querySelector('.kx-empty [data-kx=all]').click();await tick();
 assert.equal(d.querySelector('.kx-detail').dataset.id,experienceFixture().id);
});
test('回到经验页面时只读检查，原草稿不打断编辑，新证据须重新核对',async t=>{
 let row={...experienceFixture(),busy:true};
 const {d,w,calls,change}=await openExperience(t,'#experience?id='+row.id,()=>({items:[row]}));
 const visible=async()=>{d.dispatchEvent(new w.Event('visibilitychange'));await tick();};
 assert.equal(d.querySelector('[data-kx=confirm]'),null);
 row.busy=false;
 await visible();
 const field=d.querySelector('textarea[data-note="0"]');
 field.focus();change(0,'text','正在输入');
 await visible();
 assert.equal(d.activeElement,field);
 assert.equal(field.value,'正在输入');
 row={...experienceFixture(),revision:'r2',rev:2};
 await visible();
 assert.match(d.querySelector('#kx [role=status]').textContent,/之前的编辑未提交/);
 assert.equal(d.querySelector('textarea[data-note="0"]').value,row.notes[0].text);
 assert.deepEqual(calls.map(c=>c[0]),['GET','GET','GET','GET']);
});

test('同单号的人工与 DTS 经验独立删除，取消不提交，单条使用可见序号，整单使用最新修订号',async t=>{
 const tracked=published();
 tracked.notes.unshift({...tracked.notes[0],take:false,text:'不应展示'});
 const manual=manualEntry(tracked.id);
 let local=[manual],items=[tracked];
 const {d,w,calls,click}=await openExperience(t,'#experience?id='+tracked.id+'&source=retrospective',(url,body,method)=>{
  if(method==='DELETE'){
   if(url===manualUrl+'/'+manual.id){
    if(body.index!==undefined){manual.notes.splice(body.index,1);manual.revision='m2';}
    else local=[];
   }else items=[];
   return {id:manual.id};
  }
  return {items:url===manualUrl?local:items};
 });
 const writes=()=>calls.filter(c=>c[0]==='DELETE');
 const confirm=async()=>{d.querySelector('[data-kx-confirm]').click();await tick();};
 assert.equal(d.querySelectorAll('.kx-ticket').length,2);
 assert.equal(d.querySelector('#kx-count').textContent,'已录入 1 单');
 assert.match(d.querySelector('.kx-detail').textContent,/人工补充/);
 click('delete');
 assert.match(d.querySelector('#kx-remove').textContent,/原问题单和解决任务将保留/);
 const count=calls.length;
 d.dispatchEvent(new w.Event('visibilitychange'));await tick();
 assert.equal(calls.length,count);
 d.querySelector('[data-kx-cancel]').click();
 assert.equal(writes().length,0);
 click('deleteNote');
 const button=d.querySelector('[data-kx-confirm]');
 button.click();button.click();await tick();
 assert.deepEqual(writes(),[['DELETE',manualUrl+'/'+manual.id,{revision:'m1',index:0}]]);
 assert.doesNotMatch(d.querySelector('.kx-review').textContent,/核对时区/);
 assert.match(d.querySelector('.kx-review').textContent,/观察采集服务/);
 click('delete');await confirm();
 assert.deepEqual(writes()[1],['DELETE',manualUrl+'/'+manual.id,{revision:'m2'}]);
 assert.equal(d.querySelectorAll('.kx-ticket').length,1);
 assert.doesNotMatch(d.querySelector('.kx-review').textContent,/不应展示/);
 d.querySelectorAll('[data-kx=deleteNote]')[1].click();
 assert.match(d.querySelector('#kx-remove').textContent,/DTS 跟踪/);
 await confirm();
 assert.deepEqual(writes()[2],['DELETE','/api/issues/experience/'+tracked.id,{revision:'r1',index:1}]);
 assert.equal(d.querySelectorAll('.kx-ticket').length,0);
});

test('经验删除冲突只读取最新版本，已失效的复盘仍可清除且不提示复用',async t=>{
 const row=manualEntry();
 const {d,click,calls}=await openExperience(t,'#experience?id='+row.id+'&source=retrospective',(url,body,method)=>{
  if(method==='DELETE'){
   row.revision='m2';row.stale=true;row.notes[0].text='新版本经验';
   return {status:409,message:'经验已变更'};
  }
  return {items:url===manualUrl?[row]:[]};
 });
 click('delete');d.querySelector('[data-kx-confirm]').click();await tick();
 assert.match(d.querySelector('#kx [role=alert]').textContent,/经验已变更/);
 assert.match(d.querySelector('.kx-detail').textContent,/新版本经验/);
 assert.match(d.querySelector('.kx-detail').textContent,/暂停复用/);
 assert.equal(d.querySelector('[data-kx-usage]'),null);
 assert.ok(d.querySelector('[data-kx=delete]'));
 assert.equal(calls.filter(c=>c[0]==='DELETE').length,1);
});

test('同单两种来源逐条编辑，取消不写入，按可见下标保存并按业务预览',async t=>{
 const tracked=published(),manual=manualEntry(tracked.id);
 tracked.notes.unshift({...tracked.notes[0],take:false,text:'未勾选'});
 manual.notes[0].scope='仅限当前模块和版本';
 const {d,w,calls,click}=await openExperience(t,'#experience',(url,body,method)=>{
  if(method==='PATCH'){
   const row=url.startsWith(manualUrl)?manual:tracked;
   const {revision,index,...patch}=body;
   Object.assign(row.notes.filter(n=>n.take!==false)[index],patch);
   row.revision=revision+'x';
   return {item:row};
  }
  return {items:url===manualUrl?[manual]:[tracked]};
 });
 const field=id=>d.querySelector('#kx-'+id);
 const writes=()=>calls.filter(c=>c[0]==='PATCH');
 const save=async()=>{d.querySelector('[data-kx-save]').click();await tick();};
 click('editNote');
 assert.equal(field('condition').value,'');
 assert.equal(field('business').value,'module');
 assert.equal(field('kind'),null);
 field('text').value='暂不保存';
 d.dispatchEvent(new w.Event('visibilitychange'));await tick();
 assert.equal(calls.length,2);
 assert.equal(field('text').value,'暂不保存');
 d.querySelector('[data-kx-cancel]').click();
 assert.equal(writes().length,0);
 click('editNote');
 assert.equal(field('text').value,'核对时区');
 field('text').value='比较前先统一时区';
 field('condition').value='跨日查询时';
 field('business').value='all';
 const button=d.querySelector('[data-kx-save]');
 button.click();button.click();await tick();
 assert.deepEqual(writes(),[['PATCH',manualUrl+'/'+tracked.id,{revision:'m1',index:0,stage:'问题解决',allModules:true,text:'比较前先统一时区',scope:'跨日查询时'}]]);
 assert.equal(d.querySelectorAll('.kx-business.all').length,1);
 assert.equal(d.querySelectorAll('.kx-entry')[1].querySelector('.kx-business').textContent,'仅限日志采集');
 assert.equal(d.querySelector('#kx img'),null);
 const preview=field('preview-module');
 preview.value='other';preview.dispatchEvent(new w.Event('change',{bubbles:true}));
 assert.equal(d.querySelectorAll('.kx-usage p:not([hidden])').length,1);
 assert.match(d.querySelector('.kx-usage p:not([hidden])').textContent,/统一时区/);
 click('editNote');
 assert.equal(field('business').value,'all');
 field('business').value='module';await save();
 assert.equal(writes()[1][2].revision,'m1x');
 assert.equal(d.querySelectorAll('.kx-usage p:not([hidden])').length,0);
 d.querySelector('[data-source=dts]').click();
 d.querySelectorAll('[data-kx=editNote]')[1].click();
 assert.equal(field('condition'),null);
 field('kind').value='正向';field('stage').value='问题解决';field('business').value='all';
 await save();
 assert.deepEqual(writes()[2],['PATCH','/api/issues/experience/'+tracked.id,{revision:'r1',index:1,stage:'问题解决',kind:'正向',text:'不要直接判为性能问题',allModules:true}]);
 assert.doesNotMatch(d.querySelector('.kx-review').textContent,/未勾选/);
 assert.match(d.querySelectorAll('.kx-entry')[1].textContent,/正向 · 问题解决\s+全部业务/);
});

test('无模块通用经验改为指定业务时须补模块，输入错误保留编辑，冲突只刷新并停用过期经验',async t=>{
 const row=manualEntry();
 row.module='';row.notes=[{...row.notes[0],scope:'仅限当前版本',allModules:true}];
 const {d,w,calls,click}=await openExperience(t,'#experience',(url,body,method)=>{
  if(method==='PATCH'){
   if(body.text==='核对时区')return {status:400,message:'请修改内容'};
   row.stale=true;row.revision='m2';row.notes[0].text='另一版本';
   return {status:409,message:'经验已变化'};
  }
  return {items:url===manualUrl?[row]:[]};
 });
 const save=async()=>{d.querySelector('[data-kx-save]').click();await tick();};
 click('editNote');
 const module=d.querySelector('#kx-module'),business=d.querySelector('#kx-business');
 assert.equal(module.parentElement.hidden,true);
 business.value='module';business.dispatchEvent(new w.Event('input',{bubbles:true}));
 assert.equal(module.parentElement.hidden,false);
 await save();
 assert.match(d.querySelector('#kx-edit [role=alert]').textContent,/填写有效的业务模块/);
 module.value='日志采集';
 const text=d.querySelector('#kx-text');
 text.value='password=secret';await save();
 assert.equal(calls.length,2);
 text.value='核对时区';await save();
 assert.equal(calls[2][2].module,'日志采集');
 assert.match(d.querySelector('#kx-edit [role=alert]').textContent,/请修改内容/);
 assert.equal(d.querySelector('#kx-text').value,'核对时区');
 text.value='核对任务号';await save();
 assert.deepEqual(calls.map(c=>c[0]),['GET','GET','PATCH','PATCH','GET','GET']);
 assert.equal(d.querySelector('#kx-edit'),null);
 assert.match(d.querySelector('#kx [role=alert]').textContent,/经验已变化/);
 assert.match(d.querySelector('.kx-review').textContent,/另一版本/);
 assert.equal(d.querySelector('[data-kx=editNote]'),null);
 assert.equal(d.querySelector('[data-kx-usage]'),null);
 assert.ok(d.querySelector('[data-kx=deleteNote]'));
});

test('DTS 草稿按条指定业务范围，未修改的条目沿用模块，撤回后保留选择',async t=>{
 const row=experienceFixture();
 const {d,calls,change,click}=await openExperience(t,'#experience?id='+row.id,(_url,body)=>{
  if(!body)return {items:[row]};
  row.revision+='x';row.notes=body.notes??row.notes;
  row.group=body.action==='confirm'?'confirmed':'draft';
  return {item:row};
 });
 change(0,'allModules','all');
 assert.match(d.querySelector('.kx-foot').textContent,/其中 1 条适用全部业务/);
 click('confirm');await tick();
 assert.deepEqual(calls[1][2].notes,[{...experienceFixture().notes[0],allModules:true},experienceFixture().notes[1]]);
 assert.deepEqual([...d.querySelectorAll('.kx-business')].map(el=>el.textContent),['全部业务','仅限故障助手']);
 click('edit');await tick();
 assert.equal(d.querySelector('[data-part=allModules]').value,'all');
});

test('复盘经验仅在显式选择全部版本后跨版本，业务和版本分别筛选，可恢复为仅问题单版本',async t=>{
 const row=manualEntry();
 row.notes[0].scope='无额外条件';
 row.notes[1].allModules=true;
 const {d,w,calls,click}=await openExperience(t,'#experience',(url,body,method)=>{
  if(method!=='PATCH')return {items:url===manualUrl?[row]:[]};
  const {revision,index,...patch}=body;
  Object.assign(row.notes[index],patch);
  row.revision=revision+'x';
  return {item:row};
 });
 const field=name=>d.querySelector('#kx-'+name);
 const select=(name,value)=>{
  const el=field(name);
  el.value=value;el.dispatchEvent(new w.Event('change',{bubbles:true}));
 };
 const shown=()=>[...d.querySelectorAll('.kx-usage p:not([hidden])')].map(p=>p.textContent);
 const save=async()=>{d.querySelector('[data-kx-save]').click();await tick();};
 d.querySelector('[data-kx-usage] summary').click();
 select('preview-version','other');
 assert.deepEqual(shown(),[]);
 click('editNote');
 assert.equal(field('condition').value,'');
 assert.deepEqual([...field('version').options].map(o=>o.textContent),['仅问题单版本（27B）','全部版本']);
 assert.equal(field('version').value,'current');
 select('version','all');
 assert.match(field('impact').textContent,/日志采集的 全部版本 同类问题/);
 await save();
 assert.equal(calls.at(-1)[2].versionScope,'all');
 assert.equal(row.version,'27B');
 assert.deepEqual([...d.querySelectorAll('.kx-version')].map(el=>el.textContent),['全部版本','27B']);
 assert.deepEqual(shown(),['可参考 · 核对时区']);
 select('preview-module','other');
 assert.deepEqual(shown(),[]);
 select('preview-version','current');
 assert.equal(shown().length,1);
 assert.match(shown()[0],/观察采集服务/);
 select('preview-module','module');
 assert.equal(shown().length,2);
 select('preview-version','other');
 click('editNote');
 assert.equal(field('version').value,'all');
 select('version','current');
 await save();
 assert.equal(calls.at(-1)[2].versionScope,'current');
 assert.deepEqual(shown(),[]);
});

test('DTS 草稿的版本限制逐条确认，撤回、再次录入和单条编辑保持范围',async t=>{
 const row=experienceFixture();
 const {d,w,calls,change,click}=await openExperience(t,'#experience?id='+row.id,(_url,body,method)=>{
  if(!body)return {items:[row]};
  if(method==='PATCH')row.notes[body.index].versionScope=body.versionScope;
  else{
   row.notes=body.notes??row.notes;
   row.group=body.action==='confirm'?'confirmed':'draft';
  }
  row.revision+='x';
  return {item:row};
 });
 change(0,'versionScope','all');
 change(1,'allModules','all');
 assert.match(d.querySelector('.kx-foot').textContent,/其中 1 条适用全部版本/);
 click('confirm');await tick();
 assert.deepEqual(calls.at(-1)[2].notes,[{...experienceFixture().notes[0],versionScope:'all'},{...experienceFixture().notes[1],allModules:true}]);
 click('edit');await tick();
 assert.deepEqual([...d.querySelectorAll('[data-part=versionScope]')].map(el=>el.value),['all','current']);
 click('confirm');await tick();
 click('editNote');
 const field=d.querySelector('#kx-version');
 assert.equal(field.value,'all');
 field.value='current';field.dispatchEvent(new w.Event('input',{bubbles:true}));
 assert.match(d.querySelector('#kx-impact').textContent,/故障助手的 27B 同类问题/);
 d.querySelector('[data-kx-save]').click();await tick();
 assert.equal(calls.at(-1)[0],'PATCH');
 assert.equal(calls.at(-1)[2].versionScope,'current');
 assert.deepEqual([...d.querySelectorAll('.kx-version')].map(el=>el.textContent),['27B','27B']);
});
