import {isLocalIssue} from './issue-id.js';

function savedCommand(settings){
 return settings.compileFromUt?'':settings.compileCommand??settings.command??'';
}

export function compileField(repo,settings,esc,draft){
 const [first,extra]=settings.compileDefaults??[];
 const saved=draft??savedCommand(settings);
 const fallback=first?.command??'';
 return `<div class="iq-compile-field">
  <label>编译命令（选填）<textarea rows="1" data-publish-command data-default="${esc(fallback)}" ${saved?'':'data-inherited'} maxlength="4096" autocomplete="off" spellcheck="false">${esc(saved||fallback)}</textarea></label>
  <small>在 ${esc(repo)} ${first?.dir==='website'?`<span data-compile-dir>${saved?'根目录':'website/'}</span>`:'根目录'}执行，自定义命令按服务保存。</small>
  ${extra?`<label class="iq-compile-extra" ${saved?'hidden':''}>前端编译 · ${extra.dir==='website'?'website/':'根目录'}
   <textarea rows="1" readonly>${esc(extra.command)}</textarea></label>`:''}</div>`;
}

export function mountCompile(container){
 const field=container.querySelector('[data-publish-command]');
 if(!field)return;
 // After restoring the default, a drag should select a range instead of moving the whole selection.
 field.onpointerdown=event=>{
  if(event.pointerType!=='mouse'||event.button!==0||event.shiftKey||!field.hasAttribute('data-inherited'))return;
  if(field.selectionStart===0&&field.selectionEnd===field.value.length){
   field.focus({preventScroll:true});
   field.setSelectionRange(0,0);
  }
 };
 field.oninput=event=>{
  if(event.isComposing)return;
  if(!field.value.trim()){
   field.value=field.dataset.default;
   field.select();
  }
  const inherited=field.value.trim()===field.dataset.default;
  field.toggleAttribute('data-inherited',inherited);
  const extra=container.querySelector('.iq-compile-extra'),dir=container.querySelector('[data-compile-dir]');
  if(extra)extra.hidden=!inherited;
  if(dir)dir.textContent=inherited?'website/':'根目录';
 };
}

// The displayed default is selectable text. Never save it as a service override.
export function compileDraft(container){
 const field=container.querySelector('[data-publish-command]');
 return field?.hasAttribute('data-inherited')?'':field?.value.trim();
}

// An explicit empty value clears a previously saved command. Old requests omit this field.
export function compileChoice(container,settings){
 const command=compileDraft(container);
 return command!==undefined&&command!==savedCommand(settings)?{command}:{};
}

