import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {designMarkup,bindDesign,copyDesign} from '../src/issue-design.js';

function fixture(t){
 const {window:w}=new JSDOM('<main></main>');
 t.after(()=>w.close());
 const root=w.document.querySelector('main');
 const get=selector=>root.querySelector(selector);
 const all=selector=>[...root.querySelectorAll(selector)];
 const change=(edit,name,tests)=>({edit,title:name,symbol:'limit'+edit,tests,
  where:'提交前',old:'未校验',rule:'不变更接口',verify:'核对保存次数'});
 const data={seq:'a12345678901',version:2,repo:'ReviewService',baseSha:'f'.repeat(40),solution:'修正上限',
  cause:'覆盖了配置',evidence:['不同角色共用默认值'],risks:'影响保存',validation:'先运行定向测试',
  design:{boundary:'确认上限',verification:[['角色','比对配置','确认差异']],options:[['服务端','统一限制','首选']],
   scope:'仅修改保存逻辑',rules:[['编辑','未超限','拒绝保存']],
   scenarios:[['编辑','超限','拒绝','不调用保存'],['浏览','只读','允许','展示原值'],['编辑','有效','允许','保存一次']],
   steps:['检查上限','保存'],flow:'检查 → 保存',exceptions:[['并发','复查','重复写入']],
   checks:[['越界','输入 11','没有写入'],['边界','输入 10','仅保存一次']],
   changes:[change(1,'校验角色',[1]),change(2,'增加判断',[1,2]),change(3,'覆盖边界',[2])],
   release:'复核配置',monitor:'观察失败率',rollback:'回退版本'},
  files:[
   {path:'src/save.js',kind:'code',fresh:false,hunks:[
    {oldStart:4,newStart:4,lines:['-save(10)','+save(limit)'],edits:[1,2]},
    {oldStart:9,newStart:9,lines:['-reset()'],edits:[1]}]},
   {path:'tests/save.test.js',kind:'test',fresh:true,hunks:[{oldStart:1,newStart:1,lines:['+assert(saved)'],edits:[3]}]},
   {path:'docs/save.md',kind:'doc',fresh:false,hunks:[{oldStart:7,newStart:7,lines:['+上限随角色变化'],edits:[4]}]}
  ]};
 function render(snapshot=data,place='main'){
  root.innerHTML=designMarkup(snapshot,place);
  bindDesign(root,snapshot,place);
 }
 return {data,render,w,get,all};
}

test('默认展开代码改动，支持多处改动共享片段、关联用例、分类和独立阅读状态',t=>{
 const {data,get,all,render}=fixture(t);
 const shown=()=>all('.sc-file:not([hidden]) h5').map(el=>el.textContent);
 render();
 assert.equal(all('.sd-chapter').length,8);
 assert.deepEqual(all('.sd-chapter[open]').map(el=>el.dataset.sdIndex),['4']);
 assert.deepEqual(shown(),['src/save.js']);
 const [first,second]=all('.sc-hunk');
 assert.match(first.textContent,/校验角色.*增加判断/s);
 assert.match(second.textContent,/见 1\.1/);
 assert.doesNotMatch(second.textContent,/校验角色/);
 assert.deepEqual([...first.querySelectorAll('[data-sd-case]')].map(el=>el.textContent),['T01','T02']);
 get('[data-sd-case="1"]').click();
 assert.match(get('.sc-check').textContent,/输入 11.*没有写入/s);
 get('[data-sd-case="2"]').click();
 assert.equal(get('[data-sd-case="1"]').getAttribute('aria-pressed'),'false');
 assert.match(get('.sc-check').textContent,/输入 10.*仅保存一次/s);
 get('[data-sd-mode]').click();
 assert.ok(first.querySelector('.sc-after'));
 assert.equal(second.querySelector('.sc-after'),null);
 get('[data-sd-file="1"]').click();
 assert.deepEqual(shown(),['tests/save.test.js']);
 assert.match(get('.sc-file:not([hidden])').textContent,/新增文件/);
 render(data,'chat');
 assert.deepEqual(shown(),['src/save.js']);
 assert.equal(get('.sc-after'),null);
 assert.ok(get('.sc-check').hidden);
 render();
 assert.deepEqual(shown(),['tests/save.test.js']);
 assert.ok(get('.sc-after'));
 assert.match(get('.sc-check').textContent,/仅保存一次/);
 get('[data-sd-file="2"]').click();
 assert.deepEqual(shown(),['docs/save.md']);
 get('[data-sd-toggle]').click();
 assert.equal(all('.sd-chapter[open]').length,8);
 assert.deepEqual(shown(),data.files.map(f=>f.path));
 get('[data-sd-toggle]').click();
 assert.equal(all('.sd-chapter[open]').length,0);
});

