import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {checkInput} from '../knowledge/budget.js';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import type {FastifyRequest} from 'fastify';

const tokenLimit=z.number().int().positive().optional();
const endpoint=z.object({
 id:z.uuid().optional(),
 contextWindow:tokenLimit,maxOutputTokens:tokenLimit,
 active:z.boolean(),url:z.string().trim().max(2048),model:z.string().trim().max(160),
 key:z.string().trim().max(4096).regex(/^[\x21-\x7e]*$/).optional()
}).strict();
const group=endpoint.extend({fallbacks:z.array(endpoint).optional()});
const config=z.object({
 text:group,vision:group.extend({docs:z.boolean(),images:z.boolean()})
}).strict();
type Provider=z.infer<typeof endpoint>;
type Group=z.infer<typeof group>;
type Settings=z.infer<typeof config>;
const defaults:Settings={
 text:{active:false,url:'',model:''},
 vision:{active:false,url:'',model:'',docs:true,images:true}
};
export const invalid=(message:string)=>Object.assign(Error(message),{statusCode:400});
export function localSettings(req:FastifyRequest,subject='模型'){
 const local=['127.0.0.1','::1','::ffff:127.0.0.1'];
 const host=req.headers.host??'';
 if(!local.includes(req.ip)||req.headers['x-kc-remote']||! /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
  ||(req.headers.origin&&!['http://'+host,'https://'+host].includes(req.headers.origin))){
  throw Object.assign(Error('请在运行 Ops Studio 的电脑上使用本机地址管理'+subject),{statusCode:403});
 }
}
function resolveProvider(next:Provider,old?:Provider){
 if(next.contextWindow!==undefined&&next.maxOutputTokens!==undefined&&next.maxOutputTokens>=next.contextWindow){
  throw invalid('最大输出 Token 必须小于上下文窗口。');
 }
 if(next.url){
  let u:URL;
  try{u=new URL(next.url);}catch{throw invalid('模型地址无效');}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||
     !u.pathname.endsWith('/v1/chat/completions')||u.hostname.startsWith('169.254.')){
   throw invalid('请填写完整的 /v1/chat/completions 地址，不要附加凭据或参数');
  }
  next.url=u.href;
 }
 if(next.active&&(!next.url||!next.model))throw invalid('请填写模型地址和模型 ID');
 if(next.key===undefined){
  if(old?.key&&next.url!==old.url)throw invalid('地址已变更，请重新填写或清除 API Key');
  next.key=old?.key??'';
 }
 return next;
}
// IDs bind omitted credentials to a saved entry, never to its new position.
function savedProviders(old:Group){
 const byId=new Map([old,...old.fallbacks??[]].map(item=>[item.id,item]));
 return (next:Provider,legacy:boolean)=>{
  if(!next.id)return legacy?old:undefined;
  const match=byId.get(next.id);
  if(!match)throw invalid('模型配置已变更，请重新打开配置');
  return match;
 };
}
function resolveGroup(next:Group,old:Group){
 const seen=new Set<string>(),previous=savedProviders(old);
 const moved=old.id&&next.fallbacks?.some(p=>p.id===old.id);
 // Older clients only edit the primary. An explicit [] removes all backups.
 if(!next.fallbacks&&old.fallbacks)next.fallbacks=old.fallbacks;
 for(const item of [next,...next.fallbacks??[]]){
  const prior=previous(item,item===next&&!moved);
  resolveProvider(item,prior);
  item.id=prior?.id??randomUUID();
  if(seen.has(item.id))throw invalid('同一模型配置不能重复使用');
  seen.add(item.id);
 }
}
function publicGroup({key,fallbacks,...rest}:Group){
 const hide=({key,...item}:Provider)=>({...item,hasKey:Boolean(key)});
 return {...rest,hasKey:Boolean(key),...(fallbacks?{fallbacks:fallbacks.map(hide)}:{})};
}
const answer=z.string().trim().min(1);
// Some vision gateways return content parts. Never include reasoning or tool parts.
const contentParts=z.array(z.object({type:z.string().optional(),text:z.string().optional()}))
 .transform(parts=>parts.filter(p=>!p.type||p.type==='text'||p.type==='output_text').map(p=>p.text??'').join(''));
