import {buildPrompt,checkInput} from '../src/modules/knowledge/budget.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {zipSync,strToU8} from 'fflate';
import {TaskStore} from '../src/platform/store.js';
import {KnowledgeCenter,extract,directoryScope} from '../src/modules/knowledge/knowledge.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const slide=Buffer.from(zipSync({'ppt/slides/slide1.xml':strToU8('<p:sld><a:t>多意图处理需要保留对话上下文</a:t></p:sld>')}));
test('nested folders validate cycles, siblings and persist across restart',()=>{const dir=mkdtempSync(join(tmpdir(),'kc-'));const filename=join(dir,'db');try{let store=new TaskStore(filename);const k=new KnowledgeCenter(store);const root=k.saveFolder({name:'业务',parentId:null});const child=k.saveFolder({name:'FMEMate',parentId:root.id});assert.equal(directoryScope(k.folders(),root.id).size,2);assert.throws(()=>k.saveFolder({name:'业务',parentId:null}));assert.throws(()=>k.saveFolder({name:'业务',parentId:child.id},root.id));assert.throws(()=>k.saveFolder({name:'../bad',parentId:null}));store.close();store=new TaskStore(filename);assert.equal(new KnowledgeCenter(store).folders().length,2);store.close();}finally{rmSync(dir,{recursive:true,force:true});}});
test('Office extraction and original storage, failed parse does not become searchable',async()=>{const store=new TaskStore(':memory:');try{const k=new KnowledgeCenter(store);const d=await k.upload(slide,'业务.pptx',null);assert.equal(d.status,'ready');assert.match(d.sections[0]!.text,/上下文/);assert.deepEqual(Buffer.from(store.db.prepare('SELECT content FROM knowledge_files WHERE id=?').get(d.id)!.content as Uint8Array),slide);const bad=await k.upload(Buffer.from('bad'),'扫描.pdf',null);assert.equal(bad.status,'failed');assert.throws(()=>k.update(bad.id,{folderId:null,status:'ready'}));await assert.rejects(()=>k.upload(slide,'../bad.pptx',null));await assert.rejects(()=>extract(slide,'bad.exe'));}finally{store.close();}});
test('retrieval excludes sibling folders and disabled documents; Pi receives no tools',async()=>{const store=new TaskStore(':memory:');let calls=0;try{const k=new KnowledgeCenter(store,async(command,_dir,_timeout,_log,_line,input)=>{calls++;assert.ok(command.includes('--no-tools'));assert.match(input!,/来源.pptx/);assert.doesNotMatch(input!,/范围外.pptx/);return {exitCode:0,output:'保留上下文 [1]'};});const a=k.saveFolder({name:'A',parentId:null});const b=k.saveFolder({name:'B',parentId:null});const c=k.saveFolder({name:'子目录',parentId:a.id});const d=await k.upload(slide,'来源.pptx',c.id);await k.upload(slide,'范围外.pptx',b.id);const result=await k.ask({question:'多意图上下文',folderId:a.id});assert.equal(result.sources.length,1);assert.equal(calls,1);k.update(d.id,{folderId:c.id,status:'disabled'});assert.equal((await k.ask({question:'多意图',folderId:a.id})).sources.length,0);assert.equal(calls,1);}finally{store.close();}});

