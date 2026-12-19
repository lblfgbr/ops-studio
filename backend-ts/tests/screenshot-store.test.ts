import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {TaskStore} from '../src/platform/store.js';
import {ScreenshotStore,type ScreenshotBlob} from '../src/modules/issues/screenshot-store.js';

const id='DTS10001',other='DTS10002',first='123456789abc',second='abcdef123456';
function image(label:string):ScreenshotBlob{
 return {id:randomUUID(),mime:'image/png',data:Buffer.from(label)};
}
function fixture(t:TestContext){
 const store=new TaskStore(':memory:'),images=new ScreenshotStore(store);
 t.after(()=>store.close());
 for(const ticket of [id,other])store.putRecord('issue-data',ticket,{id:ticket});
 for(const seq of [first,second])store.putRecord('issue-fix-input',seq,{title:'测试'});
 const count=()=>store.db.prepare('SELECT count(*) AS n FROM issue_screenshots').get()?.n;
 return {store,images,count};
}

test('仅快照当前单据明确列出的原图，重抓和删除单据后各历史任务仍引用当时的图片',t=>{
 const {store,images,count}=fixture(t);
 const a=image('first'),b=image('not-selected'),c=image('second'),d=image('other');
 images.replace(id,[a,b]);images.replace(other,[d]);
 images.capture(id,first,[a.id,a.id,d.id,randomUUID()]);
 images.replace(id,[a,b]);
 images.replace(id,[c]);
 images.capture(id,second,[a.id,c.id]);
 assert.equal(count(),3);
 assert.deepEqual(images.read(id,a.id),{mime:a.mime,data:a.data});
 assert.equal(images.read(id,b.id),undefined);
 assert.equal(images.read(id,d.id),undefined);
 assert.equal(images.read(other,a.id),undefined);
 assert.equal(images.read(id,'https://example.test/image'),undefined);
 store.putRecord('issue-fix-input',first,{title:'补充资料'});
 store.deleteRecord('issue-data',id);
 store.deleteRecord('issue-data',other);
 assert.equal(count(),2);
 assert.equal(images.read(other,d.id),undefined);
 assert.deepEqual(images.read(id,c.id)?.data,c.data);
 store.deleteRecord('issue-fix-input',first);
 assert.equal(images.read(id,a.id),undefined);
 assert.deepEqual(images.read(id,c.id)?.data,c.data);
 store.deleteRecord('issue-fix-input',second);
 assert.equal(count(),0);
});

test('同图多次快照不复制字节，清空当前图片后最后一个引用删除时清理',t=>{
 const {store,images,count}=fixture(t);
 const a=image('shared');
 images.replace(id,[a]);
 images.capture(id,first,[a.id]);images.capture(id,first,[a.id]);images.capture(id,second,[a.id]);
 assert.equal(count(),1);
 images.replace(id,[]);
 store.deleteRecord('issue-fix-input',first);
 assert.deepEqual(new ScreenshotStore(store).read(id,a.id)?.data,a.data);
 store.deleteRecord('issue-fix-input',second);
 assert.equal(count(),0);
});

test('替换和快照服从外层事务，冲突不会篡改已有原图或留下孤立数据',t=>{
 const {store,images,count}=fixture(t);
 const a=image('initial'),b=image('next');
 images.replace(id,[a]);
 store.db.exec('BEGIN IMMEDIATE');
 images.capture(id,first,[a.id]);
 images.replace(id,[b]);
 assert.equal(count(),2);
 assert.throws(()=>images.replace(other,[image('transient'),a]),/编号冲突/);
 assert.equal(count(),2);
 assert.ok(store.db.isTransaction);
 store.db.exec('ROLLBACK');
 assert.equal(count(),1);
 assert.deepEqual(images.read(id,a.id)?.data,a.data);
 assert.equal(images.read(id,b.id),undefined);
 assert.throws(()=>images.replace(id,[b,{...a,data:Buffer.from('modified')}]),/编号冲突/);
 assert.deepEqual(images.read(id,a.id)?.data,a.data);
 assert.equal(count(),1);
 images.replace(id,[]);
 assert.equal(count(),0);
 store.deleteRecord('issue-data',id);
 assert.throws(()=>images.replace(id,[b]));
 assert.equal(count(),0);
});
