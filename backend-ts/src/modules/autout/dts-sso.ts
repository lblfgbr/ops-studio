import {z} from 'zod';

export const endpoint='https://ssoproxysvr.cd-cloud-ssoproxysvr.szv.dragon.tools.huawei.com/ssoproxysvr/v2/tokens';
export type AuthorizationIssue='unconfigured'|'invalid-path'|'file-missing'|'file-unreadable'|'file-permissions'|'file-format'
 |'rejected'|'invalid-response'|'login-required'|'login-cancelled'|'login-timeout'|'browser-unavailable';
export class AuthorizationRequired extends Error {
 constructor(readonly issue:AuthorizationIssue){super();}
}
const token=z.string().trim().max(16384).regex(/^[!-~]*$/).nullish();
const response=z.object({status:z.literal('ok'),result:z.object({newToken:token,token})});

export function rejectSsoResponse(status:number):never{
 if(status>=500||status===429)throw Error();
 throw new AuthorizationRequired('rejected');
}
export async function readDtsToken(res:{json():Promise<unknown>}){
 const parsed=response.safeParse(await res.json().catch((error:unknown)=>{
  if(error instanceof SyntaxError)throw new AuthorizationRequired('invalid-response');
  throw error;
 }));
 const value=parsed.success&&(parsed.data.result.newToken||parsed.data.result.token);
 if(!value)throw new AuthorizationRequired('invalid-response');
 return value;
}
