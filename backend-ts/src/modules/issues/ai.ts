import {createHash} from 'node:crypto';
import {z} from 'zod';
import {runProcess} from '../../infrastructure/process.js';
import {complete,Models} from '../models/models.js';
import {businessPrompt,categoryPrompt,imagePrompt} from './prompts.js';
import {identify,version,type compile} from './rules.js';

type Providers=ReturnType<Models['current']>;
type Knowledge=ReturnType<typeof compile>;
type Options={text:boolean;vision:boolean;category:boolean;comments:boolean;mrs:boolean;active:string;enabled:boolean};
type Input={id:string;title:string;status:string;severity:string;feature:string;detail:string;solution:string;comments:string;projects:string[];b:string;c:string;manual?:{raw:string}};
const labels=['同步单','性能单','功能单','易用性','规格单','修改不明确','问题单信息不明确','其它'] as const;
const confidence=z.enum(['高','中','低']).catch('低');
const field=z.string().trim().max(300).catch('');
const lines=z.union([z.string(),z.array(z.string())]).transform(v=>(typeof v==='string'?[v]:v).filter(Boolean).slice(0,8).map(line=>line.slice(0,800)));
const business=z.object({
 业务:z.string().trim().min(1).max(200),子业务:field,分组:field,建议路由责任人:field,置信度:confidence,
 判断依据:lines,需澄清:z.boolean().catch(false),澄清问题:lines.optional(),命中特征:field,备注:field
});
const category=z.object({分类:z.enum(labels),置信度:confidence,理由:z.string().min(1).max(2000),分析依据:lines,方案:z.string().min(1).max(4000)});
type Business=z.infer<typeof business>;
type Category=z.infer<typeof category>;
type Trace={model:string;at:string;signature:string;sources:string[];error:string};
export type Prediction={
 images?:{model:string;notes:string[];status:string};
 business?:Trace&{result:Business|null;review:boolean};
 category?:Trace&{result:Category|null};
};
export function signature(cfg:Options,providers:Providers,kb?:Knowledge){
 const {text,vision}=providers;
 return createHash('sha256').update(JSON.stringify([cfg,text.active,text.model,text.url,vision.active,vision.images,vision.model,vision.url,kb?.fullText])).digest('hex');
}

