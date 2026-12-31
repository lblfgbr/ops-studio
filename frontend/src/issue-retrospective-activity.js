import {icon,safe} from './issue-retrospective-controls.js';

const filters=['全部','代码','日志','MR','Skill'];
const glyphs={代码:'code',日志:'document',MR:'merge',Skill:'book',复盘:'spark',阶段:'again'};
const time=at=>new Date(at).toTimeString().slice(0,8);

// One panel belongs to one generation. Snapshots contain the full ordered prefix
// so resuming the same run does not require a second stream or a local timer.
export function showActivity(panel,activity,archived=false){
 const doc=panel.ownerDocument,inputs=panel.querySelector('.rv-inputs'),caption=panel.querySelector('.rv-caption');
 const layout=doc.createElement('div');
 layout.className='rv-live';
 layout.innerHTML=`<section class="rv-feed" aria-label="复盘执行记录">
  <div class="rv-feed-top">
   <button type="button" data-view="events" aria-pressed="true">${icon('spark')}AI 执行详情</button>
   <button type="button" data-view="stages" aria-pressed="false">阶段记录</button>
   <button type="button" data-view="wide" aria-expanded="false">${icon('expand')}展开</button>
  </div>
  <div class="rv-feed-filters" role="group" aria-label="筛选操作">${filters.map(name=>`<button type="button" data-filter="${name}" aria-pressed="${name==='全部'}">${name}<small>0</small></button>`).join('')}</div>
  <div class="rv-feed-body"><div class="rv-feed-scroll" role="log" aria-live="off" aria-label="复盘操作记录" tabindex="0"></div></div>
  <div class="rv-feed-foot"><span></span><button type="button" data-view="follow"></button></div>
 </section>`;
 panel.append(layout);layout.append(inputs);
 const find=s=>layout.querySelector(s);
 const box=find('.rv-feed-scroll'),filter=find('.rv-feed-filters'),foot=find('.rv-feed-foot span'),follow=find('[data-view=follow]');
 const actions=[],stages=[];
 const empty=doc.createElement('p');
 empty.className='rv-feed-empty';
 let kind='全部',byStage=false,auto=!archived,cursor=0;
 const matches=row=>kind==='全部'||row.kind===kind;
 function footer(){
  foot.toggleAttribute('data-live',!archived);
  foot.textContent=(archived?'已完成':'实时更新')+' · '+actions.length+' 条记录';
  follow.hidden=byStage;
  follow.innerHTML=archived?icon('up')+'回到开头':auto?icon('pause')+'暂停跟随':icon('down')+'跟随最新';
 }
 function pause(){
  if(auto&&!byStage){auto=false;footer();}
 }
 const edge=()=>box.toggleAttribute('data-above',box.scrollTop>5);
 function latest(){
  if(auto&&!byStage)box.scrollTop=box.scrollHeight;
  edge();
 }
 function makeRow(event){
  const {at,kind,title,summary,detail}=event;
  const expandable=kind==='阶段'||!!detail;
  const node=doc.createElement(expandable?'details':'div');
  const tag=expandable?'summary':'div';
  node.className='rv-feed-row';
  node.innerHTML=`<${tag} class="rv-feed-line"><span class="rv-feed-icon" data-type="${safe(kind)}">${icon(event.icon||glyphs[kind])}</span>
   <span><b>${safe(title)}</b><small>${safe(summary)}</small></span>
   <time>${time(at)}</time>${expandable?icon('down'):''}</${tag}>`;
  if(expandable){
   const extra=doc.createElement('div');
   extra.className='rv-feed-extra';extra.textContent=detail||'';
   node.append(extra);
   node.ontoggle=()=>{if(node.open)pause();};
  }
  return {node,kind,summary};
 }
 function stageStatus(stage,done){
  const {node,summary}=stage;
  node.querySelector('.rv-feed-icon').innerHTML=icon(done?'check':'again');
  node.querySelector('small').textContent=(done?'已完成':'进行中')+(summary?' · '+summary:'');
  node.querySelector('.rv-feed-extra').textContent=stage.lines.join('\n')||(done?'本阶段没有单独的操作记录。':'正在处理');
 }
 function append(event){
  if(!event||!Object.hasOwn(glyphs,event.kind)||!Number.isFinite(event.at)||typeof event.title!=='string')return;
  const stage=stages.at(-1);
  const row=makeRow(event);
  if(event.kind==='阶段'){
   if(stage)stageStatus(stage,true);
   row.lines=event.detail?[event.detail]:[];
   stages.push(row);
   if(!archived)caption.textContent=event.title+(event.summary?' · '+event.summary:'');
   if(byStage)box.append(row.node);
  }else{
   actions.push(row);
   if(stage)stage.lines.push(time(event.at)+'   '+event.title);
   if(!byStage&&matches(row))box.append(row.node);
  }
 }
 function refresh(){
  if(!box.childElementCount){
   empty.textContent=byStage?'暂无阶段记录':!archived&&!cursor?'正在读取执行记录…':'暂无'+(kind==='全部'?'':kind)+'操作记录';
   box.append(empty);
  }
  footer();latest();
 }
 function update(events){
  if(!Array.isArray(events)||events.length<=cursor)return;
  empty.remove();
  // Use position rather than timestamp: multiple reads can finish in the same millisecond.
  for(;cursor<events.length;cursor++)append(events[cursor]);
  if(stages.length)stageStatus(stages.at(-1),archived);
  for(const b of filter.children)b.querySelector('small').textContent=b.dataset.filter==='全部'?actions.length:
   actions.filter(row=>row.kind===b.dataset.filter).length;
  refresh();
 }
 box.addEventListener('scroll',()=>{
  edge();
  if(box.scrollHeight-box.scrollTop-box.clientHeight>8)pause();
 });
 layout.onclick=e=>{
  const b=e.target.closest('button');
  if(!b)return;
  const {view,filter:choice}=b.dataset;
  if(view==='wide'){
   const wide=layout.toggleAttribute('data-wide');
   b.setAttribute('aria-expanded',String(wide));
   b.innerHTML=icon(wide?'collapse':'expand')+(wide?'收起':'展开');
   latest();return;
  }
  if(view==='follow'){
   if(archived){box.scrollTop=0;return;}
   auto=!auto;footer();latest();return;
  }
  if(choice){
   kind=choice;
   for(const item of filter.children)item.setAttribute('aria-pressed',String(item===b));
  }else{
   byStage=view==='stages';
   filter.hidden=byStage;
   find('[data-view=events]').setAttribute('aria-pressed',String(!byStage));
   find('[data-view=stages]').setAttribute('aria-pressed',String(byStage));
  }
  const rows=byStage?stages:actions.filter(matches);
  box.replaceChildren(...rows.map(row=>row.node));
  box.scrollTop=0;refresh();
 };
 if(archived)caption.textContent='可筛选或展开记录，查看本轮使用的资料。';
 if(activity.events?.length)update(activity.events);
 else refresh();
 return update;
}
