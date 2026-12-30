import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const source=['agent-display','issue-experience','skill-library','knowledge-center'].map(name=>
 readFileSync(new URL('../src/'+name+'.js',import.meta.url),'utf8').replace(/^import .*;$/gm,'').replace(/^export /gm,'')).join('\n');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function setup(t,upload){
 const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html#skills',runScripts:'outside-only'});
 t.after(()=>dom.window.close());
 const w=dom.window,d=w.document,requests=[];
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};
 const skill={id:'code-review-skill',title:'code-review-skill',icon:'review',desc:'检查变更',on:true,
  revision:4,version:'1.1',route:{mr:'auto',issue:'off',biz:{}}};
 const files={text:'## 说明\n<img src=x onerror=alert(1)>',refs:[{name:'reference/note.md',body:'首版'}],
  rawHeader:'---\nname: code-review-skill\ndescription: 检查变更\n---'};
 const catalog=[skill];
 let fail=false;
 w.fetch=async(url,o={})=>{
  const path=url.slice('/api/skills'.length),ok=data=>({ok:true,json:async()=>data});
  if(url.startsWith('/api/knowledge'))return ok({folders:[],documents:[]});
  if(path==='/import'){
   if(upload)return ok(await upload(o.body.get('file')));
   assert.equal(o.body.get('file').name,'SKILL.md');
   return ok({...files,title:'日志分析',desc:'检查日志'});
  }
  if(o.method==='PUT'||o.method==='POST'){
   const patch=JSON.parse(o.body);
   requests.push(patch);
   if(fail)return {ok:false,json:async()=>({message:'已被其他人修改'})};
   if(o.method==='PUT'){
    const record=catalog.find(s=>path==='/'+s.id);
    return ok(Object.assign(record,patch,{revision:record.revision+1}));
   }
   const entry={...patch,id:'logs',version:'1.0',revision:1,icon:'box'};
   catalog.unshift(entry);return ok(entry);
  }
  if(path==='/code-review-skill')return ok({...skill,...files,history:[{...skill,version:'1.0'}]});
  if(path==='/code-review-skill/versions/1.0')return ok({...skill,...files,version:'1.0',text:'之前的内容'});
  if(path==='/logs')return ok({...catalog.find(s=>s.id==='logs'),history:[]});
  if(path==='')return ok({skills:structuredClone(catalog),modules:['近端探测','故障助手']});
  throw Error('意外请求 '+url);
 };
 const $=sel=>d.querySelector(sel);
 const change=(selector,value,type='change')=>{
  const el=$(selector);el.value=value;el.dispatchEvent(new w.Event(type,{bubbles:true}));
 };
 const click=key=>$(key.startsWith('[')?key:'[data-sk='+key+']').click();
 w.eval(source);await tick();
 assert.equal($('.kc-tabs [aria-current=page]').textContent,'Skill 库');
 return {$,change,click,requests,w,conflict:()=>{fail=true}};
}

test('MR 固定使用内置 Skill，问题单按指定业务生效，取消和冲突不扩大范围',async t=>{
 const {$,change,click,requests,conflict}=await setup(t);
 const issue='[data-scene=issue]',mr='[data-scene=mr]';
 assert.equal($(mr),null);
 assert.match($('.sk-row[data-id]').textContent,/内置 · 默认加载/);
 assert.equal($('[data-sk=toggle]').disabled,true);
 assert.equal($(issue).value,'off');
 assert.equal($('[data-sk=scope]'),null);
 change(issue,'auto');assert($('[data-sk=submit]').disabled);click('close');
 assert.equal(requests.length,0);assert.equal($(issue).value,'off');
 change(issue,'manual');click('[value="近端探测"]');
 change('dialog [type=search]','故障','input');
 assert.equal($('dialog [value="近端探测"]'),null);
 click('submit');await tick();
 assert.deepEqual(requests[0],{revision:4,route:{mr:'auto',issue:'off',biz:{近端探测:'manual'}}});
 assert.equal($('[data-sk=scope]').textContent,'近端探测');
 click('preview');
 assert.match($('[data-results]').textContent,/按需选择 · 1/);
 change('[data-biz]','故障助手');assert.doesNotMatch($('[data-results]').textContent,/code-review-skill/);
 change('[data-module]','mr');assert.match($('[data-results]').textContent,/默认加载 · 1/);
 click('close');
 change(issue,'auto');await tick();
 assert.deepEqual(requests[1],{revision:5,route:{mr:'auto',issue:'off',biz:{近端探测:'auto'}}});
 click('scope');click('all');click('submit');await tick();
 assert.deepEqual(requests[2].route,{mr:'auto',issue:'auto',biz:{}});
 conflict();change(issue,'off');await tick();
 assert.equal($(issue).value,'auto');assert.match($('#sk-lib [role=alert]').textContent,/其他人修改/);
});

