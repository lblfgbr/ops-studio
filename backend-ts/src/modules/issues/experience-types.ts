import type {VersionScope} from './experience-versions.js';

export interface ExperienceMr {
 state?:'merged'|'opened'|'closed'|'locked'|'unknown';
 legacyMergeSha?:string;
 // Git revisions are separate from the full-diff fingerprint in sha.
 headSha?:string;baseSha?:string;title?:string;description?:string;
 repo:string;iid:number;url:string;branch:string;merged:boolean;sha:string;file:string;diff:string;
}
export interface ExperienceNote {
 kind:'正向'|'负向';stage:'模块识别'|'类型判断'|'问题解决';text:string;source:string;take:boolean;allModules?:boolean|undefined;
 versionScope?:VersionScope|undefined;
}
export interface ExperienceInput {
 id:string;title:string;ticket:string;module:string;type:string;version:string;branch:string;status:string;
 excludedPlan?:string;solution:string;corrections:string[];mrs:ExperienceMr[];
}
export interface ExperienceSummary {
 solution:string;adoption:string;compare:[string,string,string][];notes:ExperienceNote[];
}
