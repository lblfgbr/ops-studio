import type {FastifyInstance} from 'fastify';
import sanitize from 'sanitize-html';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {client} from '../autout/dts.js';
import {DtsSettings} from '../autout/dts-settings.js';
import {compile,identify,version} from './rules.js';

const settings=z.object({
 active:z.string().trim().toUpperCase().regex(/^(?:\d{1,3}[AB])?$/).default(''),
 enabled:z.boolean().default(false),documents:z.array(z.uuid()).max(8).default([]),
 comments:z.boolean().default(false),mrs:z.boolean().default(true)
}).strict();
type Settings=z.infer<typeof settings>;
const ticketId=z.string().trim().toUpperCase().regex(/^DTS\d{5,24}$/);
const correction=z.object({
 raw:z.string().trim().max(160).refine(raw=>!raw||!!version(raw,'').code),
 module:z.string().trim().max(80)
}).strict();
const rerun=z.object({
 ids:z.array(ticketId).min(1),version:z.boolean(),module:z.boolean(),overwrite:z.boolean().default(false)
}).strict().refine(input=>input.version||input.module);
const batch=z.object({ids:z.array(ticketId).min(1).max(20)}).strict();
const obj=z.record(z.string(),z.unknown());
const rows=z.array(obj);
const fail=(message:string,statusCode=400)=>Object.assign(Error(message),{statusCode});
const plain=(value:unknown,max=8000)=>sanitize(typeof value==='string'?value.slice(0,100000).replace(/<\/?(?:p|div|br|td|tr|li|h[1-6])\b[^>]*>/gi,' '):'',{allowedTags:[],allowedAttributes:{}}).replace(/&nbsp;/g,' ').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&').trim().slice(0,max);
type Call=Awaited<ReturnType<typeof client>>;

function knowledge(store:TaskStore,cfg:Settings){
 if(!cfg.enabled)return;
 if(!cfg.documents.length)throw fail('请勾选至少一份业务知识文档');
 let size=0;
 const sources=cfg.documents.map(id=>{
  const doc=store.getRecord<{status:string;name:string}>('kc-document',id);
  if(doc?.status!=='ready'||!/[.](md|txt)$/i.test(doc.name))throw fail('知识文档不可用，请重新选择已就绪的 MD 或 TXT');
  const row=store.db.prepare('SELECT content FROM knowledge_files WHERE id=? AND length(content)<=1048576').get(id);
  if(!(row?.content instanceof Uint8Array)||(size+=row.content.length)>1048576)throw fail('文档不存在或合计超过 1 MB');
  return Buffer.from(row.content).toString('utf8');
 });
 try{return compile(sources);}catch(err){throw fail(err instanceof Error?err.message:'编译失败');}
}

async function read(call:Call,name:string,args:Record<string,unknown>){
 const result=z.object({isError:z.boolean().optional(),content:z.array(z.object({text:z.string().optional()}))}).parse(await call('tools/call',{name,arguments:args}));
 if(result.isError)throw Error();
 const data=obj.parse(JSON.parse(result.content.map(x=>x.text||'').join('')));
 if(name==='getDtsRelMrList'&&Array.isArray(data.result)&&data.totalRows!=null)return data;
 if(data.status!=='success')throw Error();
 return obj.parse(data.result);
}

async function fetchOne(call:Call,id:string,cfg:Settings){
 const data=await read(call,'batchQueryTicket',{arg0:[id],arg1:['sSolutionDesign'],arg2:true});
 const t=rows.parse(data.datas).find(item=>item.dtsBizNo===id);
 if(!t)throw fail('未查到对应单号',404);
 const warnings:string[]=[],projects=new Set<string>();
 let comments='';
 if(cfg.comments)try{
  const res=await read(call,'getCommentList',{arg0:id,arg1:1,arg2:200});
  comments=rows.parse(res.resultList).sort((a,b)=>String(a.created).localeCompare(String(b.created))).slice(-10).map(r=>plain(r.comment,800)).join('\n');
 }catch{warnings.push('评论抓取失败');}
 if(cfg.mrs)try{
  for(let page=1;page<=10;page++){
   const res=await read(call,'getDtsRelMrList',{arg0:id,arg1:50,arg2:page});
   const list=rows.parse(res.result);
   for(const mr of list){
    const project=plain(mr.projectName,256).split('/').pop();
    const repo=/\/([^/]+?)(?:\/-)?\/merge_requests\//i.exec(plain(mr.mrUrl,2048))?.[1];
    for(const key of [project,repo])if(key)projects.add(key.replace(/\.git$/i,''));
   }
   if(!list.length||page>=Number(res.totalPages||1))break;
   if(page===10)warnings.push('仅查询前 10 页 MR');
  }
 }catch{warnings.push('关联 MR 抓取失败');}
 return {id,title:plain(t.briefDesc,500),status:plain(t.dtsStatusName,100),severity:plain(t.serverityNoName,80),
  handler:plain(Array.isArray(t.currentHandler)?t.currentHandler.join(', '):t.currentHandler,200),
  b:plain(t.sProdBNoName,200),c:plain(t.sProdCNoName,200),feature:plain(t.sFeatureNoName,300),
  detail:plain(t.detailDesc),solution:plain(t.sSolutionDesign,4000),comments,projects:[...projects],warnings,updated:new Date().toISOString()};
}
type Ticket=Awaited<ReturnType<typeof fetchOne>>&{manual?:z.infer<typeof correction>};
function analyze(t:Ticket,cfg:Settings,kb:ReturnType<typeof knowledge>){
 const fields={特性:t.feature,简要描述:t.title,详细描述:t.detail,方案设计:t.solution,评论:cfg.comments?t.comments:''};
 const manual=t.manual??{raw:'',module:''};
 const automatic={version:version(t.b,t.c,cfg.active),module:identify(kb,fields,cfg.mrs?t.projects:[])};
 return {...t,manual,automatic,
  version:manual.raw?{...version(manual.raw,'',cfg.active),source:'手动修正'}:automatic.version,
  module:manual.module?{...automatic.module,name:manual.module,reason:'手动修正'}:automatic.module};

}

