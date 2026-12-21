// The copy and both readers use the same immutable, versioned preview.
// Keep interaction state out of that snapshot and separate for each reader.
const readers=new WeakMap();
function reader(data,place){
 if(!readers.has(data))readers.set(data,new Map());
 const views=readers.get(data);
 if(!views.has(place))views.set(place,{open:new Set([4]),scene:0,state:0,file:0,after:new Set(),cases:new Map()});
 return views.get(place);
}
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=n=>String(n).padStart(2,'0');
const testId=n=>'T'+number(n);
const labels={code:'业务代码',test:'单元测试',doc:'文档',other:'其他'};
const missing='本版未提供这部分设计。';

function codeReview(data,changes,checks){
 const groups=[],mapped=new Map();
 const files=data.files.map((file,i)=>{
  const kind=Object.hasOwn(labels,file.kind)?file.kind:'other';
  const notes=[file.redacted?'已隐藏敏感内容。':'',file.truncated?'差异预览已截断。':'',
   !file.hunks.length?'没有可展示的代码片段。':''].filter(Boolean);
  const hunks=file.hunks.map((h,j)=>{
   // An edit can span multiple hunks, and several edits may share a hunk.
   // Render each description once and reference it from later hunks.
   const relevant=changes.filter(c=>h.edits.includes(c.edit));
   const details=relevant.filter(c=>!mapped.has(c));
   const refs=[...new Set(relevant.map(c=>mapped.get(c)).filter(Boolean))];
   for(const c of details)mapped.set(c,(i+1)+'.'+(j+1));
   const tests=[...new Set(relevant.flatMap(c=>c.tests))].filter(n=>Number.isInteger(n)&&checks[n-1]);
   const removed=h.lines.some(line=>line.startsWith('-'));
   const added=h.lines.some(line=>line.startsWith('+'));
   const old='原第 '+h.oldStart+' 行',next='拟改后第 '+h.newStart+' 行';
   const caption=file.fresh?'新增文件 · '+next:h.truncated||removed&&added?old+' · '+next:
    removed?'删除 · '+old:'插入 · '+next;
   return {caption:caption+(h.truncated?' · 节选':''),refs,details,lines:h.lines,tests,truncated:h.truncated};
  });
  return {kind,path:file.path,notes,hunks};
 });
 for(const [kind,label] of Object.entries(labels)){
  const subset=files.filter(f=>f.kind===kind);
  if(subset.length)groups.push({kind,label,count:subset.reduce((n,f)=>n+f.hunks.length,0)});
 }
 const base=[data.repo,data.baseSha?.slice(0,9)].filter(Boolean).join(' @ ');
 return {files,groups,checks,base,extra:changes.filter(c=>!mapped.has(c))};
}

function chapters(data){
 const {boundary,verification=[],options=[],scope,rules=[],scenarios=[],steps=[],flow,exceptions=[],
  checks=[],release,monitor,rollback,changes=[]}=data.design??{};
 const cases=checks.map(([name,setup,result],i)=>[testId(i+1)+' · '+name,setup,result]);
 const review=codeReview(data,changes,cases);
 const count=(items,label)=>items.length?items.length+' '+label:'';
 const table=(name,head,rows)=>rows.length?{name,head,rows}:null;
 const pair=(title,body)=>body?{title,body}:null;
 const chapter=(title,hint,...blocks)=>({title,hint,blocks:blocks.filter(Boolean)});
 const sections=[
  chapter('问题还原与根因验证',count(data.evidence,'条依据'),
   data.cause,...data.evidence,table('核查路径',['待核查','如何验证','对方案的影响'],verification)),
  chapter('方案取舍与影响范围',count(options,'种方案'),
   table('技术选型',['方案','能解决什么','取舍依据'],options),scope),
  chapter('业务规则与场景推演',count(scenarios,'种场景组合'),
   table('业务规则',['场景','适用条件','不满足时'],rules),scenarios.length?{scenarios}:null),
  chapter('执行顺序与结束条件',count(steps,'个步骤'),
   steps.length?{steps}:null,flow?{flow}:null),
  chapter('代码改动与接口约束',review.files.length+' 个文件 · '+review.groups.reduce((n,g)=>n+g.count,0)+' 个片段',
   {review}),
  chapter('异常处理与并发边界',count(exceptions,'个边界条件'),
   table('异常和并发处理',['分支','建议处理','必须避免'],exceptions),pair('风险',data.risks)),
  chapter('验收标准与回归计划',count(cases,'条计划用例'),
   data.validation,table('验收用例',['用例','准备与操作','预期结果'],cases)),
  chapter('上线观察与回退','发布前后检查',
   pair('发布前',release),pair('发布后',monitor),pair('回退触发与复验',rollback))
 ];
 return {boundary,sections};
}

