import {agentDisplayText,agentModelName} from './agent-display.js';
import {issueCategories} from '../../shared/issue-categories.ts';

const labels={enabled:'模块匹配',category:'问题类型分类',comments:'最近评论',mrs:'关联 MR',text:'文本模型推断',vision:'视觉模型识图'};
const pages={catalog:'分类与模块',base:'识别选项',test:'试识别',models:'识别模型',mapping:'模块映射'};
const reasons=['其他版本已有修复，需要同步变更','响应时间或资源占用超出目标','功能行为与预期不符','操作或排障体验有待改进','需要明确或调整产品规格','现象明确，修改目标不清晰','缺少复现条件或必要信息','先独立复核，再决定是否归入其它'];
const examples=['将已修复的导出问题同步到维护版本','批量智能诊断超过 10 秒','已完成的探测任务没有曲线','传输正常，但缺少定位问题所需的日志','需要调整导入文件的行数上限','说明了提示不合适，未给出期望文案','只描述偶发报错，未提供操作步骤','独立复核后仍无法归入前七类'];
const preview='/api/issues/preview';
const categoryOf=t=>t.manual?.category||t.ai?.category?.result?.分类;
const sharedName=r=>r.name+(r.shared?'（共享）':'');
const repositoryNames=list=>list?.map(sharedName).join('、')||'—';
const settingsFor=cfg=>({...Object.fromEntries(Object.keys(labels).map(key=>[key,!!cfg[key]])),documents:[...cfg.documents]});

function prepareCards(cards){
 const byTerm=new Map();
 for(const [index,c] of cards.entries()){
  c.index=index;
  c.search=[c.name,...(c.aliases||[]),...c.keywords.map(k=>k.word),...c.repositories.flatMap(r=>[sharedName(r),r.role])].join(' ').toLowerCase();
  const repos=new Set(c.repositories.map(r=>r.name.toLowerCase()));
  c.terms=c.keywords.map(k=>k.word).filter(w=>!repos.has(w.toLowerCase()));
  c.strong=c.keywords.filter(k=>['P0','P1'].includes(k.level)).map(k=>k.word);
  for(const word of c.strong){
   const key=word.toLowerCase();
   if(!byTerm.has(key))byTerm.set(key,new Set());
   byTerm.get(key).add(c.name);
  }
 }
 for(const c of cards)c.overlaps=c.strong.filter(w=>byTerm.get(w.toLowerCase()).size>1);
 return cards;
}

