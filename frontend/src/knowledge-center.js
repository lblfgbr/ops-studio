import './knowledge-center.css';
// Shared visual language from the accepted prototype; data comes from the knowledge API.
const kcIcons={download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',picture:'<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="1.5"/><path d="m4 18 5-5 3 3 4-5 5 6"/>',book:'<path d="M3 4h6a4 4 0 0 1 3 2 4 4 0 0 1 3-2h6v15h-6a4 4 0 0 0-3 2 4 4 0 0 0-3-2H3z"/><path d="M12 6v15"/>',chat:'<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2v-9A9 9 0 1 1 21 11.5Z"/><path d="M7 9h9M7 13h6"/>',grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',layers:'<path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>',spark:'<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4zM20 2v4m-2-2h4"/>',upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',plus:'<path d="M12 5v14M5 12h14"/>',folder:'<path d="M3 7V4h6l2 3h10v13H3z"/>',search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',shield:'<path d="m12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6z"/><path d="m8 12 3 3 5-6"/>',file:'<path d="M14 2H5v20h14V7zM14 2v5h5M8 12h8M8 16h6"/>',wrench:'<path d="M14 5a5 5 0 0 0-5 7L3 18a2 2 0 0 0 3 3l7-7a5 5 0 0 0 7-6l-4 3-3-3 3-4z"/>',grad:'<path d="m2 9 10-5 10 5-10 5zM6 11v6c3 3 9 3 12 0v-6M22 9v8"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>',check:'<path d="m5 12 4 4L19 6"/>',chev:'<path d="m9 5 7 7-7 7"/>',filter:'<path d="M3 5h18l-7 8v7l-4-2v-5z"/>',pin:'<path d="m8 3 8 0-1 7 3 4H6l3-4zM12 14v8"/>',thumb:'<path d="M7 10 12 3c3 0 2 4 1 6h6c2 0 2 2 1 4l-2 7H7zM3 10h4v10H3z"/>',copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V3H3v12h5"/>',alert:'<path d="m12 3 10 18H2zM12 9v5m0 3h.01"/>',settings:'<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="white"/><circle cx="16" cy="17" r="3" fill="white"/>',link:'<path d="m10 13 4-4M8 15l-2 2a3 3 0 0 1-4-4l5-5a3 3 0 0 1 4 0m2 3a3 3 0 0 1 0-4l5-5a3 3 0 0 1 4 4l-2 2"/>',back:'<path d="M20 12H4m6-6-6 6 6 6"/>',light:'<path d="M9 18h6m-6 3h6M8 14a7 7 0 1 1 8 0l-1 2H9z"/>'};
function kcIcon(n){return '<span class="kc-icon"><svg viewBox="0 0 24 24" aria-hidden="true">'+(kcIcons[n]||kcIcons.file)+'</svg></span>';}
const root=document.querySelector('#knowledge-app');
const state={folders:[],documents:[],folderId:null,page:'home',query:'',recursive:false,messages:[],busy:false,error:''};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(path,method='GET',body){const res=await fetch('/api/knowledge'+path,{method,...(body instanceof FormData?{body}:body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const data=await res.json();if(!res.ok)throw Error(data.message||'请求失败');return data;}
function ancestors(id){const result=[];const visited=new Set();while(id&&!visited.has(id)){visited.add(id);const f=state.folders.find(f=>f.id===id);if(!f)break;result.unshift(f);id=f.parentId;}return result;}
function path(id){return ['全部资料',...ancestors(id).map(f=>f.name)].join(' / ');}
function descendants(id){const ids=new Set([id]);let changed=true;while(changed){changed=false;for(const f of state.folders)if(ids.has(f.parentId)&&!ids.has(f.id)){ids.add(f.id);changed=true;}}return ids;}
function docs(id){const ids=descendants(id);return state.documents.filter(d=>ids.has(d.folderId));}
const button=(label,action,value='',cls='')=>`<button class="${cls}" data-action="${action}" data-value="${esc(value)}">${label}</button>`;
function options(selected){return `<option value="">全部资料</option>`+state.folders.map(f=>`<option value="${f.id}" ${selected===f.id?'selected':''}>${esc(path(f.id))}</option>`).join('');}
function tree(parent=null){return state.folders.filter(f=>f.parentId===parent).map(f=>`<details open><summary>${button(esc(f.name),'folder',f.id,state.folderId===f.id?'selected':'')}<small>${docs(f.id).length}</small></summary><div class="children">${tree(f.id)}</div></details>`).join('');}
function home(){
const kcDocs=state.documents.map(d=>({...d,name:d.name.replace(/\.[^.]+$/,""),ext:d.name.split(".").pop(),date:d.updatedAt.slice(0,10),status:({ready:"可检索",failed:"解析失败",disabled:"已停用"})[d.status]}));const kcDrafts=[];const kcState={homeInput:"",busy:state.busy};
const ready=kcDocs.filter(d=>d.status==='可检索').length;const roots=kcChildren(null);const recent=[...kcDocs].sort((a,b)=>b.date.localeCompare(a.date)||String(b.id).localeCompare(String(a.id))).slice(0,5);return `<section class="kc-home"><div class="kc-home-hero"><div class="kc-home-welcome"><span class="kc-home-eyebrow">团队知识空间</span><h2>有问题，来这里找答案。</h2><p>向知识助手提问，也可以沿着目录找到需要的材料。</p><form data-form="ask" class="kc-home-ask">${previewArea()}${kcIcon('spark')}<input name="question" required maxlength="3000" aria-label="首页知识问题" placeholder="${capabilities.images?'输入问题，或直接粘贴图片':'例如：FMEMate 的多意图处理流程是什么？'}" value="${kcEsc(kcState.homeInput)}">${imageControl()}<button class="kc-btn primary" type="submit" ${kcState.busy?'disabled':''}>开始提问</button></form><div class="kc-home-suggestions"><span>试试问</span><button data-kc-prompt="我刚接手 FMEMate，应该从哪些材料开始？">新员工从哪里开始</button><button data-kc-prompt="FMEMate 接口超时，如何排查？">接口超时怎么排查</button><button data-kc-prompt="MR 合入前需要完成哪些检查？">MR 合入前检查</button></div></div><div class="kc-home-summary"><div>${kcIcon('book')}<span>资料总数</span><strong>${kcDocs.length}<small>份</small></strong></div><div>${kcIcon('check')}<span>可用于问答</span><strong>${ready}<small>份</small></strong></div><button data-action="page" data-value="maintenance">${kcIcon('settings')}<span>待维护</span><strong>${kcDrafts.length+kcDocs.filter(d=>['解析失败','待解析'].includes(d.status)).length}<small>项</small></strong></button></div></div><div class="kc-home-section-title"><h2>从目录开始</h2><button class="kc-btn quiet" data-action="folder" data-value="">浏览全部资料 ${kcIcon('folder')}</button></div><div class="kc-home-folder-grid">${roots.map((f,i)=>`<button class="kc-home-folder" data-action="folder" data-value="${f.id}" style="--folder-tone:${['#23785e','#6179a4','#a27b43','#7c789d'][i%4]}"><div class="kc-home-folder-top">${kcIcon(f.icon||'folder')}<span>${kcChildren(f.id).length} 个子目录</span></div><h3>${kcEsc(f.name)}</h3><p>${kcEsc(f.note||'团队归档资料')}</p><footer>${kcDirectoryDocs(f.id).length} 份资料<span>${kcIcon('chev')}</span></footer></button>`).join('')}</div><div class="kc-home-lower"><section class="kc-panel"><div class="kc-home-section-title in-panel"><h2>最近更新</h2><span>文件更新与新归档</span></div><div class="kc-recent-list">${recent.map(d=>`<div class="kc-recent-row">${kcFile(d)}<div class="kc-recent-copy"><button data-action="preview" data-value="${d.id}">${kcEsc(d.name)}.${esc(d.ext)}</button><button class="kc-recent-path" data-action="folder" data-value="${d.folderId||''}" title="${kcEsc(kcFolderPath(d.folderId))}">${kcEsc(kcFolderPath(d.folderId).replace('全部资料 / ',''))}</button></div><div class="kc-recent-end">${kcBadge(d.status)}<small>${d.date}</small></div></div>`).join('')}</div></section><aside class="kc-home-learn kc-panel"><div class="kc-home-section-title in-panel"><h2>${kcIcon('grad')} 新员工阅读起点</h2></div><p>先了解业务，再准备环境，最后跟随一次真实问题处理。</p>${state.folders.filter(f=>/新员工|入门|学习/.test(f.name)).map((f,i)=>`<button class="kc-learn-step" data-action="folder" data-value="${esc(f.id)}"><span class="kc-learn-num">${i+1}</span><span><strong>${esc(f.name)}</strong><small>查看归档的学习资料</small></span>${kcIcon('chev')}</button>`).join('')||'<p>可在资料库创建入门目录，整理团队学习资料。</p>'}</aside></div><p class="kc-home-foot">${kcIcon('shield')} 资料来自团队归档，回答请结合引用来源核对。</p></section>`;}

function downloadLink(d,header=false){
 return `<a download="${esc(d.name)}" href="/api/knowledge/documents/${encodeURIComponent(d.id)}/download" class="${header?'kc-btn primary':'kv-download'}">${header?kcIcon('download')+'下载原文件':'下载'}</a>`;
}
function previewTabs(labels,index,note){
 return `<div class="kv-tabs">${labels.map((label,i)=>`<button data-kv-part="${i}" aria-pressed="${index===i}">${esc(label)}</button>`).join('')}<span>${esc(note)}</span></div>`;
}
function tableView(sheets,index,page){
 const {rows}=sheets[index];
 const [header=[]]=rows;
 const count=Math.max(0,rows.length-1);
 const size=Math.min(100,Math.floor(5000/(header.length||1)));
 const start=page*size;
 const tabs=previewTabs(sheets.map(sheet=>sheet.name),index,`${count} 条记录 · ${header.length} 列`);
 if(!header.length)return tabs+'<p class="kv-empty">空工作表</p>';
 const pager=count>size?`<div class="kv-pager"><button data-kv-page="${page-1}" ${page?'':'disabled'}>上一页</button>${start+1}–${Math.min(start+size,count)} / ${count}<button data-kv-page="${page+1}" ${start+size<count?'':'disabled'}>下一页</button></div>`:'';
 return tabs+`<div class="kv-scroll" tabindex="0"><table class="kv-grid">
 <thead><tr><th>#</th>${header.map(cell=>'<th>'+esc(cell)+'</th>').join('')}</tr></thead>
 <tbody>${rows.slice(start+1,start+1+size).map((row,i)=>`<tr><th>${start+i+1}</th>${row.map(v=>'<td>'+esc(v)+'</td>').join('')}</tr>`).join('')}</tbody>
 </table></div>`+pager;
}
function previewRenderer(data){
 if(data.error)return ()=>`<p class="kv-empty">${esc(data.error)} 仍可下载原文件。</p>`;
 if(data.sheets?.length)return (index,page)=>tableView(data.sheets,index,page);
 const markdown=typeof data.source==='string';
 const parts=new Map();
 for(const section of data.sections||[])parts.set(section.location,(parts.get(section.location)||'')+section.text);
 const labels=markdown?['阅读','Markdown 源码']:[...parts.keys()];
 return index=>{
  const text=markdown?data.source:parts.get(labels[index]);
  const body=markdown&&!index?data.html:'<pre>'+esc(text)+'</pre>';
  return previewTabs(labels,index,markdown?'Markdown':'正文预览')+
   `<div class="kv-scroll kv-paper-wrap" tabindex="0"><article class="kv-paper">${body}</article></div>`;
 };
}
async function openPreview(d){
 const dialog=document.querySelector('#dialog');
 const ext=d.name.split('.').pop().toLowerCase();
 dialog.setAttribute('aria-labelledby','kv-title');
 dialog.innerHTML=`<section class="kv-dialog">
  <div class="kv-head">${kcFile({ext})}<div class="kv-ident"><h2 id="kv-title">${esc(d.name)}</h2><small>${esc(path(d.folderId))}</small></div>
   ${downloadLink(d,true)}<button class="kc-btn icon quiet" data-dismiss aria-label="关闭原文预览">${kcIcon('close')}</button></div>
  <div class="kv-content"><p class="kv-empty">正在读取资料…</p></div>
  <div class="kv-bottom">${kcBadge({ready:'可检索',disabled:'已停用',failed:'解析失败'}[d.status])}
   ${button('移动','move',d.id,'kc-btn quiet')}
   <button class="kc-btn" data-action="ask-doc" data-value="${esc(d.id)}" ${d.status==='ready'&&!state.busy?'':'disabled'}>${kcIcon('chat')}基于此资料提问</button></div>
 </section>`;
 const panel=dialog.querySelector('.kv-dialog');
 const content=panel.querySelector('.kv-content');
 panel.querySelector('[data-dismiss]').onclick=()=>dialog.close();
 dialog.onclose=()=>{
  panel.remove();
  dialog.removeAttribute('aria-labelledby');
  dialog.onclose=null;
 };
 dialog.showModal();
 try{
  const data=await api('/documents/'+encodeURIComponent(d.id)+'/preview');
  if(!panel.isConnected)return;
  panel.querySelector('small').append(' · '+Math.ceil(data.size/1024)+' KB');
  const view=previewRenderer(data);
  let index=0;
  content.innerHTML=view(index,0);
  content.onclick=event=>{
   const tab=event.target.closest('[data-kv-part],[data-kv-page]');
   if(!tab)return;
   if(tab.hasAttribute('data-kv-part'))index=Number(tab.dataset.kvPart);
   content.innerHTML=view(index,Number(tab.dataset.kvPage||0));
   content.querySelector('[aria-pressed=true]')?.focus();
  };
 }catch(error){content.innerHTML=`<p class="kv-empty">${esc(error.message)}，可尝试下载原文件。</p>`;}
}
function fileTable(list){return `<div class="table"><table><thead><tr><th>名称</th><th>所在目录</th><th>状态</th><th>操作</th></tr></thead><tbody>${list.map(d=>`<tr><td>${button(esc(d.name),'preview',d.id)}<small>${esc(d.updatedAt.slice(0,10))}</small></td><td>${button(esc(path(d.folderId)),'folder',d.folderId||'')}</td><td>${esc({ready:'可检索',failed:'解析失败',disabled:'已停用'}[d.status])}</td><td class="kv-actions">${button('查看','preview',d.id)} ${downloadLink(d)} ${button('移动','move',d.id)} ${button(d.status==='disabled'?'启用':'停用','status',d.id)}</td></tr>`).join('')||'<tr><td colspan="4">暂无资料，请上传文档或表格。</td></tr>'}</tbody></table></div>`;}
function library(){const ids=state.recursive||state.query?descendants(state.folderId):new Set([state.folderId]);return `<div class="library"><aside><h3>资料目录</h3>${button('全部资料','folder')} ${tree()}</aside><section><nav class="crumb">${button('全部资料','folder')}${ancestors(state.folderId).map(f=>' / '+button(esc(f.name),'folder',f.id)).join('')}</nav><div class="row"><h2>${esc(state.folders.find(f=>f.id===state.folderId)?.name||'全部资料')}</h2>${button('基于此目录提问','scope',state.folderId||'','primary')}</div><div class="row"><input id="search" aria-label="搜索资料" placeholder="搜索当前目录及子目录" value="${esc(state.query)}">${state.folderId?button('重命名目录','rename',state.folderId):''}</div><label><input type="checkbox" id="recursive" ${state.recursive?'checked':''}> 包含子目录文件</label><div class="subfolders">${state.folders.filter(f=>f.parentId===state.folderId).map(f=>button('▱ '+esc(f.name),'folder',f.id)).join('')}</div>${fileTable(state.documents.filter(d=>ids.has(d.folderId)&&d.name.toLowerCase().includes(state.query.toLowerCase())))}</section></div>`;}
function chat(){return `<section class="chat"><div class="row"><h2>知识问答</h2>${button('新对话','new-chat')}</div><label>检索范围 <select id="scope">${options(state.folderId)}</select></label><p class="muted">${state.currentDoc?'仅检索 '+esc(state.currentDoc.name)+'。':'包含全部子目录，仅使用已成功解析且启用的资料。'}回答 · ${esc(capabilities.text)}</p><div class="messages">${state.messages.map(m=>`<article class="message ${m.role}"><strong>${m.role==='user'?'你':'知识助手'}</strong>${m.picture?`<img class="kc-sent-picture" src="${esc(m.picture)}" alt="已发送的图片">`:''}<p>${esc(m.text)}</p>${(m.sources||[]).map((s,i)=>button(`[${i+1}] ${esc(s.name)} · ${esc(s.location)}`,'preview',s.documentId)).join('')}</article>`).join('')||'<div class="empty"><h2>从团队资料中，找到答案。</h2><p>业务怎么运转、流程怎么走、问题怎么查，都可以从这里开始。</p></div>'}</div><form data-form="ask">${previewArea()}<textarea name="question" aria-label="输入知识问题" placeholder="${capabilities.images?'输入问题，或直接粘贴图片':'输入问题…'}" required maxlength="3000" ${state.busy?'disabled':''}></textarea>${imageControl()}<button type="submit" class="primary" ${state.busy?'disabled':''}>${state.busy?'正在查找资料并回答…':'发送'}</button></form></section>`;}

const kcEsc=esc;const kcChildren=id=>state.folders.filter(f=>f.parentId===id);const kcDirectoryDocs=docs;const kcFolderPath=path;
function kcBadge(s){return '<span class="kc-pill '+({'解析失败':'error','已停用':'gray','待解析':'warn','待确认':'warn'}[s]||'')+'">'+(s==='可检索'?kcIcon('check'):'')+kcEsc(s)+'</span>';}
function kcFile(d){return '<span class="kc-file-icon '+kcEsc(d.ext)+'">'+({docx:'W',doc:'W',pdf:'PDF',pptx:'P',ppt:'P',md:'MD',csv:'CSV',xls:'X',xlsx:'X'}[d.ext]||'TXT')+'</span>';}
function renderShell(){
const p=state.page;
return `<div class="kc"><aside class="kc-sidebar"><a class="kc-brand" href="/index.html#/home/tools"> <div class="kc-mark">${kcIcon('layers')}</div><div>Ops Studio<small>研发协作工作台</small></div></a><div class="kc-nav-label">工作空间</div><nav class="kc-nav" aria-label="主导航"><a href="/index.html#/home/tools">${kcIcon("grid")}<span>返回工具中心</span></a></nav><div class="kc-side-note"><strong>让经验留在团队里</strong>整理一次，反复受益。<br>让每个问题都有迹可循。</div><div class="kc-side-bottom"><div class="kc-avatar">知</div><div><strong>团队知识</strong><small>V0.2.225</small></div></div></aside>
<div class="kc-main"><header class="kc-top"><a class="kc-mobile-brand" href="#home"><span class="kc-mark">${kcIcon('layers')}</span>Ops Studio</a><a class="kc-desktop-crumb" href="/index.html#/home/tools">工具中心</a><span class="kc-desktop-crumb">/</span><strong>知识中心</strong><span class="spacer"></span><button class="kc-btn" data-action="models">${kcIcon('settings')}模型设置</button><span class="kc-demo">团队知识空间</span><span style="width:1px;height:15px;background:#e3e9e4;margin:0 4px"></span><div class="kc-avatar">知</div></header><main class="kc-content"><div class="kc-heading"><div><h1>知识中心</h1><p>汇聚业务资料、流程规范与问题经验，让知识随时可用。</p></div><button class="kc-btn" data-action="new-folder">新建目录</button><button class="kc-btn primary" data-action="upload">${kcIcon('plus')}上传资料</button></div><nav class="kc-tabs" aria-label="知识中心功能">${[['home','grid','首页'],['chat','chat','知识问答'],['library','folder','资料库'],['maintenance','settings','知识维护']].map(([id,icon,label])=>`<button data-action="page" data-value="${id}" class="${p===id?'active':''}" ${p===id?'aria-current="page"':''}>${kcIcon(icon)}${label}${id==='library'?`<span class="kc-count">${state.documents.length}</span>`:id==='maintenance'?`<span class="kc-count">${state.documents.filter(d=>d.status==='failed').length}</span>`:''}</button>`).join('')}<span class="kc-tab-note">${kcIcon('shield')} 团队知识 · 团队可见</span></nav>${state.error?`<p class="error" role="alert">${esc(state.error)}</p>`:''}${p==='home'?home():p==='chat'?chat():p==='library'?library():fileTable(state.documents.filter(d=>d.status!=='ready'))}</main></div><dialog id="dialog"></dialog></div>`;
}

function render(){releasePicture();root.innerHTML=renderShell();}
async function refresh(){const data=await api('');state.folders=data.folders;state.documents=data.documents;render();}
const capabilities={text:'Pi CLI',vision:'',images:false,docs:false};
let draftPicture=null;
function releasePicture(){
 if(draftPicture)URL.revokeObjectURL(draftPicture.url);
 draftPicture=null;
}
function clearChat(){
 state.currentDoc=null;
 for(const message of state.messages)if(message.picture)URL.revokeObjectURL(message.picture);
 state.messages=[];
}
function imageControl(){
 if(!capabilities.images)return '';
 return `<input type="file" id="kc-picture" hidden accept="image/jpeg,image/png,image/webp">
 <button type="button" class="kc-paste-icon" data-action="picture" aria-label="选择图片" title="选择图片，也可以直接粘贴" ${state.busy?'disabled':''}>${kcIcon('picture')}</button>`;
}
function previewArea(){
 return '<div id="kc-paste-preview" aria-live="polite"></div>';
}
function updatePicture(file){
 const preview=root.querySelector('#kc-paste-preview');
 const input=root.querySelector('[data-form=ask] [name=question]');
 if(!preview||!input||state.busy)return;
 preview.querySelector('[role=alert]')?.remove();
 let issue='';
 if(file&&!capabilities.images)issue='请在模型设置中启用带图提问';
 else if(file&&(!file.size||file.size>5*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type))){
  issue='请选择 5 MB 以内的 PNG、JPEG 或 WebP 图片';
 }
 if(issue){
  const error=document.createElement('div');
  error.setAttribute('role','alert');
  error.textContent=issue;
  preview.append(error);
  return;
 }
 releasePicture();
 if(file)draftPicture={file,url:URL.createObjectURL(file)};
 input.required=!draftPicture;
 preview.innerHTML=draftPicture?`<div class="kc-paste-card"><img src="${esc(draftPicture.url)}" alt="待发送的图片"><button type="button" data-action="remove-picture" aria-label="移除图片" title="移除图片">${kcIcon('close')}</button></div>`:'';
 input.focus();
}
root.addEventListener('paste',event=>{
 if(!event.target.matches('[data-form=ask] [name=question]')||state.busy)return;
 const data=event.clipboardData;
 const file=Array.from(data?.files||[]).find(f=>f.type.startsWith('image/'))||
  Array.from(data?.items||[]).find(item=>item.kind==='file'&&item.type.startsWith('image/'))?.getAsFile();
 if(!file)return;
 event.preventDefault();
 updatePicture(file);
});
function pictureData(file){
 if(file.size>5*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('请选择 5 MB 以内的 PNG、JPEG 或 WebP 图片');
 return new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onerror=()=>reject(Error('图片读取失败'));
  reader.onload=()=>resolve(reader.result.split(',')[1]);
  reader.readAsDataURL(file);
 });
}
async function openModels(){
 const draft=await api('/models');
 for(const c of [draft.text,draft.vision]){
  c.contextWindow=String(c.contextWindow??'');
  c.maxOutputTokens=String(c.maxOutputTokens??'');
 }
 const dialog=document.querySelector('#dialog');
 let tab='text',busy=false;
 function draw(){
  const m={tab,draft,notice:''};
  dialog.innerHTML=kcModelDialog(m);
 }
 function payload(kind){
  const {active,url,model,key}=draft[kind];
  const {contextWindow,maxOutputTokens}=draft[kind];
  if(!active&&kcTokenError(draft[kind]))return {active,url,model,key};
  return {active,url,model,key,
   contextWindow:contextWindow?Number(contextWindow):undefined,
   maxOutputTokens:maxOutputTokens?Number(maxOutputTokens):undefined};
 }
 function notice(message){dialog.querySelector('.km-notice').textContent=message;}
 dialog.oninput=e=>{
  const name=e.target.dataset.mfield;
  if(!name)return;
  const c=draft[tab];
  c[name]=name==='active'?e.target.value==='api':e.target.type==='checkbox'?e.target.checked:e.target.value;
  if(name==='active')draw();
  if(name==='contextWindow'||name==='maxOutputTokens'){
   const tip=dialog.querySelector('#km-budget');
   tip.textContent=kcTokenBudget(c,tab==='vision');
   tip.dataset.invalid=String(Boolean(kcTokenError(c)));
  }
  if(name==='model')dialog.querySelector('[data-summary="'+tab+'"]').textContent=c.model||'待配置';
  notice('');
 };
 dialog.onclick=async e=>{
  const action=e.target.closest('[data-kmodel]')?.dataset.kmodel;
  if(!action||busy)return;
  if(action==='close'){dialog.close();return;}
  if(['text','vision'].includes(action)){tab=action;draw();return;}
  if(action==='clear'){draft[tab].key='';draft[tab].hasKey=false;draw();return;}
  for(const k of action==='check'?[tab]:['text','vision']){
   const issue=kcModelProblem(k,draft[k]);
   if(issue){tab=k;draw();notice(issue);return;}
  }
  busy=true;
  for(const el of dialog.querySelectorAll('button,input,select'))el.disabled=true;
  try{
   if(action==='check'){
    notice('正在测试连接…');
    await api('/models/test','POST',draft[tab].active?{kind:tab,provider:payload(tab)}:{kind:'pi'});
    notice('连接成功，模型已返回结果。');
   }else{
    const {docs,images}=draft.vision;
    await api('/models','PUT',{text:payload('text'),vision:{...payload('vision'),docs,images}});
    Object.assign(capabilities,{text:draft.text.active?draft.text.model:'Pi CLI',vision:draft.vision.active?draft.vision.model:'',
     docs:draft.vision.active&&docs,images:draft.vision.active&&images});
    dialog.close();
    state.error='';render();
   }
  }catch(err){notice(err.message);}
  finally{
   busy=false;
   for(const el of dialog.querySelectorAll('button,input,select'))el.disabled=false;
   const test=dialog.querySelector('[data-kmodel="check"]');
   if(test)test.disabled=tab==='vision'&&!draft.vision.active;
  }
 };
 dialog.oncancel=e=>{if(busy)e.preventDefault();};
 dialog.onclose=()=>{
  dialog.oninput=dialog.onclick=dialog.oncancel=dialog.onclose=null;
  dialog.removeAttribute('aria-labelledby');dialog.replaceChildren();
 };
 dialog.setAttribute('aria-labelledby','kc-modal-title');
 draw();dialog.showModal();
}
function kcTokenError(c){
 for(const value of [c.contextWindow,c.maxOutputTokens]){
  if(value!==''&&(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)<1))return 'Token 数量必须为正整数。';
 }
 if(c.contextWindow&&c.maxOutputTokens&&Number(c.maxOutputTokens)>=Number(c.contextWindow))return '最大输出 Token 必须小于上下文窗口。';
 return '';
}
function kcTokenBudget(c,vision){
 const issue=kcTokenError(c);
 if(issue)return issue;
 if(!c.contextWindow||!c.maxOutputTokens)return '按模型实际规格填写。留空时不额外限制该项。';
 const remaining=Number(c.contextWindow)-Number(c.maxOutputTokens);
 return '输入预算 '+remaining.toLocaleString('en-US')+' Token · '+(vision?'包含提示词和图片，图片用量由模型决定。':'包含提示词、问题、历史对话和检索资料。');
}
function kcModelDialog(m){
 const vision=m.tab==='vision',c=m.draft[m.tab];
 const status=(k)=>m.draft[k].active?m.draft[k].model||'待配置':k==='text'?'Pi CLI':'未启用';
 const toggle=(name,label)=>`<label><input type="checkbox" data-mfield="${name}" ${c[name]?'checked':''}>${label}</label>`;
 return `<section class="kc-models">
 <div class="kc-dialog-header"><div><h2 id="kc-modal-title">模型设置</h2><p>仅用于知识中心 · 向量检索始终使用本地 BGE</p></div><button class="kc-btn quiet icon" data-kmodel="close" aria-label="关闭">${kcIcon('close')}</button></div>
 <div class="kc-dialog-content">
 <div class="km-tabs">${['text','vision'].map(k=>`<button data-kmodel="${k}" aria-pressed="${k===m.tab}">${kcIcon(k==='text'?'chat':'picture')}<span>${k==='text'?'文本模型':'视觉模型'}<small data-summary="${k}">${kcEsc(status(k))}</small></span></button>`).join('')}</div>
 <div class="km-line"><strong>${vision?'图片识别':'回答生成'}</strong><select aria-label="接入方式" data-mfield="active"><option value="off" ${!c.active?'selected':''}>${vision?'不启用':'Pi CLI'}</option><option value="api" ${c.active?'selected':''}>OpenAI 兼容 API</option></select></div>
 ${c.active?`<div class="km-fields">
 <label>接口地址 <small>完整的 Chat Completions 地址</small><input data-mfield="url" type="url" value="${kcEsc(c.url)}" placeholder="https://${m.tab}.example.com/v1/chat/completions" autocomplete="off"></label>
 <label>模型 ID<input data-mfield="model" value="${kcEsc(c.model)}" placeholder="${vision?'vision-model':'text-model'}" maxlength="120" autocomplete="off"></label>
 <label>API Key <small>${c.hasKey?'已设置，留空保留':'可选'}</small><input type="password" autocomplete="new-password" data-mfield="key" placeholder="${c.hasKey?'••••••••':'无需认证可留空'}" value="${esc(c.key||'')}"></label>
 ${c.hasKey?'<button class="kc-link" data-kmodel="clear">清除已保存的密钥</button>':''}
 <label>上下文窗口 <small>Token</small><input data-mfield="contextWindow" type="text" inputmode="numeric" placeholder="模型默认" value="${kcEsc(c.contextWindow)}" aria-describedby="km-budget"></label>
 <label>最大输出 Token<input data-mfield="maxOutputTokens" type="text" inputmode="numeric" placeholder="模型默认" value="${kcEsc(c.maxOutputTokens)}" aria-describedby="km-budget"></label>
 <div id="km-budget" role="status" data-invalid="${!!kcTokenError(c)}">${kcEsc(kcTokenBudget(c,vision))}</div>
 </div>${vision?`<div class="km-tasks">${toggle('docs','识别文档插图和扫描页')}${toggle('images','允许带图提问')}</div>`:''}`:
 `<div class="km-default">${kcIcon(vision?'picture':'chat')}<div><strong>${vision?'仅处理可提取的文字':'使用本机 Pi 的模型、上下文窗口和输出设置'}</strong><p>${vision?'选择 OpenAI 兼容 API 后，可以独立开启文档识别和带图提问。':'也可以切换到 OpenAI 兼容 API，直接指定回答问题的模型。'}</p></div></div>`}
 <p class="km-hint">${vision?(c.active?'图片发给视觉模型。文档识别结果加入知识库，提问配图仅用于当前问答。':'未启用时，扫描页和图片不参与检索。'):'文本模型接收问题、对话历史和检索到的资料。配图只传识别文字。'}</p>
 <div class="km-line"><small>测试仅发送示例内容</small><button class="kc-btn" data-kmodel="check" ${vision&&!c.active?'disabled':''}>测试连接</button></div>
 <p class="km-notice" role="status">${kcEsc(m.notice)}</p>
 </div><div class="kc-dialog-footer"><small>当前实例共享设置</small><button class="kc-btn" data-kmodel="close">取消</button><button class="kc-btn primary" data-kmodel="save">保存设置</button></div></section>`;
}
function kcModelProblem(k,c){
 if(!c.active)return '';
 const tokenError=kcTokenError(c);
 if(tokenError)return tokenError;
 let url;
 try{url=new URL(c.url.trim())}catch{return '请输入完整的接口地址。'}
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||!url.pathname.endsWith('/v1/chat/completions'))return '请使用以 /v1/chat/completions 结尾的 HTTP(S) 地址，不要包含密钥或参数。';
 if(!c.model.trim())return '请填写模型 ID。';
 if(k==='vision'&&!c.docs&&!c.images)return '请选择至少一种图片用途，或关闭视觉模型。';
 return '';
}
function openUpload(){
 const dialog=document.querySelector('#dialog');
 dialog.setAttribute('aria-labelledby','upload-title');
 dialog.innerHTML=`<form class="kc-import">
  <div class="kc-dialog-header"><div><h2 id="upload-title">上传资料</h2><p>选择多个文件，或导入整个文件夹并保留目录层级。</p></div>
   <button type="button" class="kc-btn quiet icon" data-dismiss aria-label="关闭弹窗">${kcIcon('close')}</button></div>
  <div class="kc-dialog-content">
   <div class="kc-drop" id="kc-drop">${kcIcon('upload')}<p>拖放文件到这里</p>
    <small>Markdown (.md) · DOCX · PDF · PPTX · CSV · XLSX · XLS　每个文件 ≤ 50 MB</small>
    <div class="kc-upload-buttons">
     <button type="button" class="kc-btn primary" data-picker="files" autofocus>选择文件</button>
     <button type="button" class="kc-btn" data-picker="directory">${kcIcon('folder')}选择文件夹</button>
    </div>
    ${capabilities.docs?`<div class="km-route">文档插图与扫描页 → ${esc(capabilities.vision)} → 本地 BGE 检索</div>`:''}
    <input type="file" id="files"  multiple hidden accept=".md,.docx,.pdf,.pptx,.csv,.xlsx,.xls">
    <input type="file" id="directory" webkitdirectory multiple hidden>
   </div>
   <div class="kc-field"><label for="upload-folder">归档到目录</label><select class="kc-select" id="upload-folder">${options(state.folderId)}</select></div>
   <div class="error" role="alert"></div>
   <strong class="kc-count-label" role="status"></strong>
   <div class="kc-upload-list"></div>
  </div>
  <div class="kc-dialog-footer"><button type="button" class="kc-btn" data-dismiss>取消</button><button class="kc-btn primary" type="submit" disabled>开始归档</button></div>
 </form>`;
 const form=dialog.querySelector('form');
 const drop=form.querySelector('#kc-drop');
 const list=form.querySelector('.kc-upload-list');
 const error=form.querySelector('[role=alert]');
 const status=form.querySelector('[role=status]');
 const submit=form.querySelector('[type=submit]');
 const folder=form.querySelector('select');
 const pending=new Map();
 let busy=false;
 function drawQueue(){
  submit.disabled=busy||!pending.size;
  submit.textContent=busy?'正在归档…':'开始归档'+(pending.size?'（'+pending.size+'）':'');
  status.textContent=pending.size?'已选择 '+pending.size+' 个文件':'';
  list.innerHTML=Array.from(pending,([key,file])=>`<div class="kc-upload-row">
   ${kcFile({ext:file.name.split('.').pop().toLowerCase()})}
   <span class="file">${esc(file.name)}<small>${file.webkitRelativePath?esc(key)+' · ':''}${Math.ceil(file.size/1024)} KB</small></span>
   <button type="button" data-remove="${esc(key)}" aria-label="移除 ${esc(file.name)}">${kcIcon('close')}</button></div>`).join('');
 }
 function enqueue(files){
  if(busy)return;
  const warnings=[];
  for(const file of files){
   const key=file.webkitRelativePath||file.name;
   if(!/\.(md|pdf|pptx|docx|csv|xlsx?)$/i.test(file.name))warnings.push('暂不支持 '+file.name);
   else if(file.size>50*1024*1024)warnings.push(file.name+' 超过 50 MB');
   else if(key.split('/').some(part=>!part||part==='.'||part==='..'||part.includes('\\')))warnings.push('目录路径无效');
   else if(pending.has(key))warnings.push(file.name+' 已在清单中');
   else pending.set(key,file);
  }
  error.textContent=warnings.join('；');
  drawQueue();
 }
 form.onclick=e=>{
  const button=e.target.closest('button');
  if(!button||busy)return;
  if(button.hasAttribute('data-dismiss'))dialog.close();
  if(button.dataset.picker)form.querySelector('#'+button.dataset.picker).click();
  if(button.dataset.remove){pending.delete(button.dataset.remove);error.textContent='';drawQueue();}
 };
 form.onchange=e=>{if(e.target.type==='file'){enqueue(e.target.files);e.target.value='';}};
 drop.ondragover=e=>{e.preventDefault();if(!busy)drop.classList.add('over');};
 drop.ondragleave=()=>drop.classList.remove('over');
 drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');enqueue(e.dataTransfer.files);};
 dialog.oncancel=e=>{if(busy)e.preventDefault();};
 dialog.onclose=()=>{dialog.removeAttribute('aria-labelledby');dialog.oncancel=null;dialog.onclose=null;dialog.replaceChildren();};
 form.onsubmit=async e=>{
  e.preventDefault();
  if(busy||!pending.size)return;
  busy=true;
  error.textContent='';
  const total=pending.size;
  const destination=folder.value||null;
  drawQueue();
  for(const control of form.elements)control.disabled=true;
  try{
   for(const [key,file] of pending){
    let parentId=destination;
    status.textContent=`正在归档 ${total-pending.size+1}/${total}：${file.name}`;
    for(const name of key.split('/').slice(0,-1)){
     let child=state.folders.find(f=>f.parentId===parentId&&f.name===name);
     if(!child){
      child=await api('/folders','POST',{name,parentId});
      state.folders.push(child);
     }
     parentId=child.id;
    }
    const body=new FormData();
    body.append('folderId',parentId||'');
    body.append('file',file);
    await api('/documents','POST',body);
    pending.delete(key);
   }
  }catch(err){
   error.textContent=err.message;
   busy=false;
   for(const control of form.elements)control.disabled=false;
   drawQueue();
   return;
  }
  dialog.close();
  navigate('library',destination);
  try{await refresh();}catch(err){state.error=err.message;render();}
 };
 dialog.showModal();
}
function modal(html){const dialog=document.querySelector('#dialog');dialog.innerHTML=`${html}<form method="dialog"><button>关闭</button></form>`;dialog.showModal();}
function navigate(page,folderId=state.folderId){if(page!=='chat'&&state.currentDoc)clearChat();state.page=page;state.folderId=folderId;state.query='';history.pushState({},'',`#${page}${folderId?'?folder='+folderId:''}`);render();}
async function ask(question,picture=null){
 if(state.busy)return;
 const text=question.trim()||(picture?'请帮我解读这张图片。':'');
 if(!text){render();return;}
 const history=state.messages.slice(-10).map(({role,text})=>({role,text:text.slice(0,12000)}));
 if(picture)draftPicture=null;
 state.messages.push({role:'user',text,picture:picture?.url});
 state.busy=true;state.error='';state.page='chat';render();
 let failed=false;
 try{
  const image=picture?await pictureData(picture.file):undefined;
  const result=await api('/ask','POST',{question:text,folderId:state.folderId,documentId:state.currentDoc?.id,history,image});
  state.messages.push({role:'assistant',text:result.answer,sources:result.sources});
 }catch(e){
  failed=true;state.error=e.message;state.messages.pop();
  if(picture)URL.revokeObjectURL(picture.url);
 }finally{
  state.busy=false;render();
  if(failed&&state.page==='chat'){
   root.querySelector('[name=question]').value=question;
   if(picture&&capabilities.images)updatePicture(picture.file);
  }
 }
}
root.addEventListener('click',async event=>{const prompt=event.target.closest('[data-kc-prompt]');if(prompt){await ask(prompt.dataset.kcPrompt);return;}const b=event.target.closest('[data-action]');if(!b)return;const {action,value}=b.dataset;if(state.busy&&['scope','new-chat','folder'].includes(action))return;try{state.error='';
 if(action==='page')navigate(value);
 if(action==='folder')navigate('library',value||null);
 if(action==='scope'){clearChat();navigate('chat',value||null);}
 if(action==='new-chat'){if(state.busy)return;clearChat();render();}
 if(action==='new-folder'||action==='rename'){const f=state.folders.find(f=>f.id===value);modal(`<h2>${f?'重命名目录':'新建目录'}</h2><form data-form="folder" data-id="${f?.id||''}"><label>目录名称<input name="name" required maxlength="160" value="${esc(f?.name||'')}"></label><label>上级目录<select name="parentId" ${f?'disabled':''}>${options(f?.parentId||state.folderId)}</select></label><button class="primary">保存</button></form>`);}
 if(action==='move'){if(b.closest('.kv-dialog'))document.querySelector('#dialog').close();modal(`<h2>移动资料</h2><form data-form="move" data-id="${value}"><select name="folderId">${options(state.documents.find(d=>d.id===value).folderId)}</select><button class="primary">确认移动</button></form>`);}
 if(action==='status'){const d=state.documents.find(d=>d.id===value);await api('/documents/'+value,'PUT',{folderId:d.folderId,status:d.status==='disabled'?'ready':'disabled'});await refresh();}
 if(action==='preview')await openPreview(state.documents.find(d=>d.id===value));
 if(action==='ask-doc'&&!state.busy){
  clearChat();
  state.currentDoc=state.documents.find(d=>d.id===value);
  navigate('chat',state.currentDoc.folderId);
  root.querySelector('[name=question]').focus();
 }
 if(action==='models')await openModels();
 if(action==='picture')root.querySelector('#kc-picture').click();
 if(action==='remove-picture')updatePicture(null);
 if(action==='upload')openUpload();
 }catch(e){state.error=e.message;render();}});