function normalize(result:Business,kb:Knowledge,matched:boolean){
 const raw=result.业务;
 const card=kb.cards.find(c=>c.name===raw)||kb.cards.find(c=>c.name.split(/[（(]/)[0]===raw);
 if(card){
  result.业务=card.name;
  result.分组=card.group||result.分组;
  result.建议路由责任人=card.owner||result.建议路由责任人;
 }else{
  result.业务=/eposs/i.test(raw)?'Eposs（内部工具）':/非本组|其他组|其他团队/.test(raw)?'非本组业务':'无法确定';
  if(result.业务==='无法确定')result.置信度='低';
  result.建议路由责任人='';
 }
 if(result.命中特征==='P3'||!result.判断依据.length)result.置信度='低';
 if(result.置信度==='高'&&!matched&&!/MR|仓库|P0|P1/.test(result.判断依据.join(' ')))result.置信度='中';
 const review=!card||result.置信度==='低'||result.需澄清||!!result.澄清问题?.length||/^(Eposs|非本组业务|无法确定)/i.test(result.业务);
 return {result,review};
}

async function ask(provider:Providers['text'],system:string,context:string,signal:AbortSignal){
 if(provider.active)return complete(provider,context,signal,undefined,system);
 const result=await runProcess(['pi','--print','--no-session','--no-context-files','--no-skills','--no-extensions','--no-prompt-templates','--no-tools'],process.cwd(),120000,undefined,undefined,system+'\n'+context,signal,120000,true);
 if(result.exitCode!==0||result.outputTruncated)throw Error();
 return result.output;
}
async function structured<T>(schema:z.ZodType<T>,provider:Providers['text'],system:string,context:string,signal:AbortSignal){
 for(let attempt=0;attempt<2;attempt++){
  const reply=await ask(provider,system+(attempt?'\n请检查字段并严格按示例仅返回合法 JSON 对象。':''),context,signal);
  try{return schema.parse(JSON.parse(reply.slice(reply.indexOf('{'),reply.lastIndexOf('}')+1)));}
  catch{if(attempt)throw Error('invalid-response');}
 }
 throw Error();
}
function reason(error:unknown){
 if(error instanceof Error&&error.message==='invalid-response')return '模型返回格式不符合要求';
 if(error instanceof Error&&error.message.includes('上下文窗口不足'))return '上下文窗口不足，请调整模型配置或缩小知识范围';
 return '模型调用失败，请检查模型设置或服务状态';
}

async function download(url:URL,signal:AbortSignal){
 const response=await fetch(url,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
 if(!response.ok||!response.body){await response.body?.cancel();throw Error();}
 const chunks:Uint8Array[]=[];
 let size=0;
 for await(const chunk of response.body){
  size+=chunk.length;
  if(size>5*1024*1024)throw Error();
  chunks.push(chunk);
 }
 return Buffer.concat(chunks);
}
async function screenshots(html:unknown,t:Input,provider:Providers['vision'],signal:AbortSignal){
 const notes:string[]=[];
 const model=provider.active&&provider.images?provider.model:'';
 if(!model)return {model,notes,status:'视觉模型未启用'};
 const urls=new Set<string>();
 const hosts=new Set(['dts-szv.clouddragon.huawei.com',...(process.env.OPS_DTS_IMAGE_HOSTS||'').split(',').map(s=>s.trim().toLowerCase())]);
 let skipped=0;
 if(typeof html==='string')for(const match of html.slice(0,1000000).matchAll(/<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)){
  try{
   const url=new URL(match[1]!.replaceAll('&amp;','&'),'https://dts-szv.clouddragon.huawei.com/');
   if(url.protocol!=='https:'||url.port||url.username||url.password||!hosts.has(url.hostname)||urls.size>=5){skipped++;continue;}
   urls.add(url.href);
  }catch{skipped++;}
 }
 for(const href of urls){
  try{
   const buffer=await download(new URL(href),signal);
   const prompt=imagePrompt+'\n'+JSON.stringify({单号:t.id,简要描述:t.title,特性:t.feature});
   notes.push((await complete(provider,prompt,signal,buffer)).slice(0,1600));
  }catch{skipped++;}
 }
 return {model,notes,status:[notes.length?'已识别 '+notes.length+' 张':'',skipped?'跳过或失败 '+skipped+' 张':''].filter(Boolean).join(' · ')||'无截图'};
}

export async function predict(t:Input,cfg:Options,kb:Knowledge|undefined,providers:Providers,stamp:string,signal:AbortSignal,
 selection:{module:boolean;category:boolean},previous:Prediction={},html?:unknown){
 const ai={...previous};
 const module=selection.module&&cfg.enabled;
 const classify=selection.category&&cfg.category;
 if(!cfg.text||(!module&&!classify))return ai;
 if(cfg.vision&&html!==undefined)ai.images=await screenshots(html,t,providers.vision,signal);
 const images=cfg.vision&&providers.vision.active&&providers.vision.images?ai.images?.notes:undefined;
 const data={单号:t.id,标题:t.title,状态:t.status,严重程度:t.severity,特性:t.feature,发送版本:version(t.manual?.raw||t.b,t.c,cfg.active),
  详细描述:t.detail,方案设计:t.solution,评论:cfg.comments?t.comments:undefined,关联MR仓库:cfg.mrs?t.projects:undefined,截图分析:images};
 const sources=['单据详情与方案设计',data.评论&&'评论',data.关联MR仓库?.length?'关联 MR':'',images?.length?'截图摘要':''].filter((x):x is string=>!!x);
 const trace=()=>({model:providers.text.active?providers.text.model:'Pi CLI',at:new Date().toISOString(),signature:stamp,sources:[...sources],error:''});
 if(module){
  const info=trace();
  if(!kb)ai.business={...info,model:'',error:'知识不可用，请重新编译',review:true,result:null};
  else{
   info.sources.push('业务知识全文');
   const evidence=identify(kb,{标题:t.title,特性:t.feature,详细描述:t.detail,方案设计:t.solution,评论:data.评论||''},data.关联MR仓库||[]);
   try{
    const output=await structured(business,providers.text,businessPrompt+'\n<knowledge>\n'+kb.fullText+'\n</knowledge>',JSON.stringify({...data,代码预扫描结果:evidence}),signal);
    ai.business={...info,...normalize(output,kb,evidence.candidates.length>0)};
   }catch(error){ai.business={...info,error:reason(error),review:true,result:null};}
  }
 }
 if(classify){
  const info=trace();
  try{ai.category={...info,result:await structured(category,providers.text,categoryPrompt,JSON.stringify(data),signal)};}
  catch(error){ai.category={...info,error:reason(error),result:null};}
 }
 return ai;
}
