import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import type {Document,Folder} from '../knowledge/knowledge.js';
import {redactDiagnostic} from '../autout/diagnostics.js';
import {Retrieval} from '../knowledge/retrieval.js';
import {repositoryKnowledge} from './repository-knowledge.js';
import {configuredLogSource,fetchLogSummary,logSelection,type LogSource} from './analysis-logs.js';
import {branchName,repo,type Baseline} from './fix-repositories.js';

const label=z.string().trim().max(100).regex(/^[^\x00-\x1f]*$/);
const unique=(values:string[])=>new Set(values).size===values.length;
const names=z.array(label.min(1)).max(80).refine(unique);
const ids=z.array(z.uuid()).max(500).refine(unique);
const scope=z.object({service:label,repositories:z.array(repo).max(100).refine(unique),documents:ids,folders:ids}).strict()
 .refine(s=>s.service?!!s.repositories.length:!s.repositories.length);
const binding=z.object({moduleName:label.min(1),scopes:z.array(scope).max(81)}).strict()
 .refine(b=>unique(b.scopes.map(s=>s.service)));
const options=z.object({repository:z.boolean(),knowledge:z.boolean(),logs:z.boolean()}).strict();
export const materialChoice=z.object({services:names.optional(),logId:z.uuid().optional()}).strict();
type Scope=z.infer<typeof scope>;
type Settings=z.infer<typeof options>;
type Ticket={title:string;detail?:string|undefined;moduleName?:string;versionCode?:string;dependencies?:{name:string}[]};
type Target={id:string;branch:string;repositories:string[];materials?:z.infer<typeof materialChoice>|undefined};
type LogSummary=Awaited<ReturnType<typeof fetchLogSummary>>;
type Receipt={key:string;expires:number;log:LogSummary};
type Prepared={moduleName:string;version:string;query:string;services:string[];available:string[];scopes:Scope[];
 options:Settings;log?:LogSummary;key:string};
const target=z.object({
 id:z.string().regex(/^DTS\d{5,24}$/),branch:z.string().trim().max(200),
 repositories:z.array(repo).max(100).refine(unique),materials:materialChoice.optional()
}).strict();
const conflict=(message:string)=>Object.assign(Error(message),{statusCode:409});
const domain='issue-analysis',links='issue-analysis-links',receipts='issue-analysis-log';
const defaults:Settings={repository:true,knowledge:true,logs:true};
const enabled=(store:TaskStore)=>store.getRecord<Settings>(domain,'settings')??defaults;

function compatible(doc:Document,folders:Folder[],version:string){
 const seen=new Set<string>(),path=[doc.name];
 let id=doc.folderId;
 while(id&&!seen.has(id)){
  seen.add(id);
  const folder=folders.find(f=>f.id===id);
  if(!folder)break;
  path.push(folder.name);
  id=folder.parentId;
 }
 const versions=[...path.join('/').toUpperCase().matchAll(/(?:^|[^A-Z0-9])((?:2|3)\d[AB])(?=$|[^A-Z0-9])/g)];
 return !versions.length||versions.some(m=>m[1]===version.toUpperCase());
}
function documentsFor(store:TaskStore,scopes:Scope[],version:string){
 if(!scopes.some(s=>s.documents.length||s.folders.length))return [];
 const folders=store.records<Folder>('kc-folder'),allowed=new Map<string,string>();
 for(const s of scopes){
  const dirs=new Set(s.folders.filter(id=>folders.some(f=>f.id===id)));
  for(let before=-1;before!==dirs.size;){
   before=dirs.size;
   for(const f of folders)if(f.parentId&&dirs.has(f.parentId))dirs.add(f.id);
  }
  for(const id of s.documents)allowed.set(id,s.service);
  if(dirs.size){
   const rows=store.db.prepare("SELECT id FROM domain_records WHERE domain='kc-document' AND json_extract(payload,'$.folderId') IN (SELECT value FROM json_each(?))").all(JSON.stringify([...dirs]));
   for(const row of rows)allowed.set(String(row.id),s.service);
  }
 }
 return [...allowed].flatMap(([id,service])=>{
  const doc=store.getRecord<Document>('kc-document',id);
  return doc?.status==='ready'&&compatible(doc,folders,version)?[{...doc,service}]:[];
 });
}
async function searchKnowledge(store:TaskStore,retrieval:Retrieval,plan:Prepared,signal:AbortSignal){
 const documents=documentsFor(store,plan.scopes,plan.version);
 if(!documents.length)return [];
 // Redact before splitting into passages, including credentials crossing a chunk boundary.
 const safe=documents.map(d=>({...d,name:redactDiagnostic(d.name),sections:d.sections.map(s=>({
  location:redactDiagnostic(s.location),text:redactDiagnostic(s.text.replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/g,'[REDACTED]'))
 }))}));
 const matches=await retrieval.search(safe,plan.query,'',signal);
 const current=documentsFor(store,plan.scopes,plan.version);
 return matches.flatMap(({documentId,name,location,text})=>{
  const doc=current.find(d=>d.id===documentId);
  if(!doc||doc.updatedAt!==documents.find(d=>d.id===documentId)?.updatedAt)return [];
  return [{documentId,name,location,excerpt:text,service:doc.service||'模块通用',updatedAt:doc.updatedAt}];
 }).slice(0,4);
}