// The check is read-only. Keep its proof in this dialog's closure, never in markup or logs.
function proposal(run,check,esc){
 const {action,iid,title,description,token,closedIids}=check;
 const existing=action==='attach'||action==='merged',commit=action==='commit',recreate=action==='recreate',pushed=action==='create';
 if(!['attach','merged','commit','upload','recreate','create'].includes(action)||typeof token!=='string'||!token.trim()||
    typeof title!=='string'||!title.trim()||(existing?!/^[1-9]\d{0,11}$/.test(iid):typeof description!=='string'||!description.trim()||typeof check.command!=='string'||iid))return;
 if((recreate||pushed)&&!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(run.sha))return;
 if(pushed?check.sha!==run.sha:check.sha!==undefined)return;
 if(recreate||pushed&&closedIids!==undefined){
  if(!Array.isArray(closedIids)||!closedIids.length||
     closedIids.length>=100||new Set(closedIids).size!==closedIids.length||
     !closedIids.every(id=>typeof id==='string'&&/^[1-9]\d{0,11}$/.test(id)))return;
 }else if(closedIids!==undefined)return;
 const history=closedIids?'MR !'+closedIids.join('、!'):'';
 const merged=action==='merged',local=isLocalIssue(run);
 const attach=local?'核对并补齐人员配置':'关联并同步标题';
 const ok=pushed?'编译并继续创建 MR':recreate?'编译并新建 MR':merged?'同步已合入状态':existing?attach:commit?'编译并继续提交':'编译并重试上传';
 const result=pushed?'已核对本任务推送的修复分支，提交 '+esc(run.sha.slice(0,12))+' 一致。未找到打开或已合入的 MR。':
  recreate?history+' 已关闭。未找到远端修复分支，也没有打开或已合入的 MR。':
  existing?'已找到同一提交的 MR !'+iid+'，目标分支和提交均一致。':
  (commit?'本地修改与已验证内容一致。':'本地提交 '+esc(run.sha?.slice(0,12))+' 已核对。')+'未找到远端修复分支或 MR。';
 const create=local?'创建 MR':'创建 MR 并关联问题单';
 const next=pushed?'重新核对并编译后，只'+create+'，不重复推送。'+(history?history+' 保持关闭。':''):
  recreate?'重新核对并编译后，用原提交 '+esc(run.sha.slice(0,12))+' 推送修复分支，再'+create+'。'+history+' 保持关闭。':
  merged?'原 MR 已合入。只同步本地任务状态，不修改远端。':
  existing&&local?'仅核对原 MR 标题并补齐人员配置，不会重新上传。':
  existing?'仅关联问题单、同步标题并补齐人员配置，不会重新上传。':
  '重新核对后编译服务。通过后'+(commit?'提交现有修改':'复用原提交')+'，推送修复分支，再创建 MR'+(local?'':'、关联问题单')+'并核对人员配置。';
 return {ok,copy:`<span class="iv-tag iv-good">只读核对通过</span><p>${result}</p>
  <h3>${esc(run.repo)} · ${esc(run.branch)}</h3>
  ${merged?'':'<p>'+(local?'本地单号':'关联单号')+'　'+esc(run.id)+'<br>MR 标题　'+esc(title)+(existing?'':'<br>简短描述　'+esc(description))+'</p>'}
  ${existing?'':compileField(run.repo,check,esc)}<p>${next}</p>`};
}

export async function confirmPublish(panel,run,{request,esc,icon}){
 const path='/api/issues/runs/'+encodeURIComponent(run.seq)+'/publish-check';
 const win=panel.ownerDocument.defaultView,origin=win.location.hash;
 let check,view,reason;
 try{
  check=await request(path,'POST',{});
  view=proposal(run,check,esc);
 }catch(error){reason=error.message}
 if(!panel.isConnected||!panel.closest('dialog[open]')||win.location.hash!==origin)return;
 const dialog=panel.ownerDocument.createElement('dialog');
 dialog.className='iq-publish';
 dialog.setAttribute('aria-labelledby','iq-publish-title');
 const blocked='<p>'+esc(reason||'无法确认上传结果，请先核对任务和远端状态。')+'</p><p>没有推送代码或修改 MR。</p>';
 dialog.innerHTML=`<div class="iq-line"><h2 id="iq-publish-title">${view?'确认下一步':'暂不能重试'}</h2>
  <button type="button" class="kc-btn quiet icon" data-publish-close aria-label="关闭">${icon('close')}</button></div>
  ${view?.copy||blocked}
  <div class="iq-actions"><button type="button" class="kc-btn" data-publish-close>${view?'取消':'关闭'}</button>
   ${view?'<button type="button" class="kc-btn primary" data-publish-confirm>'+view.ok+'</button>':''}</div>`;
 panel.querySelector('.iq-panel').append(dialog);
 mountCompile(dialog);
 dialog.showModal();
 return new Promise(resolve=>{
  function finish(body){
   win.removeEventListener('hashchange',cancel);
   dialog.close();dialog.remove();
   resolve(body);
  }
  function cancel(){finish()}
  win.addEventListener('hashchange',cancel);
  dialog.oncancel=cancel;
  for(const close of dialog.querySelectorAll('[data-publish-close]'))close.onclick=cancel;
  if(view)dialog.querySelector('[data-publish-confirm]').onclick=()=>finish({token:check.token,...compileChoice(dialog,check)});
 });
}