test('切换场景后仅保留该场景实际提供的条件，不外推缺失的组合',t=>{
 const {get,w,render}=fixture(t);
 render();
 function select(key,index){
  const el=get('[data-sd-select='+key+']');
  el.selectedIndex=index;
  el.dispatchEvent(new w.Event('change',{bubbles:true}));
 }
 assert.match(get('output').textContent,/不调用保存/);
 select('state',1);
 assert.match(get('output').textContent,/保存一次/);
 select('scene',1);
 assert.deepEqual([...get('[data-sd-select=state]').options].map(o=>o.textContent),['只读']);
 assert.match(get('output').textContent,/展示原值/);
 render();
 assert.match(get('output').textContent,/展示原值/);
});

test('设计字段缺失时仍能查看差异，脱敏和截断的文件不生成虚假说明或执行结果',t=>{
 const {data,get,render}=fixture(t);
 delete data.design;
 data.files=[
  {path:'config/private',kind:'other',fresh:false,redacted:true,hunks:[]},
  {path:'config/settings',kind:'other',fresh:false,truncated:true,hunks:[
   {oldStart:31,newStart:30,lines:['-[已脱敏]'],edits:[2],truncated:true}]}
 ];
 render();
 assert.match(get('.sc-code').textContent,/config\/private.*隐藏敏感内容.*config\/settings.*截断.*\[已脱敏\]/s);
 assert.match(get('.sd-doc').textContent,/覆盖了配置.*先运行定向测试/s);
 assert.equal(get('.sd-try,.sc-tabs,[data-sd-case]'),null);
 assert.ok(get('.sc-patch pre[data-truncated]'));
 assert.doesNotMatch(get('.sd-doc').textContent,/undefined|验证通过|执行成功/);
});

test('外部文本、代码、条件和用例只以纯文本展示',t=>{
 const {data,get,render}=fixture(t);
 const text='"><img src=x onerror=alert(1)><script>bad()</script>';
 data.files[0].path=text;
 data.files[0].hunks[0].lines=['+'+text];
 data.design.changes[0].symbol=text;
 data.design.checks[0]=[text,text,text];
 data.design.scenarios[0]=[text,text,text,text];
 render();
 get('[data-sd-case="1"]').click();
 for(const sel of ['.sc-file h5','.sc-add code','.sc-anchor code','.sc-check','output','option']){
  assert.ok(get(sel).textContent.includes(text),sel);
 }
 assert.equal(get('img,script,[onerror]'),null);
});

test('完整 Markdown 保留隐藏文件、原始差异和用例，剪贴板不可用时提供相同的已选中文本',async t=>{
 const {data,get,render,w}=fixture(t);
 data.files[2].hunks[0].lines.push('+```');
 data.design.changes[2].edit=8;
 data.design.rules[0][0]='编辑|新增';
 let copied;
 Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>{copied=text}}});
 render();
 get('[data-sd-mode]').click();
 get('[data-sd-copy]').click();
 for(const text of ['V2','ReviewService',data.baseSha,'编辑\\|新增','T01','T02','观察失败率','回退版本',
  '未定位到具体差异的说明','覆盖边界','-save(10)\n+save(limit)','+assert(saved)','````diff\n+上限随角色变化\n+```\n````']){
  assert.ok(copied.includes(text),text);
 }
 assert.equal(copied.match(/^## /gm).length,8);
 render();
 w.navigator.clipboard.writeText=async()=>{throw Error('denied')};
 await copyDesign(get('[data-sd-copy]'),data);
 const area=get('.sd-plain');
 assert.ok(area.readOnly);
 assert.equal(area.value,copied);
 assert.equal(area.selectionStart,0);
 assert.equal(area.selectionEnd,copied.length);
 area.blur();
 assert.equal(get('.sd-plain'),null);
});