function selectedCase(check){
 if(!check)return '';
 const [label,setup,want]=check;
 return `<b>${esc(label)} · 计划用例</b><p><strong>操作</strong>${esc(setup)}</p><p><strong>预期</strong>${esc(want)}</p>`;
}
function note(label,body){
 return body?`<p><strong>${label}</strong>${esc(body)}</p>`:'';
}
function explanation(c){
 return `<p class="sc-anchor">${esc(c.title)} <code>${esc(c.symbol)}</code></p>
  ${note('改动位置',c.where)}${note('原有逻辑',c.old)}${note('实现约束',c.rule)}${note('验证方式',c.verify)}`;
}
function hunkBody(h,checks,key,view){
 const onlyAfter=view.after.has(key),test=view.cases.get(key);
 const line=text=>`<span class="${text[0]==='+'?'sc-add':text[0]==='-'?'sc-remove':'sc-same'}"><i aria-hidden="true">${esc(text[0])}</i><code>${esc(text.slice(1))}</code></span>`;
 const single=h.details.length===1?h.details[0]:null;
 const title=single?.title||h.caption;
 const links=h.tests.map(n=>`<button type="button" data-sd-case="${n}" title="${esc(checks[n-1][0])}" aria-pressed="${test===n}">${testId(n)}</button>`);
 return `<article class="sc-hunk" data-hunk="${key}">
  <h6><b>${key}</b>${esc(title)}</h6>
  ${h.refs.length?note('相关改动','见 '+h.refs.join('、')):''}
  ${single?`<p class="sc-anchor"><code>${esc(single.symbol)}</code></p>
   ${note('改动位置',single.where)}${note('原有逻辑',single.old)}`:h.details.map(explanation).join('')}
  ${h.lines.length?`<figure class="sc-patch${onlyAfter?' sc-after':''}">
   <figcaption>${single?esc(h.caption):'拟改差异'}<button type="button" data-sd-mode aria-pressed="${onlyAfter}">${onlyAfter?'显示差异':'只看修改后'}</button></figcaption>
   <pre ${h.truncated?'data-truncated':''}>${h.lines.map(line).join('')}</pre>
  </figure>`:''}
  ${single?note('实现约束',single.rule)+note('验证方式',single.verify):''}
  ${links.length?`<aside class="sc-links"><strong>关联用例</strong>${links.join('')}</aside>
  <aside class="sc-check" ${test?'':'hidden'} aria-live="polite">${selectedCase(checks[test-1])}</aside>`:''}
 </article>`;
}

function patchPreview({files,groups,checks,extra,base},view,icon){
 const tabs=[...groups,{label:'全部'}].map(({label,count},i)=>
  `<button type="button" data-sd-file="${i}" aria-pressed="${view.file===i}">${label}${count?'<small>'+count+'</small>':''}</button>`);
 const cards=files.map((file,i)=>{
  const group=groups.findIndex(g=>g.kind===file.kind);
  return `<article class="sc-file" data-file-index="${group}" ${view.file===group||view.file===groups.length?'':'hidden'}>
   <h5>${icon?.('file')??''}<code>${esc(file.path)}</code></h5>
   ${file.notes.map(text=>`<p class="sc-tip">${text}</p>`).join('')}
   ${file.hunks.map((h,j)=>hunkBody(h,checks,(i+1)+'.'+(j+1),view)).join('')}
  </article>`;
 });
 return `<article class="sc-code">
  ${groups.length>1?`<nav class="sc-tabs" aria-label="按文件类型查看代码改动">${tabs.join('')}</nav>`:''}
  ${base?`<p class="sc-tip">分析基线　${esc(base)} · 仅展示变更片段</p>`:''}
  ${cards.join('')||'<p>本版未保存代码差异。</p>'}
  ${extra.length?`<article class="sc-hunk"><h6>未定位到具体差异的说明</h6>${extra.map(explanation).join('')}</article>`:''}
 </article>`;
}

