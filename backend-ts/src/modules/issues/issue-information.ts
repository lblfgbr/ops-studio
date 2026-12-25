import {z} from 'zod';
import {experienceText} from './experience-evidence.js';
import type {ScreenshotItem} from './screenshot-store.js';

type Input={title:string;detail:string;comments?:string;hasScreenshots?:boolean;warnings?:string[];localTime?:string};
type Images={notes:string[];items?:ScreenshotItem[];status:string};
type Source={name:string;text:string};
type Status='已提供'|'未提供'|'待核实'|'清晰'|'部分清晰'|'不清晰'|'未评估'|'未识别'|'无法判断';
const item=(状态:Status,说明:string)=>({状态,说明:Array.from(说明).slice(0,180).join('')});
export type InformationAssessment=ReturnType<typeof assessInformation>;

const safe=(s:string)=>s.length<=240&&s===experienceText(s,s.length)&&
 !/[<>\x00-\x1f]|密码|口令|令牌|密钥|凭据|cookie|token|bearer|password|authorization|secret|[\w+/=-]{48,}|工号|(?:账[号户]|帐号|手机号|电话)\s*[:：=为]?\s*[\da-z._-]+|(?<!\d)1[3-9]\d{9}(?!\d)/i.test(s);
const excerpt=z.string().trim().min(2).max(120).refine(safe);
const clarity=z.object({状态:z.enum(['清晰','部分清晰','不清晰']),说明:excerpt});
const quotes=z.array(excerpt.max(75)).max(2).optional().catch(undefined);
const conflict=z.object({
 涉及:z.enum(['发生环境','发生时间','问题描述','复现条件','影响范围']),同一场景:z.literal(true),
 依据一:excerpt.max(75),依据二:excerpt.max(75)
});
const feedback=z.object({
 发生环境:excerpt.optional().catch(undefined),发生时间:excerpt.optional().catch(undefined),
 问题描述:clarity.optional().catch(undefined),详情文本:clarity.optional().catch(undefined),
 复现条件:quotes,影响范围:quotes,资料矛盾:z.array(conflict).max(3).optional().catch(undefined),
 建议补充:z.array(excerpt.max(100)).max(8).optional().catch(undefined)
});
const symptom=/报错|异常|故障(?!助手|定位|排查|诊断)|失败|超时|无响应|无法|崩溃|卡顿|闪退|丢失|复现|中断|不可用/;
const placeholder=/^(?:无|暂无|无内容|未提供|未知|不详|不清楚|待定|待确认|待补充|待填写|请填写|未填写|不涉及|不适用|null|none|n\/?a|todo|tbd|x+|[-_?？….*]+)$/i;
const environment=/(?:预生产|生产|测试|现网|集成|预发|开发|联调|验收|商用|线上|线下)环境|现网|客户现场|实验室|\b(?:uat|sit|prod)\b/i;
const date=/(?<![\w-])(?:(?:20\d\d年)?\d{1,2}月\d{1,2}日|20\d\d[-/]\d{1,2}[-/]\d{1,2})(?!\d)/;
const clock=/(?<![\w:：-])(?:[01]?\d|2[0-3])(?:[:：][0-5]\d(?:[:：][0-5]\d)?|点(?:[0-5]?\d分)?)(?![\d:：])/;
const zone=/^\s*(?:[（(]?(?:北京时间|(?:UTC|GMT)(?:[+-]\d{1,2}(?::\d\d)?)?)[）)]?|[+-]\d\d:\d\d|Z\b)/i;
function occurrence(clause:string,hint:string){
 const tagged=/(?:发生时间|故障时间|出现时间|报错时间|复现时间|故障发生于|问题发生于)\s*[：:=】为是]?\s*(.*)/.exec(clause)?.[1];
 const text=tagged??hint;
 if(!text||/提单|创建|提交|抓取|更新|同步时间|关闭时间|版本|构建时间|发布时间|计划时间/.test(tagged===undefined?clause:text))return '';
 const day=date.exec(text),first=day??clock.exec(text);
 if(!first||tagged!==undefined&&first.index>3)return '';
 if(!day)return first[0]+(zone.exec(text.slice(first.index+first[0].length))?.[0]??'');
 const [d,m,y=2000]=day[0].split(/\D+/).filter(Boolean).reverse().map(Number);
 if(!d||!m||m>12||d>new Date(Date.UTC(y,m,0)).getUTCDate())return '';
 const rest=text.slice(day.index+day[0].length),prefix=/^[ T]*/.exec(rest)![0];
 const tail=rest.slice(prefix.length),time=clock.exec(tail);
 if(time?.index!==0)return /^\d+[:：]/.test(tail)?'':day[0];
 return day[0]+prefix+time[0]+(zone.exec(tail.slice(time[0].length))?.[0]??'');
}