const visionAnswer=z.union([answer,contentParts.pipe(answer)]);
const responseSchema=(content:typeof answer|typeof visionAnswer)=>z.object({choices:z.array(z.object({message:z.object({content})})).min(1)});
const textResponse=responseSchema(answer),imageResponse=responseSchema(visionAnswer);
const limitedResponse=z.object({choices:z.tuple([z.object({finish_reason:z.enum(['length','max_tokens'])})]).rest(z.unknown())});
const modelFailure=()=>Object.assign(Error('模型调用失败，请检查接口地址、模型 ID 和密钥'),{statusCode:502});
export function imageData(buffer:Buffer){
 if(buffer.length>5*1024*1024)throw invalid('单张图片不能超过 5 MB');
 const mime=buffer.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))?'png':
  buffer.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))?'jpeg':
  buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP'?'webp':'';
 if(!mime)throw invalid('仅支持 PNG、JPEG、WebP 图片');
 return 'data:image/'+mime+';base64,'+buffer.toString('base64');
}
export async function complete(provider:Group,prompt:string,signal:AbortSignal,image?:Buffer,system?:string,details?:CompletionDetails){
 const reply=await completeWithStatus(provider,prompt,signal,image,system,details);
 if(!reply.content)throw modelFailure();
 return reply.content;
}
// Optional, per-call diagnostics. Only the assistant's text may be inspected,
// never HTTP error bodies, reasoning, tool arguments or request headers.
export type CompletionDetails={providerIndex?:number;status?:number;model?:string;finishReason?:string;content?:string;outputUsed?:number;segmented?:boolean};
const responseDetails=z.object({
 model:z.string().optional().catch(undefined),
 usage:z.object({completion_tokens:z.number().int().nonnegative()}).optional().catch(undefined),
 choices:z.tuple([z.object({
  finish_reason:z.string().optional().catch(undefined),
  message:z.object({role:z.literal('assistant').optional(),content:z.unknown()}).optional().catch(undefined)
 })]).rest(z.unknown()).optional().catch(undefined)
});
export async function completeWithStatus(provider:Group,prompt:string,signal:AbortSignal,image?:Buffer,system?:string,details?:CompletionDetails){
 const {reply}=await dispatch(provider,()=>({prompt}),signal,image,system,details);
 return reply;
}
// Retrieval may need a different amount of history and evidence on each
// endpoint. Only expose the citations that went to the successful model.
export async function completeWithSources<T>(provider:Group,prepare:(p:Provider)=>{prompt:string;sources:T},signal:AbortSignal){
 const {prepared,reply}=await dispatch(provider,prepare,signal);
 if(!reply.content)throw modelFailure();
 return {answer:reply.content,sources:prepared.sources};
}
async function dispatch<T extends {prompt:string}>(provider:Group,prepare:(p:Provider)=>T,signal:AbortSignal,image?:Buffer,system?:string,details?:CompletionDetails){
 if(!provider.active)throw invalid('模型未启用');
 const candidates=[provider,...provider.fallbacks??[]].map((item,index)=>({item,index})).filter(({item})=>item.active);
 // Share the existing two-minute call budget. An immediate failure leaves
 // its unused time for later candidates. Never retry an entire task.
 const deadline=performance.now()+120000;
 for(const [position,{item,index}] of candidates.entries()){
  if(signal.aborted)throw modelFailure();
  const attempt:CompletionDetails={providerIndex:index};
  const prepared=prepare(item);
  const remaining=deadline-performance.now();
  if(remaining<=0)throw modelFailure();
  const timeout=Math.ceil(remaining/(candidates.length-position));
  try{
   const reply=await requestCompletion(item,prepared.prompt,signal,timeout,image,system,details?attempt:undefined);
   if(reply&&!signal.aborted)return {prepared,reply};
   if(signal.aborted||position===candidates.length-1)throw modelFailure();
  }finally{
   if(details){
    for(const field of ['status','model','finishReason','content','outputUsed','segmented'] as const)delete details[field];
    Object.assign(details,attempt);
   }
  }
 }
 throw modelFailure();
}
// Only transport failures, timeouts, throttling and server errors may
// forward this prompt to the next explicitly configured endpoint.
async function requestCompletion(provider:Provider,prompt:string,signal:AbortSignal,timeout:number,image?:Buffer,system?:string,details?:CompletionDetails){
 const content=image?[{type:'text',text:prompt},{type:'image_url',image_url:{url:imageData(image)}}]:prompt;
 checkInput(provider,system?system+'\n'+prompt:prompt,image);
 const controller=new AbortController();
 let receiving=true;
 try{
  const res=await fetch(provider.url,{
   method:'POST',redirect:'manual',signal:AbortSignal.any([signal,AbortSignal.timeout(timeout),controller.signal]),
   headers:{'Content-Type':'application/json',...(provider.key?{Authorization:'Bearer '+provider.key}:{})},
   body:JSON.stringify({model:provider.model,max_tokens:provider.maxOutputTokens,stream:false,messages:[...(system?[{role:'system',content:system}]:[]),{role:'user',content}]})
  });
  if(details)details.status=res.status;
  if(res.status===408||res.status===429||res.status>=500)return;
  if(!res.ok||!res.body)throw modelFailure();
  const chunks:Uint8Array[]=[];
  let size=0;
  for await(const chunk of res.body){
   size+=chunk.length;
   if(size>2*1024*1024)throw modelFailure();
   chunks.push(chunk);
  }
  receiving=false;
  const body:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(details){
   const metadata=responseDetails.safeParse(body).data,choice=metadata?.choices?.[0];
   if(metadata?.model)details.model=metadata.model;
   if(metadata?.usage)details.outputUsed=metadata.usage.completion_tokens;
   if(choice?.finish_reason)details.finishReason=choice.finish_reason;
   const raw=choice?.message?.content;
   if(typeof raw==='string')details.content=raw;
   else if(Array.isArray(raw)){
    details.segmented=true;
    const parts=contentParts.safeParse(raw).data;
    if(parts)details.content=parts;
   }
  }
  const truncated=limitedResponse.safeParse(body).success;
  const response=(image?imageResponse:textResponse).safeParse(body);
  // A reasoning model can exhaust its output budget before emitting any text.
  if(!response.success&&!truncated)throw Error();
  return {content:response.data?.choices[0]?.message.content??'',truncated};
 }catch(error){
  if(receiving&&!(error instanceof Error&&'statusCode' in error))return;
  throw modelFailure();
 }finally{controller.abort();}
}
export class Models{
 constructor(private store:TaskStore,private readonly account=systemAccount()){
  // Migrate once on startup, before another account can open this database.
  const legacy=store.getRecord('kc-models','default');
  if(legacy!=null){
   if(store.getRecord('global-models',account)==null){
    store.putRecord('global-models',account,config.parse(legacy));
   }
   store.deleteRecord('kc-models','default');
  }
  const saved=store.getRecord<Settings>('global-models',account);
  if(saved&&(!saved.text.id||!saved.vision.id)){
   const settings=config.parse(saved);
   for(const item of [settings.text,settings.vision])item.id??=randomUUID();
   store.putRecord('global-models',account,settings);
  }
 }
 current(){return config.parse(this.store.getRecord('global-models',this.account)??defaults);}
 publicSettings(){
  const {text,vision}=this.current();
  return {text:publicGroup(text),vision:{...publicGroup(vision),docs:vision.docs,images:vision.images}};
 }
 save(body:unknown){
  const next=config.parse(body),old=this.current();
  resolveGroup(next.text,old.text);
  resolveGroup(next.vision,old.vision);
  if(next.vision.active&&!next.vision.docs&&!next.vision.images)throw invalid('请选择视觉模型用途');
  this.store.putRecord('global-models',this.account,next);
  return this.publicSettings();
 }
 async test(body:unknown,signal:AbortSignal){
  const {kind,provider}=z.object({kind:z.enum(['text','vision']),provider:endpoint}).strict().parse(body);
  const sample=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const previous=savedProviders(this.current()[kind])(provider,true);
  await complete(resolveProvider(provider,previous),'请只回复 OK',signal,kind==='vision'?sample:undefined);
  return {ok:true};
 }
}

function systemAccount(){
 const {username,uid}=userInfo();
 return JSON.stringify([process.env.USERDOMAIN??'',uid,username]);
}

export function modelRoutes(app:FastifyInstance,models:Models,test:(body:unknown)=>Promise<unknown>){
 for(const path of ['/api/models','/api/knowledge/models']){
  app.get(path,async req=>{localSettings(req);return models.publicSettings();});
  app.put(path,async req=>{localSettings(req);return models.save(req.body);});
  app.post(path+'/test',async req=>{localSettings(req);return test(req.body);});
 }
}
