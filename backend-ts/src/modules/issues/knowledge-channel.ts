import {randomBytes,timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {z} from 'zod';
import {isRunnableScript,validScriptArgs,type runSkillScript} from '../skills/script-runner.js';
import type {PiKnowledgeEnv} from '../../infrastructure/process.js';

export type KnowledgeSearch=(query:string,signal:AbortSignal)=>Promise<{
 message:string;refs:{name:string;location:string;service:string;excerpt:string}[];
}>;
type Steer=(publish:(line:string)=>void)=>()=>void;
type SkillFile={id:string;name:string;body:string};
const scriptInput=z.strictObject({
 id:z.uuid(),name:z.string().max(240).refine(isRunnableScript),args:z.array(z.string()).refine(validScriptArgs)
});
export type SkillScript=(input:z.infer<typeof scriptInput>,signal:AbortSignal)=>ReturnType<typeof runSkillScript>;
const reference=z.object({
 id:z.string().min(1).max(120),name:z.string().min(1).max(500),offset:z.int().nonnegative().default(0)
}).strict();
const input=z.object({query:z.string().min(2).max(160).regex(/^[^\x00-\x1f\x7f]+$/).trim().min(2)}).strict();

// A capability for just one read-only Pi session. No persistent endpoint, database
// handle, ticket selector or file path is exposed to the model.
export async function withKnowledgeChannel<T>(search:KnowledgeSearch|undefined,signal:AbortSignal,
 run:(env?:PiKnowledgeEnv)=>Promise<T>,steer?:Steer,skills?:readonly SkillFile[],script?:SkillScript):Promise<T>{
 signal.throwIfAborted();
 if(!search&&!steer&&!skills?.length)return run();
 const token=randomBytes(32).toString('hex'),expected=Buffer.from('Bearer '+token);
 const lifetime=new AbortController();
 const stop=AbortSignal.any([signal,lifetime.signal]);
 let calls=0,running:ReturnType<SkillScript>|undefined;
 let detach:(()=>void)|undefined;
 async function handle(req:IncomingMessage,res:ServerResponse){
  const reject=(status:number)=>{res.writeHead(status,{connection:'close'});res.end();};
  const auth=Buffer.from(req.headers.authorization??'');
  if(stop.aborted||req.headers.host!=='127.0.0.1:'+req.socket.localPort||
     req.headers.origin!==undefined||auth.length!==expected.length||!timingSafeEqual(auth,expected))return reject(403);
  if(steer&&req.method==='GET'&&req.url==='/steer'){
   if(detach)return reject(409);
   res.setTimeout(0);
   res.writeHead(200,{'content-type':'application/x-ndjson; charset=utf-8','cache-control':'no-store',connection:'close'});
   res.flushHeaders();
   // Only the current connection owns this subscription. A late close or
   // stale callback cannot affect a replacement after an Agent restart.
   let unsubscribe:(()=>void)|undefined;
   const close=()=>{
    if(detach!==close)return;
    detach=undefined;
    try{unsubscribe?.();}catch{ /* A faulty listener must not prevent channel cleanup. */ }
   };
   detach=close;
   res.once('close',close);
   unsubscribe=steer(line=>{
    if(detach!==close||stop.aborted||res.destroyed||res.writableEnded)return;
    if(res.writableLength>65536){res.destroy();return;}
    res.write(JSON.stringify(line)+'\n');
   });
   return;
  }
  const skill=req.url==='/skill'&&!!skills?.length;
  const execute=req.url==='/skill-script'&&!!script&&!!skills?.length;
  if(req.method!=='POST'||!skill&&!execute&&(!search||req.url!=='/search'))return reject(403);
  if(req.headers['content-type']?.split(';')[0]!=='application/json')return reject(415);
  const length=Number(req.headers['content-length']);
  if(!Number.isInteger(length)||length<1||length>(execute?32768:2048))return reject(413);
  const chunks:Buffer[]=[];
  for await(const chunk of req){
   if(!Buffer.isBuffer(chunk))return reject(400);
   chunks.push(chunk);
  }
  let value:unknown;
  try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return reject(400);}
  if(execute){
   const parsed=scriptInput.safeParse(value);
   if(!parsed.success)return reject(400);
   const {id,name}=parsed.data;
   if(!skills?.some(f=>f.id===id&&f.name===name))return reject(404);
   if(running||calls>=12)return reject(429);
   const request=new AbortController();
   res.setTimeout(85000);
   res.once('close',()=>request.abort());
   const cancelled=AbortSignal.any([stop,request.signal]);
   cancelled.throwIfAborted();
   calls++;
   running=script(parsed.data,cancelled);
   try{
    const result=await running;
    cancelled.throwIfAborted();
    res.writeHead(200,{'content-type':'application/json','cache-control':'no-store',connection:'close'});
    res.end(JSON.stringify(result));
   }finally{running=undefined;}
   return;
  }
  if(skill){
   const parsed=reference.safeParse(value);
   if(!parsed.success)return reject(400);
   const {id,name,offset}=parsed.data;
   // Exact in-memory lookup, no filesystem access and no other task's versions.
   const file=skills?.find(f=>f.id===id&&f.name===name);
   if(!file||offset>file.body.length)return reject(404);
   let end=Math.min(file.body.length,offset+5000);
   if(end<file.body.length&&/[\uD800-\uDBFF]/.test(file.body[end-1]!))end--;
   res.writeHead(200,{'content-type':'application/json','cache-control':'no-store',connection:'close'});
   res.end(JSON.stringify({text:file.body.slice(offset,end),nextOffset:end<file.body.length?end:undefined}));
   return;
  }
  if(!search)return reject(403);
  const parsed=input.safeParse(value);
  if(!parsed.success)return reject(400);
  const request=new AbortController();
  res.once('close',()=>request.abort());
  const cancelled=AbortSignal.any([stop,request.signal]);
  cancelled.throwIfAborted();
  const result=await search(parsed.data.query,cancelled);
  cancelled.throwIfAborted();
  res.writeHead(200,{'content-type':'application/json','cache-control':'no-store',connection:'close'});
  res.end(JSON.stringify(result));
 }
 const server=createServer({maxHeaderSize:2048,headersTimeout:3000,requestTimeout:5000},(req,res)=>{
  void handle(req,res).catch(()=>{if(!res.destroyed){res.statusCode=503;res.end();}});
 });
 server.maxConnections=steer?5:4;
 server.setTimeout(23000);
 const close=()=>{lifetime.abort();detach?.();server.close();server.closeAllConnections();};
 try{
  try{
   server.listen(0,'127.0.0.1');
   await once(server,'listening');
  }catch{
   // A local bind restriction disables this optional tool. Never retry Pi.
   signal.throwIfAborted();
   return await run();
  }
  signal.throwIfAborted();
  signal.addEventListener('abort',close,{once:true});
  const address=server.address();
  if(!address||typeof address==='string')return await run();
  return await run({OPS_ISSUE_KNOWLEDGE_PORT:String(address.port),OPS_ISSUE_KNOWLEDGE_TOKEN:token,
   ...(skills?.length?{OPS_ISSUE_SKILLS:search?'both':'only'}:{}),
   ...(script&&skills?.length?{OPS_ISSUE_SCRIPT:'1'}:{}),
   ...(steer?{OPS_ISSUE_STEER:search?'both':'only'}:{})});
 }finally{
  signal.removeEventListener('abort',close);
  if(!lifetime.signal.aborted)close();
  // Never remove mounted inputs while cancellation is still stopping Docker.
  if(running)await Promise.allSettled([running]);
 }
}
