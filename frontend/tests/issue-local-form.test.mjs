import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {localEditor,localEnvironmentOptions,readLocal} from '../src/issue-local.js';
import {localVersion,version} from '../../shared/issue-version.ts';

function editor(t,ticket){
 const {window}=new JSDOM('<dialog open>'+localEditor(ticket)+'</dialog>');
 t.after(()=>window.close());
 const d=window.document.querySelector('dialog');
 return {d,field:key=>d.querySelector('#ix-local-'+key),read:()=>readLocal(d,ticket)};
}

test('新建只需标题，空白、非法内容或版本会聚焦错误字段，不清空描述',t=>{
 const {d,field,read}=editor(t);
 const title=field('title'),detail=field('detail'),raw=field('version');
 assert.equal(title.maxLength,500);
 assert.equal(detail.maxLength,8000);
 assert.equal(raw.maxLength,160);
 title.value='  ';
 assert.equal(read(),undefined);
 assert.equal(d.ownerDocument.activeElement,title);
 title.value='  导出失败 ';
 title.dispatchEvent(new d.ownerDocument.defaultView.Event('input'));
 assert.equal(d.querySelector('#ixerr').textContent,'');
 assert.deepEqual(read(),{title:'导出失败',detail:'',version:'',occurredAt:'',environmentId:null});
 detail.value='错误\n详情';
 raw.value='27C';
 assert.equal(read(),undefined);
 assert.equal(d.ownerDocument.activeElement,raw);
 assert.match(d.querySelector('#ixerr').textContent,/27B/);
 raw.value='27B';
 assert.equal(read().detail,'错误\n详情');
 detail.value='文字\x01';
 assert.equal(read(),undefined);
 assert.equal(d.ownerDocument.activeElement,detail);
});

test('本地单内容按文本回显，编辑保留手动版本、原始修订号、北京时间和手动环境',t=>{
 const env={id:9,name:'容器</option></select><script>0</script>',type:'CONTAINER'};
 const ticket={id:'LOCAL000009',title:'" /><img src=x>',detail:'</textarea><b>文本</b>',b:'27B',manual:{raw:'28A'},
  environmentLink:{...env,match:'手动关联'},occurredAt:'2026-12-24 08:00:01',localRevision:8};
 const {d,field,read}=editor(t,ticket);
 assert.equal(d.querySelector('script,img,b'),null);
 const expected={title:ticket.title,detail:ticket.detail,version:'28A',environmentId:9,occurredAt:ticket.occurredAt,localRevision:8};
 assert.deepEqual(read(),expected);
 field('env').innerHTML=localEnvironmentOptions(ticket,[env]);
 assert.equal(field('env').options.length,2);
 assert.deepEqual(read(),expected);
 field('time').value='2026-12-24T08:11:22.001';
 assert.equal(read(),undefined);
 field('time').value='2026-12-24T08:11';
 field('env').value='';
 assert.deepEqual(read(),{...expected,environmentId:null,occurredAt:'2026-12-24 08:11:00'});
 // Automatic matches must not silently become pinned on save.
 field('env').innerHTML=localEnvironmentOptions({environmentLink:{...env,match:'名称'}},[env]);
 assert.equal(read().environmentId,null);
});

test('本地简写和完整产品版本映射到相同分支，DTS 仍只接受完整版本',()=>{
 const full='MAE V100R027C10';
 assert.equal(localVersion('27b','26B').branch,version(full,'','26B').branch);
 assert.equal(localVersion('27B','27B').branch,'master');
 assert.equal(localVersion(full,'27B').code,'27B');
 assert.equal(localVersion('27A','26B').branch,'br_MAEV100R027C00_release');
 for(const raw of ['','0B','027A','27C','1000B'])assert.equal(localVersion(raw).code,'');
 assert.equal(version('27B','').code,'');
});
