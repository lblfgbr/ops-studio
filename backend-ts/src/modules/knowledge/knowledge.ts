import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {legacySlides} from './legacy-slides.js';
import {rasterType,isTable,readSheets,markdownPreview,wordPreview} from './preview.js';
import {slides} from './slides.js';
import {officeEnabled,officePdf} from './office-pdf.js';
import {buildPrompt} from './budget.js';
import {Models,complete,localSettings,invalid} from './models.js';
import {pdfImage,ocrPrompt,type Describe} from './vision.js';
import {Retrieval,type Embed} from './retrieval.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import type {TaskStore} from '../../platform/store.js';
import {runProcess} from '../../infrastructure/process.js';
import mammoth from 'mammoth';
import {unzipSync} from 'fflate';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
const name=z.string().trim().min(1).max(160).refine(s=>!/[\\/\x00-\x1f]/.test(s)&&s!=='.'&&s!=='..');
const folderInput=z.object({name,parentId:z.uuid().nullable()}).strict();
const fail=(message:string,statusCode=400)=>Object.assign(Error(message),{statusCode});
export interface Folder {id:string;name:string;parentId:string|null}
export interface Section {location:string;text:string}
export interface Document {id:string;folderId:string|null;name:string;status:'ready'|'failed'|'disabled';error:string;createdAt?:string;updatedAt:string;sections:Section[]}
export function directoryScope(folders:Folder[],id:string|null){const ids=new Set<string|null>([id]);let changed=true;while(changed){changed=false;for(const f of folders)if(ids.has(f.parentId)&&!ids.has(f.id)){ids.add(f.id);changed=true;}}return ids;}
function officeArchive(buffer:Buffer,images=false){let size=0;return unzipSync(buffer,{filter:file=>{size+=file.originalSize;if(size>80*1024*1024||file.originalSize>20*1024*1024)throw fail('文档解压内容超过限制');return (images&&/^(word|ppt)\/media\/[^/]+\.(png|jpe?g|webp)$/i.test(file.name))||/^(word\/document.xml|ppt\/slides\/slide\d+\.xml)$/.test(file.name);}});}
function plainText(buffer:Buffer){
 const bom=buffer.length>=2?buffer.readUInt16BE(0):0;
 const encodings=bom===0xfffe?['utf-16le']:bom===0xfeff?['utf-16be']:['utf-8','gb18030'];
 for(const encoding of encodings){
  try{
   const text=new TextDecoder(encoding,{fatal:true}).decode(buffer);
   if(!text.includes('\0'))return text;
  }catch{/* Try the next supported encoding. */}
 }
 throw fail('无法读取 TXT，请另存为 UTF-8 文本');
}
async function legacyWord(buffer:Buffer){
 if(!buffer.subarray(0,8).equals(Buffer.from('d0cf11e0a1b11ae1','hex')))
  throw fail('无法识别旧版 Word 文件，请用 Word 另存为 DOCX 后重新上传');
 const worker=new Worker(new URL('./legacy-word.js',import.meta.url),{
  workerData:buffer,resourceLimits:{maxOldGenerationSizeMb:192}
 });
 const invalidDoc=fail('无法提取 DOC 正文，请检查文件是否加密或损坏，或另存为 DOCX');
 let timer:NodeJS.Timeout|undefined;
 try{
  return await new Promise<string>((resolve,reject)=>{
   timer=setTimeout(()=>reject(fail('DOC 解析超时，请另存为 DOCX 后重试')),20000);
   worker.once('message',(text:unknown)=>typeof text==='string'?resolve(text):reject(invalidDoc));
   worker.once('error',()=>reject(invalidDoc));
   worker.once('exit',()=>reject(invalidDoc));
  });
 }finally{clearTimeout(timer);await worker.terminate();}
}
async function withPdf<T>(buffer:Buffer,read:(pdf:Awaited<ReturnType<typeof getDocument>['promise']>)=>Promise<T>){
  const cMapUrl=fileURLToPath(new URL('./cmaps/',import.meta.resolve('pdfjs-dist/package.json')));
  const task=getDocument({data:new Uint8Array(buffer),useSystemFonts:true,cMapUrl,cMapPacked:true});
  try{
   const pdf=await task.promise;
   if(pdf.numPages>500)throw fail('PDF 超过 500 页，请拆分后上传');
   return await read(pdf);
  }finally{await task.destroy();}
}