// Only the server can register adapters. Preview never runs Git or a log query.
export interface AnalysisProviders {
 repository:typeof repositoryKnowledge;
 knowledge:(plan:Prepared,signal:AbortSignal)=>ReturnType<typeof searchKnowledge>;
 logs:LogSource|undefined;
}
export function analysisRoutes(app:FastifyInstance,store:TaskStore,read:(id:string)=>Ticket,signal:AbortSignal,overrides:Partial<AnalysisProviders>={}){
 const retrieval=new Retrieval(store.db);
 const providers:AnalysisProviders={
  repository:repositoryKnowledge,knowledge:(plan,stop)=>searchKnowledge(store,retrieval,plan,stop),
  logs:configuredLogSource(),...overrides
 };
 const path='/api/issues/analysis';
 const settings=()=>({options:enabled(store),bindings:store.records<z.infer<typeof binding>>(links),logConfigured:!!providers.logs});
 app.get(path,async()=>settings());
 app.put(path,async req=>{
  store.putRecord(domain,'settings',options.parse(req.body));
  return settings();
 });
 app.put(path+'/bindings',async req=>{
  const value=binding.parse(req.body);
  for(const item of value.scopes){
   if(item.documents.some(id=>store.getRecord<Document>('kc-document',id)?.status!=='ready')||
      item.folders.some(id=>!store.getRecord<Folder>('kc-folder',id)))throw conflict('资料已变化，请刷新后核对目录和文档');
  }
  store.putRecord(links,value.moduleName,value);
  return settings();
 });
 function prepare(ticket:Ticket,item:Target):Prepared{
  const moduleName=ticket.moduleName??'',version=ticket.versionCode??'',options=enabled(store);
  const query=(ticket.title+'\n'+(ticket.detail||'')).slice(0,2200);
  const linked=store.getRecord<z.infer<typeof binding>>(links,moduleName)?.scopes??[];
  const scoped=linked.filter(s=>!s.service||s.repositories.some(name=>item.repositories.includes(name)&&ticket.dependencies?.some(d=>d.name===name)));
  const available=scoped.map(s=>s.service).filter(Boolean);
  const services=item.materials?.services??available.filter(name=>query.toLowerCase().includes(name.toLowerCase()));
  if(services.some(s=>!available.includes(s)))throw conflict('服务与分析仓库不匹配，请重新选择分析资料');
  const scopes=scoped.filter(s=>!s.service||services.includes(s.service));
  const account=store.getRecord<{config?:{username?:string}}>('auto-ut-report-config','main')?.config?.username;
  const key=createHash('sha256').update(JSON.stringify([account,item.id,item.branch,[...item.repositories].sort(),moduleName,version,query,services,scopes])).digest('hex');
  const result:Prepared={moduleName,version,query,services,available,scopes,options,key};
  if(item.materials?.logId){
   const receipt=store.getRecord<Receipt>(receipts,item.materials.logId);
   if(!options.logs||!providers.logs||!receipt||receipt.expires<Date.now()||receipt.key!==key)throw conflict('日志摘要已过期或分析范围有变化，请重新获取或移除摘要');
   result.log=receipt.log;
  }
  return result;
 }
 async function collect(plan:Prepared,checkout?:{parent:string;bases:Baseline[]}){
  const {moduleName,version,services,options,log}=plan;
  const repositories=options.repository&&checkout?await providers.repository({...checkout,query:plan.query,signal}):[];
  let knowledge:Awaited<ReturnType<typeof searchKnowledge>>=[],knowledgeStatus='已停用';
  if(options.knowledge){
   try{
    knowledge=await providers.knowledge(plan,AbortSignal.any([signal,AbortSignal.timeout(20000)]));
    knowledgeStatus=knowledge.length?'命中 '+knowledge.length+' 条':'没有匹配的补充资料';
   }catch{signal.throwIfAborted();knowledgeStatus='检索暂不可用，已跳过';}
  }
  return {moduleName,version,services,repositoryEnabled:options.repository,repositories,knowledgeStatus,knowledge,
   logStatus:!options.logs?'已停用':log?'已获取脱敏摘要':providers.logs?'未获取':'未配置日志源',log};
 }
 // Only display historical references for the same ticket, issue text, module, version
 // and branch. Never feed a historical reference into a new analysis.
 function previousReferences(item:Target,ticket:Ticket,plan:Prepared){
  if(!plan.options.repository||!item.repositories.length||!item.branch)return [];
  const row=store.db.prepare(`SELECT inputs.payload FROM domain_records AS runs
   JOIN domain_records AS inputs ON inputs.domain='issue-fix-input' AND inputs.id=runs.id
   WHERE runs.domain='issue-fix' AND json_extract(runs.payload,'$.id')=?
    AND json_extract(runs.payload,'$.branch')=? AND json_extract(inputs.payload,'$.materials.repositoryEnabled')=1
   ORDER BY runs.created_at DESC LIMIT 1`).get(item.id,item.branch);
  if(!row)return [];
  const previous:{title:string;detail:string;materials:Materials}=JSON.parse(String(row.payload));
  if(previous.title!==ticket.title||previous.detail!==(ticket.detail??'')||previous.materials.moduleName!==plan.moduleName||
    previous.materials.version!==plan.version)return [];
  return previous.materials.repositories.filter(r=>item.repositories.includes(r.repository));
 }
 app.post(path+'/preview',async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  const item=target.parse(req.body),ticket=read(item.id),plan=prepare(ticket,item);
  return {...await collect(plan),previous:previousReferences(item,ticket,plan),available:plan.available,canFetch:plan.options.logs&&!!providers.logs};
 });
 const purge=()=>store.db.prepare("DELETE FROM domain_records WHERE domain=? AND json_extract(payload,'$.expires')<=?").run(receipts,Date.now());
 purge();
 app.post(path+'/logs',async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  const {selection,...item}=target.extend({branch:branchName,selection:logSelection}).parse(req.body);
  const plan=prepare(read(item.id),item);
  if(!plan.options.logs||!providers.logs)throw conflict('未启用或未配置日志源');
  if(!item.branch||!plan.services.includes(selection.service))throw conflict('请核对目标分支和已选服务');
  const log=await fetchLogSummary(providers.logs,{...selection,id:item.id,branch:item.branch,moduleName:plan.moduleName},signal);
  purge();
  const logId=randomUUID();
  store.putRecord(receipts,logId,{log,key:plan.key,expires:Date.now()+15*60_000});
  return {logId,log};
 });
 // A revision sends evidence to the model again. A withdrawn document must not be sent.
 function checkRevision(snapshot:Materials,repositories:string[]){
  if(!snapshot.knowledge.length)return;
  const scopes=store.getRecord<z.infer<typeof binding>>(links,snapshot.moduleName)?.scopes??[];
  const selected=scopes.filter(s=>!s.service||snapshot.services.includes(s.service)&&s.repositories.some(r=>repositories.includes(r)));
  const available=documentsFor(store,selected,snapshot.version);
  if(snapshot.knowledge.some(k=>!available.some(d=>d.id===k.documentId)))
   throw conflict('原方案使用的知识中心资料已撤回，请重新分析');
 }
 return {prepare,collect,checkRevision};
}
export type Materials=Awaited<ReturnType<ReturnType<typeof analysisRoutes>['collect']>>;