root.addEventListener('input',event=>{if(event.target.id==='search'){state.query=event.target.value;const pos=event.target.selectionStart;render();const input=document.querySelector('#search');input.focus();input.setSelectionRange(pos,pos);}});
root.addEventListener('change',event=>{if(event.target.id==='kc-picture'){
 const file=event.target.files[0];
 if(file)updatePicture(file);
 event.target.value='';
 return;
}if(event.target.id==='recursive'){state.recursive=event.target.checked;render();}if(event.target.id==='scope'){if(state.busy){event.target.value=state.folderId||'';return;}state.folderId=event.target.value||null;clearChat();render();}});
root.addEventListener('submit',async event=>{const form=event.target;if(!form.dataset.form)return;event.preventDefault();const data=new FormData(form);const submit=form.querySelector('button[type=submit]')||form.querySelector('button');submit.disabled=true;try{
 if(form.dataset.form==='ask'){await ask(String(data.get('question')),draftPicture);return;}
 if(form.dataset.form==='folder'){const old=state.folders.find(f=>f.id===form.dataset.id);await api('/folders'+(old?'/'+old.id:''),old?'PUT':'POST',{name:data.get('name'),parentId:old?old.parentId:data.get('parentId')||null});}
 if(form.dataset.form==='move'){const d=state.documents.find(d=>d.id===form.dataset.id);await api('/documents/'+d.id,'PUT',{folderId:data.get('folderId')||null,status:d.status});}
 await refresh();
 }catch(e){const p=document.createElement('p');p.className='error';p.setAttribute('role','alert');p.textContent=e.message;form.append(p);submit.disabled=false;}});
function restoreRoute(){if(state.currentDoc)clearChat();const [page,query]=location.hash.slice(1).split('?');state.page=['home','library','chat','maintenance'].includes(page)?page:'home';const id=new URLSearchParams(query).get('folder');state.folderId=state.folders.some(f=>f.id===id)?id:null;render();}
window.addEventListener('popstate',restoreRoute);
Promise.all([refresh(),api('/capabilities').then(c=>Object.assign(capabilities,c))]).then(restoreRoute).catch(e=>{state.error=e.message;render();});