export async function extract(buffer:Buffer,filename:string,describe?:Describe):Promise<Section[]>{
 const ext=filename.split('.').pop()?.toLowerCase();let sections:Section[]=[];
 let count=0;
 async function readImage(bytes:Buffer,location:string){
  if(!describe)return;
  if(++count>50)throw invalid('单份资料最多识别 50 张图片或页面，请拆分后上传');
  const text=await describe(bytes);
  sections.push({location,text});
 }
 if(ext&&/^(png|jpe?g|webp|gif)$/.test(ext)){
  if(rasterType(buffer)!==(ext==='jpg'?'jpeg':ext))throw fail('图片格式与扩展名不符');
  if(!describe||ext==='gif'||buffer.length>5*1024*1024)return [];
  await readImage(buffer,'图片');
 }else if(isTable(filename)){
  sections=readSheets(buffer,filename).map(sheet=>({
   location:sheet.name,text:sheet.rows.map(row=>row.join('\t')).join('\n')
  }));
 }else if(ext==='txt'||ext==='doc'){
  const text=ext==='txt'?plainText(buffer):await legacyWord(buffer);
  if(!text.trim())throw fail('未提取到正文，请检查文件内容');
  if(text.length>3600000)throw fail('正文过长，请拆分文档');
  sections=[{location:'正文',text}];
 }else if(ext==='md'){
  let text:string;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(buffer);}
  catch{throw fail('Markdown 文件请使用 UTF-8 编码');}
  if(text.includes('\0'))throw fail('Markdown 文件包含无效字符');
  if(!text.trim())throw fail('Markdown 文件没有正文');
  const embedded:Buffer[]=[];
  const body=text.replace(/!\[([^\]]*)\]\(data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)\)/gi,(_all,alt:string,data:string)=>{
   if(!describe)return alt;
   if(embedded.length>=50)throw invalid('单份资料最多识别 50 张图片，请拆分后上传');
   embedded.push(Buffer.from(data,'base64'));
   return alt;
  });
  sections=[{location:'正文',text:body}];
  for(const [i,image] of embedded.entries())await readImage(image,`插图 ${i+1}`);
 }else if(ext==='ppt'){
  if(officeEnabled())return extract(await officePdf(buffer,'ppt'),'slides.pdf',describe);
  sections=legacySlides(buffer);
 }else if(ext==='pdf'){
  await withPdf(buffer,async pdf=>{
   for(let i=1;i<=pdf.numPages;i++){
    const page=await pdf.getPage(i);
    const content=await page.getTextContent();
    const text=content.items.map(x=>'str' in x?x.str:'').join(' ');
    sections.push({location:`第 ${i} 页`,text});
    if(describe){
     const image=await pdfImage(page,pdf.canvasFactory,Boolean(text.trim()));
     if(image)await readImage(image,`第 ${i} 页 · 识图`);
    }
    page.cleanup();
   }
  });
 }else if(ext==='docx'||ext==='pptx'){
  const archive=officeArchive(buffer,Boolean(describe));
  if(ext==='docx'){
   const result=await mammoth.extractRawText({buffer});
   sections=[{location:'正文',text:result.value}];
  }else{
   sections=slides(buffer,false).map((slide,i)=>({
    location:`第 ${i+1} 页`,text:slide.items.map(item=>item.text).join('\n')
   }));
  }
  if(describe)for(const [key,bytes] of Object.entries(archive)){
   if(key.includes('/media/'))await readImage(Buffer.from(bytes),'插图 · '+key.split('/').pop());
  }
 }
 else throw fail('支持 TXT、DOC、DOCX、PDF、PPT、PPTX、Markdown (.md)、CSV、XLSX、XLS、PNG、JPEG、GIF、WebP');
 const result=sections.flatMap(s=>{const text=s.text.trim();return Array.from({length:Math.ceil(text.length/1800)},(_,i)=>({location:s.location,text:text.slice(i*1800,(i+1)*1800)}));});
 if(!result.length)throw fail('未提取到文字，扫描件需要先进行 OCR');if(result.length>2000)throw fail('正文过长，请拆分文档');return result;
}
export class KnowledgeCenter {
 private uploads=0;private answering=false;private controller=new AbortController();
 readonly models:Models;
 private retrieval:Retrieval;
 constructor(private store:TaskStore,private execute:typeof runProcess=runProcess,embed?:Embed){this.models=new Models(store);this.retrieval=new Retrieval(store.db,embed);store.db.exec('CREATE TABLE IF NOT EXISTS knowledge_files(id TEXT PRIMARY KEY, content BLOB NOT NULL)');}
 folders(){return this.store.records<Folder>('kc-folder');}
 documents(){return this.store.records<Document>('kc-document');}
 folder(id:string|null){if(id&&!this.folders().some(f=>f.id===id))throw fail('目录不存在',404);}
 saveFolder(value:unknown,id?:string){const input=folderInput.parse(value);this.folder(input.parentId);if(id&&!this.folders().some(f=>f.id===id))throw fail('目录不存在',404);if(id&&directoryScope(this.folders(),id).has(input.parentId))throw fail('目录不能移动到自身或子目录');if(this.folders().some(f=>f.id!==id&&f.parentId===input.parentId&&f.name===input.name))throw fail('同级目录已存在',409);const f={id:id??randomUUID(),...input};this.store.putRecord('kc-folder',f.id,f);return f;}
 async upload(buffer:Buffer,filename:string,parentId:string|null){name.parse(filename);this.folder(parentId);if(this.uploads>=2)throw fail('正在解析其他资料，请稍后上传',429);if(buffer.length>50*1024*1024)throw fail('文件不能超过 50 MB',413);if(!/\.(txt|docx?|pptx?|pdf|md|csv|xlsx?|png|jpe?g|gif|webp)$/i.test(filename))throw fail('仅支持 TXT、DOC、DOCX、PDF、PPT、PPTX、Markdown (.md)、CSV、XLSX、XLS、PNG、JPEG、GIF、WebP');this.uploads++;
  try{const doc:Document={id:randomUUID(),name:filename,folderId:parentId,status:'ready',error:'',updatedAt:new Date().toISOString(),sections:[]};const {vision}=this.models.current();
  try{
   doc.sections=await extract(buffer,filename,vision.active&&vision.docs?
    image=>complete(vision,ocrPrompt,this.controller.signal,image):undefined);
   if(!doc.sections.length)doc.status='disabled';
  }catch(error){doc.status='failed';doc.error=error instanceof Error&&'statusCode' in error&&[400,502].includes(Number(error.statusCode))?error.message:'正文提取失败：文件可能损坏、加密、过大或为扫描件；请转换为可提取文字的文件后重试。';}
  this.folder(parentId); // The directory may have been removed during extraction.
  doc.createdAt=doc.updatedAt;
  this.store.db.exec('BEGIN IMMEDIATE');try{this.store.db.prepare('INSERT INTO knowledge_files VALUES (?,?)').run(doc.id,buffer);this.store.putRecord('kc-document',doc.id,doc);this.store.db.exec('COMMIT');}catch(e){this.store.db.exec('ROLLBACK');throw e;}return doc;
  }finally{this.uploads--;}
 }
 // Store positions separately so sorting never rewrites document bodies.
 positions(){
  return this.store.records<{id:string;parentId:string|null;rank:number}>('kc-position');
 }
 move(value:unknown){
  const {id,parentId,anchorId,placement}=z.object({
   id:z.uuid(),parentId:z.uuid().nullable(),anchorId:z.uuid().nullable(),
   placement:z.enum(['before','after','end'])
  }).strict().parse(value);
  if((placement==='end')!==(anchorId===null)||id===anchorId)throw fail('无效的排序位置');
  const folders=this.folders(),documents=this.documents();
  const folder=folders.find(f=>f.id===id),doc=documents.find(d=>d.id===id);
  if(!folder&&!doc)throw fail('资料或目录不存在',404);
  if(parentId&&!folders.some(f=>f.id===parentId))throw fail('目标目录不存在',404);
  if(folder&&directoryScope(folders,id).has(parentId))throw fail('目录不能移动到自身或子目录');
  const siblings=[...folders.filter(f=>f.parentId===parentId),...documents.filter(d=>d.folderId===parentId)]
   .filter(item=>item.id!==id);
  if(folder&&siblings.some(item=>'parentId' in item&&item.name===folder.name))throw fail('同级目录已存在',409);
  if(doc&&doc.folderId!==parentId&&siblings.some(item=>'folderId' in item&&item.name===doc.name))throw fail('同名文件已存在',409);
  const ranks=new Map(this.positions().filter(p=>p.parentId===parentId).map(p=>[p.id,p.rank]));
  const ids=siblings.map(item=>item.id).sort((a,b)=>(ranks.get(a)??Infinity)-(ranks.get(b)??Infinity));
  const index=anchorId===null?ids.length:ids.indexOf(anchorId);
  if(index<0)throw fail('目标位置已变化，请刷新后再试',409);
  ids.splice(index+(placement==='after'?1:0),0,id);
  const db=this.store.db;
  db.exec('BEGIN IMMEDIATE');
  try{
   if(folder&&folder.parentId!==parentId)this.store.putRecord('kc-folder',id,{...folder,parentId});
   if(doc&&doc.folderId!==parentId)this.store.putRecord('kc-document',id,{...doc,folderId:parentId});
   ids.forEach((itemId,rank)=>{
    if(ranks.get(itemId)!==rank)this.store.putRecord('kc-position',itemId,{id:itemId,parentId,rank});
   });
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  return {id,parentId};
 }
 removeFolder(id:string){
  this.folder(id);
  if(this.folders().some(f=>f.parentId===id)||this.documents().some(d=>d.folderId===id))
   throw fail('请先移走目录中的文件和子目录',409);
  this.store.deleteRecord('kc-folder',id);
  this.store.deleteRecord('kc-position',id);
  return {id};
 }
 removeDocument(id:string){
  if(!this.documents().some(d=>d.id===id))throw fail('资料不存在',404);
  const db=this.store.db;
  db.exec('BEGIN IMMEDIATE');
  try{
   this.store.deleteRecord('kc-document',id);
   this.store.deleteRecord('kc-position',id);
   db.prepare('DELETE FROM knowledge_files WHERE id=?').run(id);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  return {id};
 }
 update(id:string,value:unknown){const input=z.object({name:name.optional(),folderId:z.uuid().nullable(),status:z.enum(['ready','failed','disabled'])}).strict().parse(value);this.folder(input.folderId);const d=this.documents().find(d=>d.id===id);if(!d)throw fail('资料不存在',404);if(input.status==='failed'&&d.sections.length)throw fail('已解析资料不能标记为失败');if(input.status==='ready'&&!d.sections.length)throw fail('资料尚未成功解析');if(input.name!==undefined){
   const ext=d.name.slice(d.name.lastIndexOf('.'));
   if(!input.name.endsWith(ext)||input.name.length===ext.length)throw fail('请保留原文件扩展名');
   if(this.documents().some(other=>other.id!==id&&other.folderId===input.folderId&&other.name===input.name))throw fail('同名文件已存在',409);
  }
  d.createdAt??=d.updatedAt;
  Object.assign(d,input,{updatedAt:new Date().toISOString()});this.store.putRecord('kc-document',id,d);return d;}
 async testModel(body:unknown){
  const input=z.object({kind:z.literal('pi')}).strict().safeParse(body);
  if(!input.success)return this.models.test(body,this.controller.signal);
  await this.pi('请只回复 OK');
  return {ok:true};
 }
 private async pi(prompt:string){
   const result=await this.execute(['pi','--print','--no-session','--no-context-files','--no-skills','--no-extensions','--no-prompt-templates','--no-tools'],process.cwd(),120000,undefined,undefined,prompt,this.controller.signal);
   if(result.exitCode!==0||result.outputTruncated)throw fail('模型调用失败，请检查 Pi 登录与模型配置',502);
   return result.output.trim();
 }
 async ask(value:unknown){const input=z.object({documentId:z.uuid().optional(),image:z.string().max(7000000).regex(/^[A-Za-z0-9+/]+={0,2}$/).optional(),question:z.string().trim().min(1).max(3000),folderId:z.uuid().nullable(),history:z.array(z.object({role:z.enum(['user','assistant']),text:z.string().max(12000)})).max(10).default([])}).strict().parse(value);this.folder(input.folderId);if(this.answering)throw fail('知识助手正在回答，请稍后重试',429);
  this.answering=true;
  try{
   const {vision,text}=this.models.current();
   if(input.image&&(!vision.active||!vision.images))throw invalid('请先启用带图提问');
   const description=input.image?await complete(vision,ocrPrompt,this.controller.signal,Buffer.from(input.image,'base64')):'';
   const scoped=()=>{
    const ids=directoryScope(this.folders(),input.folderId);
    return this.documents().filter(d=>d.status==='ready'&&ids.has(d.folderId)&&(!input.documentId||input.documentId===d.id));
   };
   const previous=input.history.findLast(m=>m.role==='user')?.text??'';
   const matches=await this.retrieval.search(scoped(),input.question+(description?'\n'+description.slice(0,800):''),previous,this.controller.signal);
   // A document can be disabled or moved while local inference is running.
   const allowed=new Set(scoped().map(d=>d.id));
   const available=matches.filter(item=>allowed.has(item.documentId));
   if(!available.length&&!description)return {answer:'当前目录内没有找到相关资料，请补充材料或换一种问法。',sources:[]};
   const {prompt,sources}=buildPrompt(text.active?text:{},input.question,description,input.history,available);
   const answer=text.active?await complete(text,prompt,this.controller.signal):await this.pi(prompt);
   return {answer,sources};
  }finally{this.answering=false;}
 }
 close(){this.controller.abort();}
}
export function knowledgeCenterRoutes(app:FastifyInstance,store:TaskStore){const service=new KnowledgeCenter(store);app.addHook('onClose',async()=>service.close());const id=(value:unknown)=>z.object({id:z.uuid()}).parse(value).id;
 app.get('/api/knowledge/models',async req=>{localSettings(req);return service.models.publicSettings();});
 app.put('/api/knowledge/models',async req=>{localSettings(req);return service.models.save(req.body);});
 app.post('/api/knowledge/models/test',async req=>{localSettings(req);return service.testModel(req.body);});
 app.get('/api/knowledge/capabilities',async()=>{
  const {text,vision}=service.models.current();
  return {text:text.active?text.model:'Pi CLI',vision:vision.active?vision.model:'',docs:vision.active&&vision.docs,images:vision.active&&vision.images};
 });
 app.put('/api/knowledge/position',async req=>service.move(req.body));
 app.get('/api/knowledge',async()=>({positions:service.positions(),folders:service.folders(),documents:service.documents().map(({sections,...d})=>({...d,sectionCount:sections.length}))}));
 app.delete('/api/knowledge/folders/:id',async req=>service.removeFolder(id(req.params)));
 app.delete('/api/knowledge/documents/:id',async req=>service.removeDocument(id(req.params)));
 app.post('/api/knowledge/folders',async req=>service.saveFolder(req.body));
 app.put('/api/knowledge/folders/:id',async req=>service.saveFolder(req.body,id(req.params)));
 app.post('/api/knowledge/documents',async req=>{let buffer:Buffer|undefined;let filename='';let folderId:string|null=null;for await(const part of req.parts({limits:{fileSize:50*1024*1024,files:1,fields:1}})){if(part.type==='file'){filename=part.filename;buffer=await part.toBuffer();}else if(part.fieldname==='folderId')folderId=z.uuid().nullable().parse(part.value||null);}if(!buffer)throw fail('请选择文件');return service.upload(buffer,filename,folderId);});
 app.get('/api/knowledge/documents/:id',async req=>{const doc=service.documents().find(d=>d.id===id(req.params));if(!doc)throw fail('资料不存在',404);return doc;});
 function original(params:unknown){
  const doc=store.getRecord<Document>('kc-document',id(params));
  if(!doc)throw fail('资料不存在',404);
  const row=store.db.prepare('SELECT content FROM knowledge_files WHERE id=?').get(doc.id);
  if(!row||!(row.content instanceof Uint8Array))throw fail('原文件不存在',404);
  return {doc,buffer:Buffer.from(row.content)};
 }
 // Retain at most one converted document per service. Always check access before reuse.
 let converted:{id:string;pdf:Buffer}|undefined;
 async function pageSource(doc:Document,buffer:Buffer){
  const ext=doc.name.split('.').pop()?.toLowerCase();
  if(ext==='pdf')return buffer;
  if(ext!=='ppt'&&ext!=='pptx'&&ext!=='doc')throw fail('该格式不支持分页');
  if(converted?.id===doc.id)return converted.pdf;
  const pdf=await officePdf(buffer,ext);
  converted={id:doc.id,pdf};
  return pdf;
 }
 app.get('/api/knowledge/documents/:id/preview/pages/:page',async(req,reply)=>{
  const {doc,buffer}=original(req.params);
  const {page}=z.object({page:z.coerce.number().int().min(1).max(500)}).parse(req.params);
  const image=await withPdf(await pageSource(doc,buffer),async pdf=>{
   if(page>pdf.numPages)throw fail('页码超出范围');
   return pdfImage(await pdf.getPage(page),pdf.canvasFactory,false);
  });
  return reply.header('Cache-Control','private, no-store').type('image/jpeg').send(image);
 });
 app.get('/api/knowledge/documents/:id/preview',async req=>{
  const {doc,buffer}=original(req.params);
  const metadata={size:buffer.length,error:''};
  const ext=doc.name.split('.').pop()?.toLowerCase();
  const fallback={...metadata,error:doc.error,sections:doc.sections.filter(s=>!/^插图 | · 识图$/.test(s.location))};
  try{
   if(isTable(doc.name))return {...metadata,sheets:readSheets(buffer,doc.name)};
   if(ext==='md')return {...metadata,...markdownPreview(buffer)};
   if(ext==='txt'&&!doc.error)return {...fallback,text:plainText(buffer)};
   if(ext==='docx'){
    officeArchive(buffer);
    const html=await wordPreview(buffer);
    if(html)return {...metadata,html};
   }
   if(ext==='pdf'||(ext==='ppt'&&officeEnabled())||(officeEnabled()&&(ext==='pptx'||ext==='doc'))){
    const pages=await withPdf(await pageSource(doc,buffer),async pdf=>pdf.numPages);
    return {...metadata,pages};
   }
  }catch(error){
   if(ext!=='pptx'&&ext!=='doc'&&ext!=='docx'&&ext!=='pdf'){
    if(doc.error)return fallback;
    throw error;
   }
  }
  if(ext==='pptx'){
   try{return {...metadata,slides:slides(buffer)};}
   catch{/* Text-only fallback for damaged slide relationships. */}
  }
  return fallback;
 });
 app.get('/api/knowledge/documents/:id/download',async(req,reply)=>{
  const {doc,buffer}=original(req.params);
  return reply.header('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(doc.name).replaceAll("'","%27")}`).type('application/octet-stream').send(buffer);
 });
 app.put('/api/knowledge/documents/:id',async req=>service.update(id(req.params),req.body));
 app.post('/api/knowledge/ask',{bodyLimit:8*1024*1024},async req=>service.ask(req.body));
}
