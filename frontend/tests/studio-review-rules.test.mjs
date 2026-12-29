import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createStudio} from './helpers/studio-harness.mjs';

test('MR rules use workspace navigation, save team config, preview and escape user input',async()=>{
 const defaults=['目标','影响','意见'];
 const skill={title:'code-review-skill',version:'1.2'};
 let reads=0,config={revision:0,skill,defaults,base:defaults,rules:[]},preview,conflict=false;
 const page=await createStudio({route:'automation/group-mr',beforeParse(w){
  const original=w.fetch;
  w.fetch=async(url,opts={})=>{
   if(!String(url).startsWith('/api/automation/group-mr/rules'))return original(url,opts);
   if(url.endsWith('/skill'))return Response.json({content:'<b>团队检视要求</b>',skill});
   if(url.endsWith('preview')){preview=JSON.parse(opts.body);return Response.json({revision:config.revision,count:1,prompt:'<b>preview</b>'});}
   if(opts.method==='PUT'){
    if(conflict)return Response.json({message:'请重新加载'},{status:409});
    const data=JSON.parse(opts.body);assert.equal(data.revision,config.revision);
    config={...config,...data,revision:data.revision+1};
   }
   if(!opts.method||opts.method==='GET')reads++;
   return Response.json(config);
  };
 }});
 const {find,click,input,errors}=page;
 try{
  await click('[data-open-rules]');
  assert.ok(find('.ux-shell #rules'));
  await click('[data-action=new]');
  await input('#drawer [name=title]','批量 SQL');
  await input('#drawer [name=body]','<b>参数上限</b>');
  assert.equal(find('#drawer [name=repo]').placeholder,'全部仓库');
  const form=find('#drawer form');
  await page.w.eval('loadSchedules()');
  assert.equal(find('#drawer form'),form);
  assert.equal(page.w.eval('groupMrUi.poll'),null);
  assert.equal(reads,1);
  await input('#drawer [name=repo]','A/Demo');
  await click('#drawer .primary');
  assert.equal(config.rules.length,1);
  assert.equal(find('#rules .body').textContent,'<b>参数上限</b>');
  await click('[data-action=toggle]');assert.equal(config.rules[0].enabled,false);
  await click('[data-action=inspect]');assert.equal(preview.repo,'A/Demo');
  assert.equal(find('#view pre').textContent,'<b>preview</b>');
  await click('[data-tab="1"]');
  assert.equal(find('[data-manage-mr-skills]').getAttribute('href'),'/knowledge.html#skills');
  assert.equal(find('[data-skill] summary').textContent,'检视 Skill · code-review-skill v1.2');
  await click('[data-skill] summary');
  assert.equal(find('[data-skill] pre').textContent,'<b>团队检视要求</b>');
  await input('#view textarea','新的目标');await page.w.eval('render(false)');
  assert.equal(find('#view textarea').value,'新的目标');
  assert.equal(reads,1);
  await click('[data-action=save]');
  assert.equal(config.base[0],'新的目标');
  await click('[data-default="0"]');await click('[data-action=save]');assert.equal(config.base[0],'目标');
  await click('[data-tab="0"]');conflict=true;await click('[data-action=toggle]');
  assert.equal(find('[data-rule-message]').textContent,'请重新加载');
  assert.equal(find('[data-action=toggle]').getAttribute('aria-checked'),'false');
  await click('[data-group-mr-config-back]');find('[data-open-rules]');assert.ok(page.w.eval('groupMrUi.poll'));
  assert.deepEqual(errors,[]);
 }finally{page.close();}
});

test('规则列表保留选中焦点及滚动，长路径、长正文和空结果在详情内显示',async t=>{
 const repo='Demo/'+('VeryLongPath/'.repeat(24))+'Service';
 const rules=['全局规则','检查'.repeat(40)].map((name,i)=>({id:String(i),name,body:'检查内容'.repeat(900),repo:i?repo:'',high:true,enabled:true}));
 const page=await createStudio({route:'automation/group-mr',beforeParse(w){
  const original=w.fetch;
  w.fetch=(url,opts)=>url==='/api/automation/group-mr/rules'?Promise.resolve(Response.json({revision:1,rules})):original(url,opts);
 }});
 t.after(page.close);
 const {find,click,input,d,errors}=page;
 await click('[data-open-rules]');
 const list=find('#rules .rule-list .scroll'),name=find('#rules tr[data-id="1"] .name');
 list.scrollTop=60;name.focus();name.click();
 assert.equal(find('#rules .scroll'),list);assert.equal(list.scrollTop,60);
 assert.equal(d.activeElement,name);assert.equal(find('#rules .sel .name'),name);
 assert.equal(find('#rules .detail .rule-scope').textContent,repo);
 assert.equal(find('#rules .detail .body').textContent,rules[1].body);
 assert.equal(d.querySelectorAll('#rules .rule-actions button').length,3);
 await input('[data-query]','无匹配');
 assert.match(find('#rules #list').textContent,/没有匹配/);
 assert.equal(d.querySelector('#rules .rule-actions'),null);
 await click('[data-action=reset]');
 assert.equal(find('#rules .detail h2').textContent,'全局规则');
 assert.deepEqual(errors,[]);
});
