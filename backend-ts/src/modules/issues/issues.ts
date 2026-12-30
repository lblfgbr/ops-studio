import {retrospectiveRoutes} from './retrospective.js';
import {libraryDomain,reviewSource,type LibraryEntry} from './retrospective-record.js';
import {experienceRoutes,type Description} from './experience.js';
import {experienceDomain} from './experience-recall.js';
import {experienceText} from './experience-evidence.js';
import {read} from './issue-dts.js';
import {issueEnvironments} from './issue-environment.js';
import {priorRecognition,recognition,rememberRecognition,type RecognizedTicket} from './issue-recognition.js';
import {isDtsCancelled,isDtsClosed,isDtsDeveloperFix} from './dts-status.js';
import type {LogSink} from '../../infrastructure/file-logs.js';
import {fixRoutes,hasActiveFix,lockedFixIds} from './fixes.js';
import type {osmuRoutes} from '../osmu/jobs.js';
import {dtsId,issueId,isLocalIssue,localId} from './issue-id.js';
import {localEdit,localFields,readLocalInput,reserveLocalId,ticketVersion} from './local-issue.js';
import {maxScreenshotHtml,maxScreenshots} from './screenshot-source.js';
import {ScreenshotStore,type ScreenshotBlob} from './screenshot-store.js';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {FastifyInstance} from 'fastify';
import multipart from '@fastify/multipart';
import sanitize from 'sanitize-html';
import {z} from 'zod';
import {issueCategories} from '../../../../shared/issue-categories.js';
import type {TaskStore} from '../../platform/store.js';
import {client} from '../autout/dts.js';
import {DtsSettings} from '../autout/dts-settings.js';
import {developmentVersion,developmentVersionCode,saveDevelopmentVersion} from '../automation/development-version.js';
import {compile,findCard,version} from './rules.js';

import {Models} from '../models/models.js';
import {categorySignature,initialInformation,legacySignature,predict,recognizeScreenshots,ruleScan,signature,summarizeScreenshots,type Prediction} from './ai.js';

const settings=z.object({
 active:developmentVersionCode.default(''),
 enabled:z.boolean().default(false),documents:z.array(z.uuid()).max(8).default([]),
 text:z.boolean().default(false),vision:z.boolean().default(false),category:z.boolean().default(true),
 comments:z.boolean().default(false),mrs:z.boolean().default(true)
}).strict();
type Settings=z.infer<typeof settings>;
const normalizedId=z.string().trim().toUpperCase();
const ticketId=normalizedId.pipe(issueId);
const remoteId=normalizedId.pipe(dtsId);
const correction=z.object({
 raw:z.string().trim().max(160).refine(raw=>!raw||!!version(raw,'').code),
 module:z.string().trim().max(80),
 category:z.union([z.enum(issueCategories),z.literal('')]).optional()
}).strict();
const localCorrection=correction.extend({raw:localFields.shape.version.removeDefault()});
const rerun=z.object({
 ids:z.array(ticketId).min(1),version:z.boolean(),module:z.boolean(),category:z.boolean().default(false),overwrite:z.boolean().default(false)
}).strict().refine(input=>input.version||input.module||input.category);
const selection=z.object({ids:z.array(ticketId).min(1)}).strict();
const ignore=selection.extend({ignored:z.boolean()});
const batch=z.object({ids:z.array(remoteId).min(1).max(20),selectedOnly:z.boolean().default(false)}).strict();
const obj=z.record(z.string(),z.unknown());
const rows=z.array(obj);
const fail=(message:string,statusCode=400)=>Object.assign(Error(message),{statusCode});
const plain=(value:unknown,max=8000,limit=100000,onImage?:(attrs:Record<string,string>)=>void)=>sanitize(typeof value==='string'?value.slice(0,limit).replace(/<\/?(?:p|div|br|td|tr|li|h[1-6])\b[^>]*>/gi,' '):'',{
 allowedTags:[],allowedAttributes:{},onOpenTag(tag,attrs){if(tag==='img')onImage?.(attrs);}
}).replace(/&nbsp;/g,' ').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&').trim().slice(0,max);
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

// Use the same canonical module names as analysis, including after a mapping change.
export function issueSkillModules(store:TaskStore):string[]{
 const cfg=settings.parse(store.getRecord<Settings>('issue-settings','main')??{});
 try{return knowledge(store,cfg)?.cards.map(card=>card.name)??[];}
 catch{return [];} // A missing knowledge source must not hide MR skills.
}

