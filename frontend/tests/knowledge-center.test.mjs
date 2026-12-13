import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
const source=readFileSync(new URL('../src/knowledge-center.js',import.meta.url),'utf8').replace("import './knowledge-center.css';",'');
const tick=()=>new Promise(r=>setTimeout(r,20));
test('tool loads real data, navigates nested directories and escapes untrusted filenames',async()=>{const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html',runScripts:'outside-only'});try{const {window:w}=dom;w.fetch=async()=>({ok:true,json:async()=>({folders:[{id:'a',parentId:null,name:'业务'},{id:'b',parentId:'a',name:'FMEMate'}],documents:[{id:'d',folderId:'b',name:'<img src=x onerror=alert(1)>.pdf',status:'ready',updatedAt:'2026-12-07'}]})});w.eval(source);await tick();assert.ok(w.document.querySelector('.kc-sidebar'));assert.ok(w.document.querySelector('.kc-home-hero'));assert.ok(w.document.querySelector('.kc-home-summary'));assert.ok(w.document.querySelector('.kc-home-folder-grid'));assert.equal(w.document.querySelectorAll('.kc-tabs [data-action=page]').length,4);assert.equal(w.document.querySelector('.kc-brand').getAttribute('href'),'/index.html#/home/tools');assert.match(w.document.body.textContent,/业务/);assert.equal(w.document.querySelectorAll('img').length,0);w.document.querySelector('[data-action="folder"][data-value="a"]').click();assert.match(w.location.hash,/library/);assert.ok(w.document.querySelector('[data-action="folder"][data-value="b"]'));w.document.querySelector('[data-action="folder"][data-value="b"]').click();assert.match(w.document.body.textContent,/全部资料 \/ 业务 \/ FMEMate/);assert.match(w.document.body.textContent,/可检索/);}finally{dom.window.close();}});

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
   return {ok:true,json:async()=>url.endsWith('/models')?{
    text:{active:true,model:'t',contextWindow:32768,maxOutputTokens:4096,url:'https://text.example/v1/chat/completions',hasKey:true},
    vision:{active:false,model:'',url:'',hasKey:false,docs:true,images:true}
   }:{folders:[],documents:[],answer:'结果',sources:[]}};
  };
  w.eval(source);await tick();
  d.querySelector('[data-action=models]').click();await tick();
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
  d.querySelector('.kc-home-ask [type=submit]').click();await tick();
  assert.equal(asked.image,'YWJj');
  assert.equal(asked.question,'图片内容？');
  assert.ok(d.querySelector('.chat #kc-picture'));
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
  paste(first);send();await tick();
  assert.equal(requests[0].image,'b25l');
  assert.equal(requests[0].question,'请解释');
  assert.equal(d.querySelector('.kc-sent-picture').src,'blob:preview-3');
  assert.equal(preview(),null);
  paste(second);send();await tick();
  assert.equal(requests[1].question,'请帮我解读这张图片。');
  assert.equal(requests[1].image,'dHdv');
  assert.equal(requests[1].history[0].picture,undefined);
  assert.ok(preview());
  assert.equal(requests.length,2);
  input().value='再试一下';send();await tick();
  assert.equal(requests[2].image,'dHdv');
  assert.equal(preview(),null);
  d.querySelector('[data-action=new-chat]').click();
  assert.ok(released.includes('blob:preview-3'));
  assert.equal(d.querySelector('.kc-sent-picture'),null);
 }finally{dom.window.close();}
});

test('library previews worksheet values safely, pages rows and asks about only this file',async()=>{
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#library',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  const file={id:'a',folderId:null,name:'数据.xlsx',status:'ready',updatedAt:'2026-12-13'};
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
  assert.equal(d.querySelector('.kv-head a').download,file.name);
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
