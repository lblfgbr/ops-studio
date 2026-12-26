import {localVersion} from '../../shared/issue-version.ts';
import {validIssueId} from './issue-id.js';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function localEnvironmentOptions(t,envItems=[]){
 const linked=t?.environmentLink?.match==='手动关联'?t.environmentLink.id:null;
 if(linked!==null&&!envItems.some(item=>item.id===linked))envItems=[t.environmentLink,...envItems];
 const choices=envItems.map(item=>{
  const type={CONTAINER:'容器',VM:'虚机',BUILD:'构建'}[item.type];
  const label=[item.name,type,item.version,item.host].filter(Boolean).join(' · ');
  return `<option value="${esc(item.id)}"${item.id===linked?' selected':''}>${esc(label)}</option>`;
 });
 return '<option value="">暂不关联</option>'+choices.join('');
}

export function localEditor(t,envItems=[],icon){
 return `<div class="ixline ix-local-head"><h2 id="ixhead">${t?'编辑问题单':'新建问题单'}</h2>
  <button type="button" class="kc-btn quiet icon" data-ix="close" aria-label="关闭">${icon?icon('close'):'×'}</button></div>
 <div class="ix-local-form">
  <label class="ix-full">问题标题 <small>必填</small><input id="ix-local-title" required maxlength="500" autofocus placeholder="简要说明遇到的问题" value="${esc(t?.title)}"></label>
  <label class="ix-full">问题描述<textarea id="ix-local-detail" maxlength="8000" rows="4" placeholder="可填写复现步骤、实际结果和预期结果">${esc(t?.detail)}</textarea></label>
  <div class="ix-full ix-attach">
   <div class="ix-attach-head">问题截图 <small data-count aria-live="polite"></small><button type="button" data-add-shot>${icon?icon('plus'):'+'}选择图片</button></div>
   <input type="file" id="ix-local-images" multiple accept="image/png,image/jpeg,image/webp" aria-label="选择截图" hidden>
   <div class="ix-attach-body"></div>
   <small class="ix-image-hint"></small>
   <div class="ix-image-error" role="alert"></div>
  </div>
  <label>问题版本<input id="ix-local-version" maxlength="160" placeholder="如 27B 或完整版本" value="${esc(t?.manual?.raw||t?.b)}"></label>
  <label>发生时间<input id="ix-local-time" type="datetime-local" step="1" value="${esc(t?.occurredAt?.replace(' ','T'))}"></label>
  <label class="ix-full">发生环境<select id="ix-local-env">${localEnvironmentOptions(t,envItems)}</select></label>
  <small class="ix-full">${t?esc(t.id)+' · 保存后将重新识别。':'系统自动编号，仅保存在本地，不会提交到 DTS。'}</small>
 </div>
 <div id="ixerr" role="alert"></div><div class="ixline ixactions">
  <button type="button" class="kc-btn" data-ix="close">取消</button>
  <button type="button" class="kc-btn primary" data-ix="saveLocal" data-id="${esc(t?.id)}">保存并识别</button></div>`;
}

const drafts=new WeakMap();
const previewId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function savedShots(t){
 if(!validIssueId(t?.id)||!Array.isArray(t.screenshotIds))return [];
 return t.screenshotIds.filter(id=>typeof id==='string'&&previewId.test(id))
  .map(id=>({id,src:'/api/issues/'+t.id+'/screenshots/'+id}));
}
function thumbnails(shots,icon){
 if(!shots.length)return '';
 return '<div class="ix-shots ix-thumbs">'+shots.map(({src},i)=>{
  const name='截图 '+(i+1);
  return `<div class="ix-shot"><button type="button" data-shot aria-label="查看${name}原图"><img src="${esc(src)}" alt=""></button><b>${name}</b>
   ${icon?`<button type="button" data-remove-shot="${i}" aria-label="移除${name}" title="移除${name}">${icon('close')}</button>`:''}</div>`;
 }).join('')+'</div>';
}
export function localScreenshots(t,summary){
 const html=thumbnails(savedShots(t));
 return html?`<h3>问题截图</h3>${html}${summary?'<p class="ix-shot-summary">'+esc(summary)+'</p>':''}`:'';
}

