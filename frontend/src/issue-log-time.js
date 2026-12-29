// These are management-plane wall times. UTC is only used for calendar arithmetic.
const dayMs=86400000;
const pad=n=>String(n).padStart(2,'0');
const millis=stamp=>Date.parse(stamp+'Z');
const format=ms=>new Date(ms).toISOString().slice(0,19);
const display=stamp=>stamp.replace('T',' ');

function parseTime(raw,day){
 const match=raw.trim().replace(/：/g,':').match(/^(?:(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?[ T]+)?(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?$/);
 if(!match)return '';
 if(match[1])day=match[1]+'-'+pad(match[2])+'-'+pad(match[3]);
 if(!day)return '';
 const stamp=day+'T'+pad(match[4])+':'+match[5]+':'+(match[6]||'00');
 const ms=millis(stamp);
 return Number.isFinite(ms)&&format(ms)===stamp?stamp:'';
}

function duration(from,to){
 if(!from||!to)return '';
 let seconds=(millis(to)-millis(from))/1000;
 if(seconds<=0)return '结束时间须晚于开始时间';
 const parts=[];
 for(const [unit,label] of [[86400,'天'],[3600,'小时'],[60,'分钟'],[1,'秒']]){
  const n=Math.floor(seconds/unit);
  if(n)parts.push(n+' '+label);
  seconds%=unit;
 }
 return (from.slice(0,10)===to.slice(0,10)?'':'跨天 · ')+'共 '+parts.join(' ');
}

function timeInput(name,label){
 return `<div>
  <span class="rw-label">${label}</span>
  <div class="rw-box">
   <input type="text" aria-label="${label}" data-evidence="${name}" data-rw-edit="${name}" autocomplete="off" spellcheck="false" placeholder="年-月-日 时:分:秒">
   <button type="button" data-rw-open="${name}" aria-expanded="false" aria-label="选择${label}" title="选择${label}">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M7 3v4m10-4v4M7 14h2m3 0h2m-7 3h2"/></svg>
   </button>
  </div>
 </div>`;
}
function clockColumn(unit,index){
 const buttons=Array.from({length:index?60:24},(_,n)=>
  `<button type="button" tabindex="-1" aria-label="${n}${unit}" aria-pressed="false" data-rw-part="${index}" data-rw-value="${pad(n)}">${pad(n)}</button>`);
 return `<div class="rw-unit"><span>${unit}</span><div class="rw-values">${buttons.join('')}</div></div>`;
}
function panelMarkup(){
 return `<div class="rw-tabs"><button type="button" data-rw-page="date">日期</button><button type="button" data-rw-page="time">时间</button></div>
  <div class="rw-main">
   <div class="rw-calendar">
    <div class="rw-month"><button type="button" data-rw-month="-1" aria-label="上个月">‹</button><b></b><button type="button" data-rw-month="1" aria-label="下个月">›</button></div>
    <div class="rw-days">${[...'一二三四五六日'].map(d=>'<span>'+d+'</span>').join('')}${'<button type="button"></button>'.repeat(42)}</div>
   </div>
   <div class="rw-clock">${['时','分','秒'].map(clockColumn).join('')}</div>
  </div>
  <div class="rw-actions"><button type="button" data-rw-step="-5">−5 分钟</button><button type="button" data-rw-step="5">+5 分钟</button>
   <button type="button" data-rw-step="1440">+1 天</button><button type="button" class="rw-done" data-rw-done>完成</button>
  </div>`;
}

// Keep draft text and focus local to this ticket, including in the batch form.
// Only canonical values reach the collector. A partial edit clears the old value.
export function mountLogTime(root,{fields,candidate,multiple,esc,icon,onChange}){
 root.innerHTML=`<div class="rw-info"><div class="rw-source"></div><div class="rw-options" role="group"></div></div>
  <div class="rw-pair">${timeInput('osmuFrom','开始时间')}${timeInput('osmuTo','结束时间')}</div>
  <div class="rw-meta"><span>24 小时制，可输入时间或粘贴整段</span><span class="rw-length" role="status"></span></div>
  <div class="rw-panel" role="group" hidden></div>`;
 const find=selector=>root.querySelector(selector);
 const from=find('[data-rw-edit=osmuFrom]'),to=find('[data-rw-edit=osmuTo]');
 const panel=find('.rw-panel'),length=find('.rw-length'),options=find('.rw-options');
 const doc=root.ownerDocument;
 let active,saved,stamp,month,center;

 function set(input,value){
  input.value=display(value);
  input.dataset.day=value.slice(0,10);
 }
 function sync(typing){
  let invalid=false;
  const [start,end]=[from,to].map(input=>{
   const value=parseTime(input.value,input.dataset.day);
   if(value)input.dataset.day=value.slice(0,10);
   const bad=!value&&!!input.value.trim()&&input!==typing;
   input.setAttribute('aria-invalid',String(bad));
   if(bad)invalid=true;
   return value;
  });
  const error=invalid||!!(start&&end&&start>=end);
  length.setAttribute('role',error?'alert':'status');
  length.toggleAttribute('data-error',error);
  length.textContent=invalid?'请核对日期和时间，例如 2026-12-15 14:35:00':duration(start,end);
  for(const button of options.querySelectorAll('[data-rw-range]')){
   const delta=Number(button.dataset.rwRange)*60000;
   button.setAttribute('aria-pressed',String(millis(start)===center-delta&&millis(end)===center+delta));
  }
  if(start!==fields.osmuFrom||end!==fields.osmuTo)onChange(start,end);
 }
 function reset(chosen){
  close();
  candidate=chosen;
  center=chosen&&!chosen.range?millis(chosen.time.replace(' ','T')):null;
  const hint=multiple?'请选择单据中的故障时间，或手动填写起止时间。':'未识别到故障时间，请填写起止时间或选择最近时段。';
  find('.rw-source').innerHTML=(icon?.('clock')||'')+(chosen?
   `<span>${chosen.range?'原始时段':'故障时间'}</span><strong>${esc(chosen.time)}</strong><small>来自${esc(chosen.source)}</small>`:hint);
  options.hidden=!chosen;
  options.setAttribute('aria-label',chosen?.range?'原始采集时段':'故障前后各采集');
  options.innerHTML=!chosen?'':chosen.range?'<button type="button" data-rw-reset>恢复原时段</button>':
   '<span>故障前后各</span>'+[5,15,30,60].map(n=>`<button type="button" data-rw-range="${n}">${n===60?'1 小时':n+' 分钟'}</button>`).join('');
  set(from,fields.osmuFrom);set(to,fields.osmuTo);
  sync();
 }
 function calendar(){
  const date=new Date(month+'-01T00:00:00Z');
  const first=date.getTime()-(date.getUTCDay()+6)%7*dayMs;
  const a=fields.osmuFrom.slice(0,10),b=fields.osmuTo.slice(0,10);
  find('.rw-month b').textContent=date.getUTCFullYear()+' 年 '+(date.getUTCMonth()+1)+' 月';
  panel.querySelectorAll('.rw-days button').forEach((button,i)=>{
   const day=format(first+i*dayMs).slice(0,10);
   const selected=stamp.startsWith(day);
   button.className=selected?'':a&&b&&day>=a&&day<=b?'rw-in':day.startsWith(month)?'':'rw-out';
   button.tabIndex=selected||(!stamp.startsWith(month)&&day===month+'-01')?0:-1;
   button.setAttribute('aria-pressed',String(selected));
   button.setAttribute('aria-label',day);
   button.dataset.rwDay=day;
   button.textContent=String(Number(day.slice(8)));
  });
 }
 function refresh(value,scroll=true){
  stamp=value;
  month=stamp.slice(0,7);
  calendar();
  panel.querySelectorAll('.rw-values').forEach((list,i)=>{
   const n=Number(stamp.slice(11+i*3,13+i*3));
   const old=list.querySelector('[aria-pressed=true]');
   if(old){old.setAttribute('aria-pressed','false');old.tabIndex=-1;}
   const target=list.children[n];
   target.tabIndex=0;target.setAttribute('aria-pressed','true');
   if(scroll)list.scrollTop=target.offsetHeight*n-(list.clientHeight-target.offsetHeight)/2;
  });
 }
 function page(name){
  panel.dataset.page=name;
  for(const btn of panel.querySelectorAll('[data-rw-page]'))btn.setAttribute('aria-pressed',String(btn.dataset.rwPage===name));
 }
 function outside(e){
  if(!root.contains(e.target))close();
 }
 function close(){
  if(!active)return;
  doc.removeEventListener('pointerdown',outside,true);
  panel.hidden=true;
  active.nextElementSibling.setAttribute('aria-expanded','false');
  active=undefined;
 }
 function open(input){
  if(active===input)return;
  close();
  active=input;saved=input.value;
  doc.addEventListener('pointerdown',outside,true);
  if(!panel.children.length)panel.innerHTML=panelMarkup();
  active.nextElementSibling.setAttribute('aria-expanded','true');
  panel.setAttribute('aria-label','选择'+input.getAttribute('aria-label'));
  find('[data-rw-step="1440"]').hidden=active!==to;
  panel.hidden=false;page('time');
  // With no incident, show a starting point without committing it on open.
  refresh(fields[active.dataset.rwEdit]||fields.osmuFrom||fields.osmuTo||format(center??Date.now()+8*3600000));
  doc.defaultView.requestAnimationFrame?.(()=>{
   if(active&&panel.isConnected)panel.scrollIntoView?.({block:'nearest',inline:'nearest'});
  });
 }
 function apply(input,value,scroll=true){
  if(!parseTime(value))return;
  set(input,value);sync();
  if(input===active)refresh(value,scroll);
 }
 reset(candidate);

 function edit(input,typing){
  if(!input.dataset.rwEdit)return;
  const value=parseTime(input.value,input.dataset.day);
  if(value&&!typing)set(input,value);
  sync(typing?input:null);
  // Blurring into a scrolled clock column must not move the button under the pointer.
  if(value&&active===input&&value!==stamp)refresh(value);
 }
 root.oninput=e=>edit(e.target,true);
 root.onchange=e=>edit(e.target,false);
 root.addEventListener('focusin',e=>{
  const input=e.target;
  if(!input.dataset.rwEdit)return;
  if(input!==active)close();
  input.dataset.day=(fields[input.dataset.rwEdit]||fields.osmuFrom||fields.osmuTo||input.dataset.day||'').slice(0,10);
 });
 root.addEventListener('focusout',e=>{
  if(!root.isConnected)return;
  edit(e.target,false);
  if(e.relatedTarget&&!root.contains(e.relatedTarget))close();
 });
 root.onpaste=e=>{
  const input=e.target;
  if(!input.dataset.rwEdit)return;
  const raw=e.clipboardData?.getData('text/plain')?.trim();
  if(!raw)return;
  const parts=raw.split(/(?:至|到|~|～|—|→|\s+-\s+|\r?\n)/);
  const start=parseTime(parts[0],input.dataset.day);
  if(!start||parts.length>2)return;
  if(parts.length===2){
   const end=parseTime(parts[1],start.slice(0,10));
   if(!end)return;
   set(from,start);set(to,end);
  }else set(input,start);
  e.preventDefault();sync();close();
 };
 root.onkeydown=e=>{
  if(e.isComposing)return;
  const el=e.target;
  if(e.key==='Escape'&&active){
   e.preventDefault();e.stopPropagation();
   const input=active;
   input.value=saved;
   close();sync();input.focus({preventScroll:true});
  }else if(el.dataset.rwEdit&&e.key==='Enter'){
   e.preventDefault();e.stopPropagation();edit(el,false);close();
  }else if(el.dataset.rwEdit&&e.key==='ArrowDown'&&e.altKey){
   e.preventDefault();open(el);
  }else if(el.dataset.rwEdit&&['ArrowUp','ArrowDown'].includes(e.key)){
   const value=parseTime(el.value,el.dataset.day);
   if(!value)return;
   e.preventDefault();
   const at=el.selectionStart;
   const [i,n,step]=at<11?[0,10,86400]:at<14?[11,13,3600]:at<17?[14,16,60]:[17,19,1];
   apply(el,format(millis(value)+(e.key==='ArrowUp'?1:-1)*step*1000));
   el.setSelectionRange(i,n);
  }else if(active&&el.hasAttribute('data-rw-part')&&['ArrowUp','ArrowDown'].includes(e.key)){
   e.preventDefault();
   const next=e.key==='ArrowUp'?el.previousElementSibling:el.nextElementSibling;
   if(next){next.click();next.focus();}
  }else if(active&&el.dataset.rwDay&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){
   e.preventDefault();
   const days={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[e.key];
   const next=millis(el.dataset.rwDay+'T'+stamp.slice(11))+days*dayMs;
   apply(active,format(next));
   find('.rw-days [aria-pressed=true]')?.focus({preventScroll:true});
  }
 };
 root.onclick=e=>{
  const el=e.target.closest('button,[data-rw-edit]');
  if(!el)return;
  const data=el.dataset;
  if(data.rwEdit)return open(el);
  if(data.rwOpen){
   const input=el.previousElementSibling;
   return input===active?close():open(input);
  }
  if(data.rwRange||el.hasAttribute('data-rw-reset')){
   const delta=Number(data.rwRange)*60000;
   close();
   set(from,data.rwRange?format(center-delta):candidate.from);
   set(to,data.rwRange?format(center+delta):candidate.to);
   sync();return;
  }
  if(!active)return;
  if(data.rwPage){
   page(data.rwPage);
   if(data.rwPage==='time')refresh(stamp);
  }else if(data.rwMonth){
   const date=new Date(month+'-01T00:00:00Z');
   date.setUTCMonth(date.getUTCMonth()+Number(data.rwMonth));
   if(date.getUTCFullYear()<1||date.getUTCFullYear()>9999)return;
   month=format(date.getTime()).slice(0,7);calendar();
  }else if(el.hasAttribute('data-rw-done')){
   if(!active.value.trim())apply(active,stamp);
   const input=active;
   close();input.focus({preventScroll:true});
  }else if(data.rwDay){
   apply(active,data.rwDay+stamp.slice(10),false);
  }else if(data.rwStep){
   apply(active,format(millis(stamp)+Number(data.rwStep)*60000));
  }else if(data.rwPart!==undefined){
   const i=11+Number(data.rwPart)*3;
   apply(active,stamp.slice(0,i)+data.rwValue+stamp.slice(i+2),false);
  }
 };
 return {reset,close};
}