test('现有检视 Skill 支持安全查看正文、历史版本和修改参考文件',async t=>{
 const {$,click,change,requests}=await setup(t);
 click('detail');await tick();
 assert.match($('.sk-mark').textContent,/<img/);assert.equal($('img'),null);
 click('main');assert.match($('pre').textContent,/name: code-review-skill/);
 click('versions');click('[data-version="1.0"]');await tick();
 assert.deepEqual(Array.from($('.sk-content').querySelectorAll('a[download]'),link=>link.getAttribute('href')),[
  '/api/skills/code-review-skill/versions/1.1/export','/api/skills/code-review-skill/versions/1.0/export']);
 assert.match($('dialog+dialog .sk-mark').textContent,/之前的内容/);
 $('dialog+dialog [data-sk=close]').click();
 click('files');click('[data-index="1"]');
 $('dialog+dialog [data-sk=edit]').click();
 assert.equal($('[data-field=title]').readOnly,true);
 assert.equal($('[data-sk=replace]'),null);
 assert.equal($('[data-field=text]').value,'首版');
 change('[data-field=text]','新版','input');
 change('[data-edit-file]','0');click('submit');await tick();
 assert.equal(requests[0].refs[0].body,'新版');
 assert.match(requests[0].text,/说明/);
 assert.equal(requests[0].revision,4);
 assert.equal(requests[0].route.mr,'auto');
 assert.equal($('[data-sk=toggle]').disabled,true);
});

test('导入 Skill 需预览并确认保存，编辑器的场景设置先在本地生效',async t=>{
 const {$,click,change,requests,w}=await setup(t);
 click('import');
 Object.defineProperty($('input[type=file]'),'files',{value:[new w.File(['# 日志'],'SKILL.md')]});
 click('submit');await tick();
 assert.equal($('[data-field=title]').value,'日志分析');
 click('configure');assert.equal($('[data-scene=mr]'),null);
 change('dialog.sk-scope [data-scene=issue]','manual');click('[value="故障助手"]');
 $('dialog.sk-scope [data-sk=submit]').click();await tick();
 assert.equal(requests.length,0);
 click('submit');await tick();
 assert.equal(requests[0].on,true);
 assert.equal(requests[0].refs.length,1);
 assert.deepEqual(requests[0].route,{mr:'off',issue:'off',biz:{故障助手:'manual'}});
 change('[data-filter]','issue');assert.match($('[data-list]').textContent,/日志分析/);
 assert.doesNotMatch($('[data-list]').textContent,/code-review-skill/);
 click('preview');change('[data-module]','mr');
 assert.match($('[data-results]').textContent,/默认加载 · 1/);
 assert.doesNotMatch($('[data-results]').textContent,/日志分析/);click('close');
 click('toggle');click('submit');await tick();
 assert.deepEqual(requests[1],{on:false,revision:1});
});

