import {randomBytes,timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {z} from 'zod';
import type {PiKnowledgeEnv} from '../../infrastructure/process.js';

export type KnowledgeSearch=(query:string,signal:AbortSignal)=>Promise<{
 message:string;refs:{name:string;location:string;service:string;excerpt:string}[];
}>;
const input=z.object({query:z.string().min(2).max(160).regex(/^[^\x00-\x1f\x7f]+$/).trim().min(2)}).strict();

// A capability for just one read-only Pi session. No persistent endpoint, database
// handle, ticket selector or file path is exposed to the model.
export async function withKnowledgeChannel<T>(search:KnowledgeSearch|undefined,signal:AbortSignal,
 run:(env?:PiKnowledgeEnv)=>Promise<T>):Promise<T>{
 signal.throwIfAborted();
 if(!search)return run();
 const lookup=search;
 const token=randomBytes(32).toString('hex'),expected=Buffer.from('Bearer '+token);
 const lifetime=new AbortController();
 const stop=AbortSignal.any([signal,lifetime.signal]);
 async function handle(req:IncomingMessage,res:ServerResponse){
  const reject=(status:number)=>{res.writeHead(status,{connection:'close'});res.end();};
  const auth=Buffer.from(req.headers.authorization??'');
  if(req.method!=='POST'||req.url!=='/search'||req.headers.host!=='127.0.0.1:'+req.socket.localPort||
     req.headers.origin||auth.length!==expected.length||!timingSafeEqual(auth,expected))return reject(403);
  if(req.headers['content-type']?.split(';')[0]!=='application/json')return reject(415);
  const length=Number(req.headers['content-length']);
  if(!Number.isInteger(length)||length<1||length>2048)return reject(413);
  const chunks:Buffer[]=[];
  for await(const chunk of req){
   if(!Buffer.isBuffer(chunk))return reject(400);
   chunks.push(chunk);
  }
  let value:unknown;
  try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return reject(400);}
  const parsed=input.safeParse(value);
  if(!parsed.success)return reject(400);
  const request=new AbortController();
  res.once('close',()=>request.abort());
  const cancelled=AbortSignal.any([stop,request.signal]);
  cancelled.throwIfAborted();
  const result=await lookup(parsed.data.query,cancelled);
  cancelled.throwIfAborted();
  res.writeHead(200,{'content-type':'application/json','cache-control':'no-store',connection:'close'});
  res.end(JSON.stringify(result));
 }
 const server=createServer({maxHeaderSize:2048,headersTimeout:3000,requestTimeout:5000},(req,res)=>{
  void handle(req,res).catch(()=>{if(!res.destroyed){res.statusCode=503;res.end();}});
 });
 server.maxConnections=4;
 server.setTimeout(23000);
 const close=()=>{lifetime.abort();server.close();server.closeAllConnections();};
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
  return await run({OPS_ISSUE_KNOWLEDGE_PORT:String(address.port),OPS_ISSUE_KNOWLEDGE_TOKEN:token});
 }finally{
  signal.removeEventListener('abort',close);
  if(!lifetime.signal.aborted)close();
 }
}