export function issueRoutes(app:FastifyInstance,store:TaskStore,connect=async()=>client(new DtsSettings(store).token())){
 const config=()=>settings.parse(store.getRecord<Settings>('issue-settings','main')??{});
 const base='/api/issues';
 let busy=false;
 app.get(base+'/settings',async()=>config());
 app.put(base+'/settings',async req=>{
  const cfg=settings.parse(req.body),kb=knowledge(store,cfg);
  if(new Set(cfg.documents).size!==cfg.documents.length)throw fail('请勿重复选择资料');
  store.putRecord('issue-settings','main',cfg);
  return {...cfg,modules:kb?.cards.map(c=>c.name)??[],terms:kb?.count??0};
 });
 app.get(base,async()=>{
  const cfg=config();
  let kb:ReturnType<typeof knowledge>,warning='';
  try{kb=knowledge(store,cfg);}catch{warning='知识文档不可用，请重新编译';}
  return {warning,modules:kb?.cards.length??0,moduleNames:kb?.cards.map(c=>c.name)??[],items:store.records<Ticket>('issue-data').map(t=>analyze(t,cfg,kb)).sort((a,b)=>b.updated.localeCompare(a.updated))};
 });
 function existing(id:string){
  if(busy)throw fail('正在抓取问题单，请稍后操作',409);
  const ticket=store.getRecord<Ticket>('issue-data',id);
  if(!ticket)throw fail('本地记录不存在，请刷新列表',404);
  return ticket;
 }
 app.delete(base+'/:id',async req=>{
  const {id}=z.object({id:ticketId}).parse(req.params);
  existing(id);
  store.deleteRecord('issue-data',id);
  return {id};
 });
 app.put(base+'/:id/correction',async req=>{
  const {id}=z.object({id:ticketId}).parse(req.params);
  const ticket=existing(id);
  ticket.manual=correction.parse(req.body);
  store.putRecord('issue-data',id,ticket);
  return {id};
 });
 app.post(base+'/infer',async req=>{
  const input=rerun.parse(req.body),cfg=config();
  const tickets=Array.from(new Set(input.ids),existing);
  if(input.module&&!cfg.enabled)throw fail('请先在识别配置中启用知识注入');
  const kb=input.module?knowledge(store,cfg):undefined;
  const results=tickets.map(ticket=>{
   const manual=ticket.manual;
   if(input.overwrite&&manual){
    if(input.version)manual.raw='';
    if(input.module)manual.module='';
   }
   const result=analyze(ticket,cfg,kb);
   return {id:ticket.id,version:input.version?result.version:undefined,module:input.module?result.module:undefined};
  });
  if(input.overwrite){
   store.db.exec('BEGIN IMMEDIATE');
   try{
    for(const t of tickets)if(t.manual)store.putRecord('issue-data',t.id,t);
    store.db.exec('COMMIT');
   }catch(error){store.db.exec('ROLLBACK');throw error;}
  }
  return {items:results};
 });
 app.post(base+'/fetch',async req=>{
  const ids=new Set(batch.parse(req.body).ids),cfg=config();
  if(busy)throw fail('已有抓取任务执行中',409);
  busy=true;
  try{
   let call:Call;
   try{call=await connect();await call('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'ops-studio',version:'1.0'}});}
   catch{throw fail('连接 DTS 失败，请检查内网和配置中心的通用配置中的 DTS Token',424);}
   const items:Ticket[]=[],errors=[];
   for(const id of ids){
    let ticket:Ticket;
    try{ticket=await fetchOne(call,id,cfg);}
    catch(err){errors.push({id,message:err instanceof Error&&'statusCode' in err&&err.statusCode===404?'未查到对应单号':'查询失败，请检查 DTS 权限及网络'});continue;}
    const previous=store.getRecord<Ticket>('issue-data',id);
    if(previous?.manual)ticket.manual=previous.manual;
    store.putRecord('issue-data',id,ticket);items.push(ticket);
   }
   let kb:ReturnType<typeof knowledge>,warning='';
   try{kb=knowledge(store,cfg);}catch{warning='知识文档不可用，请重新编译';}
   return {items:items.map(t=>analyze(t,cfg,kb)),errors,warning};
  }finally{busy=false;}
 });
}
