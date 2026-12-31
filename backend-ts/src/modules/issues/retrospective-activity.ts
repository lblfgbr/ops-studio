import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {evidenceText} from './agent-input.js';
import {experienceText} from './experience-evidence.js';
import type {ExperienceMr} from './experience-types.js';
import {reviewPath} from './retrospective-code.js';
import type {Review} from './retrospective-record.js';

type Kind='阶段'|'复盘'|'代码'|'日志'|'MR'|'Skill';
type Icon='code'|'search'|'document'|'book'|'spark'|'check'|'merge'|'again';
type Event={at:number;kind:Kind;title:string;summary:string;detail?:string;icon?:Icon};
export type ReviewActivity={id:string;start:number;events:Event[]};
export type EmitReview=(kind:Kind,title:string,summary:string,detail?:string,icon?:Icon)=>void;
export type ReviewFailure={id:string;start:number;seq:string;reason:string};
export const attemptDomain='issue-retrospective-attempt';

// Only store bounded, displayable metadata. The source readers validate filenames
// and search terms separately. Never feed excerpts, prompts or exceptions here.
function metadata(value:string,limit:number){
 const lines=value.split('\n').map(s=>s.trim()).filter(line=>{
  if(!line||/(?:^|[\s(（])(?:[A-Za-z]:[\\/]|\.{0,2}\/\S|~\/)|:\/\/|\\/.test(line))return false;
  const parts=line.replaceAll('/',' ');
  return experienceText(line,line.length)===line&&evidenceText(parts)===parts;
 });
 return lines.join('\n').slice(0,limit);
}

export function beginReview(){
 const activity:ReviewActivity={id:randomUUID(),start:Date.now(),events:[]};
 const emit:EmitReview=(kind,title,summary,detail,icon)=>{
  // The number of MRs, Skills and model queries is already bounded. Keep space
  // for the end of the run even if a future reader becomes more verbose.
  if(activity.events.length>=96&&kind!=='阶段'&&kind!=='复盘')return;
  const extra=detail&&metadata(detail,2000);
  activity.events.push({at:Date.now(),kind,title:metadata(title,180)||kind+'记录',
   summary:metadata(summary,300),...(extra?{detail:extra}:{}),...(icon?{icon}:{})});
 };
 function mr(item:ExperienceMr){
  const state=({merged:'已合入',opened:'未合入',closed:'已关闭',locked:'已锁定',unknown:'状态未知'})[item.state??(item.merged?'merged':'unknown')];
  const names=item.file.split(', ').filter(reviewPath);
  const summary=[item.repo,state,item.branch&&'目标分支 '+item.branch].filter(Boolean).join(' · ');
  const detail=[...names,item.diff.includes('[差异已截断]')?'差异已截断':'',item.diff.includes('[差异已脱敏]')?'差异已脱敏':''];
  emit('MR','读取修复 MR !'+item.iid,summary,detail.filter(Boolean).join('\n'),'merge');
 }
 return {activity,emit,mr};
}

export function sameReport(previous:Review,current:Review){
 const suggestions=(r:Review)=>r.findings.map(({take,...finding})=>finding);
 return previous.solution===current.solution&&isDeepStrictEqual(suggestions(previous),suggestions(current));
}
