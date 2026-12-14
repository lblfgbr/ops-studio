import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createStudio} from './helpers/studio-harness.mjs';

test('MR rules use workspace navigation, save team config, preview and escape user input',async()=>{
 const defaults=['目标','影响','意见'];
 let config={revision:0,defaults,base:defaults,rules:[],repositories:['A/Demo']},preview,conflict=false;
 const page=await createStudio({route:'automation/group-mr',beforeParse(w){
  const original=w.fetch;
  w.fetch=async(url,opts={})=>{
   if(!String(url).startsWith('/api/automation/group-mr/rules'))return original(url,opts);
   if(url.endsWith('preview')){preview=JSON.parse(opts.body);return Response.json({revision:config.revision,count:1,prompt:'<b>preview</b>'});}
   if(opts.method==='PUT'){
    if(conflict)return Response.json({message:'请重新加载'},{status:409});
    const data=JSON.parse(opts.body);assert.equal(data.revision,config.revision);
    config={...config,...data,revision:data.revision+1};
   }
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
  await input('#drawer [name=repo]','A/Demo');
  await click('#drawer .primary');
  assert.equal(config.rules.length,1);
  assert.equal(find('#rules .body').textContent,'<b>参数上限</b>');
  await click('[data-action=toggle]');assert.equal(config.rules[0].enabled,false);
  await click('[data-action=inspect]');assert.equal(preview.repo,'A/Demo');
  assert.equal(find('#view pre').textContent,'<b>preview</b>');
  await click('[data-tab="1"]');await input('#view textarea','新的目标');await click('[data-action=save]');
  assert.equal(config.base[0],'新的目标');
  await click('[data-default="0"]');await click('[data-action=save]');assert.equal(config.base[0],'目标');
  await click('[data-tab="0"]');conflict=true;await click('[data-action=toggle]');
  assert.equal(find('[data-rule-message]').textContent,'请重新加载');
  assert.equal(find('[data-action=toggle]').getAttribute('aria-checked'),'false');
  await click('[data-group-mr-config-back]');find('[data-open-rules]');
  assert.deepEqual(errors,[]);
 }finally{page.close();}
});
