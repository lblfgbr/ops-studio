import {z} from 'zod';

// A trusted, read-only gateway resolves the incident time from the ticket. Never accept
// a URL, query language, credentials or raw log text from the browser or the gateway.
export const logSelection=z.object({
 service:z.string().trim().min(1).max(100),environment:z.enum(['集成环境','测试环境']),
 minutes:z.union([z.literal(5),z.literal(15)])
}).strict();
export type LogQuery=z.infer<typeof logSelection>&{id:string;moduleName:string;branch:string};
export type LogSource=(query:LogQuery,signal:AbortSignal)=>Promise<unknown>;
const aggregate=z.object({
 total:z.int().nonnegative(),errors:z.int().nonnegative(),timeouts:z.int().nonnegative(),
 p95Ms:z.int().nonnegative().optional()
}).strict().refine(v=>v.errors<=v.total&&v.timeouts<=v.total);

export function configuredLogSource():LogSource|undefined{
 const url=URL.parse(process.env.OPS_ISSUE_LOG_URL||''),token=process.env.OPS_ISSUE_LOG_TOKEN;
 if(!url||url.protocol!=='https:'||url.username||url.password||url.search||url.hash||!token)return;
 return async(query,signal)=>{
  const response=await fetch(url,{method:'POST',redirect:'error',signal,
   headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(query)});
  if(!response.ok||!response.body){
   await response.body?.cancel();
   throw Error([401,403].includes(response.status)?'denied':'unavailable');
  }
  const reader=response.body.getReader();
  const bytes=new Uint8Array(4096);
  let size=0;
  try{
   for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    if(value.length+size>bytes.length)throw Error('invalid');
    bytes.set(value,size);size+=value.length;
   }
  }finally{await reader.cancel();}
  return JSON.parse(new TextDecoder().decode(bytes.subarray(0,size)));
 };
}
export async function fetchLogSummary(source:LogSource,query:LogQuery,signal:AbortSignal){
 const deadline=AbortSignal.any([signal,AbortSignal.timeout(8000)]);
 try{
  const data=aggregate.parse(await source(query,deadline));
  deadline.throwIfAborted();
  const summary='共 '+data.total+' 次请求，错误 '+data.errors+' 次，超时 '+data.timeouts+' 次'+
   (data.p95Ms===undefined?'':'，P95 耗时 '+data.p95Ms+' ms');
  return {...logSelection.parse({service:query.service,environment:query.environment,minutes:query.minutes}),summary};
 }catch(error){
  const message=deadline.aborted?'日志获取超时':error instanceof Error&&error.message==='denied'?'没有查询该服务日志的权限':'日志服务不可用或摘要无效';
  throw Object.assign(Error(message+'，可跳过日志继续分析'),{statusCode:424});
 }
}
