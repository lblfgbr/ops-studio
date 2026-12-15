import './knowledge-center.css';
// Shared visual language from the accepted prototype; data comes from the knowledge API.
const kcIcons={download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',picture:'<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="1.5"/><path d="m4 18 5-5 3 3 4-5 5 6"/>',book:'<path d="M3 4h6a4 4 0 0 1 3 2 4 4 0 0 1 3-2h6v15h-6a4 4 0 0 0-3 2 4 4 0 0 0-3-2H3z"/><path d="M12 6v15"/>',chat:'<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2v-9A9 9 0 1 1 21 11.5Z"/><path d="M7 9h9M7 13h6"/>',grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',layers:'<path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>',spark:'<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4zM20 2v4m-2-2h4"/>',upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',plus:'<path d="M12 5v14M5 12h14"/>',folder:'<path d="M3 7V4h6l2 3h10v13H3z"/>',search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',shield:'<path d="m12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6z"/><path d="m8 12 3 3 5-6"/>',file:'<path d="M14 2H5v20h14V7zM14 2v5h5M8 12h8M8 16h6"/>',wrench:'<path d="M14 5a5 5 0 0 0-5 7L3 18a2 2 0 0 0 3 3l7-7a5 5 0 0 0 7-6l-4 3-3-3 3-4z"/>',grad:'<path d="m2 9 10-5 10 5-10 5zM6 11v6c3 3 9 3 12 0v-6M22 9v8"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>',check:'<path d="m5 12 4 4L19 6"/>',chev:'<path d="m9 5 7 7-7 7"/>',filter:'<path d="M3 5h18l-7 8v7l-4-2v-5z"/>',pin:'<path d="m8 3 8 0-1 7 3 4H6l3-4zM12 14v8"/>',thumb:'<path d="M7 10 12 3c3 0 2 4 1 6h6c2 0 2 2 1 4l-2 7H7zM3 10h4v10H3z"/>',copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V3H3v12h5"/>',alert:'<path d="m12 3 10 18H2zM12 9v5m0 3h.01"/>',settings:'<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="white"/><circle cx="16" cy="17" r="3" fill="white"/>',link:'<path d="m10 13 4-4M8 15l-2 2a3 3 0 0 1-4-4l5-5a3 3 0 0 1 4 0m2 3a3 3 0 0 1 0-4l5-5a3 3 0 0 1 4 4l-2 2"/>',back:'<path d="M20 12H4m6-6-6 6 6 6"/>',light:'<path d="M9 18h6m-6 3h6M8 14a7 7 0 1 1 8 0l-1 2H9z"/>'};
function kcIcon(n){return '<span class="kc-icon"><svg viewBox="0 0 24 24" aria-hidden="true">'+(kcIcons[n]||kcIcons.file)+'</svg></span>';}
const root=document.querySelector('#knowledge-app');
const state={folders:[],documents:[],folderId:null,page:'home',query:'',recursive:false,filter:'',busy:false,error:''};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(path,method='GET',body){const res=await fetch('/api/knowledge'+path,{method,...(body instanceof FormData?{body}:body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const data=await res.json();if(!res.ok)throw Error(data.message||'请求失败');return data;}
function ancestors(id){const result=[];const visited=new Set();while(id&&!visited.has(id)){visited.add(id);const f=state.folders.find(f=>f.id===id);if(!f)break;result.unshift(f);id=f.parentId;}return result;}
function path(id){return ['全部资料',...ancestors(id).map(f=>f.name)].join(' / ');}
function descendants(id){const ids=new Set([id]);let changed=true;while(changed){changed=false;for(const f of state.folders)if(ids.has(f.parentId)&&!ids.has(f.id)){ids.add(f.id);changed=true;}}return ids;}
function docs(id){const ids=descendants(id);return state.documents.filter(d=>ids.has(d.folderId));}
const button=(label,action,value='',cls='')=>`<button class="${cls}" data-action="${action}" data-value="${esc(value)}">${label}</button>`;
function options(selected){return `<option value="">全部资料</option>`+state.folders.map(f=>`<option value="${f.id}" ${selected===f.id?'selected':''}>${esc(path(f.id))}</option>`).join('');}
const personalKey='ops-studio.knowledge.v1';
const personal={recent:[],favorites:[],folders:[]};
try{
 const saved=JSON.parse(localStorage.getItem(personalKey));
 for(const key of Object.keys(personal)){
  if(Array.isArray(saved?.[key]))personal[key]=saved[key].filter(id=>typeof id==='string');
 }
}catch{/* Private browsing may block persistent storage. */}
function remember(key,id,toggle=false){
 const ids=personal[key];
 const next=ids.filter(item=>item!==id);
 if(!toggle||!ids.includes(id))next.unshift(id);
 personal[key]=toggle?next:next.slice(0,12);
 try{localStorage.setItem(personalKey,JSON.stringify(personal));}catch{/* Keep this session usable. */}
}
function favorite(d){
 const active=personal.favorites.includes(d.id);
 const title=(active?'取消收藏':'收藏')+d.name;
 return `<button class="bookmark" aria-pressed="${active}" title="${esc(title)}" aria-label="${esc(title)}" data-action="favorite" data-value="${esc(d.id)}">${active?'★':'☆'}</button>`;
}
function collection(title,list,empty){
 return `<section class="kc-panel"><div class="kc-home-section-title in-panel"><h2>${title}</h2><span>${list.length} 份</span></div>
 <div class="kc-recent-list">${list.map(d=>`<div class="kc-recent-row">
  ${kcFile({ext:d.name.split('.').pop().toLowerCase()})}
  <div class="kc-recent-copy">${button(esc(d.name),'preview',d.id)}
   ${button(esc(path(d.folderId)),'folder',d.folderId||'','kc-recent-path')}</div>
  ${favorite(d)}</div>`).join('')||`<p class="muted">${empty}</p>`}</div></section>`;
}
function home(){
 const byId=new Map(state.documents.map(d=>[d.id,d]));
 const lookup=ids=>ids.map(id=>byId.get(id)).filter(Boolean);
 const folders=new Map(state.folders.map(f=>[f.id,f]));
 const common=[...new Set([...personal.folders,...kcChildren(null).map(f=>f.id)])].map(id=>folders.get(id)).filter(Boolean).slice(0,4);
 const newest=[...state.documents].sort((a,b)=>(b.createdAt||b.updatedAt).localeCompare(a.createdAt||a.updatedAt)).slice(0,6);
 return `<section class="kc-home">
 <div class="kc-home-hero"><div class="kc-home-welcome"><span class="kc-home-eyebrow">团队知识空间</span>
 <h2>向团队知识库提问</h2><p>根据团队资料回答，点击引用即可查看原文。</p><form data-form="ask" class="kc-home-ask">${previewArea()}${kcIcon('spark')}<textarea rows="1" name="question" required maxlength="3000" aria-label="首页知识问题" placeholder="${capabilities.images?'输入问题，或直接粘贴图片':'例如：FMEMate 的多意图处理流程是什么？'}"></textarea>${imageControl()}<button class="kc-btn primary" type="submit" ${state.busy?'disabled':''}>开始提问</button></form><div class="kc-home-suggestions"><span>试试问</span><button data-kc-prompt="我刚接手 FMEMate，应该从哪些材料开始？">新员工从哪里开始</button><button data-kc-prompt="FMEMate 接口超时，如何排查？">接口超时怎么排查</button><button data-kc-prompt="MR 合入前需要完成哪些检查？">MR 合入前检查</button></div></div><div class="kc-home-summary"><div>${kcIcon('book')}<span>资料总数</span><strong>${byId.size}<small>份</small></strong></div><div>${kcIcon('check')}<span>可用于问答</span><strong>${state.documents.filter(d=>d.status==='ready').length}<small>份</small></strong></div><button data-action="page" data-value="library">${kcIcon('folder')}<span>资料目录</span><strong>${folders.size}<small>个</small></strong></button></div></div>
 <form data-form="search" class="kc-home-ask" role="search">${kcIcon('search')}<input name="q" type="search" aria-label="全局搜索" placeholder="搜索所有文件名和目录名"><button type="submit" class="kc-btn soft">搜索资料</button></form>
 <div class="kc-home-section-title"><h2>常用目录</h2>${button('浏览全部资料 '+kcIcon('chev'),'folder','','kc-btn quiet')}</div>
 <div class="kc-home-folder-grid">${common.map(f=>`<button class="kc-home-folder" data-action="folder" data-value="${esc(f.id)}" title="${esc(path(f.id))}">
 <div class="kc-home-folder-top">${kcIcon('folder')}<span>${kcChildren(f.id).length} 个子目录</span></div>
 <h3>${esc(f.name)}</h3><footer>${docs(f.id).length} 份资料<span>${kcIcon('chev')}</span></footer></button>`).join('')||button('前往资料库创建目录','folder')}</div>
 <div class="kc-home-lower">
 ${collection('最近上传',newest,'还没有资料，点击右上角上传。')}
 ${collection('最近浏览',lookup(personal.recent),'打开过的资料会显示在这里。')}
 ${collection('我的收藏',lookup(personal.favorites),'点击文件旁的 ☆ 收藏资料。')}
 </div></section>`;
}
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
function slideView(slide){
 const {width,height,items}=slide;
 if(!items.length)return '<p class="kv-empty">此页无可显示的文字或图片，可下载原件查看。</p>';
 const positioned=items.every(i=>i.w>0&&i.h>0&&Number.isFinite(i.x+i.y+i.w+i.h+i.font));
 return `<div class="kv-slide" style="${positioned?'aspect-ratio:'+width+'/'+height:''}">`+items.map(i=>{
  const style=positioned?`position:absolute;left:${100*i.x}%;top:${100*i.y}%;width:${100*i.w}%;height:${100*i.h}%;font-size:${100*i.font}cqw`:'';
  const body=i.src?`<img src="${esc(i.src)}" alt="幻灯片插图">`:i.rows.length?
   '<table>'+i.rows.map(row=>'<tr>'+row.map(c=>'<td>'+esc(c)+'</td>').join('')+'</tr>').join('')+'</table>':esc(i.text);
  return `<div style="${style}">${body}</div>`;
 }).join('')+'</div>';
}
function enlarge(image){
 const dialog=document.createElement('dialog');
 dialog.className='kv-zoom';
 dialog.setAttribute('aria-label','放大查看');
 dialog.innerHTML='<button type="button" aria-label="关闭大图">×</button>';
 dialog.append(image.cloneNode());
 dialog.onclick=()=>dialog.close();
 dialog.onclose=()=>dialog.remove();
 document.body.append(dialog);
 dialog.showModal();
}
function previewRenderer(data,id){
 if(data.error)return ()=>`<p class="kv-empty">${esc(data.error)} 仍可下载原文件。</p>`;
 if(data.sheets?.length)return (index,page)=>tableView(data.sheets,index,page);
 const pages=data.pages||data.slides?.length;
 if(pages){
  const labels=Array.from({length:pages},(_,i)=>`第 ${i+1} 页`);
  return index=>previewTabs(labels,index,`共 ${pages} 页`)+
   '<div class="kv-scroll kv-pages" tabindex="0">'+(data.slides?slideView(data.slides[index]):
    `<img class="kv-page-image" alt="${labels[index]}" src="/api/knowledge/documents/${encodeURIComponent(id)}/preview/pages/${index+1}">`)+'</div>';
 }
 const markdown=typeof data.source==='string';
 const parts=new Map();
 for(const section of data.sections||[])parts.set(section.location,(parts.get(section.location)||'')+section.text);
 const labels=markdown?['阅读','Markdown 源码']:data.html||data.text?['正文']:[...parts.keys()];
 return index=>{
  const text=markdown?data.source:data.text??parts.get(labels[index]);
  const body=data.html&&!index?'<div class="word-flow">'+data.html+'</div>':'<pre><span>'+esc(text)+'</span></pre>';
  return previewTabs(labels,index,markdown?'Markdown':'正文预览')+
   `<div class="kv-scroll kv-paper-wrap" tabindex="0"><article class="kv-paper">${body}</article></div>`;
 };
}
async function openPreview(d,source){
 const dialog=document.querySelector('#dialog');
 const ext=d.name.split('.').pop().toLowerCase();
 dialog.setAttribute('aria-labelledby','kv-title');
 dialog.innerHTML=`<section class="kv-dialog">
  <div class="kv-head">${kcFile({ext})}<div class="kv-ident"><h2 id="kv-title">${esc(d.name)}</h2><small>${esc(path(d.folderId))}</small></div>
   ${downloadLink(d,true)}<button class="kc-btn icon quiet" data-dismiss aria-label="关闭原文预览">${kcIcon('close')}</button></div>
  <div class="kv-content"><p class="kv-empty">正在读取资料…</p></div>
  <div class="kv-bottom">${kcBadge(statusName(d))}
   ${button('移动','move',d.id,'kc-btn quiet')}
   <button class="kc-btn" data-action="ask-doc" data-value="${esc(d.id)}" ${d.status==='ready'&&!state.busy?'':'disabled'}>${kcIcon('chat')}基于此资料提问</button></div>
 </section>`;
 const panel=dialog.querySelector('.kv-dialog');
 const content=panel.querySelector('.kv-content');
 panel.querySelector('[data-dismiss]').onclick=()=>dialog.close();
 dialog.onclose=()=>{
  panel.remove();
  if(state.page==="home")render();
  dialog.removeAttribute('aria-labelledby');
  dialog.onclose=null;
 };
 dialog.showModal();
 await loadContent(d,content,panel.querySelector('small'),source);
}
async function loadContent(d,content,size,source){
 const base='/documents/'+encodeURIComponent(d.id);
 const legacy=/\.(doc|ppt)$/i.test(d.name);
 let fallback;
 if(typeof URL.createObjectURL==='function'||/\.xlsx$/i.test(d.name)){
  const request=new AbortController();
  const watch=new MutationObserver(()=>{
   if(!content.isConnected){request.abort();watch.disconnect();}
  });
  watch.observe(document.body,{childList:true,subtree:true});
  try{
   const {mountReader}=await import('./reader/index.js');
   let bytes,plain;
   if(legacy){
    fallback=await api(base+'/preview');
    if(fallback.pages||!fallback.sections?.length)throw Error('使用兼容预览');
    plain=fallback.sections.map(s=>s.text).join('\n\n');
    bytes=new ArrayBuffer(0);
   }else{
    const response=await fetch('/api/knowledge'+base+'/download',{signal:request.signal});
    if(!response.ok)throw Object.assign(Error('无法读取原件'),{previewReason:'无法读取原件（HTTP '+response.status+'）'});
    bytes=await response.arrayBuffer();
   }
   if(!content.isConnected)return;
   content.replaceChildren();
   await mountReader(content,{bytes,name:d.name,id:d.id,source,plain});
   size.append((size.textContent?' · ':'')+Math.ceil((fallback?.size||bytes.byteLength)/1024)+' KB'+(legacy?' · 兼容文本预览':''));
   return;
  }catch(error){
   if(!content.isConnected)return;
   if(/\.xlsx$/i.test(d.name)){
    const message=document.createElement('p');
    message.className='kv-empty';
    message.textContent=(error?.previewReason||'无法加载 XLSX 预览，请检查网络或文件是否损坏、加密')+'，可下载原件查看。';
    content.replaceChildren(message);
    return;
   }
   content.textContent='正在读取兼容预览…';
  }finally{watch.disconnect();}
 }
 try{
  const data=fallback||await api(base+'/preview');
  if(!content.isConnected)return;
  size.append((size.textContent?' · ':'')+Math.ceil(data.size/1024)+' KB');
  const view=previewRenderer(data,d.id);
  content.addEventListener('error',event=>{
   if(event.target.matches('.kv-page-image'))event.target.replaceWith('页面加载失败，可重新打开资料或下载原件。');
  },true);
  let index=0;
  content.innerHTML=view(index,0);
  content.onclick=event=>{
   const image=event.target.closest('.word-flow img,.kv-pages img');
   if(image)return enlarge(image);
   const tab=event.target.closest('[data-kv-part],[data-kv-page]');
   if(!tab)return;
   if(tab.hasAttribute('data-kv-part'))index=Number(tab.dataset.kvPart);
   content.innerHTML=view(index,Number(tab.dataset.kvPage||0));
   content.querySelector('[aria-pressed=true]')?.focus();
  };
 }catch(error){content.innerHTML=`<p class="kv-empty">${esc(error.message)}，可尝试下载原文件。</p>`;}
}
const treeKey='ops-studio.knowledge.tree.v1';
let expanded=new Set(),treeWidth=335,lastSelection=null,drawer=false,dragged=null,moving=false;
try{
 const saved=JSON.parse(localStorage.getItem(treeKey));
 if(Array.isArray(saved?.open))expanded=new Set(saved.open.filter(id=>typeof id==='string'));
 if(Number.isFinite(saved?.width))treeWidth=Math.max(215,Math.min(510,saved.width));
 if(typeof saved?.selected==='string')lastSelection=saved.selected;
}catch{/* Storage is optional. */}
function saveTree(){
 try{localStorage.setItem(treeKey,JSON.stringify({open:[...expanded],width:treeWidth,selected:lastSelection}));}catch{/* Session only. */}
}
const isDoc=item=>'folderId' in item;
const parentOf=item=>isDoc(item)?item.folderId:item.parentId;
const itemById=id=>state.folders.find(f=>f.id===id)||state.documents.find(d=>d.id===id);
const statusName=d=>d.status==='disabled'&&d.sectionCount===0&&/\.(png|jpe?g|webp|gif)$/i.test(d.name)?'仅预览':({ready:'可检索',failed:'解析失败',disabled:'已停用'}[d.status]);
const menuButton=item=>`<button type="button" class="kn-btn kn-plain" aria-label="${esc(item.name)}的更多操作" data-action="${isDoc(item)?'file-menu':'folder-menu'}" data-value="${esc(item.id)}">•••</button>`;
function itemIcon(item){
 if(!isDoc(item))return '<span class="kn-folder"><svg viewBox="0 0 24 20"><path d="M2 5V3Q2 2 4 2H10L12 5H21Q22 5 22 7V16Q22 18 20 18H4Q2 18 2 16Z" stroke="#cf9e50" fill="#ffe1a1"/><path d="M2 7H22" stroke="#d8ad5a"/></svg></span>';
 const ext=item.name.split('.').pop().toLowerCase();
 const label=({png:'图',jpg:'图',jpeg:'图',webp:'图',gif:'图',docx:'W',doc:'W',pdf:'P',ppt:'P',pptx:'P',xlsx:'X',xls:'X',md:'M',csv:'C'})[ext]||'T';
 return `<span class="kn-type ${esc(ext)}">${esc(label)}</span>`;
}
function treeIndex(){
 const children=new Map(),counts=new Map(),ranks=new Map((state.positions||[]).map(p=>[p.id,p]));
 const rank=item=>{const p=ranks.get(item.id);return p?.parentId===parentOf(item)?p.rank:Infinity;};
 for(const item of [...state.folders,...state.documents]){
  const parent=parentOf(item);
  if(!children.has(parent))children.set(parent,[]);
  children.get(parent).push(item);
 }
 for(const list of children.values())list.sort((a,b)=>rank(a)-rank(b));
 // Postorder counts avoid repeatedly scanning every document for every folder.
 const order=[null];
 for(const id of order)for(const item of children.get(id)||[])if(!isDoc(item))order.push(item.id);
 for(const id of order.reverse())counts.set(id,(children.get(id)||[]).reduce((n,item)=>n+(isDoc(item)?1:counts.get(item.id)),0));
 return {children,counts};
}
// Filtered results have their own expansion state; clearing search restores the tree.
const foldedResults=new Set();
function toggleBranch(id){
 const set=state.query.trim()?foldedResults:expanded;
 if(set.has(id))set.delete(id);else set.add(id);
 if(set===expanded)saveTree();
 root.querySelector('.kn-tree').innerHTML=tree(treeIndex());
}
function tree(index){
 const q=state.query.trim().toLowerCase(),visible=new Set();
 if(q){
  const parents=new Map(state.folders.map(f=>[f.id,f.parentId]));
  for(const item of [...state.folders,...state.documents]){
   if(!item.name.toLowerCase().includes(q))continue;
   visible.add(item.id);
   for(let id=parentOf(item);id&&!visible.has(id);id=parents.get(id))visible.add(id);
  }
 }
 const rows=[],stack=[{item:null,depth:0}];
 while(stack.length){
  const {item,depth}=stack.pop();
  if(item&&q&&!visible.has(item.id))continue;
  const key=item?.id??null,doc=item&&isDoc(item),open=!item||(q?!foldedResults.has(key):expanded.has(key));
  const kids=index.children.get(key)||[];
  const hasChildren=q?kids.some(child=>visible.has(child.id)):kids.length>0;
  const selected=(state.docId||state.folderId)===key;
  const label=item?.name||'全部资料';
  rows.push(`<div class="kn-row ${selected?'on':''}" data-node="${esc(key)}" style="--depth:${Math.min(depth,10)}" draggable="${!!item}" title="${esc(label)}">
   ${item&&!doc&&hasChildren?`<button class="kn-btn kn-tiny ${open?'turn':''}" data-action="toggle" data-value="${esc(key)}" aria-label="${open?'收起':'展开'}${esc(label)}" aria-expanded="${!!open}">${kcIcon('chev')}</button>`:'<span style="width:21px;flex-shrink:0"></span>'}
   ${button((item?itemIcon(item):kcIcon('layers'))+'<span>'+esc(label)+'</span>',doc?'preview':'folder',key,'kn-name')}
   ${doc?(item.status==='ready'?'':'<span class="kn-dim">'+statusName(item)+'</span>'):'<span class="kn-n kn-dim">'+index.counts.get(key)+'</span>'}
   <span class="kn-ops">${doc||!item?'':`<button class="add-child kn-btn kn-tiny" aria-label="在${esc(label)}中新建子目录" data-action="new-folder" data-value="${esc(key)}">${kcIcon('plus')}</button>`}${item?menuButton(item):''}</span></div>`);
  if(open)for(let i=kids.length-1;i>=0;i--)stack.push({item:kids[i],depth:depth+1});
 }
 return rows.join('')+(q&&rows.length===1?'<p class="kn-dim">没有匹配的文件或目录</p>':'');
}
function directoryBody(index){
 const q=state.query.trim().toLowerCase();
 const ids=state.recursive?descendants(state.folderId):null;
 const items=(q?[...state.folders,...state.documents].filter(x=>x.name.toLowerCase().includes(q)):
  ids?[...(index.children.get(state.folderId)||[]),...state.documents.filter(d=>d.folderId!==state.folderId&&ids.has(d.folderId))]:
  index.children.get(state.folderId)||[]).filter(x=>!state.filter||x.status===state.filter);
 return `<div class="kn-flex kn-meta">
 <span>${q?'搜索结果':'当前列表'} · ${items.length} 项</span>
 <label><input type="checkbox" id="recursive" ${state.recursive||q?'checked':''} ${q?'disabled':''}> 包含子目录文件</label>
 <select id="status-filter" aria-label="资料状态">${Object.entries({'':'全部状态',ready:'可检索',failed:'解析失败',disabled:'已停用'}).map(([key,label])=>`<option value="${key}" ${state.filter===key?'selected':''}>${label}</option>`).join('')}</select></div>
 ${items.map(item=>{
  const doc=isDoc(item);
  const note=doc?item.updatedAt.slice(0,10):index.counts.get(item.id)+' 份资料';
  return `<div class="kn-list">${itemIcon(item)}
   ${button('<span class="kn-label">'+esc(item.name)+'</span><small>'+esc(note+(q||ids?' · '+path(parentOf(item)):''))+'</small>',doc?'preview':'folder',item.id,'kn-flex')}
   ${doc?`<span class="kn-dim" title="${esc(item.error)}">${statusName(item)}</span><div class="kv-actions">${favorite(item)} ${button('查看','preview',item.id)} ${downloadLink(item)}</div>`:''}
   ${menuButton(item)}</div>`;
 }).join('')||'<p class="kn-dim">没有匹配的资料，试试切换目录或调整筛选条件。</p>'}`;
}
function library(){
 const doc=state.documents.find(d=>d.id===state.docId);
 const folder=state.folders.find(f=>f.id===state.folderId);
 const item=doc||folder,index=treeIndex();
 const ask=doc?'问这份资料':'问这个目录';
 return `<section class="kn ${drawer?'open':''}" aria-label="资料库">
 <div class="kn-layout" style="--width:${treeWidth}px">
 <aside class="kn-aside">
 <label class="kn-find">${kcIcon('search')}<input id="search" type="search" aria-label="搜索目录或文件" placeholder="搜索目录或文件" value="${esc(state.query)}"></label>
 <div class="kn-bar"><strong class="kn-flex">资料目录</strong>${button('收起全部','collapse','','kn-btn kn-plain kn-dim')}<button class="kn-btn kn-plain" data-action="new-folder" aria-label="新建顶层目录">${kcIcon('plus')}</button>${button('关闭','drawer','','kn-btn kn-mobile kn-plain')}</div>
 <div class="kn-tree">${tree(index)}</div>
 <div class="kn-foot kn-dim">右键管理 · 拖动调整位置</div></aside>
 <div class="kn-resize" title="拖动调整宽度"></div>
 <section class="kn-main">
 <div class="kn-flex kn-head">${button(kcIcon('folder')+'目录','drawer','','kn-btn kn-mobile')}
 <nav class="kn-crumb">${button('全部资料','folder','','kn-btn')}${ancestors(state.folderId).map(f=>' / '+button(esc(f.name),'folder',f.id,'kn-btn')).join('')}</nav>
 ${doc?favorite(doc)+downloadLink(doc):button(kcIcon('plus')+'新建目录','new-folder',state.folderId,'kn-btn kn-plain')}
 <button class="kn-btn kn-primary" data-action="${doc?'ask-doc':'ask-folder'}" data-value="${esc(item?.id)}" ${doc&&doc.status!=='ready'?'disabled':''}>${kcIcon('spark')}${ask}</button>
 ${item?menuButton(item):''}</div>
 <article class="kn-article"><h1>${esc(state.query.trim()?'搜索结果':item?.name||'全部资料')}</h1>
 ${doc?`<div class="kn-flex kn-meta">${itemIcon(doc)}<span data-size></span><span>${esc(doc.updatedAt.slice(0,10))} 更新</span><span class="kn-tag">${statusName(doc)}</span></div><div class="kv-content"><p class="kv-empty">正在读取资料…</p></div>`:directoryBody(index)}
 </article></section></div></section>`;
}
function openMenu(item,x,y){
 root.querySelector('.kn-pop')?.remove();
 const pop=document.createElement('div');
 pop.className='kn-pop';
 const id=item.id;
 pop.innerHTML=isDoc(item)?
  (item.status==='ready'?button('基于此资料提问','ask-doc',id):'')+
  button('移动到…','move',id)+button('重命名','rename-file',id)+
  (item.status==='failed'||item.error||item.sectionCount===0?'':button(item.status==='disabled'?'启用':'停用','status',id))+
  button('删除资料','delete-file',id,'danger'):
  button('新建子目录','new-folder',id)+button('基于此目录提问','ask-folder',id)+
  button('重命名或移动目录','rename',id)+button('删除目录','delete-folder',id,'danger');
 root.querySelector('.kn').append(pop);
 pop.style.left=Math.max(5,Math.min(x,innerWidth-pop.offsetWidth-8))+'px';
 pop.style.top=Math.max(5,Math.min(y,innerHeight-pop.offsetHeight-8))+'px';
}
function closeMenu(){root.querySelector('.kn-pop')?.remove();}
root.addEventListener('contextmenu',event=>{
 const row=event.target.closest('.kn-row');
 const item=row&&itemById(row.dataset.node);
 if(!item)return;
 event.preventDefault();
 openMenu(item,event.clientX,event.clientY);
});
root.addEventListener('keydown',e=>{if(e.key==='Escape')closeMenu();});
root.addEventListener('pointerdown',event=>{
 if(!event.target.closest('.kn-pop'))closeMenu();
 if(!event.target.closest('.kn-resize'))return;
 event.preventDefault();
 const layout=root.querySelector('.kn-layout');
 const resize=e=>{
  treeWidth=Math.min(510,layout.clientWidth*.43,Math.max(215,e.clientX-layout.getBoundingClientRect().left));
  layout.style.setProperty('--width',treeWidth+'px');
 };
 const end=()=>{
  document.removeEventListener('pointermove',resize);
  document.removeEventListener('pointerup',end);
  document.removeEventListener('pointercancel',end);
  saveTree();
 };
 document.addEventListener('pointermove',resize);
 document.addEventListener('pointerup',end);
 document.addEventListener('pointercancel',end);
});
function clearDrop(){
 root.querySelectorAll('.kn-row.before,.kn-row.after,.kn-row.inside').forEach(r=>r.classList.remove('before','after','inside'));
}
root.addEventListener('dragstart',e=>{
 const row=e.target.closest('.kn-row');
 dragged=row&&itemById(row.dataset.node);
 if(dragged)e.dataTransfer.setData('text/plain',dragged.id);
});
root.addEventListener('dragend',()=>{dragged=null;clearDrop();});
for(const type of ['dragover','drop'])root.addEventListener(type,async e=>{
 const row=e.target.closest('.kn-row');
 if(!dragged||!row||moving)return;
 e.preventDefault();clearDrop();
 const target=itemById(row.dataset.node);
 if(target===dragged)return;
 const y=(e.clientY-row.getBoundingClientRect().top)/row.offsetHeight;
 const mode=!target||(!isDoc(target)&&y>.24&&y<.76)?'inside':y<.5?'before':'after';
 if(type==='dragover'){row.classList.add(mode);return;}
 const item=dragged;
 dragged=null;
 const inside=mode==='inside';
 const parentId=inside?target?.id||null:parentOf(target);
 moving=true;
 try{
  await api('/position','PUT',{id:item.id,parentId,anchorId:inside?null:target.id,placement:inside?'end':mode});
  await refresh(false);
  if(state.page==='library')navigate('library',isDoc(item)?parentId:item.id,'',isDoc(item)?item.id:null);
  else render();
 }catch(error){state.error=error.message;render();}
 finally{moving=false;}
});
const kcEsc=esc;const kcChildren=id=>state.folders.filter(f=>f.parentId===id);
function kcBadge(s){return '<span class="kc-pill '+({'解析失败':'error','已停用':'gray','待解析':'warn','待确认':'warn'}[s]||'')+'">'+(s==='可检索'?kcIcon('check'):'')+kcEsc(s)+'</span>';}
function kcFile(d){return '<span class="kc-file-icon '+kcEsc(d.ext)+'">'+({png:'图',jpg:'图',jpeg:'图',webp:'图',gif:'图',docx:'W',doc:'W',pdf:'PDF',pptx:'P',ppt:'P',md:'MD',csv:'CSV',xls:'X',xlsx:'X'}[d.ext]||'TXT')+'</span>';}
function renderShell(){
const p=state.page;
return `<div class="kc"><aside class="kc-sidebar"><a class="kc-brand" href="/index.html#/home/tools"> <div class="kc-mark">${kcIcon('layers')}</div><div>Ops Studio<small>研发协作工作台</small></div></a><div class="kc-nav-label">工作空间</div><nav class="kc-nav" aria-label="主导航"><a href="/index.html#/home/tools">${kcIcon("grid")}<span>返回工具中心</span></a></nav><div class="kc-side-note"><strong>让经验留在团队里</strong>整理一次，反复受益。<br>让每个问题都有迹可循。</div><div class="kc-side-bottom"><div class="kc-avatar">知</div><div><strong>团队知识</strong><small>V0.2.240</small></div></div></aside>
<div class="kc-main"><header class="kc-top"><a class="kc-mobile-brand" href="#home"><span class="kc-mark">${kcIcon('layers')}</span>Ops Studio</a><a class="kc-desktop-crumb" href="/index.html#/home/tools">工具中心</a><span class="kc-desktop-crumb">/</span><strong>知识中心</strong><span class="spacer"></span><button class="kc-btn" data-action="models">${kcIcon('settings')}模型设置</button><span class="kc-demo">团队知识空间</span><span style="width:1px;height:15px;background:#e3e9e4;margin:0 4px"></span><div class="kc-avatar">知</div></header><main class="kc-content"><div class="kc-heading"><div><h1>知识中心</h1><p>汇聚业务资料、流程规范与问题经验，让知识随时可用。</p></div><button class="kc-btn primary" data-action="upload">${kcIcon('plus')}上传资料</button></div><nav class="kc-tabs" aria-label="知识中心功能">${[['home','grid','首页'],['chat','chat','知识问答'],['library','folder','资料库']].map(([id,icon,label])=>`<button data-action="page" data-value="${id}" class="${p===id?'active':''}" ${p===id?'aria-current="page"':''}>${kcIcon(icon)}${label}${id==='library'?`<span class="kc-count">${state.documents.length}</span>`:''}</button>`).join('')}<span class="kc-tab-note">${kcIcon('shield')} 团队知识 · 团队可见</span></nav>${state.error?`<p class="error" role="alert">${esc(state.error)}</p>`:''}${p==='home'?home():p==='chat'?chat():library()}</main></div><dialog id="dialog"></dialog></div>`;
}

function render(){
 releasePicture();
 const scroll=root.querySelector('.kn-tree')?.scrollTop||0;
 root.innerHTML=renderShell();
 if(state.page==='library'){
  const tree=root.querySelector('.kn-tree');
  tree.scrollTop=scroll;
  const d=state.documents.find(item=>item.id===state.docId);
  if(d)void loadContent(d,root.querySelector('.kn-article .kv-content'),root.querySelector('[data-size]'));
 }
 const thread=root.querySelector('#kc-thread');
 if(thread&&current.messages.length)thread.scrollTop=thread.scrollHeight;
 if(thread&&current.retry){
  const {question,file}=current.retry;
  delete current.retry;
  root.querySelector('[name=question]').value=question;
  if(file&&capabilities.images)updatePicture(file);
 }
}
async function refresh(draw=true){
 const data=await api('');
 state.folders=data.folders;
 state.documents=data.documents;
 state.positions=data.positions||[];
 if(draw)render();
}
const capabilities={text:'Pi CLI',vision:'',images:false,docs:false};
let draftPicture=null;
function releasePicture(){
 if(draftPicture)URL.revokeObjectURL(draftPicture.url);
 draftPicture=null;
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
root.addEventListener('keydown',event=>{
 if(event.key!=='Enter'||event.shiftKey||event.defaultPrevented)return;
 if(!event.target.matches('[data-form=ask] [name=question]'))return;
 // Some IMEs finish composition before dispatching the confirmation keydown.
 if(event.isComposing||event.keyCode===229)return;
 event.preventDefault();
 if(!event.repeat&&!state.busy)event.target.form.requestSubmit();
});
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
function kcWelcome(){return `<div class="kc-welcome"><div class="kc-welcome-symbol">${kcIcon('book')}</div><h2>从团队资料中，找到答案。</h2><p>业务怎么运转、流程怎么走、问题怎么查，都可以从这里开始。</p><div class="kc-prompt-grid">${[['book','读懂业务','帮我梳理 FMEMate 的核心业务与处理流程','FMEMate 的多意图处理流程是什么？'],['wrench','查找经验','接口超时，有哪些历史案例和排查思路？','FMEMate 接口超时，如何排查？'],['grad','快速上手','刚加入团队，帮我安排一份入门阅读清单','我刚接手 FMEMate，应该从哪些材料开始？']].map(([icon,title,copy,q])=>`<button class="kc-prompt" data-kc-prompt="${q}">${kcIcon(icon)}<strong>${title}</strong><p>${copy}</p></button>`).join('')}</div><div class="kc-popular"><span>也可以问</span><button data-kc-prompt="MR 合入前需要完成哪些检查？">MR 合入规范</button><button data-kc-prompt="容器部署前需要检查哪些配置？">部署检查清单</button><button data-kc-prompt="本地开发环境应该如何准备？">开发环境搭建</button></div></div>`;}
const conversations=[];
let current={folderId:null,doc:null,messages:[]};
function startChat(folderId=null,doc=null){
 if(state.busy)return;
 current={folderId,doc,messages:[]};
 navigate('chat');
}
function selectChat(index){
 if(!state.busy&&conversations[index]){
  current=conversations[index];
  state.error='';
  render();
 }
}
function message(m,messageIndex){
 if(m.role==='user')return `<div class="kc-user-msg">${m.picture?`<img class="kc-sent-picture" src="${esc(m.picture)}" alt="已发送的图片">`:''}<p>${esc(m.text)}</p></div>`;
 return `<article class="kc-answer"><div class="kc-answer-brand">${kcIcon('spark')}知识助手</div>
 <p style="white-space:pre-wrap">${esc(m.text)}</p>
 ${m.sources?.length?`<div class="kc-source-title">引用来源 · 点击查看原文</div><div class="kc-sources">${m.sources.map((s,i)=>
 button(`<span><strong>[${i+1}] ${esc(s.name)}</strong><small>${esc(s.location)}</small></span>`,'preview',s.documentId,'kc-source-card').replace('<button','<button data-message="'+messageIndex+'" data-source="'+i+'"')).join('')}</div>`:''}</article>`;
}
function chat(){
 const disabled=state.busy?'disabled':'';
 const {doc,folderId,messages}=current;
 const list=conversations.map((c,i)=>`<button class="kc-history-item ${c===current?'active':''}" data-action="history" data-value="${i}" ${disabled}>${kcIcon('chat')}<span>${esc(c.messages[0].text)}</span></button>`).join('');
 const newButton=`<button class="kc-btn" data-action="new-chat" ${disabled}>${kcIcon('plus')}新对话</button>`;
 return `<section class="kc-panel kc-chat-layout">
 <aside class="kc-chat-history">${newButton}<div class="kc-history-label">最近对话 · 当前标签页</div><div class="kc-history-list">${list||'暂无对话'}</div></aside>
 <div class="kc-chat-body"><div class="kc-scopebar">
 <label>检索范围 <select class="kc-select" id="scope" ${disabled}>
 ${doc?`<option selected value="document">仅检索 ${esc(doc.name)}</option>`:''}
 ${folderId&&!state.folders.some(f=>f.id===folderId)?'<option selected disabled>目录已移除</option>':''}
 ${options(folderId)}</select></label>
 <span>${doc?'仅当前文件':'包含子目录'} · 仅使用可检索资料</span>
 <div class="kc-mobile-sessions">${newButton}<select id="recent-chat" aria-label="最近对话" ${disabled}><option value="">最近对话</option>${conversations.map((c,i)=>`<option value="${i}">${esc(c.messages[0].text)}</option>`).join('')}</select></div>
 </div><div class="kc-thread" id="kc-thread" aria-live="polite">${messages.length?messages.map(message).join(''):kcWelcome()}
 ${state.busy?'<div class="kc-thinking">正在检索资料并生成回答…</div>':''}</div>
 <div class="kc-composer-area"><form data-form="ask" class="kc-composer">${previewArea()}
 <textarea name="question" rows="2" required aria-label="输入知识问题" maxlength="3000" placeholder="${capabilities.images?'输入问题，或直接粘贴图片':'输入问题…'}" ${disabled}></textarea>
 <div class="kc-compose-foot">${imageControl()}<span>回答 · ${esc(capabilities.text)}</span><button type="submit" class="kc-btn primary" ${disabled}>发送</button></div></form>
 <div class="kc-composer-note">回答请核对原文。刷新页面后清空最近对话。</div></div></div></section>`;
}
async function ask(question){
 if(state.busy)return;
 const picture=draftPicture;
 const text=question.trim()||(picture?'请帮我解读这张图片。':'');
 if(!text)return;
 draftPicture=null;
 if(state.page==='home')startChat();
 const session=current;
 const {messages,folderId,doc}=session;
 const history=messages.slice(-10).map(({role,text})=>({role,text:text.slice(0,12000)}));
 messages.push({role:'user',text,picture:picture?.url});
 state.busy=true;
 state.error='';
 render();
 try{
  const image=picture?await pictureData(picture.file):undefined;
  const result=await api('/ask','POST',{question:text,folderId,documentId:doc?.id,history,image});
  messages.push({role:'assistant',text:result.answer,sources:result.sources});
  const i=conversations.indexOf(session);
  if(i>=0)conversations.splice(i,1);
  conversations.unshift(session);
  if(conversations.length>20){
   for(const m of conversations.pop().messages)if(m.picture)URL.revokeObjectURL(m.picture);
  }
 }catch(e){
  session.retry={question,file:picture?.file};
  messages.pop();
  state.error=e.message;
  if(picture)URL.revokeObjectURL(picture.url);
 }finally{
  state.busy=false;
  const dialog=root.querySelector('dialog[open]');
  const finish=()=>{
   if(current!==session||state.busy||state.page!=='chat')return;
   render();
   root.querySelector('[name=question]').focus({preventScroll:true});
  };
  if(state.page==='chat'){
   if(dialog)dialog.addEventListener('close',finish,{once:true});
   else finish();
  }else{
   root.querySelectorAll('[data-form=ask] :disabled').forEach(el=>el.disabled=false);
  }
  const askDoc=dialog?.querySelector('[data-action=ask-doc]');
  if(askDoc)askDoc.disabled=!state.documents.some(d=>d.id===askDoc.dataset.value&&d.status==='ready');
 }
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
    <small>TXT · Markdown (.md) · DOC · DOCX · PDF · PPT · PPTX · CSV · XLSX · XLS · PNG · JPEG · GIF · WebP　每个文件 ≤ 50 MB</small>
    <div class="kc-upload-buttons">
     <button type="button" class="kc-btn primary" data-picker="files" autofocus>选择文件</button>
     <button type="button" class="kc-btn" data-picker="directory">${kcIcon('folder')}选择文件夹</button>
    </div>
    ${capabilities.docs?`<div class="km-route">文档插图与扫描页 → ${esc(capabilities.vision)} → 本地 BGE 检索</div>`:''}
    <input type="file" id="files"  multiple hidden accept=".txt,.md,.doc,.docx,.pdf,.ppt,.pptx,.csv,.xlsx,.xls,.png,.jpeg,.jpg,.gif,.webp">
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
   if(!/\.(txt|md|pdf|pptx?|docx?|csv|xlsx?|png|jpe?g|gif|webp)$/i.test(file.name))warnings.push('暂不支持 '+file.name);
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
  let uploaded;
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
    uploaded=await api('/documents','POST',body);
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
  try{
   await refresh(false);
   navigate('library',uploaded?.folderId??destination,'',uploaded?.id);
  }catch(err){state.error=err.message;render();}
 };
 dialog.showModal();
}
function modal(title,html){
 const dialog=root.querySelector('#dialog');
 dialog.setAttribute('aria-labelledby','action-title');
 dialog.innerHTML=`<div class="action-sheet"><h2 id="action-title">${esc(title)}</h2>${html}<form method="dialog"><button>取消</button></form></div>`;
 if(!dialog.open)dialog.showModal();
}
function editFolder(folder,parent){
 const blocked=folder?descendants(folder.id):new Set();
 const choices=state.folders.filter(f=>!blocked.has(f.id)).map(f=>`<option value="${esc(f.id)}" ${parent===f.id?'selected':''}>${esc(path(f.id))}</option>`).join('');
 modal(folder?'编辑目录':'新建目录',`<form data-form="folder" data-id="${esc(folder?.id)}">
 <label>目录名称<input name="name" required maxlength="160" value="${esc(folder?.name)}"></label>
 <label>上级目录<select name="parentId"><option value="">全部资料</option>${choices}</select></label>
 <button class="primary">保存</button></form>`);
}
function navigate(page,folderId=null,query='',docId=null){
 if(folderId)remember('folders',folderId);
 const params=new URLSearchParams();
 if(page==='library')params.set('folder',folderId||'');
 if(docId)params.set('doc',docId);
 if(query)params.set('q',query);
 history.pushState({},'','#'+page+(params.size?'?'+params:''));
 restoreRoute();
}
root.addEventListener('click',async event=>{
 const prompt=event.target.closest('[data-kc-prompt]');
 if(prompt){await ask(prompt.dataset.kcPrompt);return;}
 const b=event.target.closest('[data-action]');
 if(drawer&&event.target.closest('.kn-main')&&b?.dataset.action!=='drawer'){
  drawer=false;root.querySelector('.kn').classList.remove('open');
 }
 if(!b)return;
 if(b.closest('.kn-pop'))closeMenu();
 const {action,value}=b.dataset;
 const f=state.folders.find(item=>item.id===value);
 const d=state.documents.find(item=>item.id===value);
 try{
  state.error='';
  switch(action){
   case 'new-chat':startChat();break;
   case 'history':selectChat(Number(value));break;
   case 'ask-folder':if(state.busy)throw Error('知识助手正在回答，请稍后切换范围');startChat(value||null);break;
   case 'ask-doc':if(d?.status==='ready')startChat(null,d);break;
   case 'picture':root.querySelector('#kc-picture').click();break;
   case 'remove-picture':updatePicture(null);break;
   case 'page':
    if(value==='library'&&itemById(lastSelection)){
     const selected=itemById(lastSelection);
     navigate('library',isDoc(selected)?selected.folderId:selected.id,'',isDoc(selected)?selected.id:null);
    }else navigate(value);
    break;
   case 'drawer':drawer=!drawer;root.querySelector('.kn').classList.toggle('open',drawer);break;
   case 'toggle':
    toggleBranch(value);
    break;
   case 'collapse':
    expanded.clear();saveTree();
    if(state.query)navigate('library');else root.querySelector('.kn-tree').innerHTML=tree(treeIndex());
    break;
   case 'folder':{
    const toggle=b.closest('.kn-row')?.querySelector('[data-action=toggle]');
    const containsSelection=ancestors(state.folderId).some(parent=>parent.id===value);
    if(toggle&&(state.query.trim()||expanded.has(value)||containsSelection))toggleBranch(value);
    else navigate('library',value||null);
    break;
   }
   case 'new-folder':editFolder(null,value||null);break;
   case 'folder-menu':
   case 'file-menu':{
    const rect=b.getBoundingClientRect();
    openMenu(f||d,rect.left,rect.bottom);break;
   }
   case 'rename':editFolder(f,f.parentId);break;
   case 'rename-file':{
    const ext=d.name.slice(d.name.lastIndexOf('.'));
    modal('重命名资料',`<form data-form="rename-file" data-id="${esc(value)}"><label>文件名（保留 ${esc(ext)}）<input required name="name" maxlength="${160-ext.length}" value="${esc(d.name.slice(0,-ext.length))}"></label><button class="primary">保存</button></form>`);
    break;
   }
   case 'move':
    modal('移动资料',`<form data-form="move" data-id="${esc(value)}"><label>目标目录<select name="folderId">${options(d.folderId)}</select></label><button class="primary">确认移动</button></form>`);
    break;
   case 'delete-file':
   case 'delete-folder':
    if(f&&(kcChildren(f.id).length||state.documents.some(item=>item.folderId===f.id))){
     modal('目录不为空','<p>请先移走或删除「'+esc(f.name)+'」中的文件和子目录。</p>');
     break;
    }
    modal('确认删除',`<form data-form="${action}" data-id="${esc(value)}"><p>确定删除「${esc((f||d).name)}」？${f?'只能删除空目录。':'团队成员将无法再访问该资料，删除后无法恢复。'}</p><button class="danger">确认删除</button></form>`);
    break;
   case 'status':
    b.disabled=true;
    await api('/documents/'+value,'PUT',{folderId:d.folderId,status:d.status==='disabled'?'ready':'disabled'});
    await refresh();break;
   case 'favorite':remember('favorites',value,true);
    if(state.page==='library')b.outerHTML=favorite(d);else render();
    break;
   case 'preview':if(!d)throw Error('该资料已移除');remember('recent',value);
    if(state.page==='library')navigate('library',d.folderId,'',d.id);
    else await openPreview(d,current.messages[b.dataset.message]?.sources?.[b.dataset.source]);
    break;
   case 'models':await openModels();break;
   case 'upload':openUpload();break;
  }
 }catch(e){state.error=e.message;render();}
});
root.addEventListener('input',event=>{
 if(event.target.id!=='search'||event.isComposing)return;
 foldedResults.clear();
 state.query=event.target.value;
 state.folderId=null;state.docId=null;state.filter='';state.recursive=false;
 const params=new URLSearchParams({folder:''});
 if(state.query)params.set('q',state.query);
 history.replaceState({},'','#library?'+params);
 const pos=event.target.selectionStart;
 render();
 const input=root.querySelector('#search');
 input.focus();input.setSelectionRange(pos,pos);
});
root.addEventListener('compositionend',event=>{
 if(event.target.id==='search')event.target.dispatchEvent(new Event('input',{bubbles:true}));
});
root.addEventListener('change',event=>{
 const {id,value,files}=event.target;
 if(id==='kc-picture'){if(files[0])updatePicture(files[0]);event.target.value='';return;}
 if(id==='scope'){startChat(value||null);return;}
 if(id==='recent-chat'&&value){selectChat(Number(value));return;}
 if(event.target.id==='recursive')state.recursive=event.target.checked;
 else if(event.target.id==='status-filter')state.filter=event.target.value;
 else return;
 render();
});
root.addEventListener('submit',async event=>{
 const form=event.target;
 const {form:action,id}=form.dataset;
 if(!action)return;
 event.preventDefault();
 const data=new FormData(form);
 if(action==='ask'){await ask(String(data.get('question')));return;}
 if(action==='search'){navigate('library',null,String(data.get('q')).trim());return;}
 const submit=form.querySelector('button');
 if(submit.disabled)return;
 submit.disabled=true;
 form.querySelector('[role=alert]')?.remove();
 try{
  if(action==='folder'){
   const saved=await api('/folders'+(id?'/'+id:''),id?'PUT':'POST',{name:data.get('name'),parentId:data.get('parentId')||null});
   await refresh(false);navigate('library',saved.id);return;
  }
  if(action==='move'||action==='rename-file'){
   const d=state.documents.find(d=>d.id===id);
   const change=action==='move'?{folderId:data.get('folderId')||null}:{name:String(data.get('name')).trim()+d.name.slice(d.name.lastIndexOf('.'))};
   if(action==='move')await api('/position','PUT',{id,parentId:change.folderId,anchorId:null,placement:'end'});
   else await api('/documents/'+id,'PUT',{folderId:d.folderId,status:d.status,...change});
   if(state.page==='library'){
    await refresh(false);navigate('library',action==='move'?change.folderId:d.folderId,'',id);return;
   }
  }
  if(action==='delete-file'){
   await api('/documents/'+id,'DELETE');
   if(state.docId===id){await refresh(false);navigate('library',state.folderId);return;}
  }
  if(action==='delete-folder'){
   const parent=state.folders.find(f=>f.id===id).parentId;
   await api('/folders/'+id,'DELETE');
   if(state.folderId===id)navigate('library',parent);
  }
  await refresh();
 }catch(e){
  const p=document.createElement('p');p.className='error';p.setAttribute('role','alert');p.textContent=e.message;
  form.append(p);submit.disabled=false;
 }
});
function restoreRoute({initial=false}={}){
 foldedResults.clear();
 const [page,query]=location.hash.slice(1).split('?');
 const params=new URLSearchParams(query);
 state.page=page==='chat'?'chat':page==='library'||page==='maintenance'?'library':'home';
 drawer=false;
 state.query=state.page==='library'?params.get('q')||'':'';
 const saved=page==='library'&&!params.size?itemById(lastSelection):null;
 const doc=state.page==='library'&&!state.query?state.documents.find(d=>d.id===(params.get('doc')||saved?.id)):null;
 state.docId=doc?.id||null;
 const id=doc?doc.folderId:params.get('folder')||saved?.id;
 state.folderId=state.page==='library'&&state.folders.some(f=>f.id===id)?id:null;
 if(state.page==='library'&&!state.query){
  const selected=state.docId||state.folderId;
  if(!initial||selected!==lastSelection){
   for(const f of ancestors(state.folderId))expanded.add(f.id);
  }
  lastSelection=selected;
  saveTree();
 }
 state.recursive=page==='maintenance';
 state.filter=page==='maintenance'?'failed':'';
 if(page==='maintenance')history.replaceState({},'','#'+state.page);
 render();
 // Reveal the selected row without scrolling the surrounding knowledge page.
 const tree=root.querySelector('.kn-tree');
 const row=tree?.querySelector('.kn-row.on');
 if(row){
  const bounds=tree.getBoundingClientRect(),item=row.getBoundingClientRect();
  if(item.top<bounds.top)tree.scrollTop+=item.top-bounds.top;
  else if(item.bottom>bounds.bottom)tree.scrollTop+=item.bottom-bounds.bottom;
 }
}
window.addEventListener('popstate',restoreRoute);
Promise.all([refresh(false),api('/capabilities').then(c=>Object.assign(capabilities,c))]).then(()=>restoreRoute({initial:true})).catch(e=>{state.error=e.message;render();});
