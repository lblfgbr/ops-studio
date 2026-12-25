import {z} from 'zod';

export const dtsId=z.string().regex(/^DTS\d{5,24}$/);
const localPattern=/^LOCAL\d{6,12}$/;
export const localId=z.string().regex(localPattern);
export const issueId=z.union([dtsId,localId]);
export const isLocalIssue=(id:string)=>localPattern.test(id);
