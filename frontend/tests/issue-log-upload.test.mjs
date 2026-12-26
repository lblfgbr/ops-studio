import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createLogUpload} from '../src/issue-log-upload.js';

const api='/api/issues/analysis';
const target={id:'LOCAL000001',branch:'master',repositories:['Demo'],materials:{services:[]}};
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
function panel(t){
 const {window:w}=new JSDOM('<main></main>');
 t.after(()=>w.close());
 const root=w.document.querySelector('main'),calls=[],events=[];
 const find=s=>root.querySelector(s);
 const success={logId:'a5231c65-57a0-4242-b924-b5962b7039bf',log:{source:'upload',files:1,skipped:0,summary:'ERROR 2 行'}};
 const mock={reply:success};
 const uploader=createLogUpload({esc,api,request:async(path,method,body)=>{
  calls.push({path,method,body});
  return mock.reply;
 }});
 function attach(){
  root.innerHTML='<div class="ia-upload"></div>';
  uploader.attach(find('.ia-upload'));
 }
 root.addEventListener('logselectionchange',e=>events.push(e.target));
 attach();
 function pick(files,kind='files'){
  const input=find('[data-log-files='+kind+']');
  Object.defineProperty(input,'files',{value:files,configurable:true});
  input.dispatchEvent(new w.Event('change',{bubbles:true}));
 }
 function file(name,path='',contents='INFO'){
  const item=new w.File([contents],name,{lastModified:1});
  Object.defineProperty(item,'webkitRelativePath',{value:path});
  return item;
 }
 return {...uploader,w,root,find,attach,calls,events,mock,success,pick,file};
}

test('上传日志要求先选文件，未选择时定位并阻止提交',async t=>{
 const {w,find,calls,validate,submit,pick,file}=panel(t);
 assert.equal(validate(),false);
 assert.equal(w.document.activeElement,find('[data-pick-logs=files]'));
 assert.match(find('[role=alert]').textContent,/请选择日志文件或文件夹/);
 pick([file('ignore.png'),file('empty.log','','')]);
 await assert.rejects(submit(target),/请选择/);
 assert.match(find('[role=alert]').textContent,/忽略 2 个/);
 assert.equal(calls.length,0);
});

test('多选与目录递归共用列表，过滤空文件和重复项，重绘保留选择，仅上传合成名称与预览范围',async t=>{
 const {w,find,attach,calls,events,pick,file,submit,root}=panel(t);
 assert.ok(find('[data-log-files=directory]').hasAttribute('webkitdirectory'));
 assert.ok(find('[data-log-files=files]').multiple);
 const first=file('private.log','private-a/child/private.log');
 pick([first,file('private.log','private-b/private.log'),file('photo.png'),file('app.out','','')],'directory');
 assert.match(find('[role=alert]').textContent,/忽略 2 个/);
 const markup='"><img src=x>.txt';
 pick([first,file('server.LOG.7.gz'),file('private.ZIP'),file(markup),file('messages-20261226')]);
 assert.equal(events.length,2);
 assert.equal(events[0],find('.ia-upload'));
 assert.ok(root.textContent.includes(markup));
 assert.equal(find('img'),null);
 assert.equal(calls.length,0);
 assert.match(find('[role=status]').textContent,/已选 6 个文件/);
 find('[data-remove-log]').click();
 assert.equal(events.length,3);
 attach();
 assert.match(find('[role=status]').textContent,/已选 5 个文件/);
 assert.doesNotMatch(root.textContent,/private-a/);
 const body={...target,note:'private-note',materials:{services:[],logId:'old',osmuJobId:'old',logSkip:'time'}};
 const original=structuredClone(body);
 await submit(body);
 assert.deepEqual(body,original);
 assert.equal(calls.length,1);
 assert.equal(calls[0].path,api+'/upload');
 assert.equal(calls[0].method,'POST');
 const data=calls[0].body;
 assert.ok(data instanceof w.FormData);
 assert.deepEqual([...data.keys()],['target',...Array(5).fill('files')]);
 assert.deepEqual(JSON.parse(data.get('target')),target);
 assert.deepEqual(data.getAll('files').map(f=>f.name),['log-1.log','log-2.gz','log-3.zip','log-4.txt','log-5.log']);
 assert.ok(data.getAll('files').every(f=>f.size===4&&!f.webkitRelativePath));
});

test('限制单次选择的文件数量和累计体积，移除后可重新添加',t=>{
 const {file,find,pick}=panel(t);
 const sized=(name,size)=>Object.defineProperty(file(name),'size',{value:size});
 pick([sized('first.log',64*1024*1024),file('second.txt')]);
 assert.match(find('[role=alert]').textContent,/忽略 1 个/);
 assert.match(find('[role=status]').textContent,/已选 1 个文件 · 64.00 MB/);
 find('[data-remove-log]').click();
 pick(Array.from({length:101},(_,i)=>file(i+'.log')));
 assert.match(find('[role=alert]').textContent,/忽略 1 个/);
 assert.match(find('[role=status]').textContent,/已选 100 个文件/);
});

test('只复用同一选择和分析范围的有效回执，换范围、换文件、过期及主动失效后需重新提交',async t=>{
 const {file,pick,calls,submit,clearReceipt,find}=panel(t);
 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 pick([file('a.log')]);
 await Promise.all([submit(target),submit(target)]);
 now+=13*60_000;
 await submit(target);
 assert.equal(calls.length,1);
 now+=60_000;
 await submit(target);
 await submit({...target,branch:'other'});
 assert.equal(calls.length,3);
 clearReceipt();
 await submit({...target,branch:'other'});
 pick([file('b.log')]);
 await submit({...target,branch:'other'});
 find('[data-remove-log]').click();
 await submit({...target,branch:'other'});
 assert.equal(calls.length,6);
});

test('失效的异步上传、异常和空回执都不能进入分析，不自动重试',async t=>{
 const {mock,success,file,pick,calls,submit,find}=panel(t);
 const result=Promise.withResolvers();
 mock.reply=result.promise;
 pick([file('a.log')]);
 const old=submit(target),joined=submit(target);
 pick([file('b.log')]);
 result.resolve(success);
 for(const pending of [old,joined])await assert.rejects(pending,/选择已变化/);
 assert.match(find('[role=status]').textContent,/待上传/);
 assert.equal(calls.length,1);
 mock.reply=Promise.reject(Error('上传失败'));
 await assert.rejects(submit(target),/上传失败/);
 assert.equal(calls.length,2);
 assert.equal(find('[role=alert]').textContent,'上传失败');
 mock.reply={};
 await assert.rejects(submit(target),/摘要/);
 assert.equal(calls.length,3);
 mock.reply=success;
 assert.deepEqual(await submit(target),success);
 assert.equal(find('[role=alert]').textContent,'');
 assert.match(find('[role=status]').textContent,/已获取统计摘要/);
});
