import {z} from 'zod';
import type {client} from '../autout/dts.js';

const obj=z.record(z.string(),z.unknown());
type Call=Awaited<ReturnType<typeof client>>;

export async function read(call:Call,name:string,args:Record<string,unknown>){
 const result=z.object({isError:z.boolean().optional(),content:z.array(z.object({text:z.string().optional()}))}).parse(await call('tools/call',{name,arguments:args}));
 if(result.isError)throw Error();
 const data=obj.parse(JSON.parse(result.content.map(x=>x.text||'').join('')));
 if(name==='getDtsRelMrList'&&Array.isArray(data.result)&&data.totalRows!=null)return data;
 if(data.status!=='success')throw Error();
 return obj.parse(data.result);
}
