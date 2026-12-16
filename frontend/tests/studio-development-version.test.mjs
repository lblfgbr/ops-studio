import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudio} from './helpers/studio-harness.mjs';

const path='/api/automation/development-version';
test('通用配置独立保存公共在研版本，预览和取消不写入',async t=>{
 const app=await createStudio({route:'home/settings'});t.after(app.close);
 const {click,input,find,d,requests,errors}=app;
 const open=()=>click('[data-qw-drawer="shared-version"]');
 const writes=()=>requests.filter(r=>r.method!=='GET');
 assert.equal(find('#sc-version-state').textContent,'27B');
 await open();
 assert.equal(find('#sc-active-version').value,'27B');
 await input('#sc-active-version','xx');
 assert.equal(find('#sc-active-version').checkValidity(),false);
 assert.equal(find('#sc-version-preview').hidden,true);
 await click('[data-qw-save]');
 await input('#sc-active-version','27a');
 assert.equal(find('#sc-active-version').value,'27A');
 assert.match(find('#sc-version-preview').textContent,/27A.*在研master27B.*维护br_MAEV100R027C10_release/);
 await click('.qw-drawer-foot [data-qw-close]');
 assert.equal(writes().length,0);
 await open();
 assert.equal(find('#sc-active-version').value,'27B');
 await input('#sc-active-version','28a');
 await click('[data-qw-save]');
 assert.equal(find('#sc-version-state').textContent,'28A');
 assert.equal(d.querySelector('.qw-drawer'),null);
 await open();
 await input('#sc-active-version','');
 await click('[data-qw-save]');
 assert.equal(find('#sc-version-state').textContent,'自动推断');
 assert.deepEqual(Array.from(writes(),r=>[r.path,r.method,r.body.active,r.body.previous]),[[path,'PUT','28A','27B'],[path,'PUT','','28A']]);
 assert.deepEqual(errors,[]);
});

test('读取在研版本失败时不允许空白保存，重新打开可恢复',async t=>{
 let fail=true;
 const app=await createStudio({route:'home/settings',beforeParse(w){
  const request=w.fetch;
  w.fetch=(url,options)=>url===path&&fail?Promise.resolve(Response.json({message:'读取失败'},{status:503})):request(url,options);
 }});
 t.after(app.close);
 const {find,d,click,errors}=app;
 assert.equal(find('#sc-version-state').textContent,'读取失败');
 await click('[data-qw-drawer="shared-version"]');
 assert.equal(d.querySelector('[data-qw-save]'),null);
 assert.equal(find('.qw-notice').textContent,'读取失败');
 await click('[data-qw-close]');
 fail=false;
 await click('[data-qw-drawer="shared-version"]');
 assert.equal(find('#sc-active-version').value,'27B');
 assert.deepEqual(errors,[]);
});
