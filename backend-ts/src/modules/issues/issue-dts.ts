import {z} from 'zod';
import type {client} from '../autout/dts.js';

const obj=z.record(z.string(),z.unknown());
type Call=Awaited<ReturnType<typeof client>>;

// Older DTS deployments can reject this extra column. Do not retry general query failures.
const unsupportedTime=/(?:unknown|unsupported|unrecogni[sz]ed|invalid|未知|无效|不支持)(?:的)?\s*(?:field|column|字段)[\s:'"：\[\]【】]*dDefectOccurTime\b|\bdDefectOccurTime\b[\s'":：\[\]【】]*(?:(?:字段|field)\s*)?(?:is\s+)?(?:not supported|unsupported|unknown|does not exist|不存在|不支持|无效)/i;
export async function read(call:Call,name:string,args:Record<string,unknown>):Promise<Record<string,unknown>>{
 const reject=(reason:string)=>{
  if(name==='batchQueryTicket'&&Array.isArray(args.arg1)&&args.arg1.includes('dDefectOccurTime')&&unsupportedTime.test(reason)){
   return read(call,name,{...args,arg1:args.arg1.filter(field=>field!=='dDefectOccurTime')});
  }
  throw Error();
 };
 const result=z.object({isError:z.boolean().optional(),content:z.array(z.object({text:z.string().optional()}))}).parse(await call('tools/call',{name,arguments:args}));
 const text=result.content.map(x=>x.text||'').join('');
 if(result.isError)return reject(text);
 const data=obj.parse(JSON.parse(text));
 if(name==='getDtsRelMrList'&&Array.isArray(data.result)&&data.totalRows!=null)return data;
 if(data.status!=='success')return reject(JSON.stringify(data.error??data.message??''));
 return obj.parse(data.result);
}