export function bindLocalPictures(d,t,icon){
 const form=d.querySelector('.ix-local-form'),picker=form.querySelector('#ix-local-images');
 const zone=form.querySelector('.ix-attach'),choose=zone.querySelector('[data-add-shot]');
 const error=zone.querySelector('.ix-image-error'),save=d.querySelector('[data-ix=saveLocal]');
 const win=d.ownerDocument.defaultView;
 const shots=savedShots(t),draft={shots,originalCount:shots.length,pending:0};
 drafts.set(form,draft);
 const draw=()=>{
  zone.querySelector('[data-count]').textContent=shots.length+' / 5';
  choose.hidden=shots.length>=5;
  zone.querySelector('.ix-image-hint').textContent=shots.length
   ?'点击缩略图查看原图。启用截图识别后，视觉模型将读取图片，请先脱敏。'
   :'PNG、JPEG 或 WebP，每张不超过 5 MB。可连续粘贴。';
  zone.querySelector('.ix-attach-body').innerHTML=thumbnails(shots,icon)||
   `<button type="button" class="ix-drop-image" data-add-shot>${icon('picture')}<span>粘贴截图</span><kbd>Ctrl + V</kbd><span>或将图片拖到这里</span></button>`;
 };
 draw();
 const active=()=>d.open&&form.isConnected&&drafts.has(form);
 const release=shot=>{if(shot.file)win.URL.revokeObjectURL(shot.src)};
 // Keep new files out of the ticket and its text fields until save. Decode
 // each batch in order; cancellation or one bad file discards the whole batch.
 let chain=Promise.resolve();
 const add=files=>{
  if(!active()||picker.disabled||!files.length)return;
  if(shots.length+draft.pending+files.length>5){error.textContent='每单最多 5 张截图，请移除后再添加。';return}
  error.textContent='';draft.pending+=files.length;save.disabled=true;
  chain=chain.then(async()=>{
   const batch=[];
   try{
    for(const file of files){
     if(!active())return;
     if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error('仅支持 PNG、JPEG 和 WebP 图片。');
     if(file.size>5*1024*1024)throw Error('图片超过 5 MB，请压缩后再添加。');
     const src=win.URL.createObjectURL(file);
     batch.push({file,src});
     const image=new win.Image();image.src=src;
     try{await image.decode()}catch{throw Error('图片无法打开，请重新复制或选择其他图片。')}
    }
    if(!active())return;
    shots.push(...batch.splice(0));draw();
   }catch(e){error.textContent=e.message}
   finally{
    batch.forEach(release);
    draft.pending-=files.length;
    if(!draft.pending)save.disabled=false;
   }
  });
 };
 picker.onchange=()=>{add([...picker.files]);picker.value=''};
 zone.onclick=e=>{
  if(e.target.closest('[data-add-shot]'))return picker.click();
  const button=e.target.closest('[data-remove-shot]');
  if(!button||picker.disabled)return;
  const i=Number(button.dataset.removeShot);
  shots.splice(i,1).forEach(release);error.textContent='';draw();
  (zone.querySelectorAll('[data-remove-shot]')[Math.min(i,shots.length-1)]||choose).focus({preventScroll:true});
 };
 const paste=e=>{
  const data=e.clipboardData;if(!active()||!data||picker.disabled)return;
  const files=data.files.length?[...data.files]:[...data.items].filter(i=>i.kind==='file').map(i=>i.getAsFile()).filter(Boolean);
  if(!files.length)return;
  e.preventDefault();
  const text=data.getData('text/plain'),target=e.target;
  if(text&&target.id==='ix-local-detail'){
   const room=target.maxLength-target.value.length+target.selectionEnd-target.selectionStart;
   target.setRangeText(text.slice(0,room),target.selectionStart,target.selectionEnd,'end');
   target.dispatchEvent(new win.Event('input',{bubbles:true}));
  }
  add(files);
 };
 form.ondragover=e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();form.dataset.drag=''}};
 form.ondragleave=e=>{if(!form.contains(e.relatedTarget))delete form.dataset.drag};
 form.ondrop=e=>{delete form.dataset.drag;if(e.dataTransfer.files.length){e.preventDefault();add([...e.dataTransfer.files])}};
 const cleanup=()=>{
  if(active())return;
  drafts.delete(form);shots.splice(0).forEach(release);
  d.removeEventListener('paste',paste);
  d.removeEventListener('close',cleanup);
  win.removeEventListener('hashchange',cleanup);
 };
 d.addEventListener('paste',paste);
 d.addEventListener('close',cleanup);
 win.addEventListener('hashchange',cleanup);
}

export function readLocal(d,t){
 const draft=drafts.get(d.querySelector('.ix-local-form'));
 if(draft?.pending)return;
 const field=name=>d.querySelector('#ix-local-'+name);
 const error=d.querySelector('#ixerr');
 error.textContent='';
 function invalid(name,message){
  error.textContent=message;
  const input=field(name);
  input.oninput=()=>{
   if(error.textContent===message)error.textContent='';
   input.oninput=null;
  };
  input.focus();
 }
 const title=field('title').value.trim(),detail=field('detail').value.trim(),version=field('version').value.trim();
 if(!title)return invalid('title','请填写问题标题。');
 if(title.length>500||/[\x00-\x1f\x7f]/.test(title))return invalid('title','请填写不超过 500 个字符的单行标题。');
 if(detail.length>8000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(detail))return invalid('detail','请填写不超过 8000 个字符的纯文本描述。');
 if(version&&(version.length>160||!localVersion(version).code))return invalid('version','请填写如 27B 的简写或完整版本。');
 const time=field('time');
 if(!time.reportValidity())return;
 const at=time.value.replace('T',' ').replace(/\.000$/,'');
 const occurredAt=at.length===16?at+':00':at;
 const env=field('env'),environmentId=env.value?Number(env.value):null;
 if(env.selectedIndex<0||environmentId!==null&&(!Number.isSafeInteger(environmentId)||environmentId<1))return invalid('env','环境已变更，请重新选择。');
 const fields={title,detail,version,occurredAt,environmentId,...(t?{localRevision:t.localRevision}:{})};
 if(!draft)return fields;
 const retained=draft.shots.filter(s=>s.id).map(s=>s.id);
 if(t&&retained.length!==draft.originalCount)fields.screenshotIds=retained;
 const uploads=draft.shots.filter(s=>s.file);
 if(!uploads.length)return fields;
 const {FormData}=d.ownerDocument.defaultView;
 const body=new FormData();
 body.append('fields',JSON.stringify(fields));
 uploads.forEach(({file},i)=>body.append('screenshots',file,'screenshot-'+(i+1)+'.'+file.type.slice(6)));
 return body;
}