export function createRecognition({root,context,esc,icon,template,request,syncLinks,onSaved}){
 const panel=()=>root.querySelector('#iq-rec');
 let original,draft,cards,current,cardIndex,query,findModule,selected,trial,status,problem,affected;
 let saving=false,running=false,loading=null,mapError='';
 function reset(){
  original=settingsFor(context().cfg);
  draft={...original};
  current='catalog';cardIndex=null;cards=null;loading=null;
  query=findModule=selected=status=problem=mapError='';trial=null;
 }
 const changed=()=>JSON.stringify(original)!==JSON.stringify(draft);
 const button=(action,label,style='',attrs='')=>`<button type="button" data-rec="${action}" class="kc-btn ${style}" ${attrs}>${label}</button>`;
 const line=(label,text,control='')=>`<div class="rec-line"><div><strong>${label}</strong>${text?'<p>'+text+'</p>':''}</div>${control}</div>`;
 const option=(key,title,disabled=false)=>`<label><input type="checkbox" name="${key}" aria-label="${title}" data-option="${key}" ${draft[key]&&!disabled?'checked':''} ${disabled?'disabled':''}>${title}</label>`;
 const table=(title,columns,rows)=>`<div class="rec-table"><table aria-label="${title}"><thead><tr>${columns.map(field=>'<th>'+field+'</th>').join('')}</tr></thead>
  <tbody>${rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`;

 function links(entry){
  if(!draft)reset();
  const active=['models','mapping'].includes(current)?'base':current;
  return ['catalog','base','test'].map(key=>entry('config',key,pages[key],active)).join('');
 }
 function tools(){
  return current==='catalog'?button('base','识别选项')+button('test',icon('spark')+'试识别','primary'):
   button('catalog',icon('back')+'分类与模块','quiet');
 }
 function select(key){
  if(saving||!Object.hasOwn(pages,key)||key==='mapping'&&!draft.enabled)return;
  current=key;cardIndex=null;problem='';
  if(key==='test')trial=null;
  refresh();
 }
 function go(action,id){
  if(!draft)reset();
  current=action==='test'?'test':'base';cardIndex=null;
  selected=id||'';trial=null;problem='';
  if(current==='base')queueMicrotask(()=>panel()?.querySelector(action==='models'?'[data-option=text]':'[data-option=enabled]')?.focus());
 }
 function refresh(focus){
  const old=panel();if(!old)return;
  old.outerHTML=render();
  const bar=root.querySelector('#rc-tools');if(bar)bar.innerHTML=tools();
  syncLinks();
  if(focus)panel().querySelector(focus)?.focus({preventScroll:true});
 }
 function render(){
  if(!draft)reset();
  if(['catalog','mapping'].includes(current)&&!cards&&!mapError&&!loading&&draft.documents.length)void loadCards();
  if(current==='catalog')return catalog();
  if(current!=='base'){
   const card=current==='mapping'&&cardIndex!==null?cards?.[cardIndex]:null;
   const content=current==='test'?testPage():current==='models'?models():card?detail(card):mappings();
   return `<section id="iq-rec"><div class="kc-panel rec-page">
    <div class="rec-line rec-title"><h2>${card?esc(card.name):pages[current]}</h2>
     ${card?button('mapping','返回映射','quiet rec-link'):current==='test'?'':button('base','识别选项','quiet rec-link')}</div>
    ${content}</div></section>`;
  }
  const row=(label,fields,extra='',warning='')=>`<div class="rec-setting" role="group" aria-label="${label}">
   <strong>${label}</strong><div class="rec-options">${fields}</div>${extra}
   ${warning?`<p class="rec-warn" role="alert">${esc(warning)}</p>`:''}</div>`;
  const c=draft,dirty=changed(),unavailable=c.text&&c.vision&&context().modelNames.vision==='未启用图片识别';
  const warning=!c.text||!c.category?'自动分类已关闭，需手动确认问题类型。':unavailable?'请在模型配置中启用视觉模型并允许带图提问。':'';
  const docs=c.enabled?`<div class="rec-trigger">${button('docs','选择模块规则')}<span>已选 ${c.documents.length} 份</span></div>`:'';
  const count=cards?.length??(!dirty?context().modules:null);
  return `<section id="iq-rec"><div class="kc-panel rec-main">
   ${row('补充资料',option('comments','最近 10 条评论')+option('mrs','关联 MR'))}
   ${row('模型识别',option('text','文本推断')+option('vision','截图识别',!c.text)+option('category','问题分类',!c.text),
    button('models','查看模型','quiet rec-link'),warning)}
   ${row('业务模块',option('enabled','启用模块匹配')+docs,c.enabled?button('mapping','查看映射'+(count?'（'+count+'）':''),'quiet rec-link'):'',
     c.enabled?'':'需手动确认业务模块和仓库。')}
   <div class="rec-bar">
    <span id="ixmsg" role="status" class="${problem?'rec-warn':'rec-ok'}">${esc(problem||status)}</span>
    ${dirty?button('undo','撤销更改','quiet'):''}${button('test',icon('spark')+'试识别')}
    ${button('save','保存配置','primary',dirty&&!saving?'':'disabled')}
   </div></div><dialog aria-labelledby="rec-title"></dialog></section>`;
 }
 function models(){
  const names=context().modelNames;
  return line('文本推断',draft.text?esc(agentModelName(names.text)||'Agent'):'已关闭','<a href="/index.html#/home/models" class="rec-link">配置模型 ↗</a>')+
   line('截图识别',draft.text&&draft.vision?esc(names.vision||'未启用'):'未启用')+
   '<p>文本模型根据单据和业务模块索引识别归属、判断问题类型。详细知识与日志仅用于后续分析。</p>';
 }

 async function loadCards(){
  const docs=draft.documents;
  loading=docs;
  try{
   // 关闭模块匹配时仍能浏览规则，只有读取目录的预览请求临时启用编译。
   const data=draft.enabled&&!changed()?await request(preview):await request(preview,'POST',{settings:{...draft,enabled:true}});
   if(docs===draft.documents)cards=prepareCards(data.cards);
  }catch(e){if(docs===draft.documents)mapError=e.message;}
  finally{
   if(loading===docs)loading=null;
   if(docs===draft.documents){
    if(current==='mapping')refresh();
    if(current==='catalog'&&panel()){
     panel().querySelector('.rc-directory .kc-count').textContent=cards?.length||0;
     panel().querySelector('#rc-list').innerHTML=catalogRows();
    }
   }
  }
 }
 function readStatus(){
  if(loading)return '<p class="rc-none" role="status">正在读取模块规则…</p>';
  if(mapError)return '<p role="alert" class="rec-warn">'+esc(mapError)+' '+button('retry','重新读取','quiet rec-link')+'</p>';
  if(!cards?.length)return '<div class="rc-none">暂无模块规则。'+button('base','前往识别选项','quiet rec-link')+'</div>';
  return '';
 }
 function matchingCards(value){
  const term=value.trim().toLowerCase();
  return cards.filter(c=>c.search.includes(term));
 }
 const entry=(label,action,index)=>`<button type="button" class="rc-entry" data-rec="${action}" data-index="${index}" aria-haspopup="dialog">${label}${icon('chev')}</button>`;
 function catalogRows(){
  const message=readStatus();if(message)return message;
  const matches=matchingCards(findModule);
  if(!matches.length)return `<div class="rc-none">没有匹配的模块。${button('reset-find','清除搜索','quiet rec-link')}</div>`;
  return matches.map(card=>{
   const {terms,repositories}=card,count=repositories.length;
   return entry(`<strong>${esc(card.name)}</strong><span>${esc(terms.slice(0,3).join('、')||'—')}${terms.length>3?'…':''}</span>
    <span class="${count?'rec-ok':'rc-muted'}">${count?count+' 个仓':'未关联'}</span>`,'module',card.index);
  }).join('');
 }
 function catalog(){
  const types=issueCategories.map((kind,i)=>entry(`<strong>${esc(kind)}</strong><span>${esc(reasons[i])}</span>`,'kind',i)).join('');
  return `<section id="iq-rec">
   ${changed()?`<div class="rc-banner">正在预览未保存的识别选项${button('base','查看更改','quiet rec-link')}</div>`:''}
   <div class="rc-overview">
    <section class="kc-panel rc-directory">
     <div class="rc-top"><h2>业务模块 <span class="kc-count">${cards?.length??0}</span></h2>
      <label class="rc-search">${icon('search')}<input id="rc-find" type="search" placeholder="搜索模块、关键词或仓库" aria-label="搜索模块、关键词或仓库" value="${esc(findModule)}"></label></div>
     ${draft.enabled?'':'<p class="rec-warn">自动识别模块已关闭，仍可浏览模块资料。</p>'}
     <div class="rc-head"><span>模块名称</span><span>识别关键词</span><span>关联仓库</span></div>
     <div id="rc-list">${catalogRows()}</div>
    </section>
    <section class="kc-panel rc-kinds">
     <div class="rc-top"><h2>问题分类 <span class="kc-count">${issueCategories.length}</span></h2>
      ${button('models','查看模型','quiet rec-link')}</div>
     ${draft.text&&draft.category?'':'<p class="rec-warn">自动分类已关闭，仍可手动选择类型。</p>'}
     <div class="rc-head"><span>问题类型</span><span>判断依据</span></div>${types}
    </section></div>
   <dialog class="rc-drawer" aria-labelledby="rec-title"></dialog></section>`;
 }
 function openKind(index){
  const kind=issueCategories[index],tickets=context().rows.filter(t=>categoryOf(t)===kind);
  show(kind,`<h3>判断依据</h3><p>${esc(reasons[index])}</p><h3>示例</h3><p>${esc(examples[index])}</p>
   <h3>本地问题单 · ${tickets.length}</h3>
   ${tickets.map(t=>`<button type="button" class="rc-ticket" data-rec="try-ticket" data-id="${esc(t.id)}"><span>${esc(t.title)}<small>${esc(t.id)}　${esc(t.module?.name||'待复核')}</small></span>试识别 ${icon('chev')}</button>`).join('')||'<p>暂无此类问题单。</p>'}`);
 }
 const documentName=card=>context().docs.find(d=>d.id===card.document)?.name||'未知文档';
 const repoList=card=>card.repositories.map(r=>esc(sharedName(r)+(r.role?' · '+r.role:''))).join('<br>');
 function openModule(card){
  const t=context().rows.find(item=>item.module?.name===card.name);
  show(card.name,line('识别关键词',esc(card.terms.join('、')||'未配置'))+
   line('关联仓库',repoList(card)||'分析时手动指定')+
   `<div class="rc-file">${icon('file')}${esc(documentName(card))}${button('rules','查看规则','quiet rec-link','aria-expanded="false" aria-controls="rc-rules"')}</div>
    <div id="rc-rules" class="rc-rule-detail" hidden>${rules(card)}</div>`,
   t?button('try-ticket','试识别此模块','primary','data-id="'+esc(t.id)+'"'):'');
 }
 function mappings(){
  const message=readStatus();if(message)return message;
  return `<div class="rec-mapping"><input id="rec-search" type="search" aria-label="搜索业务模块" placeholder="搜索模块、关键词或仓库" value="${esc(query)}"></div>
   <div id="rec-matches">${moduleRows()}</div>`;
 }
 function moduleRows(){
  const matches=matchingCards(query);
  if(!matches.length)return '<p>没有匹配的模块，请修改搜索条件。</p>';
  return table('业务模块映射',['业务模块','强关键词','关联仓库','共享仓','检查结果'],matches.map(card=>{
   const repos=card.repositories.filter(r=>!r.shared).map(r=>r.name);
   const strong=card.strong.filter(k=>!repos.includes(k));
   const issue=!repos.length?'未关联仓库':!card.strong.length?'缺少强特征':card.overlaps.length?'特征重叠':'';
   return [button('card',esc(card.name),'quiet rec-link','data-index="'+card.index+'"'),esc(strong.join('、')||'—'),esc(repos.join('、')||'—'),
    card.repositories.length-repos.length||'—',issue?'<span class="rec-warn">'+issue+'</span>':'<span class="rec-ok">正常</span>'];
  }));
 }
 function detail(card){
  return line('来源文档',esc(documentName(card)))+line('关联仓库',repoList(card)||'未关联，请在分析时指定仓库。')+rules(card);
 }
 function rules(card){
  const terms=new Set(card.overlaps.map(w=>w.toLowerCase()));
  const overlap=cards.filter(c=>c!==card&&c.strong.some(w=>terms.has(w.toLowerCase()))).map(c=>c.name);
  const keywords=card.keywords.map(({word,level})=>[esc(word),esc(level||'辅助线索')]);
  return (card.aliases?.length?line('别名',esc(card.aliases.join('、'))):'')+
   (card.contrasts?.length?line('区分点',esc(card.contrasts.join('、'))):'')+
   (overlap.length?'<p class="iq-tip rec-warn">与 '+overlap.map(esc).join('、')+' 的强特征 '+card.overlaps.map(esc).join('、')+' 有重叠，命中时请核对归属。</p>':'')+
   '<h3>关键词优先级</h3><p>仓库名和 P0、P1 关键词决定候选模块。共享仓只用于分析。</p>'+
   (keywords.length?table('关键词优先级',['关键词或仓库名','优先级'],keywords):'<p>未配置关键词</p>');
 }

 function useModel(){return draft.text&&(draft.enabled||draft.category);}
 function testPage(){
  const {rows,modelNames}=context();
  const t=rows.find(item=>item.id===selected)||rows[0];
  if(!t)return '<p>暂无本地单据，请先抓取问题单。</p>';
  const info=useModel()?'将调用 '+(agentModelName(modelNames.text)||'Agent')+'，使用本地单据资料'+(draft.enabled?'和模块索引':'')+(draft.vision?'，截图仅复用已有摘要':'')+'。':'仅按本地规则预览。';
  const picker=`<div class="rec-pick"><select aria-label="选择试识别问题单" id="rec-ticket" ${running?'disabled':''}>${rows.map(i=>`<option value="${esc(i.id)}" ${i===t?'selected':''}>${esc(i.id)} · ${esc(i.title)}</option>`).join('')}</select>
   ${button('run',running?'试识别中…':trial?'重新试识别':'试识别','soft',running?'disabled':'')}</div>
   <p>${esc(info)}不会覆盖单据。</p>`;
  if(problem)return picker+'<p class="rec-warn" role="alert">'+esc(problem)+'</p>';
  if(!trial||trial.id!==t.id)return picker+line('单据描述',esc(t.detail||t.title));
  const {business,category}=trial,kind=category?.result?.分类;
  const result=trial.module||(!draft.enabled?'未启用':'待复核');
  const imageProblem=draft.text&&draft.vision&&(t.ai?.images?.failed||t.ai?.images?.status?.includes('失败'));
  const warnings=[imageProblem&&'截图下载失败，试识别只能复用已有摘要。请返回列表重新抓取后复核。',agentDisplayText(business?.error),agentDisplayText(category?.error),
   business?.review&&'业务归属需复核',category?.result?.置信度==='低'&&'问题类型置信度低'].filter(Boolean);
  if(!trial.module&&trial.candidates.length>1)warnings.push('多个模块同时命中，请对照下方依据确认归属。');
  if(!warnings.length){
   if(!trial.module||!kind)warnings.push('请补全识别结果后再开始分析。');
   else if(!trial.repositories?.length)warnings.push('分析前请手动指定代码仓。');
  }
  const evidence=trial.candidates.map(candidate=>{
   const hits=candidate.evidence.map(hit=>hit.replace(/^(.+?) · (?:P[01] )?(.+)$/,'$1命中「$2」'));
   return (trial.candidates.length>1||candidate.name!==trial.module?esc(candidate.name)+'　':'')+esc(hits.join('、'));
  });
  if(business?.result)evidence.push(esc(business.result.判断依据.join('、')));
  if(trial.hints.length)evidence.push('辅助线索　'+esc(trial.hints.join('、')));
  const comparison=table('识别结果对比',['识别项','当前单据',changed()?'按草稿试识别':'按当前配置试识别'],[
   ['业务模块',t.module?.name||'待复核',result],
   ['问题类型',categoryOf(t)||'待分类',kind||(draft.text&&draft.category?'待分类':'未启用')],
   ['建议分支',t.version?.branch||'—',trial.branch||'—'],
   ['关联仓库',repositoryNames(t.module?.repositories),repositoryNames(trial.repositories)]
  ].map(([name,old,next])=>[name,esc(old),next===old?esc(next):'<strong class="rec-ok">'+esc(next)+'</strong>']));
  const confidence=prediction=>prediction?.result?esc(prediction.result.置信度)+'置信度':'';
  return picker+`<div class="rc-summary" role="status"><strong>${esc(result)}　·　${esc(kind||'待分类')}</strong>
    <span>${esc(t.version?.code||'版本待确认')}　·　建议分支 ${esc(trial.branch||'待确认')}</span></div>
   ${warnings.length?'<p class="rec-warn">'+esc(warnings.join(' · '))+'</p>':''}
   ${line('模块依据',draft.enabled?evidence.join('<br>')||esc(trial.reason):'模块匹配已关闭。',confidence(business))}
   ${kind?line('分类依据',esc(category.result.分析依据.join('、')),confidence(category)):''}
   ${line('关联仓库',esc(repositoryNames(trial.repositories)))}
   <details class="rec-more" ${changed()||warnings.length?'open':''}><summary>与当前单据对比</summary>${comparison}</details>`;
 }
 async function runTrial(){
  if(running)return;
  const id=panel().querySelector('#rec-ticket').value;
  const settings=draft;
  selected=id;running=true;trial=null;problem='';refresh();
  try{
   const data=await request(preview,'POST',{settings,id,runModels:useModel()});
   if(id===selected&&settings===draft)trial=data;
  }catch(error){if(id===selected&&settings===draft)problem=error.message;}
  finally{running=false;if(current==='test')refresh('[data-rec=run]');}
 }

 function show(title,contents,footer=''){
  const dialog=panel().querySelector('dialog');
  dialog.innerHTML=`<div class="rec-line rec-title"><h2 id="rec-title">${esc(title)}</h2>
   ${button('cancel',icon('close'),'quiet icon','aria-label="关闭"')}</div>${contents}<div class="rec-warn" role="alert"></div>
   ${footer?'<div class="iq-actions">'+button('cancel','取消')+footer+'</div>':''}`;
  dialog.showModal();dialog.scrollTop=0;
 }
 function docOption(doc,checked){
  return `<label class="rec-doc"><input type="checkbox" name="doc" value="${esc(doc.id)}" data-doc ${checked?'checked':''}>${esc(doc.name+' · '+(doc.folder||'根目录'))}</label>`;
 }
 function choose(){
  const docs=context().docs;
  const list=docs.map(doc=>docOption(doc,draft.documents.includes(doc.id))).join('');
  show('选择模块规则',`<p>只提取模块名称、关键词和仓库映射。支持 1 至 8 份 UTF-8 的 MD 或 TXT 文件，合计不超过 1 MB。上传的文档会保存在知识中心根目录。</p>
   <section class="rec-files">${list}</section>
   <div class="iq-inline">${button('upload',icon('upload')+'上传文档')}<input hidden id="rec-upload" accept=".md,.txt" type="file">
    <a class="rec-link" download="业务模块模板.md" href="data:text/plain;charset=utf-8,${encodeURIComponent(template)}">下载模板</a></div>`,button('compile','应用选择','primary'));
 }
 async function inDialog(dialog,task){
  if(dialog.hasAttribute('aria-busy'))return;
  dialog.setAttribute('aria-busy','true');
  const alert=dialog.querySelector('[role=alert]');
  alert.textContent='';
  const controls=dialog.querySelectorAll('button:not(:disabled),input:not(:disabled)');
  controls.forEach(el=>el.disabled=true);
  try{await task();}
  catch(error){alert.textContent=error.message;}
  finally{
   controls.forEach(el=>el.disabled=false);
   dialog.removeAttribute('aria-busy');
  }
 }
 async function upload(input){
  const dialog=input.closest('dialog'),file=input.files[0];
  if(!file)return;
  input.value='';
  await inDialog(dialog,async()=>{
   if(file.size>1048576||!/[.](md|txt)$/i.test(file.name))throw Error('请上传不超过 1 MB 的 MD 或 TXT 文档。');
   const body=new root.ownerDocument.defaultView.FormData();
   body.append('file',file);
   const doc=await request('/api/knowledge/documents','POST',body);
   if(doc.status!=='ready')throw Error(doc.error||'请到知识中心检查文档状态');
   context().docs.push(doc);
   if(dialog.isConnected&&dialog.open)dialog.querySelector('.rec-files').insertAdjacentHTML('beforeend',docOption(doc,true));
  });
 }
 function compile(dialog){
  return inDialog(dialog,async()=>{
   const documents=[...dialog.querySelectorAll('[data-doc]:checked')].map(i=>i.value);
   if(!documents.length||documents.length>8)throw Error('请选择 1 至 8 份模块规则。');
   const next={...draft,documents};
   const data=await request(preview,'POST',{settings:next});
   if(!dialog.isConnected||!dialog.open)return;
   cards=prepareCards(data.cards);draft=next;loading=null;
   trial=null;query=findModule=mapError=problem=status='';
   dialog.close();refresh('[data-rec=docs]');
  });
 }
 async function impact(el){
  if(draft.enabled&&!draft.documents.length){problem='请先选择模块规则。';refresh('[data-rec=docs]');return;}
  el.disabled=true;
  try{
   const {runs}=await request('/api/issues/runs');
   if(!el.isConnected)return;
   const tasks=new Map();
   for(const r of runs)if(!r.superseded&&!tasks.has(r.id))tasks.set(r.id,r);
   const {rows}=context();
   const pending=rows.filter(t=>!tasks.has(t.id)),running=pending.filter(t=>['queued','enriching','module','category'].includes(t.job?.stage));
   const review=rows.filter(t=>['待确认','已暂缓'].includes(tasks.get(t.id)?.state));
   affected=new Set([...pending,...review].map(t=>t.id));
   const edits=Object.keys(labels).filter(k=>original[k]!==draft[k]).map(k=>labels[k]+' → '+(draft[k]?'开启':'关闭'));
   if(JSON.stringify(original.documents)!==JSON.stringify(draft.documents))edits.push('模块规则 → '+draft.documents.length+' 份');
   show('确认配置变更',`<p>${edits.join('　·　')}</p>
    ${line('需更新识别','保留手动修正。'+(running.length?running.length+' 单正在识别，保存后会中断。':''),'<b>'+pending.length+' 单</b>')}
    ${line('需重新核对方案','待审和暂缓方案将保留。','<b>'+review.length+' 单</b>')}
    <p class="iq-tip">保存不会触发抓取或修复。</p>`,
    button('commit','仅保存配置')+button('affected','保存并查看受影响单据','primary',affected.size?'':'disabled'));
  }catch(error){if(el.isConnected){problem=error.message;refresh();}}
  finally{el.disabled=false;}
 }
 async function save(dialog,viewAffected){
  await inDialog(dialog,async()=>{
   saving=true;
   try{
    const saved=await request('/api/issues/settings','PUT',draft);
    const next={...draft,active:saved.active??context().cfg.active};
    original=draft;trial=null;problem='';
    status=draft.enabled?'编译成功 · '+saved.modules.length+' 个模块，'+saved.terms+' 个关键词及仓库名':'设置已保存，模块匹配已关闭';
    dialog.close();
    try{await onSaved(next,viewAffected?affected:null);}
    catch{problem='配置已保存，列表刷新失败，请刷新页面。';}
    refresh();
   }finally{saving=false;}
  });
 }
 root.addEventListener('cancel',e=>{
  if(e.target.matches('#iq-rec dialog[aria-busy]'))e.preventDefault();
 },true);
 root.addEventListener('click',e=>{
  const el=e.target.closest('#iq-rec [data-rec],#rc-tools [data-rec]');if(!el||saving)return;
  const action=el.dataset.rec,dialog=el.closest('dialog');
  if(Object.hasOwn(pages,action))return select(action);
  switch(action){
   case 'cancel':return dialog.close();
   case 'run':return runTrial();
   case 'kind':return openKind(Number(el.dataset.index));
   case 'module':return openModule(cards[Number(el.dataset.index)]);
   case 'rules':{
    const rules=dialog.querySelector('#rc-rules');
    rules.hidden=!rules.hidden;
    el.setAttribute('aria-expanded',String(!rules.hidden));
    el.textContent=rules.hidden?'查看规则':'收起规则';return;
   }
   case 'try-ticket':
    dialog.close();go('test',el.dataset.id);refresh('#rec-ticket');
    if(panel().querySelector('#rec-ticket')?.value===selected)return runTrial();
    return;
   case 'reset-find':findModule='';return refresh('#rc-find');
   case 'retry':mapError='';return refresh();
   case 'card':cardIndex=Number(el.dataset.index);return refresh('[data-rec=mapping]');
   case 'docs':return choose();
   case 'upload':return dialog.querySelector('#rec-upload').click();
   case 'compile':return compile(dialog);
   case 'save':return impact(el);
   case 'undo':reset();return select('base');
   case 'commit':case 'affected':return save(dialog,action==='affected');
  }
 });
 root.addEventListener('input',e=>{
  if(e.target.id==='rc-find'){
   findModule=e.target.value;panel().querySelector('#rc-list').innerHTML=catalogRows();
  }
  if(e.target.id==='rec-search'){
   query=e.target.value;panel().querySelector('#rec-matches').innerHTML=moduleRows();
  }
 });
 root.addEventListener('change',e=>{
  const input=e.target;if(!input.closest('#iq-rec')||saving)return;
  const key=input.dataset.option;
  if(key&&Object.hasOwn(labels,key)){
   draft={...draft,[key]:input.checked};trial=null;problem=status='';
   refresh('[data-option="'+key+'"]');
  }
  if(input.id==='rec-ticket'){selected=input.value;trial=null;problem='';refresh('#rec-ticket');}
  if(input.id==='rec-upload')return upload(input);
 });
 return {render,links,tools,select,go,reset};
}
