import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {isLocalIssue} from './issue-id.js';
import {localVersion,version} from '../../../../shared/issue-version.js';

export function ticketVersion(id:string,b:string,c:string,active:string,at?:Date){
 return isLocalIssue(id)?localVersion(b,active,at):version(b,c,active,at);
}

export const localFields=z.object({
 title:z.string().trim().min(1).max(500).regex(/^[^\x00-\x1f\x7f]+$/),
 detail:z.string().trim().max(8000).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/).default(''),
 version:z.string().trim().max(160).refine(value=>!value||!!localVersion(value).code).default(''),
 occurredAt:z.string().trim().regex(/^(?:\d{4}-\d\d-\d\d[ T]\d\d:\d\d(?::\d\d)?)?$/).default(''),
 environmentId:z.number().int().positive().nullable().default(null)
}).strict();
export const localEdit=localFields.extend({localRevision:z.number().int().positive()});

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