function scenarioOptions(values,current){
 return values.map((v,i)=>`<option value="${i}" ${current===i?'selected':''}>${esc(v)}</option>`).join('');
}
function scenarioRows(rows,view){
 const scenes=[...new Set(rows.map(row=>row[0]))];
 const choices=rows.filter(row=>row[0]===scenes[view.scene]);
 const [, ,label,detail]=choices[view.state];
 return {scenes,states:choices.map(row=>row[1]),output:`<b>${esc(label)}</b>${esc(detail)}`};
}
function blockMarkup(b,view,icon){
 if(typeof b==='string')return '<p>'+esc(b)+'</p>';
 if(b.review)return patchPreview(b.review,view,icon);
 if(b.title)return `<h5>${b.title}</h5><p>${esc(b.body)}</p>`;
 if(b.flow)return '<pre>'+esc(b.flow)+'</pre>';
 if(b.steps)return b.steps.map((line,i)=>`<p class="sd-case"><b>${i+1}</b>${esc(line)}</p>`).join('');
 if(b.scenarios){
  const {scenes,states,output}=scenarioRows(b.scenarios,view);
  return `<aside class="sd-try">
   <label>场景<select data-sd-select="scene">${scenarioOptions(scenes,view.scene)}</select></label>
   <label>条件<select data-sd-select="state">${scenarioOptions(states,view.state)}</select></label>
   <output aria-live="polite">${output}</output>
  </aside>`;
 }
 return `<table aria-label="${b.name}"><thead><tr>${b.head.map(x=>'<th scope="col">'+x+'</th>').join('')}</tr></thead>
  <tbody>${b.rows.map(row=>'<tr>'+row.map((v,i)=>i?'<td>'+esc(v)+'</td>':'<th scope="row">'+esc(v)+'</th>').join('')+'</tr>').join('')}</tbody></table>`;
}
export function designCopyButton(icon){
 return `<button class="sd-copy" type="button" title="复制 Markdown 方案及已保存的差异预览" data-sd-copy>${icon?.('copy')??''}复制方案</button>`;
}
export function designMarkup(data,place='main',icon){
 const view=reader(data,place),{sections,boundary}=chapters(data);
 return `<article class="sd-doc" data-edition="${esc(data.version)}" data-place="${esc(place)}">
  ${boundary?`<p class="sd-notice"><strong>待确认</strong>${esc(boundary)}</p>`:''}
  <header class="sd-toolbar">详细设计 · ${sections.length} 节${place==='chat'?'':designCopyButton(icon)}
   <button type="button" data-sd-toggle>${view.open.size===sections.length?'全部收起':'全部展开'}</button></header>
  ${sections.map(({title,hint,blocks},i)=>`<details class="sd-chapter" data-sd-index="${i}" ${view.open.has(i)?'open':''}>
   <summary><b>${number(i+1)}</b>${title}<small>${hint}</small></summary>
   <section>${blocks.length?blocks.map(b=>blockMarkup(b,view,icon)).join(''):'<p>'+missing+'</p>'}</section>
  </details>`).join('')}
 </article>`;
}

