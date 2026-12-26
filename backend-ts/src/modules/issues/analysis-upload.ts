import type {FastifyRequest} from 'fastify';
import {summarizeUploads} from '../osmu/summary.js';

const maxFiles=100,maxBytes=64*1024*1024;
const invalid=(message='请先提供分析范围，再上传本地日志文件')=>Object.assign(Error(message),{statusCode:400});
const tooLarge=()=>Object.assign(Error('日志超限，最多 100 个文件，合计及解压后各不超过 64 MiB，请缩小范围'),{statusCode:413});

// Validate the target before consuming file bodies. Stream each part once:
// multipart.toBuffer() caches the original bytes on the request until it ends.
export async function readLogUpload(req:FastifyRequest){
 if(!req.isMultipart())throw invalid();
 const limits={fields:2,fieldSize:64*1024,files:maxFiles+1,fileSize:maxBytes+1,parts:maxFiles+2};
 const parts=req.parts({limits});
 const first=await parts.next().catch(()=>{throw invalid();});
 if(first.done)throw invalid();
 const field=first.value;
 if(field.type==='file'){field.file.resume();throw invalid();}
 if(field.fieldname!=='target'||field.valueTruncated||typeof field.value!=='string')throw invalid();
 let target:unknown;
 try{target=JSON.parse(field.value);}catch{throw invalid();}
 async function* files(signal:AbortSignal){
  let count=0,total=0;
  for await(const part of parts){
   if(part.type!=='file')throw invalid();
   if(++count>maxFiles){part.file.resume();throw tooLarge();}
   if(part.fieldname!=='files'||!part.filename){part.file.resume();throw invalid();}
   const chunks:Buffer[]=[];
   for await(const chunk of part.file){
    signal.throwIfAborted();
    if(!Buffer.isBuffer(chunk))throw invalid();
    total+=chunk.length;
    if(total>maxBytes)throw tooLarge();
    chunks.push(chunk);
   }
   if(part.file.truncated)throw tooLarge();
   yield {name:part.filename,data:Buffer.concat(chunks)};
  }
 }
 async function summarize(signal:AbortSignal){
  const result=await summarizeUploads(files(signal),signal).catch((error:unknown)=>{
   signal.throwIfAborted();
   const {FilesLimitError,PartsLimitError,RequestFileTooLargeError}=req.server.multipartErrors;
   if(error instanceof FilesLimitError||error instanceof PartsLimitError||error instanceof RequestFileTooLargeError||
     error instanceof Error&&'statusCode' in error&&error.statusCode===413)throw tooLarge();
   throw invalid('请核对本地日志文件及上传格式');
  });
  if(!result.files||!result.summary)throw invalid('没有可用的日志，请选择非空日志文件或包含日志的压缩包');
  return result;
 }
 return {target,summarize};
}
