import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import type {DatabaseSync} from 'node:sqlite';
import type {Document,Section} from './knowledge.js';

export type Embed = (text:string)=>Promise<Float32Array>;
type Passage = Section & {documentId:string;name:string};
type Candidate = Passage & {lexical:number;semantic:number;vector?:Float32Array;rank:number};
const dimensions=512;
const model='bge-small-zh-v1.5-int8-v1';

export type ModelStage='model'|'runtime'|'tokenizer'|'session';
export async function loadModel(ready?:(stage:ModelStage)=>void):Promise<Embed>{
 const modelPath=fileURLToPath(import.meta.resolve('dsh-recall-models/model_merged.onnx'));
 const file=statSync(modelPath);
 if(!file.isFile()||!file.size)throw Error('BGE model missing or empty');
 ready?.('model');
 const ort=await import('onnxruntime-node');
 ready?.('runtime');
 const {Tokenizer}=await import('@huggingface/tokenizers');
 const tokenizer=new Tokenizer(JSON.parse(readFileSync('backend-ts/assets/bge/tokenizer.json','utf8')),{});
 ready?.('tokenizer');
 const session=await ort.InferenceSession.create(modelPath,{intraOpNumThreads:2});
 ready?.('session');
 return async text=>{
  const ids=tokenizer.encode(text).ids;
  if(ids.length>512)ids.splice(511,ids.length-512);
  const tensor=(values:number[])=>new ort.Tensor('int64',BigInt64Array.from(values,BigInt),[1,ids.length]);
  const output=await session.run({input_ids:tensor(ids),attention_mask:tensor(ids.map(()=>1)),token_type_ids:tensor(ids.map(()=>0))});
  const values=output.sentence_embedding?.data;
  if(!(values instanceof Float32Array)||values.length!==dimensions)throw Error('知识向量维度不匹配');
  const norm=Math.hypot(...values);
  if(!Number.isFinite(norm)||norm===0)throw Error('知识向量无效');
  return values.map(x=>x/norm);
 };
}
let encoder:Promise<Embed>|undefined;
const embed:Embed=async text=>(await (encoder??=loadModel()))(text);

function similarity(a:Float32Array,b:Float32Array){
 let score=0;
 for(let i=0;i<a.length;i++)score+=a[i]!*b[i]!;
 return score;
}
function keywords(query:string){
 const terms=new Set<string>();
 for(const [term] of query.toLowerCase().matchAll(/[a-z0-9_-]{2,}|[\u4e00-\u9fff]+/g)){
  if(/^[a-z0-9_-]/.test(term))terms.add(term);
  else for(let i=1;i<term.length;i++)terms.add(term.slice(i-1,i+1));
 }
 return [...terms];
}
function passages(documents:Document[]){
 const result:Passage[]=[];
 for(const doc of documents)for(const section of doc.sections){
  // Keep the model input below its token limit without dropping the end of long sections.
  const chars=Array.from(section.text);
  for(let i=0;i<chars.length;i+=320){
   result.push({documentId:doc.id,name:doc.name,location:section.location,text:chars.slice(i,i+384).join('')});
   if(i+384>=chars.length)break;
  }
 }
 return result;
}

export class Retrieval {
 constructor(private db:DatabaseSync,private encode:Embed=embed){
  db.exec('CREATE TABLE IF NOT EXISTS knowledge_vectors (model TEXT, digest TEXT, vector BLOB NOT NULL, PRIMARY KEY(model,digest))');
 }
 async search(documents:Document[],question:string,previous:string,signal:AbortSignal):Promise<Passage[]>{
  const chunks=passages(documents);
  if(!chunks.length)return [];
  const terms=keywords(question);
  const context=keywords(previous.slice(-256)).filter(t=>!terms.includes(t));
  const candidates:Candidate[]=chunks.map(chunk=>{
   const body=chunk.text.toLowerCase(),title=chunk.name.toLowerCase();
   const hits=(words:string[])=>words.reduce((n,w)=>n+Number(body.includes(w))+2*Number(title.includes(w)),0);
   const lexical=hits(terms)+0.25*hits(context);
   return {...chunk,lexical,semantic:0,rank:0};
  });
  if(process.env.OPS_RAG_KEYWORD_ONLY!=='1'){
   const read=this.db.prepare('SELECT vector FROM knowledge_vectors WHERE model=? AND digest=?');
   const save=this.db.prepare('INSERT OR REPLACE INTO knowledge_vectors VALUES(?,?,?)');
   try{
    const query=await this.encode(question);
    for(const item of candidates){
     signal.throwIfAborted();
     const digest=createHash('sha256').update(item.text).digest('hex');
     const cached=read.get(model,digest)?.vector;
     if(cached instanceof Uint8Array&&cached.byteLength===dimensions*4){
      item.vector=new Float32Array(Uint8Array.from(cached).buffer);
     }else{
      item.vector=await this.encode(item.text);
      signal.throwIfAborted();
      save.run(model,digest,Buffer.from(item.vector.buffer,item.vector.byteOffset,item.vector.byteLength));
     }
     item.semantic=similarity(query,item.vector);
    }
   }catch{
    signal.throwIfAborted();
    console.warn('知识中心向量检索不可用，已切换到关键词检索');
    for(const item of candidates)item.semantic=0;
   }
  }

  // Fuse independent recall lists, then rerank using match strength and novelty.
  const lexical=candidates.filter(c=>c.lexical>0).sort((a,b)=>b.lexical-a.lexical).slice(0,40);
  const semantic=candidates.filter(c=>c.semantic>=0.5).sort((a,b)=>b.semantic-a.semantic).slice(0,40);
  for(const list of [lexical,semantic])list.forEach((item,i)=>{item.rank+=10/(10+i);});
  const pool=[...new Set([...lexical,...semantic])];
  const selected:Candidate[]=[];
  while(pool.length&&selected.length<8){
   let best=-1,highest=-Infinity;
   for(const [i,item] of pool.entries()){
    let overlap=0;
    for(const other of selected){
     if(item.text===other.text){overlap=1;break;}
     if(item.vector&&other.vector)overlap=Math.max(overlap,similarity(item.vector,other.vector));
    }
    if(overlap>0.98)continue;
    const coverage=Math.log1p(item.lexical)/Math.sqrt(Math.max(1,terms.length));
    const score=0.22*item.rank+6*item.semantic+0.45*coverage-overlap*0.6;
    if(score>highest){best=i;highest=score;}
   }
   if(best<0)break;
   selected.push(pool.splice(best,1)[0]!);
  }
  return selected.map(({name,documentId,location,text})=>({name,documentId,location,text}));
 }
}