// A source line can contain Markdown fences. Never let it close our code block.
function fenced(body,language=''){
 let size=3;
 for(const match of body.matchAll(/`+/g))size=Math.max(size,match[0].length+1);
 const fence='`'.repeat(size);
 return fence+language+'\n'+body+'\n'+fence;
}
const md=text=>String(text??'').replace(/[\\`<>\[\]|]/g,'\\$&').replace(/[\r\n]+/g,' ');
function changeMarkdown(c){
 return ['**'+md(c.title)+'**　'+md(c.symbol),'**改动位置**　'+md(c.where),'**原有逻辑**　'+md(c.old),
  '**实现约束**　'+md(c.rule),'**验证方式**　'+md(c.verify),
  ...(c.tests.length?['**关联用例**　'+c.tests.map(testId).join('、')]:[])].join('\n\n');
}
function blockMarkdown(b){
 if(typeof b==='string')return md(b);
 if(b.review){
  const {files,extra}=b.review;
  const cards=files.flatMap(({path,notes,hunks},i)=>['### '+md(path),...notes,
   ...hunks.flatMap((h,j)=>['#### '+(i+1)+'.'+(j+1)+' '+md(h.caption),
    ...(h.refs.length?['相关改动见 '+h.refs.join('、')]:[]),...h.details.map(changeMarkdown),
    ...(h.lines.length?[fenced(h.lines.join('\n'),'diff')]:[])])]);
  if(extra.length)cards.push('### 未定位到具体差异的说明',...extra.map(changeMarkdown));
  return cards.join('\n\n')||'本版未保存代码差异。';
 }
 if(b.title)return '### '+b.title+'\n\n'+md(b.body);
 if(b.steps)return b.steps.map((step,i)=>(i+1)+'. '+md(step)).join('\n');
 if(b.flow)return fenced(b.flow);
 const head=b.head??['场景','条件','预期','说明'];
 return [head,head.map(()=>'---'),...(b.rows??b.scenarios)].map(row=>'| '+row.map(md).join(' | ')+' |').join('\n');
}
function designText(data){
 const {sections,boundary}=chapters(data);
 return ['# 修复方案 V'+md(data.version)+' · '+md(data.repo),
  '任务 #'+md(data.seq)+' · 分析基线 '+md(data.baseSha),md(data.solution),
  ...(boundary?['**待确认**　'+md(boundary)]:[]),
  ...sections.flatMap(({title,blocks},i)=>['## '+number(i+1)+' '+title,...(blocks.length?blocks.map(blockMarkdown):[missing])])
 ].join('\n\n');
}

export async function copyDesign(button,data){
 const doc=button.ownerDocument,win=doc.defaultView,text=designText(data);
 const label=button.innerHTML;
 button.disabled=true;
 try{
  await win.navigator.clipboard.writeText(text);
  button.textContent='已复制';
  win.setTimeout(()=>{button.innerHTML=label;button.disabled=false},1500);
 }catch{
  if(!button.isConnected)return;
  const area=doc.createElement('textarea');
  area.className='sd-plain';area.rows=6;area.readOnly=true;area.setAttribute('aria-label','完整方案，已选中，可手动复制');
  area.value=text;button.parentElement.after(area);area.focus();area.select();
  button.textContent='请手动复制';
  area.onblur=()=>{area.remove();button.innerHTML=label;button.disabled=false};
 }
}

function filterFiles(doc,view,index){
 view.file=index;
 const tabs=doc.querySelectorAll('[data-sd-file]');
 for(const tab of tabs)tab.setAttribute('aria-pressed',String(Number(tab.dataset.sdFile)===index));
 for(const file of doc.querySelectorAll('.sc-file'))file.hidden=tabs.length>0&&index!==tabs.length-1&&index!==Number(file.dataset.fileIndex);
}
export function bindDesign(root,data,place='main'){
 const doc=root.querySelector('.sd-doc'),view=reader(data,place);
 const details=[...doc.querySelectorAll('.sd-chapter')],toggle=doc.querySelector('[data-sd-toggle]');
 function sync(){
  view.open=new Set(details.filter(el=>el.open).map(el=>Number(el.dataset.sdIndex)));
  toggle.textContent=view.open.size===details.length?'全部收起':'全部展开';
 }
 for(const el of details)el.ontoggle=()=>{if(el.isConnected)sync()};
 toggle.onclick=()=>{
  const expand=details.some(el=>!el.open);
  for(const el of details)el.open=expand;
  sync();
  filterFiles(doc,view,expand?Math.max(0,doc.querySelectorAll('[data-sd-file]').length-1):0);
 };
 const copy=doc.querySelector('[data-sd-copy]');
 if(copy)copy.onclick=()=>copyDesign(copy,data);
 const field=doc.querySelector('.sd-try');
 if(field)field.onchange=e=>{
  const scene=e.target.dataset.sdSelect==='scene';
  if(scene){view.scene=Number(e.target.value);view.state=0;}
  else view.state=Number(e.target.value);
  const {states,output}=scenarioRows(data.design.scenarios,view);
  if(scene)field.querySelector('[data-sd-select=state]').innerHTML=scenarioOptions(states,view.state);
  field.querySelector('output').innerHTML=output;
 };
 doc.querySelector('.sc-code').onclick=event=>{
  const button=event.target.closest('button');
  if(!button)return;
  if(button.hasAttribute('data-sd-file'))return filterFiles(doc,view,Number(button.dataset.sdFile));
  const unit=button.closest('.sc-hunk'),key=unit.dataset.hunk;
  const next=button.getAttribute('aria-pressed')!=='true';
  if(button.hasAttribute('data-sd-mode')){
   if(next)view.after.add(key);else view.after.delete(key);
   button.setAttribute('aria-pressed',String(next));
   button.closest('figure').classList.toggle('sc-after',next);
   button.textContent=next?'显示差异':'只看修改后';
   return;
  }
  const n=Number(button.dataset.sdCase),slot=unit.querySelector('.sc-check');
  if(next)view.cases.set(key,n);else view.cases.delete(key);
  for(const tab of unit.querySelectorAll('[data-sd-case]'))tab.setAttribute('aria-pressed',String(next&&button===tab));
  slot.hidden=!next;
  const [name,setup,want]=data.design.checks[n-1];
  slot.innerHTML=next?selectedCase([testId(n)+' · '+name,setup,want]):'';
  if(next)slot.scrollIntoView?.({block:'nearest'});
 };
}