test('multipart upload, metadata listing and original download work through API',async()=>{
 const {default:Fastify}=await import('fastify');const {default:multipart}=await import('@fastify/multipart');const {knowledgeCenterRoutes}=await import('../src/modules/knowledge/knowledge.js');const store=new TaskStore(':memory:');const app=Fastify();await app.register(multipart);knowledgeCenterRoutes(app,store);
 try{const boundary='kc-test-boundary';const body=Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="folderId"\r\n\r\n\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="source.pptx"\r\nContent-Type: application/octet-stream\r\n\r\n`),slide,Buffer.from(`\r\n--${boundary}--\r\n`)]);
 const upload=await app.inject({method:'POST',url:'/api/knowledge/documents',headers:{'content-type':`multipart/form-data; boundary=${boundary}`},payload:body});assert.equal(upload.statusCode,200,upload.body);const d=upload.json<{id:string;status:string}>();assert.equal(d.status,'ready');const listing=await app.inject('/api/knowledge');assert.doesNotMatch(listing.body,/上下文/);const download=await app.inject(`/api/knowledge/documents/${d.id}/download`);assert.deepEqual(download.rawPayload,slide);assert.match(download.headers['content-disposition'] as string,/attachment/);
 }finally{await app.close();store.close();}
});

test('Markdown accepts UTF-8 text and rejects invalid content',async()=>{
 const store=new TaskStore(':memory:');
 try{
  const k=new KnowledgeCenter(store);
  const text='# 部署说明\n\n检查配置';
  const doc=await k.upload(Buffer.from(text),'操作手册.MD',null);
  assert.equal(doc.status,'ready');
  assert.equal(doc.sections[0]?.text,text);
  for(const bytes of [Buffer.from([255]),Buffer.from('abc\0'),Buffer.from('  ')]){
   assert.equal((await k.upload(bytes,'无效.md',null)).status,'failed');
  }
 }finally{store.close();}
});

test('local hybrid retrieval ranks paraphrases above incidental keywords and reuses SQLite vectors',async()=>{
 const store=new TaskStore(':memory:');
 try{
  let calls=0;
  const k=new KnowledgeCenter(store,async()=>{calls++;return {exitCode:0,output:'[1]'};});
  const text='Pod 内存不足导致 OOMKilled';
  await k.upload(Buffer.from(text),'故障.md',null);
  await k.upload(Buffer.from(text),'副本.md',null);
  await k.upload(Buffer.from('容器镜像推送至仓库'),'容器镜像.md',null);
  const ask=(question:string)=>k.ask({question,folderId:null});
  const result=await ask('为什么容器总是因为资源不够而重启？');
  assert.equal(result.sources[0]?.text,text);
  assert.equal(result.sources.filter(s=>s.text===text).length,1);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM knowledge_vectors').get()?.n,2);
  store.db.exec("CREATE TRIGGER no_rewrite BEFORE INSERT ON knowledge_vectors BEGIN SELECT RAISE(FAIL,'cached'); END");
  assert.equal((await ask('为什么容器总是因为资源不够而重启？')).sources[0]?.text,text);
  assert.equal((await ask('量子力学')).sources.length,0);
  assert.equal(calls,2);
 }finally{store.close();}
});

test('lexical fallback finds identifiers at the end of long sections when encoder fails',async()=>{
 const store=new TaskStore(':memory:');
 try{
  const k=new KnowledgeCenter(store,async()=>({exitCode:0,output:'[1]'}),async()=>{throw Error('unavailable');});
  await k.upload(Buffer.from('部署'.repeat(650)+' ERR_X112'),'手册.md',null);
  const result=await k.ask({question:'ERR_X112',folderId:null});
  assert.match(result.sources[0]!.text,/ERR_X112/);
 }finally{store.close();}
});

test('independent OpenAI providers isolate keys and image content, and can be disabled',async()=>{
 const {createServer}=await import('node:http');
 const requests:{path:string;key:string;body:string}[]=[];
 const server=createServer(async(req,res)=>{
  let body='';
  for await(const part of req)body+=part;
  requests.push({path:req.url??'',key:req.headers.authorization??'',body});
  res.end(JSON.stringify({choices:[{message:{content:req.url?.startsWith('/vision')?'设备错误 E100':'答案 [1]'}}]}));
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const addr=server.address();
 assert.ok(addr&&typeof addr!=='string');
 const url=(name:string)=>`http://127.0.0.1:${addr.port}/${name}/v1/chat/completions`;
 const store=new TaskStore(':memory:');
 try{
  const k=new KnowledgeCenter(store,async()=>{throw Error('unexpected Pi');});
  const text={active:true,contextWindow:4096,maxOutputTokens:1024,url:url('text'),model:'t',key:'text-example'};
  const vision={active:true,contextWindow:2048,maxOutputTokens:512,url:url('vision'),model:'v',key:'vision-example',docs:true,images:true};
  const view=k.models.save({text,vision});
  assert.doesNotMatch(JSON.stringify(view),/-example/);
  assert.equal(k.models.publicSettings().text.contextWindow,4096);
  assert.equal(k.models.publicSettings().vision.maxOutputTokens,512);
  for(const bad of [0,-1,1.5,4096,'99',null]){
   assert.throws(()=>k.models.save({text:{...text,maxOutputTokens:bad},vision}));
  }
  await assert.rejects(k.testModel({kind:'text',provider:{...text,contextWindow:1024}}),/必须小于/);
  assert.throws(()=>k.models.save({text:{...text,key:undefined,url:url('other')},vision}),/地址已变更/);
  k.models.save({text:{...text,key:undefined},vision});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const ppt=zipSync({'ppt/slides/slide1.xml':strToU8('<p:sld/>'),'ppt/media/picture.png':png});
  const d=await k.upload(Buffer.from(ppt),'幻灯片.pptx',null);
  assert.equal(d.sections[0]?.text,'设备错误 E100');
  const result=await k.ask({question:'如何处理？',image:png.toString('base64'),folderId:null});
  assert.equal(result.answer,'答案 [1]');
  assert.equal(result.sources[0]?.documentId,d.id);
  assert.deepEqual(requests.map(r=>r.key),['Bearer vision-example','Bearer vision-example','Bearer text-example']);
  assert.match(requests[1]!.body,/image_url/);
  assert.match(requests[0]!.body,/"max_tokens":512/);
  assert.match(requests[1]!.body,/"max_tokens":512/);
  assert.match(requests[2]!.body,/"max_tokens":1024/);
  assert.doesNotMatch(requests[2]!.body,/contextWindow|maxOutputTokens/);
  assert.match(requests[2]!.body,/E100/);
  assert.doesNotMatch(requests[2]!.body,/base64|image_url/);
  k.models.save({text,vision:{...vision,active:false}});
  await assert.rejects(k.ask({question:'图片',image:png.toString('base64'),folderId:null}),/带图提问/);
  assert.equal(requests.length,3);
  await k.testModel({kind:'text',provider:text});
  assert.match(requests[3]!.body,/"max_tokens":1024/);
  const legacy={active:true,url:text.url,model:'t'};
  k.models.save({text:legacy,vision});
  await k.testModel({kind:'text',provider:legacy});
  assert.doesNotMatch(requests[4]!.body,/max_tokens/);
  assert.equal(k.models.publicSettings().text.contextWindow,undefined);
 }finally{store.close();server.close();}
});

test('model settings are local only and hide secrets in responses',async()=>{
 const {default:Fastify}=await import('fastify');
 const {knowledgeCenterRoutes}=await import('../src/modules/knowledge/knowledge.js');
 const store=new TaskStore(':memory:');const app=Fastify();knowledgeCenterRoutes(app,store);
 try{
  assert.equal((await app.inject('/api/knowledge/capabilities')).json().text,'Agent');
  const url='/api/models';
  assert.equal((await app.inject({url:'/api/models/test',method:'POST',headers:{'x-kc-remote':'1'},payload:{kind:'pi'}})).statusCode,403);
  assert.equal((await app.inject({url,headers:{'x-kc-remote':'1'}})).statusCode,403);
  assert.equal((await app.inject({url,headers:{origin:'https://external.example'}})).statusCode,403);
  const result=await app.inject({url,method:'PUT',payload:{
   text:{active:true,url:'https://text.example/v1/chat/completions',model:'example',key:'secret-example'},
   vision:{active:false,url:'',model:'',docs:true,images:true}
  }});
  assert.equal(result.statusCode,200);
  assert.doesNotMatch(result.body,/secret-example/);
  assert.deepEqual((await app.inject('/api/knowledge/models')).json(),result.json());
  assert.equal((await app.inject('/api/knowledge/capabilities')).json().text,'example');
  assert.doesNotMatch((await app.inject(url)).body,/secret-example/);
 }finally{await app.close();store.close();}
});

test('PDF pages without text are rendered for vision',async()=>{
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 120] /Resources <<>> /Contents 4 0 R >>','<< /Length 15 >>\nstream\n0 0 30 30 re f\nendstream'];
 let pdf='%PDF-1.4\n';
 const offsets=objects.map((obj,i)=>{const off=pdf.length;pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';return off;});
 pdf+='xref\n0 5\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF';
 const data=await extract(Buffer.from(pdf),'扫描.pdf',async image=>{assert.equal(image.readUInt16BE(0),0xffd8);return '识别结果';});
 assert.equal(data[0]?.text,'识别结果');
 const {default:Fastify}=await import('fastify');
 const {knowledgeCenterRoutes}=await import('../src/modules/knowledge/knowledge.js');
 const store=new TaskStore(':memory:'),app=Fastify(),k=new KnowledgeCenter(store);
 knowledgeCenterRoutes(app,store);
 try{
  const scan=await k.upload(Buffer.from(pdf),'扫描.pdf',null);
  assert.equal(scan.status,'failed');
  const url='/api/knowledge/documents/'+scan.id+'/preview';
  assert.equal((await app.inject(url)).json<{pages:number}>().pages,1);
  assert.equal((await app.inject(url+'/pages/1')).rawPayload.readUInt16BE(0),0xffd8);
  assert.equal((await app.inject(url+'/pages/2')).statusCode,400);
 }finally{await app.close();store.close();}
});

test('prompt budgeting retains question, recent dialogue and only cited evidence',()=>{
 const limits={contextWindow:512,maxOutputTokens:128};
 const question='当前问题 <|endoftext|>';
 const doc={documentId:'1',name:'手册.md',location:'正文',text:'操作说明'};
 const history=[{role:'user' as const,text:'旧消息'.repeat(1000)},{role:'assistant' as const,text:'旧答案'},{role:'user' as const,text:'最近问题'}];
 const recent=buildPrompt(limits,question,'',history,[doc]);
 assert.ok(recent.prompt.includes(question));
 assert.match(recent.prompt,/最近问题/);
 assert.doesNotMatch(recent.prompt,/旧消息|旧答案/);
 const top={...doc,text:'首选资料'.repeat(600)};
 const result=buildPrompt(limits,question,'图片说明'.repeat(500),history,[top,{...doc,name:'次选.md'}]);
 assert.equal(result.sources.length,1);
 assert.ok(result.sources[0]!.text.length>0&&result.sources[0]!.text.length<top.text.length);
 assert.doesNotMatch(result.prompt,/次选.md/);
 assert.match(result.prompt,/"citation":1/);
 assert.ok(result.prompt.includes(question));
 checkInput(limits,result.prompt);
 assert.throws(()=>buildPrompt(limits,question.repeat(200),'',[],[doc]),/上下文窗口不足/);
 assert.equal(buildPrompt({},question,'',history,[top,doc]).sources.length,2);
});

test('image budget counts image dimensions as well as the vision prompt',()=>{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const limits={contextWindow:256,maxOutputTokens:128};
 checkInput(limits,'识别图片',png);
 png.writeUInt32BE(1024,16);png.writeUInt32BE(1024,20);
 assert.throws(()=>checkInput(limits,'识别图片',png),/上下文窗口不足/);
});

test('table preview preserves quoted CSV fields, workbook sheets and original bytes',async()=>{
 const {default:Fastify}=await import('fastify');
 const {knowledgeCenterRoutes}=await import('../src/modules/knowledge/knowledge.js');
 const {utils,write}=await import('@e965/xlsx');
 const store=new TaskStore(':memory:'),app=Fastify(),k=new KnowledgeCenter(store);
 knowledgeCenterRoutes(app,store);
 try{
  const book=utils.book_new();
  utils.book_append_sheet(book,utils.aoa_to_sheet([['编号','名称'],['001','甲,乙']]),'明细');
  utils.book_append_sheet(book,utils.aoa_to_sheet([['合计'],[42]]),'汇总');
  for(const ext of ['xls','xlsx','csv'] as const){
   const buffer:Buffer=ext==='csv'?Buffer.from('\ufeff编号,名称\r\n001,"甲,乙"'):write(book,{type:'buffer',bookType:ext});
   const original=Buffer.from(buffer);
   const doc=await k.upload(buffer,'报表.'+ext,null);
   assert.equal(doc.status,'ready',doc.error);
   assert.match(doc.sections[0]!.text,/甲,乙/);
   const url='/api/knowledge/documents/'+doc.id;
   const preview=await app.inject(url+'/preview');
   assert.equal(preview.statusCode,200,preview.body);
   const {sheets}=preview.json<{sheets:{name:string;rows:string[][]}[]}>();
   assert.deepEqual(sheets[0]?.rows[1],['001','甲,乙']);
   if(ext!=='csv')assert.deepEqual(sheets[1],{name:'汇总',rows:[['合计'],['42']]});
   assert.deepEqual((await app.inject(url+'/download')).rawPayload,original);
  }
  const source='# 示例\n\n<script>alert("x")</script>\n\n![图](https://example.org)\n';
  const md=await k.upload(Buffer.from(source),'测试.md',null);
  const preview=(await app.inject('/api/knowledge/documents/'+md.id+'/preview')).json<{source:string;html:string}>();
  assert.equal(preview.source,source);
  assert.match(preview.html,/<h1>示例/);
  assert.doesNotMatch(preview.html,/script|img|https:/);
  const bad=await k.upload(Buffer.from('bad'),'损坏.xlsx',null);
  assert.equal(bad.status,'failed');
  assert.equal((await app.inject('/api/knowledge/documents/'+bad.id+'/download')).body,'bad');
  await assert.rejects(extract(Buffer.from('x,'.repeat(257)),'wide.csv'),/表格过大/);
 }finally{await app.close();store.close();}
});

test('file-specific questions never retrieve another file in the same directory',async()=>{
 const store=new TaskStore(':memory:');
 const k=new KnowledgeCenter(store,async()=>({exitCode:0,output:'回答 [1]'}));
 try{
  const doc=await k.upload(Buffer.from('名称,说明\n上下文,多意图处理需要保留对话上下文'),'资料.csv',null);
  await k.upload(slide,'其他.pptx',null);
  const result=await k.ask({question:'多意图上下文',folderId:null,documentId:doc.id});
  assert.deepEqual(result.sources.map(source=>source.documentId),[doc.id]);
 }finally{await k.close();store.close();}
});

test('library protects nonempty folders, keeps upload time and deletes original bytes',async()=>{
 const store=new TaskStore(':memory:');
 const k=new KnowledgeCenter(store);
 try{
  const root=k.saveFolder({name:'流程',parentId:null});
  const child=k.saveFolder({name:'归档',parentId:root.id});
  assert.throws(()=>k.removeFolder(root.id),/移走/);
  const d=await k.upload(slide,'流程.pptx',child.id);
  const meta={folderId:child.id,status:'ready'};
  assert.throws(()=>k.removeFolder(child.id),/移走/);
  assert.throws(()=>k.update(d.id,{...meta,name:'流程.md'}),/扩展名/);
  const renamed=k.update(d.id,{...meta,name:'新流程.pptx'});
  assert.equal(renamed.createdAt,d.updatedAt);
  assert.equal(renamed.name,'新流程.pptx');
  k.removeDocument(d.id);
  assert.equal(k.documents().length,0);
  assert.equal(store.db.prepare('SELECT id FROM knowledge_files WHERE id=?').get(d.id),undefined);
  k.removeFolder(child.id);
  k.removeFolder(root.id);
  assert.equal(k.folders().length,0);
 }finally{k.close();store.close();}
});

test('TXT encoding and legacy Word upload with apostrophes',async()=>{
 const store=new TaskStore(':memory:');
 const k=new KnowledgeCenter(store);
 try{
  for(const bytes of [Buffer.from('中文'),Buffer.from('d6d0cec4','hex'),Buffer.from('\ufeff中文','utf16le')]){
   const file=await k.upload(bytes,'记录.TXT',null);
   assert.equal(file.sections[0]?.text,'中文');
  }
  assert.equal((await extract(Buffer.from('A'),'a.txt'))[0]?.text,'A');
  await assert.rejects(extract(Buffer.from([0,1,2]),'bad.txt'),/TXT/);
  const filename="Root Cause Analysis for can't delete NIC task.doc";
  const file=await k.upload(Buffer.from('not a Word document'),filename,null);
  assert.equal(file.name,filename);
  assert.equal(file.status,'failed');
  assert.match(file.error,/另存为 DOCX/);
  await assert.rejects(extract(Buffer.from('d0cf11e0a1b11ae1','hex'),'broken.doc'),/DOC/);
 }finally{k.close();store.close();}
});

test('mixed tree ordering survives restart and rejects invalid or stale drops',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'kc-sort-')),filename=join(dir,'db');
 let store=new TaskStore(filename);
 try{
  let k=new KnowledgeCenter(store);
  const a=k.saveFolder({name:'业务',parentId:null}),b=k.saveFolder({name:'方案',parentId:a.id});
  const d=await k.upload(Buffer.from('正文'),'样例.txt',null);
  const move={id:d.id,parentId:a.id,anchorId:b.id,placement:'before'};
  k.move(move);
  assert.throws(()=>k.move({...move,id:a.id,parentId:b.id,anchorId:null,placement:'end'}),/自身/);
  assert.throws(()=>k.move({...move,parentId:null}),/位置已变化/);
  assert.throws(()=>k.move({...move,anchorId:d.id}),/无效/);
  assert.throws(()=>k.move({...move,placement:'end'}));
  assert.throws(()=>k.move({...move,id:'invalid'}));
  store.close();store=new TaskStore(filename);k=new KnowledgeCenter(store);
  assert.equal(k.documents()[0]?.folderId,a.id);
  assert.equal(k.positions().find(x=>x.id===d.id)?.rank,0);
  k.move({...move,placement:'after'});
  assert.equal(k.positions().find(x=>x.id===d.id)?.rank,1);
  const other=await k.upload(Buffer.from('其它'),'样例.txt',null);
  assert.throws(()=>k.move({...move,id:other.id}),/同名/);
  k.move({id:b.id,parentId:null,anchorId:a.id,placement:'before'});
  assert.equal(k.folders().find(f=>f.id===b.id)?.parentId,null);
  k.removeDocument(d.id);k.removeFolder(b.id);
  assert.ok(!k.positions().some(x=>x.id===d.id||x.id===b.id));
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('preview preserves source whitespace and only displays safe, embedded raster images',async()=>{
 const {default:Fastify}=await import('fastify');
 const {knowledgeCenterRoutes}=await import('../src/modules/knowledge/knowledge.js');
 const store=new TaskStore(':memory:'),app=Fastify(),k=new KnowledgeCenter(store);
 knowledgeCenterRoutes(app,store);
 try{
  const source='  甲\t乙\n\n  <img>  \n';
  const txt=await k.upload(Buffer.from('\ufeff'+source,'utf16le'),'格式.txt',null);
  const preview=async(id:string)=>(await app.inject('/api/knowledge/documents/'+id+'/preview')).json<{text:string;html:string}>();
  assert.equal((await preview(txt.id)).text,source);
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvZAAAAAElFTkSuQmCC';
  const md=await k.upload(Buffer.from('前\n\n![图]('+png+')\n\n后<img src="file:///x"><img src="data:image/png;base64,YQ==" onerror="oops">'),'格式.md',null);
  const {html}=await preview(md.id);
  assert.match(html,/前[\s\S]*<img [^>]*data:image\/png[\s\S]*后/);
  assert.doesNotMatch(html,/file:|onerror|YQ==/);
 }finally{await app.close();store.close();}
});

test('Excel ignores stale dimensions but retains zero, false and internal blanks',async()=>{
 const {utils,write}=await import('@e965/xlsx');
 const {unzipSync,strFromU8}=await import('fflate');
 const {readSheets}=await import('../src/modules/knowledge/preview.js');
 const book=utils.book_new();
 utils.book_append_sheet(book,utils.aoa_to_sheet([[0,null,false]]),'Sheet');
 const zip=unzipSync(write(book,{type:'buffer',bookType:'xlsx'}));
 const path='xl/worksheets/sheet1.xml';
 zip[path]=strToU8(strFromU8(zip[path]!).replace('A1:C1','A1:XFD1048576'));
 assert.deepEqual(readSheets(Buffer.from(zipSync(zip)),'小表.xlsx')[0]?.rows,[['0','','FALSE']]);
});

test('slides follow presentation order and resolve only embedded images',async()=>{
 const {slides}=await import('../src/modules/knowledge/slides.js');
 const zip=zipSync({
  'ppt/presentation.xml':strToU8('<p:presentation><p:sldId r:id="b"/><p:sldId r:id="a"/></p:presentation>'),
  'ppt/_rels/presentation.xml.rels':strToU8('<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/></Relationships>'),
  'ppt/slides/slide1.xml':strToU8('<p:sld><a:t>第二页</a:t></p:sld>'),
  'ppt/slides/slide2.xml':strToU8('<p:sld><p:sp><a:t>第一页</a:t></p:sp><p:pic><a:blip r:embed="im"/></p:pic><p:pic><a:blip r:embed="remote"/></p:pic></p:sld>'),
  'ppt/slides/_rels/slide2.xml.rels':strToU8('<Relationships><Relationship Id="im" Target="../media/p.png"/><Relationship Id="remote" TargetMode="External" Target="../media/p.png"/></Relationships>'),
  'ppt/media/p.png':Buffer.from('89504e470d0a1a0a','hex')
 });
 const buffer=Buffer.from(zip);
 const pages=slides(buffer);
 assert.equal(pages[0]?.items.length,2);
 assert.match(pages[0]!.items[1]!.src,/^data:image\/png/);
 assert.deepEqual((await extract(buffer,'顺序.pptx')).map(s=>s.text),['第一页','第二页']);
});

test('standalone raster originals remain previewable without indexing and validate signatures',async()=>{
 const store=new TaskStore(':memory:');
 try{
  const service=new KnowledgeCenter(store);
  const png=Buffer.from('89504e470d0a1a0a','hex');
  const original=await service.upload(png,'截图.PNG',null);
  assert.equal(original.status,'disabled');
  assert.deepEqual(original.sections,[]);
  assert.deepEqual(await extract(png,'截图.png',async()=>'故障截图'),[{location:'图片',text:'故障截图'}]);
  await assert.rejects(extract(png,'截图.jpg'),/格式/);
  await assert.rejects(extract(Buffer.from('broken'),'legacy.ppt'));
 }finally{store.close();}
});

test('global models migrate once and isolate system accounts',async()=>{
 const {Models}=await import('../src/modules/models/models.js');
 const store=new TaskStore(':memory:');
 try{
  store.putRecord('kc-models','default',{
   text:{active:true,url:'https://text.example/v1/chat/completions',model:'old',key:'legacy-key'},
   vision:{active:false,url:'',model:'',docs:true,images:true}
  });
  const first=new Models(store,'one');
  assert.equal(first.current().text.key,'legacy-key');
  assert.equal(new Models(store,'two').publicSettings().text.hasKey,false);
  assert.equal(new Models(store,'one').publicSettings().text.model,'old');
  assert.ok(!store.getRecord('kc-models','default'));
 }finally{store.close();}
});