async function supplement(call:Call,id:string,cfg:Settings,signal:AbortSignal){
 const warnings:string[]=[],projects=new Set<string>();
 let comments='';
 if(cfg.comments)try{
  const res=await read(call,'getCommentList',{arg0:id,arg1:1,arg2:200});
  comments=rows.parse(res.resultList).sort((a,b)=>String(a.created).localeCompare(String(b.created))).slice(-10).map(r=>plain(r.comment,800)).join('\n');
 }catch{warnings.push('评论抓取失败');}
 signal.throwIfAborted();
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
 return {comments,projects:[...projects],warnings};
}
// DTS local times are already Beijing wall time. Always give Date.parse an explicit zone.
const isoTime=z.iso.datetime({offset:true});
function occurrenceTime(value:unknown){
 const raw=typeof value==='string'?value.trim():typeof value==='number'?String(value):'';
 let at:number;
 if(/^\d{10}(?:\d{3})?$/.test(raw))at=Number(raw)*(raw.length===10?1000:1);
 else{
  const local=/^(\d{4})([-/])(\d{1,2})\2(\d{1,2})[ T](\d{1,2}):(\d\d)(:\d\d)?$/.exec(raw);
  let iso=raw;
  if(local){
   const [,year,,month='',day='',hour='',minute,seconds=':00']=local;
   iso=year+'-'+month.padStart(2,'0')+'-'+day.padStart(2,'0')+'T'+hour.padStart(2,'0')+':'+minute+seconds+'+08:00';
  }else iso=raw.replace(/([+-]\d\d)(\d\d)$/,'$1:$2').replace(/T(\d\d:\d\d)(?=Z|[+-])/,'T$1:00');
  if(!isoTime.safeParse(iso).success||iso.startsWith('0000-'))return;
  at=Date.parse(iso);
 }
 if(!Number.isFinite(at))return;
 const beijing=new Date(at+8*3600000).toISOString();
 if(beijing.length===24)return beijing.slice(0,19).replace('T',' ');
}
// DTS can issue a fresh signed URL on every status check. Only normalize the
// local fingerprint, never the URL passed to the screenshot downloader.
function imageIdentity(src:string){
 if(src.length>16384||!/[?&](?:x-(?:amz|obs)-)?signature=/i.test(src))return src;
 const url=URL.parse(src,'https://dts.invalid/');
 if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password)return src;
 const fields=new Set([...url.searchParams].filter(([,value])=>value).map(([key])=>key.toLowerCase()));
 const legacy=fields.has('signature')&&['expires','accesskeyid','awsaccesskeyid','ossaccesskeyid'].some(key=>fields.has(key));
 if(!legacy&&!fields.has('x-amz-signature')&&!fields.has('x-obs-signature'))return src;
 const file=url.pathname.split('/').at(-1);
 const object=[...url.searchParams].some(([key,value])=>value&&/^(?:id|key|path|(?:file|object|attachment|image)(?:[_-]?(?:id|key|path|name))?)$/i.test(key));
 if(!object&&(!file||/^(?:download|preview|image|file|attachment)$/i.test(file)))return src;
 // Keep object IDs, versions, encoding and duplicate business fields intact.
 const start=src.indexOf('?'),hash=src.indexOf('#'),end=hash<0?src.length:hash;
 const rest=src.slice(start+1,end).split('&').filter(part=>{
  if(legacy&&/^(?:signature|expires|(?:aws|oss)?accesskeyid|(?:x-(?:amz|obs)-)?security-token)=/i.test(part))return false;
  const prefix=/^(x-(?:amz|obs)-)(?:algorithm|credential|date|expires|signedheaders|signature|security-token)=/i.exec(part)?.[1];
  return !prefix||!fields.has(prefix.toLowerCase()+'signature');
 });
 return src.slice(0,start)+(rest.length?'?'+rest.join('&'):'')+src.slice(end);
}
function ticketFromRow(id:string,t:Record<string,unknown>,previousTime?:string){
 const occurredAt=t.dDefectOccurTime===undefined?previousTime:occurrenceTime(t.dDefectOccurTime);
 let hasScreenshots=false;
 // Detect replaced screenshots even when the visible text is unchanged. Keep no source URLs.
 const sources=createHash('sha256');
 const detail=plain(t.detailDesc,8000,maxScreenshotHtml,attrs=>{
  hasScreenshots=true;
  for(const key of ['src','data-src','data-original'])sources.update(imageIdentity(attrs[key]??'')).update('\0');
 });
 const statusCode=plain(t.dtsStatus,60);
 return {id,...(occurredAt?{occurredAt}:{}),title:plain(t.briefDesc,500),status:plain(t.dtsStatusName,100)||statusCode,statusCode,severity:plain(t.serverityNoName||t.serverityNo,80),
  handler:plain(Array.isArray(t.currentHandler)?t.currentHandler.join(', '):t.currentHandler,200),
  b:plain(t.sProdBNoName,200),c:plain(t.sProdCNoName,200),feature:plain(t.sFeatureNoName,300),
  detail,...typeof t.detailDesc==='string'?{hasScreenshots}:{},...hasScreenshots?{imageSourceKey:sources.digest('hex')}:{},
  solution:plain(t.sSolutionDesign,4000),comments:'',projects:new Array<string>(),warnings:new Array<string>(),updated:new Date().toISOString()};
}
type Stage='queued'|'enriching'|'module'|'category'|'done'|'failed'|'interrupted';
type Job={batch:string;stage:Stage;module:boolean;category:boolean};
type Ticket=ReturnType<typeof ticketFromRow>&RecognizedTicket&{source?:'local';localRevision?:number;screenshotIds?:string[];job?:Job;revision?:number;manual?:z.infer<typeof correction>;targetBranch?:string;syncKey?:string;manualTodoAt?:string;handled?:boolean;ignored?:boolean;manualEnvironmentId?:number};
type TodoSnapshot={ids:string[];account:string;at:string;added:number;updated:number;partial:number};
// Both statuses make a ticket read-only. Only explicit task archives enter the handled list.
const processed=(ticket:Ticket)=>ticket.handled===true||isDtsClosed(ticket.status||'',ticket.statusCode);
const developerFix=(ticket:Ticket)=>ticket.source==='local'||isDtsDeveloperFix(ticket.status||'',ticket.statusCode);

function refreshedTicket(id:string,row:Record<string,unknown>,previous?:Ticket){
 const ticket:Ticket=ticketFromRow(id,row,previous?.occurredAt);
 if(previous?.handled)ticket.handled=true;
 if(previous?.manual)ticket.manual=previous.manual;
 if(previous?.manualEnvironmentId)ticket.manualEnvironmentId=previous.manualEnvironmentId;
 if(previous?.targetBranch)ticket.targetBranch=previous.targetBranch;
 if(previous?.manualTodoAt)ticket.manualTodoAt=previous.manualTodoAt;
 if(previous?.ignored!==undefined)ticket.ignored=previous.ignored;
 return ticket;
}

// Keep the server's personal queue separate. A manual fetch survives the next
// complete sync and status refreshes can move it out of, or back into, the inbox.
function todoView(tickets:Ticket[],snapshot?:TodoSnapshot){
 const open=tickets.filter(t=>!t.ignored&&!t.handled&&developerFix(t));
 const available=new Set(open.map(t=>t.id));
 const ids=new Set(snapshot?.ids.filter(id=>available.has(id)));
 let at='';
 for(const ticket of open){
  if(!ticket.manualTodoAt)continue;
  ids.add(ticket.id);
  if(ticket.manualTodoAt>at)at=ticket.manualTodoAt;
 }
 if(snapshot)return {...snapshot,ids:[...ids]};
 return at?{ids:[...ids],at,synced:false,account:'',added:0,updated:0,partial:0}:null;
}
const todoFields=['currentHandler','creator','createAt','updateAt','closedTime','sFeatureNoName','defectowner','sSuspendReason'];
async function listTodos(call:Call){
 const byId=new Map<string,Record<string,unknown>>();
 let received=0,expected=0;
 for(let page=1;page<=100;page++){
  if(page>1)await delay(600);
  const result=await read(call,'listByVersionAndHead',{
   arg0:page,arg1:200,arg2:'',arg3:'PBI',arg4:'myTodos',arg5:'',arg6:'',arg7:[],
   arg8:[],arg9:[],arg10:false,arg11:todoFields,arg12:[],arg13:[],arg14:true,arg15:false
  });
  const list=rows.parse(result.datas);
  const total=z.coerce.number().int().nonnegative().parse(result.total??0);
  if(total)expected=total;
  const before=byId.size;
  for(const row of list)byId.set(remoteId.parse(row.dtsBizNo),row);
  received+=list.length;
  if(list.length&&byId.size===before)throw Error('重复分页');
  if(expected?received>=expected:list.length<200)return byId;
  if(!list.length)break;
 }
 throw Error('待处理列表不完整');
}

function context(store:TaskStore,cfg:Settings){
 const providers=new Models(store).current();
 let kb:ReturnType<typeof knowledge>,warning='';
 try{kb=knowledge(store,cfg);}catch{warning='知识文档不可用，请重新编译';}
 const stamp=signature(cfg,providers,kb),categoryStamp=categorySignature(cfg,providers);
 const legacyStamp=legacySignature(cfg,providers,kb,developmentVersion(store).legacySignatureVersion);
 return {cfg,providers,kb,warning,stamp,categoryStamp,legacyStamp};
}
type Context=ReturnType<typeof context>;
type Work={ticket:Ticket;html?:unknown;call?:Call;localScreenshots?:{uploads:ScreenshotBlob[];retain:string[]}};
const active=(job?:Job)=>!!job&&['queued','enriching','module','category'].includes(job.stage);

// Old archives lost their task input on removal. Recover only structured
// fields belonging to this ticket, without rewriting signed AI evidence.
function recoverArchive(store:TaskStore,t:Ticket){
 if(!t.handled)return false;
 let labels=priorRecognition(t);
 if(!labels?.module||!labels.category){
  const tracked=store.getRecord<Pick<Description,'id'|'module'|'type'>>(experienceDomain,t.id);
  if(tracked?.id===t.id)labels=recognition(labels,{module:tracked.module,category:tracked.type});
 }
 if(!labels?.module){
  const review=store.getRecord<LibraryEntry>(libraryDomain,t.id);
  if(review?.id===t.id&&review.source&&review.source===reviewSource(store,t.id,review.seq))
   labels=recognition(labels,{module:review.module});
 }
 return rememberRecognition(t,labels);
}

