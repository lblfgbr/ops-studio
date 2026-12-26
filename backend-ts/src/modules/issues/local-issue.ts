import {randomUUID} from 'node:crypto';
import type {FastifyRequest} from 'fastify';
import {imageSize} from 'image-size';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {isLocalIssue} from './issue-id.js';
import {maxScreenshotBytes,maxScreenshots,screenshotImage} from './screenshot-source.js';
import type {ScreenshotBlob} from './screenshot-store.js';
import {localVersion,version} from '../../../../shared/issue-version.js';

export function ticketVersion(id:string,b:string,c:string,active:string,at?:Date){
 return isLocalIssue(id)?localVersion(b,active,at):version(b,c,active,at);
}

export const localFields=z.object({
 title:z.string().trim().min(1).max(500).regex(/^[^\x00-\x1f\x7f]+$/),
 detail:z.string().trim().max(8000).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/).default(''),
 version:z.string().trim().max(160).refine(value=>!value||!!localVersion(value).code).default(''),
 occurredAt:z.string().trim().regex(/^(?:\d{4}-\d\d-\d\d[ T]\d\d:\d\d(?::\d\d)?)?$/).default(''),
 environmentId:z.number().int().positive().nullable().default(null),
 screenshotIds:z.array(z.uuidv4()).max(maxScreenshots).refine(ids=>new Set(ids).size===ids.length).optional()
}).strict();
export const localEdit=localFields.extend({localRevision:z.number().int().positive()});

// Accept original JSON clients unchanged. A multipart form carries just one
// JSON field and the new files. No filename, path or external URL is retained.
export async function readLocalInput(req:FastifyRequest){
 const uploads:ScreenshotBlob[]=[];
 if(!req.isMultipart())return {fields:req.body,uploads};
 // Observe the first excess file without buffering it. An earlier parser
 // cutoff can close the preceding stream before the limit error arrives.
 const limits={fields:1,fieldSize:64*1024,files:maxScreenshots+1,fileSize:maxScreenshotBytes,parts:maxScreenshots+2};
 let fields:unknown;
 try{
  for await(const part of req.parts({limits})){
   if(part.type==='field'){
    if(part.fieldname!=='fields'||part.valueTruncated||typeof part.value!=='string')throw Error();
    fields=JSON.parse(part.value);
   }else{
    if(uploads.length===maxScreenshots){
     part.file.resume();
     throw new req.server.multipartErrors.FilesLimitError();
    }
    const data=await part.toBuffer();
    const image=screenshotImage(data);
    if(part.fieldname!=='screenshots'||!image||image.mime!==part.mimetype)throw Error();
    const {width,height}=imageSize(data);
    if(!width||!height)throw Error();
    uploads.push({id:randomUUID(),...image});
   }
  }
 }catch(error){
  const {FilesLimitError,PartsLimitError,RequestFileTooLargeError}=req.server.multipartErrors;
  if(error instanceof FilesLimitError||error instanceof PartsLimitError||error instanceof RequestFileTooLargeError)
   throw Object.assign(Error('每张问题单最多 5 张截图，每张不超过 5 MB'),{statusCode:413});
  throw Object.assign(Error('请核对问题单和截图，截图仅支持 PNG、JPEG、WebP'),{statusCode:400});
 }
 return {fields,uploads};
}

// The store is single-writer. Reserve numbers before enqueueing and never
// recycle them after deletion: analysis history can outlive an inbox entry.
export function reserveLocalId(store:TaskStore){
 const next=(store.getRecord<number>('issue-counter','local')??0)+1;
 const id='LOCAL'+String(next).padStart(6,'0');
 if(!Number.isSafeInteger(next)||next<1||!isLocalIssue(id)||store.getRecord('issue-data',id))
  throw Object.assign(Error('无法分配本地问题单号，请检查本地数据'),{statusCode:409});
 store.putRecord('issue-counter','local',next);
 return id;
}
