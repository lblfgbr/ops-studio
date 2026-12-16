import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';

export const developmentVersionCode=z.string().trim().toUpperCase().regex(/^(?:\d{1,3}[AB])?$/);
const stored=z.object({active:developmentVersionCode,legacySignatureVersion:developmentVersionCode});
const domain='automation-development-version';

export function developmentVersion(store:TaskStore){
 const record=store.getRecord<unknown>(domain,'main');
 if(record!==undefined)return stored.parse(record);
 // 兼容升级前已保存的版本。首次写入时搬到公共参数，读取页面不改数据。
 const active=developmentVersionCode.default('').parse(store.getRecord<{active?:unknown}>('issue-settings','main')?.active);
 return {active,legacySignatureVersion:active};
}

export function saveDevelopmentVersion(store:TaskStore,active:string,recognition?:object){
 const {legacySignatureVersion}=developmentVersion(store);
 const previous=store.getRecord<Record<string,unknown>>('issue-settings','main');
 store.db.exec('BEGIN IMMEDIATE');
 try{
  store.putRecord(domain,'main',{active,legacySignatureVersion});
  if(recognition)store.putRecord('issue-settings','main',recognition);
  else if(previous&&Object.hasOwn(previous,'active')){
   delete previous.active;
   store.putRecord('issue-settings','main',previous);
  }
  store.db.exec('COMMIT');
 }catch(error){store.db.exec('ROLLBACK');throw error;}
}
