// Work in management-plane wall time. UTC arithmetic keeps the browser's timezone out of the calculation.
export function incidentWindows(title,detail,occurredAt,local=false){
 const found=new Map();
 const date='(?:20\\d{2})[-/.年]\\d{1,2}[-/.月]\\d{1,2}日?';
 const clock='\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\.\\d{1,6})?';
 const point=date+'[ T]+'+clock;
 const label='(?:问题|故障|异常|告警|现象)(?:首次|发生|出现|复现|发现)?(?:时间段|时间范围|时间|时刻)|(?:发生|出现|复现|重现|出错|报错|操作|发现|日志采集|日志)(?:时间段|时间范围|时间|时刻)';
 const event='(?:问题|故障|异常|告警|现象)(?:发生|出现|复现)(?:于|在)';
 const following=new RegExp('^\\s*(?:[,，、]|或(?:者)?)\\s*('+point+'|'+clock+')(?![\\d:.])','i');
 const pattern=new RegExp('('+label+'|'+event+')\\s*[】\\]）)]?\\s*[:=]?\\s*(?:为|是)?\\s*('+point+')(?![\\d:.])(?:\\s*(?:至|到|~|—|–|->|-)\\s*('+point+'|'+clock+')(?![\\d:.]))?','gi');
 const format=t=>new Date(t).toISOString().slice(0,19);
 function parse(value,day){
  const parts=value.split('.')[0];
  const dayTime=value.match(/^(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?[ T]+(.*)$/i);
  const ymd=dayTime?dayTime.slice(1,4).map(Number):day;
  if(!ymd)return;
  const [year,month,dayOfMonth]=ymd;
  const [hour,minute,second=0]=(dayTime?dayTime[4].split('.')[0]:parts).split(':').map(Number);
  if(hour>23||minute>59||second>59)return;
  const valueMs=Date.UTC(year,month-1,dayOfMonth,hour,minute,second);
  const actual=new Date(valueMs);
  if(actual.getUTCFullYear()!==year||actual.getUTCMonth()!==month-1||actual.getUTCDate()!==dayOfMonth)return;
  return {valueMs,ymd};
 }
 for(const [source,raw] of [[local?'本地填写':'DTS 字段',occurredAt?'问题发生时间 '+occurredAt:''],['问题描述',detail],['问题标题',title]]){
  const text=String(raw||'').slice(0,8000).replace(/日(?=\d)/g,'日 ').replace(/：/g,':').replace(/～/g,'~').replace(/\s+/g,' ');
  for(const m of text.matchAll(pattern)){
   let rest=text.slice(m.index+m[0].length);
   const start=parse(m[2]);
   if(!start)continue;
   const end=m[3]?parse(m[3],start.ymd):null;
   if(m[3]&&(!end||end.valueMs<=start.valueMs))continue;
   // A single field can list several occurrences. Never silently pick its first time.
   const occurrences=[start];
   let next;
   while((next=rest.match(following))){
    const value=parse(next[1],occurrences.at(-1).ymd);
    if(!value||end)break;
    occurrences.push(value);
    rest=rest.slice(next[0].length);
   }
   if(next||/^\s*(?:Z\b|UTC|GMT|[+-]\d{2}:?\d{2}\b|至|到|~|—|–|->|-\s*\d)/i.test(rest))continue;
   const hour=60*60*1000;
   for(const {valueMs} of occurrences){
    const from=format(end?valueMs:valueMs-hour);
    const to=format(end?end.valueMs:valueMs+hour);
    const time=format(valueMs).replace('T',' ')+(end?' 至 '+to.replace('T',' '):'');
    const key=from+'/'+to;
    if(!found.has(key))found.set(key,{from,to,source,label:m[1],time,range:!!end});
   }
  }
 }
 return [...found.values()];
}
