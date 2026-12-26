import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
import {bindLocalPictures,localEditor,localScreenshots,readLocal} from '../src/issue-local.js';

const ids=['aaaaaaaa-1111-4abc-89cd-123456789abc','bbbbbbbb-2222-4abc-89cd-123456789abc'];
const ticket={id:'LOCAL000001',title:'复现',localRevision:4,screenshotIds:ids};
const icon=()=>'<svg></svg>';

function editor(t,item){
 const {window:w}=new JSDOM('<dialog open>'+localEditor(item,[],icon)+'</dialog>');
 t.after(()=>w.close());
 const d=w.document.querySelector('dialog'),find=s=>d.querySelector(s);
 const active=new Map();
 let index=0;
 w.URL.createObjectURL=file=>{
  const src='blob:test/'+(++index);
  active.set(src,file);return src;
 };
 w.URL.revokeObjectURL=src=>active.delete(src);
 w.HTMLImageElement.prototype.decode=async function(){
  if(!active.get(this.src).size)throw Error('invalid image');
 };
 bindLocalPictures(d,item,icon);
 const detail=find('#ix-local-detail'),title=find('#ix-local-title');
 if(!item)title.value='复现';
 const fire=(node,type,props)=>{
  const event=new w.Event(type,{bubbles:true,cancelable:true});
  Object.assign(event,props);
  node.dispatchEvent(event);
  return event;
 };
 const paste=(files,text='',target=detail)=>fire(target,'paste',{clipboardData:{files,items:[],getData:kind=>kind==='text/plain'?text:''}});
 const file=(type='image/png',size=1)=>new w.File([new Uint8Array(size)],'原始文件名.png',{type});
 return {w,d,active,find,file,detail,title,paste,fire,read:()=>readLocal(d,item),
  save:find('[data-ix=saveLocal]'),error:find('.ix-image-error'),count:()=>d.querySelectorAll('[data-shot]').length};
}

test('图文混合粘贴按光标位置替换选区，仅提交纯文本和独立图片，连续粘贴保持顺序',async t=>{
 const {w,detail,title,save,read,file,paste,count}=editor(t);
 assert.equal(paste([],'普通文本').defaultPrevented,false);
 detail.value='前删除后';detail.setSelectionRange(1,3);
 assert.equal(paste([file()],'图注 <img src=x>').defaultPrevented,true);
 paste([file('image/webp')],'不覆盖标题',title);
 assert.equal(save.disabled,true);
 assert.equal(read(),undefined);
 await flush();
 assert.equal(save.disabled,false);
 assert.equal(count(),2);
 const body=read();
 assert.ok(body instanceof w.FormData);
 assert.deepEqual(JSON.parse(body.get('fields')),{title:'复现',detail:'前图注 <img src=x>后',version:'',occurredAt:'',environmentId:null});
 assert.deepEqual(body.getAll('screenshots').map(f=>[f.type,f.name]),[['image/png','screenshot-1.png'],['image/webp','screenshot-2.webp']]);
});

test('选择和拖入共用校验，逐批拒绝非图片、过大及损坏图片，包含读取中的文件最多 5 张',async t=>{
 const {active,find,detail,file,paste,fire,read,error,count}=editor(t);
 const picker=find('#ix-local-images');
 const choose=async files=>{
  Object.defineProperty(picker,'files',{value:files,configurable:true});
  fire(picker,'change');await flush();
 };
 await choose([file('image/svg+xml')]);assert.match(error.textContent,/仅支持/);
 await choose([file('image/png',5*1024*1024+1)]);assert.match(error.textContent,/超过 5 MB/);
 await choose([file(),file('image/png',0)]);assert.match(error.textContent,/无法打开/);
 assert.equal(count(),0);assert.equal(active.size,0);
 const dataTransfer={files:[file('image/jpeg')],types:['Files']};
 assert.ok(fire(detail,'dragover',{dataTransfer}).defaultPrevented);
 assert.ok(find('.ix-local-form[data-drag]'));
 assert.ok(fire(detail,'drop',{dataTransfer}).defaultPrevented);
 assert.equal(find('.ix-local-form[data-drag]'),null);
 paste(Array.from({length:4},()=>file()));paste([file()]);
 await flush();
 assert.equal(count(),5);assert.match(error.textContent,/最多 5/);
 assert.equal(find('[data-add-shot]').hidden,true);
 assert.equal(read().getAll('screenshots')[0].type,'image/jpeg');
 find('[data-remove-shot]').click();
 assert.equal(find('[data-add-shot]').hidden,false);
 assert.equal(active.size,4);assert.equal(error.textContent,'');
 assert.equal(read().getAll('screenshots').length,4);
});

test('仅编辑文字继续用 JSON，编辑图片保留指定旧图且只上传新图，取消不改变原单',async t=>{
 const {w,d,file,paste,read,find,count,active}=editor(t,ticket);
 assert.equal(count(),2);
 assert.equal(read().screenshotIds,undefined);
 find('[data-remove-shot]').click();
 assert.deepEqual(read().screenshotIds,[ids[1]]);
 paste([file()]);await flush();
 const body=read(),fields=JSON.parse(body.get('fields'));
 assert.equal(fields.localRevision,4);
 assert.deepEqual(fields.screenshotIds,[ids[1]]);
 assert.equal(body.getAll('screenshots').length,1);
 find('[data-remove-shot]').click();find('[data-remove-shot]').click();
 assert.deepEqual(read().screenshotIds,[]);
 paste([file()]);await flush();
 d.open=false;d.dispatchEvent(new w.Event('close'));
 assert.equal(active.size,0);
 assert.equal(ticket.screenshotIds.length,2);
});

test('关闭弹窗时丢弃尚在读取的文件，详情只使用本单截图地址并转义摘要',async t=>{
 const {w,d,active,paste,file,count}=editor(t);
 const pending=Promise.withResolvers();
 w.HTMLImageElement.prototype.decode=()=>pending.promise;
 paste([file()]);await flush();
 d.open=false;d.dispatchEvent(new w.Event('close'));
 pending.resolve();await flush();
 assert.equal(active.size,0);assert.equal(count(),0);
 const html=localScreenshots({...ticket,screenshotIds:[ids[0],'https://invalid.example/image.png']},'<img src=x>');
 assert.ok(html.includes('/api/issues/'+ticket.id+'/screenshots/'+ids[0]));
 assert.match(html,/&lt;img src=x&gt;/);
 assert.doesNotMatch(html,/invalid\.example|data-remove-shot/);
 assert.equal(localScreenshots({...ticket,id:'../illegal'}),'');
});
