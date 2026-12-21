import {bindDesign,copyDesign,designCopyButton,designMarkup} from './issue-design.js';

// Only request the current review and explicitly opened history. One task may
// have several versions with identical file paths but different repositories.
export function createDesignReader({request,esc,icon}){
 let current;
 const cache=new Map();
 function slot(plan,place,repo=''){
  if(!plan?.hasDesign)return '';
  return `<article data-design-version="${esc(plan.version)}" data-place="${place}" data-repo="${esc(plan.repo||repo)}" data-base="${esc(plan.baseSha)}"></article>`;
 }
 function chat(plan){
  if(!plan.hasDesign)return '';
  return `<details class="sd-full" data-history="design-${esc(plan.version)}">
   <summary><span class="sd-see">查看完整方案</span><span class="sd-hide">收起完整方案</span></summary>
   ${slot(plan,'chat')}</details>`;
 }
 function reset(seq){
  if(current!==seq){cache.clear();current=seq;}
 }
 function read(seq,slot){
  const {designVersion,repo,base}=slot.dataset;
  const key=[seq,designVersion,base].join('/');
  // Render previously opened cards synchronously when the transcript redraws.
  // Otherwise following the latest reply can scroll to the old, shorter height.
  let entry=cache.get(key);
  if(entry){
   if(repo&&entry.repo&&repo!==entry.repo){
    cache.delete(key);
    throw Error();
   }
   if(repo)entry.repo=repo;
   return entry;
  }
  const url='/api/issues/runs/'+encodeURIComponent(seq)+'/plans/'+encodeURIComponent(designVersion)+'/design';
  entry={repo};
  entry.pending=request(url).then(data=>{
   if(data?.seq!==seq||data.version!==Number(designVersion)||data.baseSha!==base||entry.repo&&data.repo!==entry.repo||
    !data.design||!Array.isArray(data.files)||!Array.isArray(data.evidence)||
    data.files.some(file=>!Array.isArray(file?.hunks)||file.hunks.some(h=>!Array.isArray(h?.lines)||!Array.isArray(h.edits))))throw Error();
   entry.repo=data.repo;
   entry.data=data;
   return data;
  });
  cache.set(key,entry);
  entry.pending.catch(()=>{if(cache.get(key)===entry)cache.delete(key)});
  return entry;
 }
 function mount(container,seq,onShow){
  reset(seq);
  for(const node of container.querySelectorAll('[data-design-version]:not([data-mounted])')){
   node.dataset.mounted='';
   const {place}=node.dataset,fold=node.closest('details');
   const alive=()=>current===seq&&node.isConnected&&node.closest('dialog[open]');
   const loaded=()=>node.querySelector('.sd-doc');
   const fallback=node.nextElementSibling?.matches('[data-design-fallback]')?node.nextElementSibling:null;
   let loading=false;
   async function show(){
    if(loading||loaded()||!alive())return;
    loading=true;
    node.innerHTML='<p role="status">正在读取详细设计…</p>';
    try{
     const entry=read(seq,node),data=entry.data??await entry.pending;
     if(!alive())return;
     node.innerHTML=designMarkup(data,place,icon);
     bindDesign(node,data,place);
     if(fallback)fallback.hidden=true;
     onShow?.();
    }catch{
     if(alive()){
      if(fallback)fallback.hidden=false;
      node.innerHTML='<p role="alert">无法读取本版详细设计。<button class="kc-btn quiet" type="button">重新读取</button></p>';
      node.querySelector('button').onclick=show;
     }
    }finally{loading=false}
   }
   if(place==='chat'){
    const button=node.closest('.sd-card').querySelector('[data-sd-copy]');
    button.onclick=async()=>{
     if(button.disabled)return;
     button.disabled=true;
     try{
      const entry=read(seq,node),data=entry.data??await entry.pending;
      if(alive())await copyDesign(button,data);
     }catch{
      button.disabled=false;
      if(!alive())return;
      if(!fold.open)fold.open=true;
      else void show();
     }
    };
   }
   if(fold)fold.addEventListener('toggle',()=>{
    if(!fold.open)return;
    void show();
   });
   if(!fold||fold.open)void show();
  }
 }
 return {slot,chat,mount,copy:()=>designCopyButton(icon),reset};
}