const bundle={
 title:'日志分析',desc:'检查日志',text:'## 步骤\r\n读取日志',
 rawHeader:'---\r\nname: 日志分析\r\ndescription: 检查日志\r\ncustom: 1\r\n---\r',
 refs:[
  {name:'scripts/count.py',body:'print(1)'},
  {name:'assets/demo.png',body:'iVBORw0KGgo=',encoding:'base64'},
  {name:'assets/diagram.svg',body:'<svg onload="alert(1)"/>'},
  {name:'scripts/binary.js',body:'AP8=',encoding:'base64'},
  {name:'notes/test.mjs',body:'throw Error()'},
  {name:'scripts/run.sh',body:'echo test\r\n'}
 ]
};
async function choose({w,$},name='package.zip',size=1024){
 const file=new w.File(['zip'],name);
 Object.defineProperty(file,'size',{value:size});
 const dialog=$('input[type=file]').closest('dialog');
 Object.defineProperty(dialog.querySelector('input'),'files',{value:[file],configurable:true});
 dialog.querySelector('[data-sk=submit]').click();await tick();
}
test('完整包保留原始头和二进制内容，只读预览图片，SVG 和脚本均按文本处理',async t=>{
 const ui=await setup(t,file=>{assert.equal(file.name,'package.zip');return bundle});
 const {$,click,change,requests}=ui;
 click('import');assert.match($('dialog.sk-dialog').textContent,/导入时不执行脚本/);
 await choose(ui);
 assert.match($('.sk-editor').textContent,/未配置运行时仍可阅读资料/);
 const pick=index=>change('[data-edit-file]',String(index));
 pick(2);
 assert.equal($('[data-image] img').src,'data:image/png;base64,'+bundle.refs[1].body);
 assert.equal($('[data-field=text]').disabled,true);
 assert.equal($('[data-field=text]').value,'');
 pick(3);
 assert.equal($('[data-image] img'),null);
 assert.equal($('[data-field=text]').value,bundle.refs[2].body);
 pick(4);
 assert.match($('[data-image]').textContent,/二进制资源/);
 assert.doesNotMatch($('[data-doc-name]').textContent,/脚本/);
 pick(5);assert.doesNotMatch($('[data-doc-name]').textContent,/脚本/);
 pick(6);assert.match($('[data-doc-name]').textContent,/脚本/);
 pick(1);change('[data-field=text]','print(2)','input');
 pick(2);click('submit');await tick();
 assert.equal(requests[0].text,bundle.text);
 assert.equal(requests[0].rawHeader,bundle.rawHeader);
 assert.deepEqual(requests[0].refs,[{name:'scripts/count.py',body:'print(2)'},...bundle.refs.slice(1)]);
 click('detail');await tick();click('files');click('[data-index="2"]');
 assert($('dialog+dialog [data-file] img'));
 assert.equal($('dialog+dialog [data-sk=edit]'),null);
 $('dialog+dialog [data-sk=close]').click();
 click('[data-index="3"]');
 assert.equal($('[data-file] svg'),null);
 assert.equal($('[data-file] pre').textContent,bundle.refs[2].body);
});

test('编辑时替换整包保留指定业务，上传过大或取消不覆盖草稿，新文件头在保存后生效',async t=>{
 const updated={...bundle,rawHeader:bundle.rawHeader.replace('custom: 1','custom: 2'),refs:[bundle.refs[1]]};
 let uploads=0;
 const ui=await setup(t,()=>++uploads===1?bundle:updated);
 const {$,click,change,requests}=ui;
 click('import');await choose(ui);click('submit');await tick();
 change('[data-scene=issue]','auto');click('[value="近端探测"]');click('submit');await tick();
 click('edit');await tick();change('[data-field=text]','尚未保存','input');
 click('replace');await choose(ui,'too-large.zip',17*1024*1024+1);
 assert.match($('dialog+dialog [role=alert]').textContent,/17 MiB/);assert.equal(uploads,1);
 $('dialog+dialog [data-sk=close]').click();assert.equal($('[data-field=text]').value,'尚未保存');
 click('replace');await choose(ui,'updated.zip',17*1024*1024);
 assert.equal(uploads,2);assert.equal(requests.length,2);
 assert.equal($('[data-edit-file]').options.length,2);
 assert.match($('[data-summary]').textContent,/近端探测/);
 click('submit');await tick();
 assert.deepEqual(requests[2],{...updated,route:{mr:'off',issue:'off',biz:{近端探测:'auto'}},revision:2});
});