function issueQueue(store:TaskStore,screenshots:ScreenshotStore,appLog:FastifyInstance['log'],observe:(id:string)=>void,logs?:LogSink){
 const waiting=new Map<string,(signal:AbortSignal)=>Promise<void>>();
 const running=new Map<string,AbortController>();
 let closed=false,revision=randomUUID();
 function changed(){revision=randomUUID();}
 for(const t of store.records<Ticket>('issue-data')){
  let save=recoverArchive(store,t);
  if(t.job&&active(t.job)){
   t.job.stage='interrupted';
   save=true;
  }
  if(save)store.putRecord('issue-data',t.id,t);
 }
 function cancel(id:string){
  waiting.delete(id);
  running.get(id)?.abort();
 }
 function pump(){
  if(closed)return;
  for(const [id,run] of waiting){
   if(running.size>=2)break;
   if(running.has(id))continue;
   waiting.delete(id);
   const controller=new AbortController();
   running.set(id,controller);
   void run(controller.signal).catch(()=>appLog.error('问题单推断状态保存失败')).finally(()=>{running.delete(id);pump();});
  }
 }
 function submit(work:Work[],ctx:Context,selection={module:true,category:true,overwrite:false},snapshot?:TodoSnapshot){
  const {cfg,kb,providers,stamp}=ctx;
  // A later inference can recognize locally saved originals for the first
  // time. Existing summaries are reused, as for a DTS reclassification.
  const scan=(t:Ticket,html:unknown)=>cfg.text&&cfg.vision&&(html!==undefined||
   t.source==='local'&&!!t.screenshotIds?.length&&!t.ai?.images?.notes.length);
  const batch=randomUUID();
  store.db.exec('BEGIN IMMEDIATE');
  try{
   for(const {ticket,call,html,localScreenshots} of work){
    const mod=cfg.enabled&&selection.module,category=cfg.text&&cfg.category&&selection.category;
    const pictures=ticket.hasScreenshots&&scan(ticket,html);
    if((call&&(cfg.comments||cfg.mrs))||(cfg.text&&mod)||category||pictures){
     ticket.job={batch,stage:'queued',module:mod,category};
    }else delete ticket.job;
    if(call){
     const before=store.getRecord<Ticket>('issue-data',ticket.id);
     if(before){
      // Local completion can occur while a multi-page sync is still in flight.
      if(before.handled){ticket.handled=true;ticket.ignored=!!before.ignored;}
      rememberRecognition(ticket,priorRecognition(before));
     }
    }else rememberRecognition(ticket,priorRecognition(ticket));
    if(mod&&!cfg.text&&!ticket.job)rememberRecognition(ticket,{module:ruleScan(ticket,cfg,kb).name});
    store.putRecord('issue-data',ticket.id,ticket);
    if(localScreenshots)screenshots.replace(ticket.id,localScreenshots.uploads,localScreenshots.retain);
    else if(html!==undefined)screenshots.replace(ticket.id,[]);
   }
   if(snapshot)store.putRecord('issue-todos','current',snapshot);
   store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
  changed();
  for(const {ticket,call,html} of work){
   const {id,job,revision}=ticket;
   cancel(id);
   observe(id);
   if(!job)continue;
   waiting.set(id,async signal=>{
    // Only patch the current generation. Manual corrections may change during any await.
    function patch(stage:Stage,update?:(t:Ticket,j:Job)=>void,previews?:ScreenshotBlob[]){
     if(signal.aborted||closed)return;
     const t=store.getRecord<Ticket>('issue-data',id);
     if(t?.job?.batch!==batch)return;
     t.job.stage=stage;
     update?.(t,t.job);
     if(previews?.length){
      // Publish originals together with the matching, still-current batch only.
      store.db.exec('BEGIN IMMEDIATE');
      try{
       screenshots.replace(id,previews);
       store.putRecord('issue-data',id,t);
       store.db.exec('COMMIT');
      }catch(error){store.db.exec('ROLLBACK');throw error;}
     }else store.putRecord('issue-data',id,t);
     changed();
     return t;
    }
    try{
     const scanImages=scan(ticket,html);
     let t=patch(scanImages||call&&(cfg.comments||cfg.mrs)?'enriching':job.module?'module':'category');
     if(!t)return;
     // Load local bytes only when the worker starts. Pending jobs hold IDs,
     // never a queue of large uploads. A local description is always plain text.
     if(scanImages){
      const previews:ScreenshotBlob[]=[];
      const images=t.source==='local'&&t.screenshotIds
       ?await summarizeScreenshots(t.screenshotIds.map(previewId=>{
         const image=screenshots.read(id,previewId);
         return image?{data:image.data,previewId}:{state:'failed' as const,reason:'截图不存在或已清除'};
        }),t,providers.vision,signal)
       :await recognizeScreenshots(html,t,providers.vision,signal,previews);
      t=patch('enriching',row=>{row.ai={...row.ai,images};},previews);
      if(!t)return;
     }
     if(call&&(cfg.comments||cfg.mrs)){
      const extra=await supplement(call,id,cfg,signal);
      t=patch('enriching',row=>{
       row.comments=extra.comments;row.projects=extra.projects;row.warnings.push(...extra.warnings);
      });
      if(!t)return;
     }
     let failed=false;
     if(job.module){
      t=patch('module');
      if(!t)return;
      const ai=await predict(t,cfg,kb,providers,stamp,signal,{module:true,category:false},t.ai,undefined,store);
      failed=!!ai.business?.error;
      t=patch(job.category?'category':'module',(row,j)=>{
       row.ai=ai;j.module=false;
       rememberRecognition(row,{module:cfg.text?ai.business?.result?.业务:ruleScan(row,cfg,kb).name});
       if(selection.overwrite&&row.manual&&row.revision===revision&&!failed)row.manual.module='';
      });
      if(!t)return;
     }
     if(job.category){
      t=patch('category');
      if(!t)return;
      const ai=await predict(t,cfg,kb,providers,stamp,signal,{
       module:false,category:true,log:logs&&{logs,batch,source:call?'fetch':'infer'}
      },t.ai,undefined,store);
      failed||=!!ai.category?.error;
      patch('category',(row,j)=>{
       row.ai=ai;j.category=false;
       rememberRecognition(row,{category:ai.category?.result?.分类});
       if(selection.overwrite&&row.manual&&row.revision===revision&&ai.category?.result)delete row.manual.category;
      });
     }
     patch(failed?'failed':'done');
    }catch{patch('failed');}
    finally{if(!signal.aborted&&!closed)observe(id);}
   });
  }
  if(waiting.size)setImmediate(pump);
 }
 function interrupt(){
  for(const id of new Set([...waiting.keys(),...running.keys()])){
   cancel(id);
   const t=store.getRecord<Ticket>('issue-data',id);
   if(t?.job&&active(t.job)){
    t.job.stage='interrupted';
    store.putRecord('issue-data',id,t);
   }
  }
  changed();
 }
 return {submit,cancel,interrupt,changed,get revision(){return revision;},close(){closed=true;waiting.clear();for(const controller of running.values())controller.abort();}};
}

async function batchDetails(call:Call,ids:string[]){
 const data=await read(call,'batchQueryTicket',{arg0:ids,arg1:['sSolutionDesign','dDefectOccurTime'],arg2:true});
 return new Map(rows.parse(data.datas).map(row=>[String(row.dtsBizNo),row]));
}
async function syncTodos(call:Call,store:TaskStore,ctx:Context,queue:ReturnType<typeof issueQueue>){
 const {stamp,legacyStamp}=ctx;
 let account='';
 try{
  const info=await read(call,'getUserInfo',{});
  account=plain(info.displayName||info.name||info.uid,100);
 }catch{/* myTodos 由服务端按 Token 过滤，显示名可缺省。 */}
 const list=await listTodos(call);
 const pending:Work[]=[];
 let added=0,partial=0;
 const ids=[...list.keys()];
 for(let offset=0;offset<ids.length;offset+=20){
  const group=ids.slice(offset,offset+20);
  const work=group.map(id=>{
   const row=list.get(id)!;
   const previous=store.getRecord<Ticket>('issue-data',id);
   if(!previous)added++;
   // Distinguish a name supplied only by details from a name that just vanished
   // from the list. Keep existing cache keys for named and code-only tickets.
   const nodeName=plain(row.dtsStatusName,100);
   const syncKey=(ticket:Ticket,signature=stamp)=>createHash('sha256').update(JSON.stringify([
    row.updateAt||row,row.dtsStatus,row.currentHandler,signature,...(!nodeName&&ticket.status!==ticket.statusCode?['detail']:[])
   ])).digest('hex');
   if(previous?.syncKey&&(row.dDefectOccurTime===undefined||previous.occurredAt===occurrenceTime(row.dDefectOccurTime))&&
     (!nodeName||previous.status===nodeName)&&
     (previous.syncKey===syncKey(previous)||previous.syncKey===syncKey(previous,legacyStamp))&&
     (active(previous.job)||previous.job?.stage==='interrupted'||!previous.warnings.includes('详情未更新')))return;
   return {id,row,previous,syncKey};
  }).filter(item=>!!item);
  if(!work.length)continue;
  let details=new Map<string,Record<string,unknown>>();
  try{
   details=await batchDetails(call,work.map(t=>t.id));
  }catch{/* 单据详情不可用时保留列表信息和已有详情。 */}
  for(const {id,row,previous,syncKey} of work){
   const detail=details.get(id);
   const merged={...row,...detail};
   // A transition between list and detail reads must not pair the new node
   // with an old name or code from the other response.
   if(detail?.dtsStatus!==undefined&&detail.dtsStatus!==row.dtsStatus)merged.dtsStatusName=detail.dtsStatusName;
   if(detail?.dtsStatusName!==undefined&&detail.dtsStatusName!==row.dtsStatusName)merged.dtsStatus=detail.dtsStatus;
   const ticket=refreshedTicket(id,merged,previous);
   let html:unknown=detail?.detailDesc??row.detailDesc??'';
   if(!detail){
    ticket.warnings.push('详情未更新');
    if(previous&&!html){
     // A partial sync did not replace the description or the images it contains.
     html=undefined;
     ticket.detail=previous.detail;
     if(previous.hasScreenshots!==undefined)ticket.hasScreenshots=previous.hasScreenshots;
     if(previous.imageSourceKey)ticket.imageSourceKey=previous.imageSourceKey;
     if(previous.ai?.images)ticket.ai={images:previous.ai.images};
    }
    ticket.solution||=previous?.solution||'';
   }
   if(ticket.warnings.length)partial++;
   ticket.syncKey=syncKey(ticket);
   pending.push({ticket,call,html});
  }
 }
 const snapshot:TodoSnapshot={ids,account,at:new Date().toISOString(),added,updated:pending.length-added,partial};
 // Publish membership only after every page was read successfully.
 queue.submit(pending,ctx,undefined,snapshot);
 return snapshot;
}

function analyze(t:Ticket,{cfg,kb,stamp,categoryStamp,legacyStamp}:Context,environments?:ReturnType<typeof issueEnvironments>,assigned?:ReadonlySet<string>){
 const business=cfg.text&&cfg.enabled&&t.ai?.business&&[stamp,legacyStamp].includes(t.ai.business.signature)?t.ai.business:undefined;
 const category=cfg.text&&cfg.category&&t.ai?.category&&[categoryStamp,legacyStamp].includes(t.ai.category.signature)?t.ai.category:undefined;
 const images=cfg.text&&cfg.vision?t.ai?.images:undefined;
 const manual=t.manual??{raw:'',module:''};
 const automatic={version:ticketVersion(t.id,t.b,t.c,cfg.active),module:ruleScan(t,cfg,kb)};
 if(cfg.enabled&&cfg.text){
  automatic.module.name=business?.result?.业务||'';
  automatic.module.reason=business?.error||(!business?'待重新推断':business.review?'待复核':'模型识别');
 }
 const pending=active(t.job);
 const unresolved=t.job?.stage==='interrupted'||t.job?.stage==='failed'&&
  (t.job.module&&!manual.module||t.job.category&&!manual.category);
 const review=!pending&&((unresolved&&!(manual.module&&manual.category))||(!manual.module&&cfg.enabled&&(business?.review??!automatic.module.name))||
  (!manual.category&&cfg.text&&cfg.category&&(!category?.result||category.result.置信度==='低')));
 const name=manual.module||automatic.module.name;
 const repositories=findCard(kb,name)?.dependencies.map(({name,role,shared})=>({name,role,shared}))??[];
 const fixBlocked=pending?'请等待业务模块和问题单类型识别完成':
  !name||name==='无法确定'||(!manual.module&&business?.review)?'请先识别或手动确认业务模块':
  !manual.category&&!category?.result?'请先手动确认问题单类型或重新分类':
  review?'识别结果待复核，请重新推断或修正业务模块':'';
 // Derive a read-only fallback for older tickets without changing a signed analysis input.
 const information=pending||category?.result?.信息初判?undefined:initialInformation(t,cfg,images);
 const environmentLink=environments?.resolve(cfg.comments?t:{...t,comments:''},category?.result?.信息初判??information,images?.notes??[]);
 const {imageSourceKey:_,manualEnvironmentId:_manual,recognition:_recognition,...ticket}=t;
 const status=t.status||t.statusCode||'',development=developerFix(t),archived=processed(t);
 // Restore a local preference only. An assignment may have changed while hidden.
 const restoreScope=t.ignored&&assigned?
  t.handled?'closed':development&&(t.manualTodoAt||assigned.has(t.id))?'mine':'none':undefined;
 return {...ticket,status:status==='DTS009'&&development?'开发人员实施修改':status,developerFix:development,ignored:t.ignored===true,restoreScope,environmentLink,
  closed:archived,cancelled:isDtsCancelled(t.status||''),ai:{business,category,images},information,review,fixBlocked,manual,automatic,
  version:manual.raw?{...ticketVersion(t.id,manual.raw,'',cfg.active),source:'手动修正'}:automatic.version,
  module:{...automatic.module,...(manual.module?{name:manual.module,reason:'手动修正'}:{}),repositories}};

}

// Keep the stored trace intact when building signed analysis and approval inputs.
function displayTicket(t:Ticket,ctx:Context,environments?:ReturnType<typeof issueEnvironments>,assigned?:ReadonlySet<string>){
 const view=analyze(t,ctx,environments,assigned);
 // A manual environment can change independently of the saved classification.
 // Keep the environment name out of model inputs and signed evidence.
 const link=view.environmentLink;
 if(t.source==='local'&&link?.state==='matched'&&link.match==='手动关联'){
  const category=view.ai.category;
  const info=category?.result?.信息初判??view.information;
  if(info&&info.发生环境.状态==='未提供'){
   const updated={...info,发生环境:{状态:'已提供' as const,说明:'手动关联 · '+link.name},
    建议补充:info.建议补充.filter(q=>!q.includes('环境'))};
   if(category?.result?.信息初判)view.ai.category={...category,result:{...category.result,信息初判:updated}};
   else view.information=updated;
  }
 }
 if(!ctx.providers.text.active){
  const {business,category}=view.ai;
  if(business?.model==='Pi CLI')view.ai.business={...business,model:'Agent'};
  if(category?.model==='Pi CLI')view.ai.category={...category,model:'Agent'};
 }
 const archivedRecognition=t.handled?recognition(t.manual,priorRecognition(t)):undefined;
 return archivedRecognition?{...view,archivedRecognition}:view;
}

// 同步期间，队首的采集和已经采集完毕的任务都需要等同一份问题单快照发布。
export function issueRefresh(osmu?:Pick<ReturnType<typeof osmuRoutes>,'setIssuesRefreshing'>){
 let busy=false;
 const waiting=new Set<()=>void>();
 function setFetching(value:boolean){
  busy=value;
  osmu?.setIssuesRefreshing(value);
  if(!busy)for(const resume of waiting)resume();
 }
 async function wait(signal:AbortSignal){
  while(busy){
   signal.throwIfAborted();
   await new Promise<void>(resolve=>{
    function resume(){
     waiting.delete(resume);
     signal.removeEventListener('abort',resume);
     resolve();
    }
    waiting.add(resume);
    signal.addEventListener('abort',resume,{once:true});
   });
  }
  signal.throwIfAborted();
 }
 return {get busy(){return busy;},setFetching,wait};
}

export function issueRoutes(app:FastifyInstance,store:TaskStore,connect=async()=>client(new DtsSettings(store).token()),logs?:LogSink){
 if(!app.hasRequestDecorator('isMultipart'))app.register(multipart);
 const screenshots=new ScreenshotStore(store);
 const models=new Models(store),queue=issueQueue(store,screenshots,app.log,id=>experiences.local(id),logs);
 app.addHook('onClose',async()=>queue.close());
 const config=()=>{
  const {text,vision}=models.current();
  return settings.parse({text:text.active,vision:vision.active&&vision.images,...store.getRecord<Partial<Settings>>('issue-settings','main'),active:developmentVersion(store).active});
 };
 const corrections='issue-corrections';
 function describe(id:string,mode:'tracking'|'retrospective',row?:Record<string,unknown>,archived?:Description):Description|undefined{
  const t=store.getRecord<Ticket>('issue-data',id);
  if(!t){
   if(!row||!archived)return;
   // A deleted inbox row must not be recreated just to verify a published lesson.
   const fresh=ticketFromRow(id,row),code=version(fresh.b,fresh.c).code;
   return {id,code:fresh.statusCode,status:fresh.status,working:false,corrections:archived.corrections,
    title:row.briefDesc===undefined?archived.title:experienceText(fresh.title,500),
    ticket:row.detailDesc===undefined?archived.ticket:experienceText(fresh.detail,8000),
    solution:row.sSolutionDesign===undefined?archived.solution:experienceText(fresh.solution,4000),
    version:code&&code!==archived.version?'':archived.version,branch:archived.branch,module:archived.module,type:archived.type};
  }
  if(row){
   const before=JSON.stringify(t),fresh=ticketFromRow(id,row);
   const titleChanged=row.briefDesc!==undefined&&t.title!==fresh.title;
   const hadImages=t.hasScreenshots??!!(t.ai?.images?.items?.length||t.ai?.images?.notes.length);
   const textChanged=fresh.hasScreenshots!==undefined&&fresh.detail!==t.detail;
   // A text edit does not invalidate matching screenshots. For older records
   // without a fingerprint keep the previous conservative invalidation rule.
   const imagesChanged=fresh.hasScreenshots!==undefined&&(fresh.hasScreenshots!==hadImages||
    (t.imageSourceKey!==undefined?fresh.imageSourceKey!==t.imageSourceKey:hadImages&&textChanged));
   const recovered=fresh.hasScreenshots!==undefined&&t.warnings?.includes('详情未更新');
   // Preserve the account snapshot and manual source while updating DTS status.
   t.status=fresh.status;t.statusCode=fresh.statusCode;
   if(row.dDefectOccurTime!==undefined){
    if(fresh.occurredAt)t.occurredAt=fresh.occurredAt;
    else delete t.occurredAt;
   }
   if(row.currentHandler!==undefined)t.handler=fresh.handler;
   if(row.briefDesc!==undefined)t.title=fresh.title;
   if(fresh.hasScreenshots!==undefined){
    t.detail=fresh.detail;
    t.hasScreenshots=fresh.hasScreenshots;
    if(fresh.imageSourceKey!==undefined)t.imageSourceKey=fresh.imageSourceKey;
    else delete t.imageSourceKey;
    if(recovered)t.warnings=t.warnings.filter(w=>w!=='详情未更新');
   }
   if(titleChanged||textChanged||imagesChanged||recovered)delete t.ai?.category?.result?.信息初判;
   // Images are read before the text stages, which re-read the current ticket.
   // Cancel stale text inference, but let the same images finish downloading.
   const readingText=t.job?.stage==='module'||t.job?.stage==='category';
   const interrupt=imagesChanged&&active(t.job)||textChanged&&readingText;
   if(interrupt&&t.job)t.job.stage='interrupted';
   if(imagesChanged)delete t.ai?.images;
   if(row.sSolutionDesign!==undefined)t.solution=fresh.solution;
   if(row.sProdBNoName!==undefined)t.b=fresh.b;
   if(row.sProdCNoName!==undefined)t.c=fresh.c;
   if(JSON.stringify(t)!==before){
    delete t.syncKey;
    // Release only the ticket's references. Historical analyses own their previews.
    if(imagesChanged){
     store.db.exec('BEGIN IMMEDIATE');
     try{
      screenshots.replace(id,[]);
      store.putRecord('issue-data',id,t);
      store.db.exec('COMMIT');
     }catch(error){store.db.exec('ROLLBACK');throw error;}
    }else store.putRecord('issue-data',id,t);
    if(interrupt)queue.cancel(id);
    queue.changed();
   }
  }
  const view=analyze(t,context(store,config()));
  const records=store.getRecord<string[]>(corrections,id)??[];
  const type=t.manual?.category||view.ai.category?.result?.分类||'';
  const module=view.module.name;
  if(module&&!t.manual?.module)records.push('模块识别：'+module+'（未复核）');
  if(type&&!t.manual?.category)records.push('类型判断：'+type+'（未复核）');
  // A version-based suggestion is not evidence of where the developer merged.
  // Manual reviews keep the task or explicit branch as context only.
  const branch=t.targetBranch||(mode==='tracking'?view.version.branch:'');
  return {id,status:t.status||'',code:t.statusCode||'',working:active(t.job),title:experienceText(t.title||'',500),
   ticket:experienceText(t.detail||'',8000),solution:experienceText(t.solution||'',4000),module,type,
   version:view.version.code,branch,corrections:records};
 }
 const experiences=experienceRoutes(app,store,{connect:initialize,details:batchDetails,
  describe:(id,row,archived)=>describe(id,'tracking',row,archived),changed:queue.changed});
 const reviews=retrospectiveRoutes(app,store,{describe:id=>describe(id,'retrospective'),currentScope:id=>{
  const t=existing(id),view=analyze(t,context(store,config()),issueEnvironments(store));
  return {environmentId:view.environmentLink?.id,occurredAt:t.occurredAt};
 }});
 function remove(id:string){
  store.deleteRecord('issue-data',id);store.deleteRecord(corrections,id);experiences.remove(id);reviews.remove(id);
 }
 const refresh=issueRefresh(app.hasDecorator('osmu')?app.getDecorator<ReturnType<typeof osmuRoutes>>('osmu'):undefined);
 fixRoutes(app,store,(id,prior,preview)=>{
  const t=existing(id),ctx=context(store,config()),view=analyze(t,ctx,issueEnvironments(store));
  if(!preview&&view.fixBlocked)throw fail(id+' · '+view.fixBlocked,409);
  const card=findCard(ctx.kb,view.module.name),dependencies=card?.dependencies??[];
  // Reconstruct only the version policy used at analysis time. Current issue data
  // and model results must still match the signed plan before execution.
  let analyzed=view.version;
  if(prior){
   const active=prior.activeVersion??developmentVersion(store).legacySignatureVersion;
   const created=new Date(prior.created);
   analyzed=t.manual?.raw?{...ticketVersion(t.id,t.manual.raw,'',active,created),source:'手动修正'}:ticketVersion(t.id,t.b,t.c,active,created);
   if(!t.targetBranch&&prior.branch===analyzed.branch&&view.version.branch!==analyzed.branch)
    throw fail('在研版本已变更，请核对目标分支并重新分析',409);
  }
  const {repositories:_,...module}=view.module;
  // Local preview handles and failure reasons are not model evidence or plan inputs.
  const images=view.ai.images&&{...view.ai.images};
  if(images)delete images.items;
  const data={id,title:t.title,detail:t.detail,solution:t.solution,feature:t.feature,
   comments:ctx.cfg.comments?t.comments:'',projects:ctx.cfg.mrs?t.projects:[],version:analyzed,module,
   ...(t.source==='local'?{occurredAt:t.occurredAt,environmentId:view.environmentLink?.id}:{}),
   manualCategory:view.manual.category||undefined,ai:{...view.ai,images}};
  const recognitionStamp=prior?.recognitionStamp===ctx.legacyStamp?ctx.legacyStamp:ctx.stamp;
  const snapshotImages=view.ai.images??(t.screenshotIds?.length?{
   status:'未生成截图摘要',notes:[],items:t.screenshotIds.map(previewId=>({state:'skipped' as const,previewId}))
  }:undefined);
  return {title:t.title,detail:t.detail,occurredAt:t.occurredAt,hasScreenshots:t.hasScreenshots,images:snapshotImages,dependencies,recognitionStamp,environmentLink:view.environmentLink,
   activeVersion:ctx.cfg.active,suggestedBranch:view.version.branch,moduleName:card?.name??view.module.name,versionCode:analyzed.code,
   recognition:recognition({module:view.module.name,category:view.manual.category||view.ai.category?.result?.分类}),
   context:JSON.stringify(data),
   ...(prior&&!prior.hasMaterials?{legacyContext:JSON.stringify({...data,knowledge:ctx.kb?.fullText})}:{})};
 },undefined,logs,id=>{
  const ticket=existing(id);
  if(active(ticket.job))throw fail('问题单正在识别，请在完成后修改目标分支',409);
  return {
   suggestion:ticketVersion(ticket.id,ticket.manual?.raw||ticket.b,ticket.c,config().active).branch,
   save(branch){
    if(branch===null)delete ticket.targetBranch;
    else ticket.targetBranch=branch;
    store.putRecord('issue-data',id,ticket);
    experiences.local(id);queue.changed();
   }
  };
 },screenshots,queue.changed,refresh.wait);
 const base='/api/issues';
 app.get(base+'/:id/screenshots/:previewId',async(req,reply)=>{
  reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff')
   .header('Cross-Origin-Resource-Policy','same-origin').header('Content-Security-Policy',"default-src 'none'; sandbox");
  const params=z.object({id:ticketId,previewId:z.uuidv4()}).safeParse(req.params);
  const image=params.success&&screenshots.read(params.data.id,params.data.previewId);
  if(!image)return reply.code(404).send({message:'截图不存在或已清除'});
  return reply.type(image.mime).send(image.data);
 });
 const {setFetching}=refresh;
 const versionPath='/api/automation/development-version';
 app.get(versionPath,async()=>({active:developmentVersion(store).active}));
 app.put(versionPath,async req=>{
  if(refresh.busy)throw fail('正在抓取，请稍后保存',409);
  const {active,previous}=z.object({active:developmentVersionCode,previous:developmentVersionCode.optional()}).strict().parse(req.body);
  const current=developmentVersion(store).active;
  if(previous!==undefined&&previous!==current)throw fail('在研版本已更新，请重新打开配置。',409);
  if(current!==active){
   saveDevelopmentVersion(store,active);
   queue.changed();
  }
  return {active};
 });
 app.get(base+'/settings',async()=>{
  const {text,vision}=models.current();
  return {...config(),modelNames:{text:text.active?text.model:'Agent',vision:vision.active&&vision.images?vision.model:'未启用图片识别'}};
 });
 app.put(base+'/settings',async req=>{
  if(refresh.busy)throw fail('正在抓取，请稍后保存',409);
  const previous=config();
  const cfg=settings.parse({active:previous.active,...obj.parse(req.body)}),kb=knowledge(store,cfg);
  if(new Set(cfg.documents).size!==cfg.documents.length)throw fail('请勿重复选择资料');
  const {active,...recognition}=cfg;
  if(JSON.stringify(cfg)!==JSON.stringify({...previous,active}))queue.interrupt();
  saveDevelopmentVersion(store,active,recognition);
  queue.changed();
  return {...cfg,modules:kb?.cards.map(c=>c.name)??[],terms:kb?.count??0};
 });
 const preview=z.object({settings:settings.omit({active:true}),id:ticketId.optional(),runModels:z.boolean().default(false)}).strict();
 const trials=new Set<string>();
 function mapping(cfg:Settings,kb:Context['kb']){
  return {categories:issueCategories,terms:kb?.count??0,cards:kb?.cards.map(c=>({
   name:c.name,document:cfg.documents[c.source],aliases:c.aliases,contrasts:c.contrasts,
   repositories:c.dependencies.map(({name,role,shared})=>({name,role,shared})),
   keywords:c.words.map(word=>({word,level:kb.levels.get(word.toLowerCase())||''}))
  }))??[]};
 }
 app.get(base+'/preview',async()=>{
  const cfg=config();
  return mapping(cfg,knowledge(store,cfg));
 });
 app.post(base+'/preview',async req=>{
  const {settings:draft,id,runModels}=preview.parse(req.body);
  if(new Set(draft.documents).size!==draft.documents.length)throw fail('请勿重复选择资料');
  const cfg={...draft,active:config().active},kb=knowledge(store,cfg);
  if(!id){
   if(runModels)throw fail('请选择试识别问题单');
   return mapping(cfg,kb);
  }
  const t=existing(id),scan=ruleScan(t,cfg,kb);
  const useModel=runModels&&cfg.text&&(cfg.enabled||cfg.category);
  let ai:Prediction={};
  if(useModel){
   if(trials.has(id)||trials.size>=2)throw fail('试识别正在进行，请稍后再试',409);
   trials.add(id);
   try{
    // An explicit trial can reuse cached image notes. Never fetch DTS, enqueue or mutate a ticket.
    const providers=models.current();
    ai=await predict(t,cfg,kb,providers,signature(cfg,providers,kb),AbortSignal.timeout(240000),
     {module:true,category:true,log:logs&&{logs,batch:randomUUID(),source:'preview'}},t.ai?.images?{images:t.ai.images}:{},undefined,store);
   }finally{trials.delete(id);}
  }
  const name=useModel?ai.business?.result?.业务||'':scan.name;
  return {id,module:name,branch:ticketVersion(t.id,t.manual?.raw||t.b,t.c,cfg.active).branch,
   repositories:findCard(kb,name)?.dependencies.map(({name,role,shared})=>({name,role,shared}))??[],
   candidates:scan.candidates.map(({name,evidence})=>({name,evidence})),hints:scan.hints,reason:scan.reason,
   business:ai.business&&{result:ai.business.result,error:ai.business.error,review:ai.business.review,sources:ai.business.sources},
   category:ai.category&&{result:ai.category.result,error:ai.category.error,sources:ai.category.sources}};
 });
 const todoSnapshot=()=>store.getRecord<TodoSnapshot>('issue-todos','current');
 app.get(base,async req=>{
  const {since}=z.object({since:z.string().optional()}).parse(req.query);
  const environments=issueEnvironments(store),revision=queue.revision+'-'+environments.revision;
  if(since===revision)return {unchanged:true};
  const ctx=context(store,config()),{kb,warning}=ctx,labels=experiences.labels();
  const tickets=store.records<Ticket>('issue-data'),snapshot=todoSnapshot(),todos=todoView(tickets,snapshot);
  const assigned=new Set(snapshot?.ids);
  return {revision,recognitionStamp:ctx.stamp,legacyRecognitionStamp:ctx.legacyStamp,activeVersion:ctx.cfg.active,todos,warning,modules:kb?.cards.length??0,moduleNames:kb?.cards.map(c=>c.name)??[],repositories:kb?.cards.map(({name,dependencies})=>({name,repos:[...new Set(dependencies.map(d=>d.name))]}))??[],items:tickets.map(t=>({...displayTicket(t,ctx,environments,assigned),experience:labels.get(t.id)})).sort((a,b)=>b.updated.localeCompare(a.updated))};
 });
 function existing(id:string){
  if(refresh.busy)throw fail('正在抓取问题单，请稍后操作',409);
  const ticket=store.getRecord<Ticket>('issue-data',id);
  if(!ticket)throw fail('本地记录不存在，请刷新列表',404);
  return ticket;
 }
 function ensureIdle(id:string){
  if(isLocalIssue(id)&&hasActiveFix(store,id))throw fail('问题单正在排队、分析或执行，请在任务结束后操作',409);
 }
 function saveLocal(fields:z.infer<typeof localFields>,uploads:ScreenshotBlob[],prior?:Ticket){
  const retain=fields.screenshotIds??prior?.screenshotIds??[];
  if(retain.length+uploads.length>maxScreenshots)throw fail('每张问题单最多 5 张截图',413);
  if(!prior&&retain.length)throw fail('新建问题单不能引用已有截图');
  const environments=issueEnvironments(store);
  if(fields.environmentId!==null&&!environments.items.some(item=>item.id===fields.environmentId))
   throw fail('环境已不存在，请刷新后重新选择',409);
  const occurredAt=occurrenceTime(fields.occurredAt);
  if(fields.occurredAt&&!occurredAt)throw fail('请填写有效的发生时间');
  const ctx=context(store,config());
  const id=prior?.id??reserveLocalId(store);
  const ticket:Ticket=prior??ticketFromRow(id,{});
  ticket.source='local';
  ticket.hasScreenshots=!!(retain.length||uploads.length);
  if(ticket.hasScreenshots)ticket.screenshotIds=[...retain,...uploads.map(image=>image.id)];
  else delete ticket.screenshotIds;
  ticket.status='待处理';
  ticket.localRevision=(ticket.localRevision??0)+1;
  ticket.updated=new Date().toISOString();
  ticket.manualTodoAt??=ticket.updated;
  // Treat the description as plain text. Never hydrate URLs, comments or MR
  // associations from a local draft, even if its text contains HTML.
  ticket.title=fields.title;
  ticket.detail=fields.detail;
  if(!ticket.manual?.raw||fields.version!==ticket.manual.raw){
   if(ticket.manual)ticket.manual.raw='';
   ticket.b=fields.version;
  }
  if(occurredAt)ticket.occurredAt=occurredAt;
  else delete ticket.occurredAt;
  if(fields.environmentId===null)delete ticket.manualEnvironmentId;
  else ticket.manualEnvironmentId=fields.environmentId;
  rememberRecognition(ticket,priorRecognition(ticket));
  delete ticket.ai;
  queue.submit([{ticket,localScreenshots:{uploads,retain}}],ctx);
  return {item:displayTicket(ticket,ctx,environments,new Set(todoSnapshot()?.ids))};
 }
 app.post(base+'/local',async(req,reply)=>{
  const {fields,uploads}=await readLocalInput(req);
  const input=localFields.safeParse(fields);
  if(!input.success)throw fail('请核对标题、描述、版本、发生时间和环境');
  const result=saveLocal(input.data,uploads);
  return reply.code(201).header('Cache-Control','no-store').send(result);
 });
 app.put(base+'/local/:id',async(req,reply)=>{
  const params=z.object({id:localId}).safeParse(req.params);
  const {fields,uploads}=await readLocalInput(req);
  const input=localEdit.safeParse(fields);
  if(!params.success||!input.success)throw fail('请核对本地问题单号和填写内容');
  const ticket=existing(params.data.id);
  if(ticket.source!=='local'||ticket.localRevision!==input.data.localRevision)
   throw fail('问题单已更新，请刷新列表后重新编辑',409);
  if(active(ticket.job))throw fail('问题单正在识别，请在完成后修改',409);
  ensureIdle(ticket.id);
  return reply.header('Cache-Control','no-store').send(saveLocal(input.data,uploads,ticket));
 });
 app.get(base+'/environments',async(_req,reply)=>{
  reply.header('Cache-Control','private, no-store');
  return {items:issueEnvironments(store).items};
 });
 app.post(base+'/:id/environment',async(req,reply)=>{
  const params=z.object({id:ticketId}).safeParse(req.params);
  const input=z.object({environmentId:z.number().int().positive().nullable()}).strict().safeParse(req.body);
  if(!params.success||!input.success)throw fail('请核对问题单和环境');
  const ticket=existing(params.data.id),environments=issueEnvironments(store),{environmentId}=input.data;
  if(environmentId===null)delete ticket.manualEnvironmentId;
  else{
   if(!environments.items.some(e=>e.id===environmentId))throw fail('环境已不存在，请刷新后重新选择',409);
   ticket.manualEnvironmentId=environmentId;
  }
  const {environmentLink}=analyze(ticket,context(store,config()),environments);
  if(ticket.localRevision)ticket.localRevision++;
  store.putRecord('issue-data',ticket.id,ticket);
  queue.changed();
  reply.header('Cache-Control','private, no-store');
  return {environmentLink};
 });
 app.post(base+'/ignore',async req=>{
  const parsed=ignore.safeParse(req.body);
  if(!parsed.success)throw fail('请选择有效的问题单和忽略状态');
  const {ignored}=parsed.data,ids=[...new Set(parsed.data.ids)];
  const changed=ids.map(existing).filter(t=>!!t.ignored!==ignored);
  if(changed.length){
   store.db.exec('BEGIN IMMEDIATE');
   try{
    for(const ticket of changed)store.putRecord('issue-data',ticket.id,{...ticket,ignored});
    store.db.exec('COMMIT');
   }catch(error){store.db.exec('ROLLBACK');throw error;}
   queue.changed();
  }
  return {ids,ignored};
 });
 function removeTickets(ids:string[],query:unknown){
  // The closed list can change while its confirmation dialog is open.
  const {scope}=z.object({scope:z.literal('closed').optional()}).parse(query);
  const locked=scope==='closed'?lockedFixIds(store):undefined;
  for(const id of ids){
   const ticket=existing(id);
   if(locked){
    if(!ticket.handled||ticket.ignored)throw fail('单据已不在已处理列表，请刷新后重新选择',409);
    if(locked.has(id))throw fail('问题单有关联任务尚未结束，请先核对任务状态',409);
   }else ensureIdle(id);
  }
  store.db.exec('BEGIN IMMEDIATE');
  try{
   for(const id of ids)remove(id);
   store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
  for(const id of ids)queue.cancel(id);
  queue.changed();
 }
 app.post(base+'/remove',async req=>{
  const ids=[...new Set(selection.parse(req.body).ids)];
  removeTickets(ids,req.query);
  return {ids};
 });
 app.delete(base+'/:id',async req=>{
  const {id}=z.object({id:ticketId}).parse(req.params);
  removeTickets([id],req.query);
  return {id};
 });
 app.put(base+'/:id/correction',async req=>{
  const {id}=z.object({id:ticketId}).parse(req.params);
  const ticket=existing(id);
  const input=(ticket.source==='local'?localCorrection:correction).parse(req.body);
  if(input.category===undefined&&ticket.manual?.category)input.category=ticket.manual.category;
  if(!input.category)delete input.category;
  const prior=analyze(ticket,context(store,config()));
  const records=store.getRecord<string[]>(corrections,id)??[];
  function capture(stage:string,from:string,to:string){
   if(!to)return;
   const change=from&&from!==to?from+' → '+to+'（人工修正）':to+'（人工确认）';
   const line=stage+'：'+experienceText(change,240);
   if(!records.includes(line))records.unshift(line);
  }
  if(input.module!==ticket.manual?.module)capture('模块识别',prior.module.name,input.module);
  if(input.category!==ticket.manual?.category)capture('类型判断',prior.manual.category||prior.ai.category?.result?.分类||'',input.category||'');
  store.putRecord(corrections,id,records.slice(0,10));
  ticket.manual=input;
  if(ticket.localRevision)ticket.localRevision++;
  ticket.revision=(ticket.revision??0)+1;
  store.putRecord('issue-data',id,ticket);
  experiences.local(id);queue.changed();
  return {id};
 });
 app.post(base+'/infer',async req=>{
  const input=rerun.parse(req.body),cfg=config();
  const tickets=Array.from(new Set(input.ids),existing);
  if(input.module&&!cfg.enabled)throw fail('请先在识别配置中启用知识注入');
  if(input.category&&(!cfg.text||!cfg.category))throw fail('请先启用文本模型与问题分类');
  const ctx=context(store,cfg);
  if(input.module&&ctx.warning)throw fail(ctx.warning);
  const modelRun=cfg.text&&(input.module||input.category);
  if(modelRun&&tickets.some(t=>active(t.job)))throw fail('所选问题单仍在推断，请等待完成后重试',409);
  for(const t of tickets){
   if(input.overwrite&&t.manual){
    if(t.localRevision&&input.version&&t.manual.raw)t.localRevision++;
    if(input.version)t.manual.raw='';
    if(input.module&&!cfg.text)t.manual.module='';
   }
  }
  if(modelRun)queue.submit(tickets.map(ticket=>({ticket})),ctx,input);
  else for(const t of tickets){
   const remembered=input.module&&rememberRecognition(t,{module:ruleScan(t,cfg,ctx.kb).name});
   if(input.overwrite||remembered)store.putRecord('issue-data',t.id,t);
   if(input.overwrite)experiences.local(t.id);
  }
  queue.changed();
  return {queued:modelRun,items:tickets.map(t=>{
   const result=displayTicket(t,ctx);
   return {id:t.id,version:input.version?result.version:undefined,module:input.module?result.module:undefined,
    category:input.category?result.ai.category:undefined,job:t.job};
  })};
 });
 async function initialize(){
  try{
   const call=await connect();
   await call('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'ops-studio',version:'1.0'}});
   return call;
  }catch{throw fail('连接 DTS 失败，请检查内网和配置中心的通用配置中的 DTS Token',424);}
 }
 app.post(base+'/sync',async()=>{
  if(refresh.busy)throw fail('已有抓取任务执行中',409);
  setFetching(true);
  try{
   const call=await initialize();
   try{
    const snapshot=await syncTodos(call,store,context(store,config()),queue);
    experiences.refresh(new Set(snapshot.ids));
    return todoView(store.records<Ticket>('issue-data'),snapshot);
   }
   catch{throw fail('待处理同步失败，已保留上次结果。请检查 DTS 权限及网络。',424);}
  }finally{setFetching(false);}
 });
 app.post(base+'/fetch',async req=>{
  const input=batch.parse(req.body),ids=new Set(input.ids),cfg=config();
  if(input.selectedOnly)for(const id of ids){
   if(active(existing(id).job))throw fail('所选问题单仍在推断，请刷新列表后重试',409);
  }
  if(refresh.busy)throw fail('已有抓取任务执行中',409);
  setFetching(true);
  try{
   const call=await initialize();
   const ctx=context(store,cfg),{warning}=ctx;
   const work:Work[]=[],errors=[];
   let details:Awaited<ReturnType<typeof batchDetails>>;
   try{details=await batchDetails(call,[...ids]);}
   catch{return {items:[],errors:[...ids].map(id=>({id,message:'查询失败，请检查 DTS 权限及网络'})),warning};}
   for(const id of ids){
    const row=details.get(id);
    if(!row){errors.push({id,message:'未查到对应单号'});continue;}
    const previous=store.getRecord<Ticket>('issue-data',id);
    const ticket=refreshedTicket(id,row,previous);
    if(!input.selectedOnly)ticket.manualTodoAt=ticket.updated;
    work.push({ticket,call,html:row.detailDesc??''});
   }
   queue.submit(work,ctx);
   const assigned=new Set(todoSnapshot()?.ids),environments=issueEnvironments(store);
   return {items:work.map(({ticket})=>displayTicket(ticket,ctx,environments,assigned)),errors,warning};
  }finally{setFetching(false);}
 });
}