function timeKey(value:string){
 return value.replace(/年|月|\//g,'-').replace(/日/g,'').replace(/：/g,':').replace(/(\d)T(\d)/,'$1 $2')
  .replace(/(\d:\d\d):00(?=$| )/,'$1').replace(/\b0(?=\d\b)/g,'').trim();
}

// The model may point to a short quote. Only a literal match in the original
// clause can add evidence, and an unrelated date is never an incident time.
function fact(kind:'发生环境'|'发生时间',sources:Source[],quote:string|undefined,stale:boolean){
 const env=kind==='发生环境',found=new Map<string,string>();
 for(const {name,text} of sources){
  let previous='';
  for(const part of text.split(/[\r\n，,。；;|【]|(?<! ) +(?=(?:[\u4e00-\u9fff]{0,6}(?:时间|环境|版本|步骤|描述))[：:=为])/)){
   const clause=part.trim();
   const context=previous+clause;
   previous=clause;
   if(!clause||/未复现|未发生|未出现|未报错|无异常|并非|不是|未在|无法确定/.test(clause)||/另一次|不同批次/.test(context))continue;
   const hint=quote&&clause.includes(quote)&&symptom.test(clause)?quote:'';
   let value='';
   if(env){
    const tagged=/(?:发生环境|复现环境|问题环境|故障环境|运行环境|^环境)\s*[：:=】为是]\s*([\p{L}\d_.-]+(?: +\d+(?:\.\d+)*)?)/u.exec(clause)?.[1];
    value=tagged||environment.exec(hint)?.[0]||'';
    if(!value||/V\d{3}R\d|R\d+C\d+|[＠@]|:\/\//i.test(clause)||placeholder.test(value)||!/[\p{L}]/u.test(value)||/^(?:版本|时间|问题描述|复现步骤|发生时间|实际结果|预期结果|请填写|V?\d|R\d)/i.test(value))continue;
   }else value=occurrence(clause,hint);
   if(!value||value.length>60||!safe(value))continue;
   if(name==='评论'&&/更正|纠正|勘误|以此为准/.test(context))found.clear();
   const key=env?value.toLowerCase().replace(/环境$/,''):timeKey(value);
   if(!env){
    // A comment may repeat just the clock time from a full date and time.
    if([...found.keys()].some(other=>other.endsWith(' '+key)||other.startsWith(key+' ')))continue;
    for(const other of found.keys())if(key.endsWith(' '+other)||key.startsWith(other+' '))found.delete(other);
   }
   if(found.size<2&&!found.has(key))found.set(key,name+' · '+value);
  }
 }
 if(found.size>1)return item('待核实',[...found.values()].slice(0,2).join('，')+'，请核实实际'+kind+'。');
 if(found.size)return item('已提供',[...found.values()][0]!);
 if(stale)return item('待核实','详情未更新，暂时无法核实'+kind+'。');
 return item('未提供',env?'未找到明确的故障环境。':'未找到与故障发生直接相关的日期或时刻。');
}

function circumstances(kind:'复现条件'|'影响范围',sources:Source[],values?:string[]){
 const evidence=new Set<string>();
 for(const quote of values??[]){
  const source=sources.find(s=>s.text.includes(quote));
  const content=quote.replace(/^(?:【?(?:复现条件|复现步骤|触发条件|操作步骤|影响范围|影响对象)[】：:为\s]*)/,'').replace(/[。；，、\s]+$/,'');
  if(source&&content&&!placeholder.test(content))evidence.add(source.name+' · '+quote);
 }
 if(evidence.size)return item('已提供',[...evidence].join('；'));
 if(values===undefined)return item('未评估','尚未核实'+kind+'。');
 if(values.length)return item('待核实','无法从原文核实'+kind+'。');
 return item('未提供',kind==='复现条件'?'没有明确的操作步骤、触发条件或出现频率。':'未说明哪些用户、设备或业务受到影响。');
}

// Show both sides of a possible mismatch. Never present a generated claim as a quotation.
function discrepancies(sources:Source[],pairs:z.infer<typeof conflict>[]){
 const verified=new Map<z.infer<typeof conflict>['涉及'],string>();
 const surrounding=(s:Source,quote:string)=>{
  const start=s.text.indexOf(quote);
  return s.text.slice(0,start).split(/[。；\n]/).at(-1)!.slice(-36)+quote;
 };
 for(const {涉及,依据一:a,依据二:b} of pairs){
  if(a.includes(b)||b.includes(a)||placeholder.test(a)||placeholder.test(b))continue;
  const first=sources.find(s=>s.text.includes(a)),second=sources.find(s=>s.text.includes(b));
  if(!first||!second)continue;
  const left=surrounding(first,a),right=surrounding(second,b);
  if([left,right].some(s=>/更正|纠正|勘误|写错|以此为准|另一次|不同环境|不同批次|预期|期望/.test(s)))continue;
  const differ=(pattern:RegExp)=>{
   const x=pattern.exec(left)?.[0],y=pattern.exec(right)?.[0];
   return x&&y&&x!==y;
  };
  if(涉及!=='发生时间'&&(differ(date)||differ(clock))||涉及!=='发生环境'&&differ(environment))continue;
  verified.set(涉及,涉及+' · '+first.name+'“'+a+'”，'+second.name+'“'+b+'”。');
 }
 return verified;
}

function writing(title:string,detail:string,overall:boolean,review?:z.infer<typeof clarity>){
 const source=overall?'问题描述':'详情文本';
 const text=(overall?title+' ':'')+detail;
 if(!text.trim())return item('未提供',overall?'标题和详情均无文字。':'详细描述中没有正文文字。');
 const content=text.replace(/(?:问题描述|问题现象|详细描述|复现步骤|操作步骤|实际结果|预期结果|发生时间|发生环境|前置条件|如图所示|[详参]?见(?:附图|图|截图|附件)|如下图|如图|待补充|待填写|请填写|暂无|[\s【】：:，。、;；*_-])/g,'');
 if(!content||placeholder.test(content))return item('不清晰',source+'只有模板、占位内容或图片指引。');
 if(/�|锟斤拷|\?{3,}|ï¿½/.test(text)&&(!overall||!title.trim()))return item('不清晰',source+'中有疑似乱码，请核对原文。');
 if(/^(?:有点问题|有问题|优化一下|有异常|待确认)$/.test(content))return item('不清晰',source+'没有说明受影响的对象或具体困难。');
 if(review)return item(review.状态,review.说明);
 if(symptom.test(text))return item('部分清晰',source+'提到了异常现象，具体操作和影响仍需核实。');
 return item('未评估',source+'有文字，尚未评估是否足以理解诉求。');
}

function pictures(hasScreenshots:boolean|undefined,images:Images|undefined,stale:boolean){
 if(stale)return item('未评估','详情未更新，无法核实当前截图。');
 let index=0;
 const items:ScreenshotItem[]=images?.items?.length?images.items:images?.notes.map(()=>({state:'recognized' as const}))??[];
 const states=items.map(s=>{
  if(s.state==='skipped')return '已跳过';
  if(s.state==='failed')return /下载|无权读取|截图响应/.test(s.reason??'')?'下载失败':'识别失败';
  const note=images?.notes[index++]??'';
  const match=/^\s*清晰度\s*[:：]\s*(清晰|部分清晰|不清晰|无法判断)(?=$|[\s，,。；;、])/.exec(note);
  return match?.[1]??'未评估';
 });
 if(!states.length){
  if(images&&/失败|跳过/.test(images.status))return item('未识别','截图未成功识别，无法据此判断清晰度。');
  if(hasScreenshots===false||images?.status==='无截图')return item('未提供','详细描述中没有截图。');
  return item('未评估',hasScreenshots?'详情含有截图，尚无视觉识别结果。':'没有可用的截图识别记录。');
 }
 const list=states.slice(0,6).map((s,i)=>'图 '+(i+1)+' '+s).join('，')+(states.length>6?'，共 '+states.length+' 项':'');
 const known=states.filter(s=>s==='清晰'||s==='部分清晰'||s==='不清晰');
 if(!index)return item('未识别',list+'。未能识别画面，无法判断清晰度。');
 if(!known.length&&states.includes('未评估'))return item('未评估',list+'。已有摘要未注明清晰度。');
 if(known.includes('部分清晰')||new Set(known).size>1)return item('部分清晰',list);
 if(known.length!==states.length)return item('无法判断',list+'。无法判断全部截图的清晰度。');
 return item(known[0]==='清晰'?'清晰':'不清晰',list);
}

export function assessInformation(input:Input,images:Images|undefined,raw?:unknown){
 const review=feedback.safeParse(raw).data;
 const stale=!!input.warnings?.includes('详情未更新');
 const sources=[{name:'标题',text:input.title},{name:'详情',text:stale?'':input.detail}];
 if(!stale)sources.push(...(images?.notes??[]).map(text=>({name:'截图摘要',text})));
 sources.push({name:'评论',text:input.comments??''});
 const 发生环境=fact('发生环境',sources,review?.发生环境,stale);
 const times=input.localTime?[{name:'本地填写',text:'发生时间：'+input.localTime},...sources]:sources;
 const 发生时间=fact('发生时间',times,review?.发生时间,stale);
 const 问题描述=writing(input.title,stale?'':input.detail,true,stale?undefined:review?.问题描述);
 const 复现条件=circumstances('复现条件',sources,stale?undefined:review?.复现条件);
 const 影响范围=circumstances('影响范围',sources,stale?undefined:review?.影响范围);
 const 详情文本=stale?item('未评估','详情未更新，需重新抓取后核实。'):writing('',input.detail,false,review?.详情文本);
 const 详情截图=pictures(input.hasScreenshots,images,stale);
 const fields={发生环境,发生时间,问题描述,复现条件,影响范围,详情文本,详情截图};
 const conflicts=discrepancies(sources,stale?[]:review?.资料矛盾??[]);
 for(const name of conflicts.keys())fields[name]=item('待核实','相关记录的说法不一致，请核对下方两处依据。');
 const tips=new Set<string>();
 if(stale)tips.add('请重新抓取问题单，核实最新详情。');
 const unclear=['部分清晰','不清晰'].includes(详情截图.状态);
 for(const tip of review?.建议补充??[]){
  if(stale||/截图|图片|附图/.test(tip)&&!unclear||/环境/.test(tip)&&fields.发生环境.状态==='已提供'||/时间|日期/.test(tip)&&fields.发生时间.状态==='已提供')continue;
  tips.add(tip);
 }
 const covered=(topic:RegExp)=>[...tips].some(tip=>topic.test(tip));
 if((问题描述.状态==='未提供'||问题描述.状态==='不清晰')&&!covered(/操作|结果|现象|步骤/))
  tips.add('请说明执行的操作、实际现象和预期结果。');
 else if(详情文本.状态==='不清晰'&&!covered(/详情|步骤|原文/))tips.add('请用可读文字补充详情中的关键步骤或提示原文。');
 if(unclear&&!covered(/截图|图片|原图|转录|原文/))tips.add('请转录截图中看不清的关键信息，或提供清晰原图。');
 if(!stale&&symptom.test(input.title+input.detail)){
  if(发生环境.状态!=='已提供'&&!covered(/环境|部署|现网/))tips.add('请确认问题发生时所用的环境。');
  if(发生时间.状态!=='已提供'&&!covered(/时间|日期|几点|何时|时刻|哪天|哪一天/))tips.add('请确认问题发生的日期和大致时刻。');
 }
 return {...fields,资料矛盾:[...conflicts.values()],建议补充:[...tips].slice(0,4)};
}
