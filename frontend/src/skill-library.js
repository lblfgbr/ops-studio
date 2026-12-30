// The library stores scene settings separately from versioned file contents.
export function createSkillLibrary(root,esc,icon){
 const endpoint='/api/skills',pageSize=6;
 const builtIn=s=>s?.id==='code-review-skill';
 const modes={off:'不使用',auto:'默认加载',manual:'按需选择'};
 const scenes={mr:'MR 检视',issue:'问题单自动化'};
 const emptyRoute=()=>({mr:'off',issue:'off',biz:{}});
 const issueMode=r=>Object.values(r.biz)[0]||r.issue;
 const active=(r,key)=>(key==='mr'?r.mr:issueMode(r))!=='off';
 const panel=()=>root.querySelector('#sk-lib');
 const button=(key,label,css='',attrs='')=>`<button type="button" data-sk="${key}" class="sk-btn ${css}" ${attrs}>${label}</button>`;
 const option=(key,text,current)=>`<option value="${esc(key)}" ${current===key?'selected':''}>${esc(text)}</option>`;
 const tag=s=>`<small class="sk-ver">v${esc(s.version)}</small>`;
 const glyph=s=>`<span class="sk-glyph" data-tone="${esc(s.icon)}">${s.icon==='review'?reviewIcon:icon('book')}</span>`;
 const reviewIcon='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M8 4a3 3 0 1 0 0 6 3 3 0 1 0 0-6zm8 10a3 3 0 1 0 0 6 3 3 0 1 0 0-6zM8 10v10m8-6V9q0-2-2-2h-3"/></svg>';
 const search=label=>`<label class="sk-find">${icon('search')}<input type="search" aria-label="${label}" placeholder="${label}"></label>`;
 const header=()=>`<div class="sk sk-headbtn">${button('import',icon('upload')+'导入 Skill')}${button('create',icon('plus')+'新建 Skill','primary')}</div>`;
 const controls=title=>button('close','取消')+button('submit',title,'primary');
 const toggle=s=>`<button type="button" class="sk-switch" data-sk="toggle" ${builtIn(s)?'disabled title="MR 检视固定启用内置 Skill"':''} role="switch" aria-label="启用 ${esc(s.title)}" aria-checked="${s.on}"><i></i><span>${s.on?'已启用':'已停用'}</span></button>`;
 const uri=s=>'/'+encodeURIComponent(s.id);
 const versionUri=(s,v)=>uri(s)+'/versions/'+encodeURIComponent(v);
 const runtimeNote='仅问题单可在隔离运行时按需调用脚本。默认禁止联网和访问宿主机，只读当前包和本轮解压日志。未配置运行时仍可阅读资料。';
 const binary=f=>f.encoding==='base64';
 const script=f=>!binary(f)&&f.name.startsWith('scripts/')&&/[^/]\.(?:py|sh|js|mjs|cjs)$/i.test(f.name);
 let catalog=[],modules=[],page=1,current,notice;
 const dialogs=new Set();

 async function request(path='',method='GET',body){
  const data=body instanceof FormData?{body}:body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{};
  const response=await fetch(endpoint+path,{method,...data});
  const result=await response.json();
  if(!response.ok)throw Error(result.message||'Skill 请求失败，请刷新后重试');
  return result;
 }
 function notify(message){
  const el=panel()?.querySelector('[role=status]');
  if(!el)return;
  el.textContent=message;
  clearTimeout(notice);
  notice=setTimeout(()=>{el.textContent=''},2400);
 }
 function modal(title,body,footer='',css=''){
  const d=document.createElement('dialog');
  d.className='sk sk-dialog '+css;
  d.setAttribute('aria-label',title);
  d.innerHTML=`<header><h2>${esc(title)}</h2>${button('close',icon('close'),'text','aria-label="关闭"')}</header>
   <div class="sk-body">${body}<div role="alert"></div></div>${footer?'<footer>'+footer+'</footer>':''}`;
  d.addEventListener('click',e=>{if(e.target.closest('[data-sk=close]'))d.close()});
  d.addEventListener('close',()=>{dialogs.delete(d);d.remove()},{once:true});
  dialogs.add(d);
  document.body.append(d);
  d.showModal();
  return d;
 }
 // Keep failed edits open and leave the table at its last acknowledged revision.
 async function perform(host,task){
  if(host.inert)return;
  const error=host.querySelector('[role=alert]');
  error.textContent='';
  host.inert=true;
  try{await task()}
  catch(e){
   error.textContent=e.message;
   error.scrollIntoView?.({block:'nearest'});
  }finally{host.inert=false}
 }
 async function save(s,patch,reveal=false){
  const el=panel();
  const result=s?await request(uri(s),'PUT',{...patch,revision:s.revision}):await request('','POST',{...patch,on:true});
  if(!el?.isConnected)return;
  if(s)catalog=catalog.map(item=>item.id===s.id?result:item);
  else catalog.unshift(result);
  current=result;
  if(reveal){
   el.querySelector('input').value='';
   el.querySelector('[data-filter]').value='all';
   page=Math.floor(catalog.indexOf(result)/pageSize)+1;
  }
  draw();
  notify('已保存「'+result.title+'」');
  return result;
 }
 function summary(route){
  const parts=[];
  if(active(route,'mr'))parts.push('MR 检视 · 内置 · 默认加载');
  if(active(route,'issue'))parts.push('问题单自动化 · '+(Object.keys(route.biz).join('、')||'全部业务')+' · '+modes[issueMode(route)]);
  return parts.join(' / ')||'未设置场景';
 }
 function modeSelect(title,level){
  return `<label><span>问题单自动化</span><select class="sk-mode" aria-label="${esc(title)} 问题单自动化" data-scene="issue" data-level="${level}">
   ${Object.entries(modes).map(([id,label])=>option(id,label,level)).join('')}</select></label>`;
 }
 function row(s){
  const names=Object.keys(s.route.biz);
  const label=names.length>1?names[0]+' 等 '+names.length+' 项':names[0]||'全部业务';
  return `<div class="sk-row" data-id="${esc(s.id)}" data-on="${s.on}">
   <button type="button" data-sk="detail" class="sk-name" title="${esc(s.desc)}">
    ${glyph(s)}<span class="sk-copy"><span><strong>${esc(s.title)}</strong>${tag(s)}</span><small>${esc(s.desc)}</small></span></button>
   <div class="sk-mr"><span>MR 检视</span>${builtIn(s)?'<strong>内置 · 默认加载</strong>':'—'}</div>
   ${modeSelect(s.title,issueMode(s.route))}
   ${active(s.route,'issue')?'<div class="sk-biz"><span>业务模块</span>'+button('scope',esc(label)+icon('chev'),'sk-choose','title="'+esc(names.join('、')||'全部业务')+'"')+'</div>':'<div class="sk-none">—</div>'}
   ${toggle(s)}${button('edit','编辑','text','aria-label="编辑 '+esc(s.title)+'"')}
  </div>`;
 }
 function draw(){
  const el=panel(),filter=el.querySelector('[data-filter]').value,q=el.querySelector('input').value.trim().toLowerCase();
  const found=catalog.filter(s=>[s.title,s.desc,summary(s.route)].join(' ').toLowerCase().includes(q)&&
   (filter==='all'||(filter==='disabled'?!s.on:filter==='none'?!active(s.route,'mr')&&!active(s.route,'issue'):active(s.route,filter))));
  const last=Math.ceil(found.length/pageSize);
  page=Math.max(1,Math.min(last,page));
  const items=found.slice((page-1)*pageSize,page*pageSize);
  el.querySelector('[data-list]').innerHTML=items.length?
   `<div class="sk-table"><div class="sk-row sk-head"><span>Skill 名称</span><span>${reviewIcon}MR 检视</span><span>${icon('file')}问题单自动化</span><span>问题单业务模块</span><span>启用</span><span>操作</span></div>
     ${items.map(row).join('')}</div>
    <div class="sk-pages"><span>共 ${found.length} 个 Skill</span>${last>1?
     button('prev',icon('back'),'text','aria-label="上一页" '+(page===1?'disabled':''))+'<span>'+page+' / '+last+'</span>'+button('next',icon('chev'),'text','aria-label="下一页" '+(page===last?'disabled':'')):''}</div>`:
   '<div class="sk-empty">'+(catalog.length?'没有匹配的 Skill'+button('reset','重置筛选','text'):'暂无 Skill，可通过右上角导入或新建。')+'</div>';
 }
 async function mount(){
  for(const d of dialogs)d.close();
  const el=panel();
  if(!el)return;
  el.textContent='正在加载 Skill…';
  try{
   const data=await request();
   if(!el.isConnected)return;
   catalog=data.skills;modules=data.modules;page=1;current=catalog[0];
   el.innerHTML=`<p class="sk-muted">支持完整 Skill 包。导入时不执行脚本，任务锁定所选版本。可在「版本记录」中导出 ZIP。</p>
    <div class="sk-tools">${search('搜索 Skill 名称、用途或业务模块')}
    <select data-filter aria-label="按适用场景筛选">${Object.entries({all:'全部场景',...scenes,none:'未设置场景',disabled:'已停用'}).map(([id,label])=>option(id,label,'all')).join('')}</select>
    ${button('preview',icon('settings')+'预览生效结果','text')}</div><div role="alert"></div><div data-list></div><div role="status"></div>`;
   draw();
  }catch(e){
   el.innerHTML='<div class="sk-empty" role="alert">'+esc(e.message)+button('reload','重新加载','text')+'</div>';
  }
 }
 function preview(){
  const route=current?.route||emptyRoute(),scene=active(route,'mr')&&!active(route,'issue')?'mr':'issue';
  const example=Object.keys(route.biz)[0]||modules[0];
  const d=modal('预览生效结果',`<div class="sk-combo"><label>适用场景<select data-module>${Object.entries(scenes).map(([id,label])=>option(id,label,scene)).join('')}</select></label>
   <label>业务模块<select data-biz>${modules.length?modules.map(name=>option(name,name,example)).join(''):'<option value="">仅通用设置</option>'}</select></label></div><div data-results></div>`,
   button('close','关闭')+'<a class="sk-btn primary"></a>');
  const biz=d.querySelector('[data-biz]'),link=d.querySelector('a');
  function refresh(){
   const mr=d.querySelector('[data-module]').value==='mr';
   biz.parentElement.hidden=mr;
   link.href=mr?'/index.html#/automation/group-mr':'/issues.html#/list';
   link.textContent=mr?'前往 MR 检视':'前往问题单';
   const level=s=>mr?(builtIn(s)?'auto':'off'):Object.hasOwn(s.route.biz,biz.value)?s.route.biz[biz.value]:s.route.issue;
   d.querySelector('[data-results]').innerHTML=['auto','manual'].map(mode=>{
    const list=catalog.filter(s=>s.on&&level(s)===mode);
    return `<h3>${modes[mode]} · ${list.length}</h3>`+list.map(s=>`<div class="sk-hist">${glyph(s)}<b>${esc(s.title)} ${tag(s)}</b>
     <small>${mr||mode==='manual'?modes[mode]:s.route.issue==='off'?'模块默认':'全局默认'}</small></div>`).join('');
   }).join('');
  }
  d.onchange=refresh;refresh();
 }
 // An empty selection cannot accidentally broaden a rule to every business.
 function configure(s,initial,commit,editor=false,level=issueMode(initial)){
  const picked=new Set(Object.keys(initial.biz));
  let all=initial.issue!=='off';
  const names=[...new Set([...modules,...picked])];
  const d=modal(editor?'设置适用场景':'选择业务模块',
   `<div class="sk-context">${glyph(s)}<span><strong>${esc(s.title||'新建 Skill')}</strong>
    ${editor?'':'<small>问题单自动化 · '+modes[level]+'</small>'}</span></div>
    <div class="sk-combo" ${editor?'':'hidden'}>${modeSelect(s.title,level)}</div>
    <div data-scope><div class="sk-seg">${button('all','全部业务')}${button('some','指定业务')}</div>
     <div data-all>适用于所有业务模块，包括以后新增的模块。</div>
     <div data-some>${search('搜索业务模块')}<div class="sk-modules"></div></div></div>`,
   '<span data-count aria-live="polite"></span>'+controls(editor?'应用到编辑器':'应用'),'sk-scope');
  const $=sel=>d.querySelector(sel),submit=$('[data-sk=submit]');
  const issue=$('[data-scene=issue]'),query=$('[type=search]');
  function renderNames(){
   const items=names.filter(n=>n.toLowerCase().includes(query.value.trim().toLowerCase()));
   $('.sk-modules').innerHTML=items.map(name=>`<label><input type="checkbox" value="${esc(name)}" ${picked.has(name)?'checked':''}>${esc(name)}</label>`).join('')
    ||'<small>'+(modules.length?'没有匹配的业务模块':'暂无业务模块，请在问题单自动化中配置业务规则。')+'</small>';
  }
  function sync(){
   const enabled=issue.value!=='off';
   $('[data-scope]').hidden=!enabled;
   $('[data-sk=all]').setAttribute('aria-pressed',String(all));
   $('[data-sk=some]').setAttribute('aria-pressed',String(!all));
   $('[data-all]').hidden=!all;$('[data-some]').hidden=all;
   $('[data-count]').textContent=!enabled?'':all?'全部业务':picked.size?'已选 '+picked.size+' 个':'请至少选一个模块';
   submit.disabled=enabled&&!all&&!picked.size;
  }
  $('[data-sk=all]').onclick=()=>{all=true;sync()};
  $('[data-sk=some]').onclick=()=>{all=false;sync()};
  query.oninput=renderNames;
  d.onchange=e=>{
   const el=e.target;
   if(el.type==='checkbox'){
    if(el.checked)picked.add(el.value);else picked.delete(el.value);
   }
   sync();
  };
  submit.onclick=()=>perform(d,async()=>{
   const biz=all||issue.value==='off'?{}:Object.fromEntries([...picked].map(m=>[m,issue.value]));
   await commit({mr:initial.mr,issue:all?issue.value:'off',biz});
   d.close();
  });
  renderNames();sync();
 }
 function switchSkill(s,host){
  if(builtIn(s))return;
  async function apply(){
   const updated=await save(s,{on:!s.on});
   if(host.open&&updated){
    Object.assign(s,updated);
    host.querySelector('[data-sk=toggle]').outerHTML=toggle(s);
   }
  }
  if(!s.on)return perform(host,apply);
  const d=modal('停用 Skill','<p>停用「'+esc(s.title)+'」后，所有场景的新任务将不再加载它。保留适用场景和历史记录。</p>',controls('确认停用'));
  d.querySelector('[data-sk=submit]').onclick=()=>perform(d,async()=>{await apply();d.close()});
 }
 // Never embed an uploaded document as markup or open a resource as a page.
 function previewFile(host,file){
  if(!binary(file)){
   const source=document.createElement('pre');
   source.tabIndex=0;source.textContent=file.body;
   host.replaceChildren(source);return;
  }
  const type=file.name.split('.').pop().toLowerCase().replace(/^jpg$/,'jpeg');
  function unavailable(){host.textContent='二进制资源暂不支持预览，可在「版本记录」中导出 ZIP 查看原文件。'}
  if(!/^(png|jpeg|webp|gif|bmp|avif)$/.test(type))return unavailable();
  const image=document.createElement('img');
  image.alt=file.name;image.className='sk-image';
  image.onerror=()=>{if(host.contains(image))unavailable()};
  host.replaceChildren(image);
  image.src='data:image/'+type+';base64,'+file.body;
 }
 function edit(item,imported,index=0,route=item?.route||emptyRoute()){
  const init=imported||item||{title:'',desc:'',text:'',refs:[]};
  const docs=[{name:'SKILL.md',body:init.text},...init.refs.map(ref=>({...ref}))];
  const d=modal(item?'编辑 Skill':imported?'确认导入':'新建 Skill',`<div class="sk-form">
   <label>Skill 名称<input data-field="title" ${builtIn(item)?'readonly title="内置 Skill 名称固定，说明和文件均可编辑"':''} maxlength="100" value="${esc(init.title)}" placeholder="例如，接口超时排查"></label>
   <label>用途说明<textarea data-field="desc" maxlength="2000" rows="2" placeholder="简述这个 Skill 解决的问题">${esc(init.desc)}</textarea></label>
   <div class="sk-wide sk-route"><span data-summary>${esc(summary(route))}</span>${item&&!builtIn(item)?button('replace',icon('upload')+'替换整包','text'):''}${button('configure',icon('settings')+'设置适用场景','text')}</div>
   <div class="sk-wide">
    ${docs.length>1?`<label class="sk-pick"><span>${icon('folder')}编辑文件</span>
     <select data-edit-file aria-label="编辑文件">${docs.map((f,i)=>option(String(i),f.name,String(index))).join('')}</select>
     <small>共 ${docs.length} 个</small></label>`:''}
    <label><span data-doc-name></span>
    <textarea data-field="text" spellcheck="false" rows="11" placeholder="## 适用场景&#10;&#10;## 操作步骤&#10;1. &#10;&#10;## 输出要求"></textarea></label>
    <div data-image class="sk-muted" hidden></div>
   </div>
   ${!builtIn(item)&&docs.some(script)?'<div class="sk-muted sk-wide">'+runtimeNote+'</div>':''}</div>`,
   '<span class="sk-muted">'+(item?'内容改动适用于所有关联场景，历史任务保留原版本。':'任务锁定所选版本，可在版本记录中导出 ZIP。')+'</span>'+controls(item?'保存修改':'保存 v1.0'),'sk-editor');
  const $=sel=>d.querySelector(sel),body=$('[data-field=text]'),picker=$('[data-edit-file]');
  const title=$('[data-field=title]'),desc=$('[data-field=desc]');
  function show(i){
   index=i;
   if(picker)picker.value=String(i);
   const file=docs[i],image=$('[data-image]');
   $('[data-doc-name]').textContent=i?file.name+(binary(file)?' · 只读':!builtIn(item)&&script(file)?' · 脚本':''):'SKILL.md 正文';
   image.hidden=!binary(file);
   image.replaceChildren();
   body.hidden=body.disabled=binary(file);
   body.value=body.disabled?'':file.body;
   if(body.disabled)return previewFile(image,file);
   body.setSelectionRange(0,0);body.scrollTop=0;
  }
  show(index);
  body.oninput=()=>{if(!body.disabled)docs[index].body=body.value};
  if(picker)picker.onchange=()=>show(Number(picker.value));
  if(item&&!builtIn(item))$('[data-sk=replace]').onclick=()=>importFile(next=>{
   if(d.open){d.close();edit(item,next,0,route)}
  });
  $('[data-sk=configure]').onclick=()=>configure({title:title.value,icon:item?.icon||'box'},route,next=>{
   route=next;$('[data-summary]').textContent=summary(next);
  },true);
  $('[data-sk=submit]').onclick=()=>perform(d,async()=>{
   const text=docs[0].body;
   if(!title.value.trim())throw Error('请填写 Skill 名称。');
   if(!builtIn(item)&&title.value.trim().toLowerCase()==='code-review-skill')throw Error('该名称已用于 MR 检视内置 Skill，请更换名称。');
   if(!desc.value.trim())throw Error('请填写用途说明。');
   if(!text.trim()){show(0);throw Error('请填写 SKILL.md 正文。')}
   if(text.length>64000){show(0);throw Error('SKILL.md 正文不能超过 64000 字。')}
   const fields={title:title.value.trim(),desc:desc.value.trim(),text,refs:docs.slice(1),route};
   if(init.rawHeader)fields.rawHeader=init.rawHeader;
   await save(item,fields,true);
   d.close();
  });
 }
 function examplePackage(){
  const canvas=document.createElement('canvas');canvas.width=570;canvas.height=156;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#eef7f3';ctx.fillRect(0,0,570,156);
  ctx.textAlign='center';ctx.font='bold 18px sans-serif';
  ['请求入口','服务调用','数据库'].forEach((v,i)=>{
   const x=25+i*185;
   ctx.fillStyle='#13785f';ctx.fillRect(x,46,150,64);
   ctx.fillStyle='white';ctx.fillText(v,x+75,85);
   if(i){ctx.fillStyle='#13785f';ctx.fillText('→',x-17,85)}
  });
  return {title:'MAE 日志定位',desc:'按故障时间与调用链分析超时，核对最早失败点。',
   text:'## 排查步骤\n1. 参照 assets/flow.png 确认服务调用顺序。\n2. 按时间范围查阅本轮日志，按需调用 scripts/count.py 统计异常。\n3. 结合 references/guide.md 和目标仓库代码核对根因。\n\n## 输出要求\n列出服务、文件和行号，概述因果关系，不复制日志原文。',
   refs:[{name:'scripts/count.py',body:'from pathlib import Path\nimport sys\n\nwith Path(sys.argv[1]).open(encoding="utf-8") as source:\n    print(sum("ERROR" in row for row in source))\n'},
    {name:'scripts/count.sh',body:'#!/bin/sh\ngrep -c "timeout" "$1"\n'},
    {name:'scripts/count.mjs',body:'import { readFileSync } from "node:fs";\nconst text = readFileSync(process.argv[2], "utf8");\nconsole.log(text.split("\\n").filter(line => line.includes("WARN")).length);\n'},
    {name:'references/guide.md',body:'## 核对时间\n先检查服务时间与故障发生时间的时区，再对照调用链确认最早的异常。'},
    {name:'assets/flow.png',body:canvas.toDataURL().split(',')[1],encoding:'base64'}]};
 }
 function importFile(replace){
  const d=modal(replace?'替换整包':'导入 Skill',`<label class="sk-drop">${icon('upload')}<b>选择 SKILL.md 或 ZIP 压缩包</b><input type="file" accept=".md,.zip"></label>
   ${replace?'<p>导入后将替换编辑器中的名称、说明和全部文件，保留适用场景。保存修改后生效。</p>':''}
   <p class="sk-muted">请用 UTF-8 编写 SKILL.md，在顶部填写 name 和 description。ZIP 上传限 17 MiB，解压后合计限 16 MiB，最多 256 个附件，单附件限 8 MiB。</p>
   <pre>SKILL.md       使用说明
scripts/       Python、Shell、Node.js 脚本
references/    参考资料
assets/        图片与其他资源</pre>
   <p class="sk-muted">导入时不执行脚本。仅支持调用 scripts/ 下的 UTF-8 脚本（.py、.sh、.js、.mjs、.cjs）。${runtimeNote}</p>`,
   (replace?'':button('example','导入示例包','text'))+controls(replace?'替换到编辑器':'预览导入'));
  if(!replace)d.querySelector('[data-sk=example]').onclick=()=>{d.close();edit(null,examplePackage())};
  d.querySelector('[data-sk=submit]').onclick=()=>perform(d,async()=>{
   const file=d.querySelector('input').files[0];
   if(!file)throw Error('请选择文件。');
   if(file.size>17*1024*1024)throw Error('导入文件不能超过 17 MiB。');
   const data=new FormData();data.append('file',file);
   const item=await request('/import','POST',data);
   if(d.open){d.close();if(replace)replace(item);else edit(null,item)}
  });
 }
 function detail(s,historical=false){
  const docs=[{name:'SKILL.md',body:(s.rawHeader?s.rawHeader+'\n':'')+s.text},...s.refs];
  const tabs=[['doc','使用说明','book'],['main','SKILL.md','file'],['files','文件','folder']];
  if(!historical)tabs.push(['versions','版本记录','clock']);
  const d=modal(historical?'历史版本':'Skill 详情',`<div class="sk-info">${glyph(s)}
   <div class="sk-tit"><h2>${esc(s.title)} ${tag(s)}</h2><div class="sk-metadata">${esc(s.desc)}</div></div>
   ${historical?'':toggle(s)+button('edit','编辑')}</div>
   <nav class="sk-tabs" aria-label="Skill 详情">${tabs.map(([id,label,i])=>button(id,icon(i)+label+(id==='files'?'<em>'+docs.length+'</em>':''))).join('')}</nav>
   <div class="sk-content"></div>`,'','sk-drawer');
  const content=d.querySelector('.sk-content');
  function select(key){
   for(const b of d.querySelectorAll('.sk-tabs button'))b.setAttribute('aria-pressed',String(b.dataset.sk===key));
   if(key==='doc'){
    content.innerHTML='<div class="sk-mark">'+s.text.split('\n').map(line=>/^#{1,4}\s/.test(line)?
     '<h3>'+esc(line.replace(/^#+\s*/,''))+'</h3>':'<p>'+esc(line).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/^- /,'• ')+'</p>').join('')+'</div>';
   }else if(key==='main'){
    content.innerHTML='<pre tabindex="0" aria-label="SKILL.md 原文">'+esc(docs[0].body)+'</pre>';
   }else if(key==='versions'){
    content.innerHTML=[s,...s.history].map((v,i)=>`<div class="sk-hist"><b>v${esc(v.version)}</b>${i===0?'当前版本':esc(v.title)}
     ${button('version','查看版本','text','data-version="'+esc(v.version)+'"')}
     <a class="sk-btn text" download href="${esc(endpoint+versionUri(s,v.version))}/export" aria-label="导出 v${esc(v.version)} ZIP">导出 ZIP</a></div>`).join('');
   }else if(key==='files'){
    content.innerHTML=search('搜索文件名')+'<div class="sk-paths"></div>';
    const input=content.querySelector('input');
    input.oninput=()=>{
     content.querySelector('.sk-paths').innerHTML=docs.map((f,i)=>f.name.toLowerCase().includes(input.value.trim().toLowerCase())?
      button('open',icon('file')+esc(f.name)+icon('chev'),'text','data-index="'+i+'"'):'').join('')||'<p>未找到匹配文件</p>';
    };
    input.oninput();
   }
  }
  select('doc');
  d.onclick=e=>{
   const b=e.target.closest('[data-sk]');if(!b)return;
   const {sk,version,index}=b.dataset;
   if(b.closest('.sk-tabs'))return select(sk);
   if(sk==='toggle')return switchSkill(s,d);
   if(sk==='edit'){d.close();edit(s)}
   if(sk==='version')return perform(d,async()=>{
    const old=version===s.version?s:await request(versionUri(s,version));
    if(d.open)detail(old,true);
   });
   if(sk==='open'){
    const f=docs[Number(index)],editable=!historical&&!binary(f);
    const view=modal(f.name,'<div data-file></div>',button('close','关闭')+(editable?button('edit','编辑文件','primary'):''));
    previewFile(view.querySelector('[data-file]'),f);
    if(editable)view.querySelector('[data-sk=edit]').onclick=()=>{view.close();d.close();edit(s,null,Number(index))};
   }
  };
 }

 const selected=el=>catalog.find(s=>s.id===el.closest('[data-id]')?.dataset.id);
 root.addEventListener('input',e=>{
  if(e.target.matches('#sk-lib [type=search]')){page=1;draw()}
 });
 root.addEventListener('change',e=>{
  const el=e.target;
  if(el.matches('#sk-lib [data-filter]')){page=1;draw();return}
  if(!el.matches('#sk-lib [data-scene]'))return;
  const s=selected(el),route={...s.route},level=el.value;
  // Reset the native selection until the change has been saved or cancelled.
  el.value=el.dataset.level;
  if(!active(route,'issue'))return configure(s,route,next=>save(s,{route:next}),false,level);
  else if(level==='off'){route.biz={};route.issue='off'}
  else if(route.issue!=='off')route.issue=level;
  else route.biz=Object.fromEntries(Object.keys(route.biz).map(name=>[name,level]));
  void perform(panel(),()=>save(s,{route}));
 });
 root.addEventListener('click',e=>{
  const b=e.target.closest('[data-sk]'),el=panel();
  if(!b||!el)return;
  const key=b.dataset.sk,s=selected(b);
  if(key==='reload')return mount();
  if(!el.querySelector('[data-list]')||el.inert)return;
  if(key==='import')return importFile();
  if(key==='create')return edit();
  if(key==='preview')return preview();
  if(key==='reset'){el.querySelector('input').value='';el.querySelector('[data-filter]').value='all';page=1;draw();return}
  if(key==='prev'||key==='next'){page+=key==='prev'?-1:1;draw();return}
  if(!s)return;
  if(key==='scope')return configure(s,s.route,route=>save(s,{route}));
  if(key==='toggle')return switchSkill(s,el);
  if(key==='edit'||key==='detail')void perform(el,async()=>{
   const item=await request(uri(s));
   if(el.isConnected){if(key==='edit')edit(item);else detail(item)}
  });
 });
 return {header,mount};
}
