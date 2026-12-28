import {issueCategories} from '../../../../shared/issue-categories.js';
import type {Prediction} from './ai.js';

// Only these labels survive model/configuration changes for archive display.
// They are never substituted for a current prediction or a manual correction.
export type Recognition={module?:string;category?:typeof issueCategories[number]};
type Labels={module?:unknown;category?:unknown};
export type RecognizedTicket={recognition?:Recognition;ai?:Prediction};

export function recognition(...sources:(Labels|undefined)[]):Recognition|undefined{
 const labels:Recognition={};
 for(const source of sources){
  const name=typeof source?.module==='string'?source.module.trim():'';
  if(!labels.module&&name&&name.length<=200&&!['无法确定','待确认','未识别'].includes(name))labels.module=name;
  const category=issueCategories.find(value=>value===source?.category);
  if(!labels.category&&category)labels.category=category;
  if(labels.module&&labels.category)break;
 }
 return labels.module||labels.category?labels:undefined;
}

export function priorRecognition({recognition:saved,ai}:RecognizedTicket){
 return recognition(saved,{
  module:ai?.business?.error?undefined:ai?.business?.result?.业务,
  category:ai?.category?.error?undefined:ai?.category?.result?.分类
 });
}

export function rememberRecognition(ticket:RecognizedTicket,...sources:(Labels|undefined)[]){
 const labels=recognition(...sources,ticket.recognition);
 if(!labels||labels.module===ticket.recognition?.module&&labels.category===ticket.recognition?.category)return false;
 ticket.recognition=labels;
 return true;
}
