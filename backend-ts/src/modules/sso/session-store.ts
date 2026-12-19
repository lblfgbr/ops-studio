import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {closeSync,constants,fstatSync,mkdirSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {isIP} from 'node:net';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import type {APIRequestContext} from 'playwright-core';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';

export type SessionState=Awaited<ReturnType<APIRequestContext['storageState']>>;

const maxBytes=64*1024;
const invalid='SSO 登录状态无效，请重新登录。';
const cookie=z.strictObject({
 name:z.string().max(256).regex(/^[!#$%&'*+.^_`|~A-Za-z0-9-]+$/),
 value:z.string().max(16384).regex(/^[\x20-\x3a\x3c-\x7e]*$/),
 domain:z.string().min(1).max(254).toLowerCase(),
 path:z.string().max(2048).startsWith('/'),
 expires:z.union([z.literal(-1),z.number().nonnegative()]),
 httpOnly:z.boolean(),secure:z.boolean(),sameSite:z.enum(['Strict','Lax','None']),
 partitionKey:z.string().max(2048).optional(),_crHasCrossSiteAncestor:z.boolean().optional()
});
const session=z.strictObject({cookies:z.array(cookie).max(256),origins:z.array(z.unknown()).max(256)});
const secret=z.strictObject({
 iv:z.base64().length(16),tag:z.base64().length(24),encrypted:z.base64().min(4).max(Math.ceil(maxBytes/3)*4)
});

function serviceAddress(value:string){
 if(!URL.canParse(value))throw Error('SSO 服务地址无效。');
 const url=new URL(value);
 if(url.protocol!=='https:'||url.username||url.password||url.hash)throw Error('SSO 服务地址无效。');
 return url;
}

export function scopedSession(state:SessionState,serviceUrl:string):SessionState{
 const {hostname,pathname}=serviceAddress(serviceUrl);
 const parsed=session.safeParse(state);
 if(!parsed.success)throw Error(invalid);
 const cookies=parsed.data.cookies.filter(({domain,path,partitionKey,_crHasCrossSiteAncestor})=>{
  // A standalone request context cannot enforce a browser's partition key.
  if(partitionKey!==undefined||_crHasCrossSiteAncestor!==undefined)return false;
  // Playwright marks domain cookies with a leading dot. Host-only cookies never match subdomains.
  const parent=domain.startsWith('.')&&domain.indexOf('.',1)>1&&!isIP(hostname)&&('.'+hostname).endsWith(domain);
  if(domain!==hostname&&!parent)return false;
  return path===pathname||pathname.startsWith(path.endsWith('/')?path:path+'/');
 });
 const scoped={cookies,origins:[]};
 if(Buffer.byteLength(JSON.stringify(scoped))>maxBytes)throw Error(invalid);
 return scoped;
}

export class SsoSessionStore {
 private readonly serviceUrl:string;
 private readonly keyPath:string;
 constructor(private readonly store:TaskStore,serviceUrl:string,keyPath=join(homedir(),'.container-ops-kit','sso.key')){
  this.serviceUrl=serviceAddress(serviceUrl).href;
  this.keyPath=resolve(keyPath);
 }
 private key(create=false){
  if(create){
   mkdirSync(dirname(this.keyPath),{recursive:true,mode:0o700});
   try{writeFileSync(this.keyPath,randomBytes(32),{flag:'wx',mode:0o600});}
   catch(error){if(!(error instanceof Error&&'code' in error&&error.code==='EEXIST'))throw error;}
  }
  const fd=openSync(this.keyPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const stat=fstatSync(fd);
   if(!stat.isFile()||stat.size!==32||(process.platform!=='win32'&&(stat.mode&0o077)))throw Error(invalid);
   return readFileSync(fd);
  }finally{closeSync(fd);}
 }
 save(state:SessionState):void{
  const data=scopedSession(state,this.serviceUrl);
  try{
   const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key(true),iv);
   cipher.setAAD(Buffer.from(this.serviceUrl));
   const encrypted=Buffer.concat([cipher.update(JSON.stringify(data),'utf8'),cipher.final()]);
   this.store.putRecord('sso','session',{iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),encrypted:encrypted.toString('base64')});
  }catch{throw Error('SSO 登录状态保存失败，请检查本机密钥目录权限。');}
 }
 read():SessionState|undefined{
  try{
   const record=this.store.getRecord<unknown>('sso','session');
   if(record===undefined)return undefined;
   const saved=secret.parse(record);
   const iv=Buffer.from(saved.iv,'base64'),tag=Buffer.from(saved.tag,'base64'),encrypted=Buffer.from(saved.encrypted,'base64');
   if(iv.length!==12||tag.length!==16||encrypted.length>maxBytes)throw Error(invalid);
   const decipher=createDecipheriv('aes-256-gcm',this.key(),iv,{authTagLength:16});
   decipher.setAAD(Buffer.from(this.serviceUrl));
   decipher.setAuthTag(tag);
   const data=Buffer.concat([decipher.update(encrypted),decipher.final()]);
   return scopedSession(JSON.parse(data.toString('utf8')),this.serviceUrl);
  }catch{throw Error(invalid);}
 }
 clear():void{this.store.deleteRecord('sso','session');}
}
