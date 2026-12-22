export function compileField(repo,command,esc){
 return `<div class="iq-compile-field"><label>编译命令（选填）<input type="text" data-publish-command autocomplete="off" spellcheck="false" maxlength="4096" placeholder="留空沿用 UT 治理规则" value="${esc(command)}"></label>
  <small>在 ${esc(repo)} 根目录执行，确认后按服务记住。留空沿用 UT 治理规则。</small>
  <details><summary>编译命令示例</summary>默认按项目选择。前端有 website/pom.xml 时在 website 执行 mvn clean install，纯 npm 项目执行 npm run build。<br>自定义示例<br><code>mvn -B -ntp -U -s .ci/settings.xml test-compile -DskipTests -Djacoco.skip=true</code><br><code>npm run build</code></details></div>`;
}

// An explicit empty value clears a previously saved command. Old requests omit this field.
export function compileChoice(container,saved){
 const field=container.querySelector('[data-publish-command]');
 const command=field?.value.trim();
 return field&&command!==(saved??'')?{command}:{};
}

// The check is read-only. Keep its proof in this dialog's closure, never in markup or logs.
function proposal(run,check,esc){
 const {action,iid,title,description,token,closedIids}=check;
 const existing=action==='attach'||action==='merged',create=action==='commit',recreate=action==='recreate';
 if(!['attach','merged','commit','upload','recreate'].includes(action)||typeof token!=='string'||!token.trim()||
    typeof title!=='string'||!title.trim()||(existing?!/^[1-9]\d{0,11}$/.test(iid):typeof description!=='string'||!description.trim()||typeof check.command!=='string'||iid))return;
 if(recreate){
  if(!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(run.sha)||!Array.isArray(closedIids)||!closedIids.length||
     closedIids.length>=100||new Set(closedIids).size!==closedIids.length||
     !closedIids.every(id=>typeof id==='string'&&/^[1-9]\d{0,11}$/.test(id)))return;
 }else if(closedIids!==undefined)return;
 const history=recreate?'MR !'+closedIids.join('、!'):'';
 const merged=action==='merged';
 const ok=recreate?'编译并新建 MR':merged?'同步已合入状态':existing?'关联并同步标题':create?'编译并继续提交':'编译并重试上传';
 const result=recreate?history+' 已关闭。未找到远端修复分支，也没有打开或已合入的 MR。':
  existing?'已找到同一提交的 MR !'+iid+'，目标分支和提交均一致。':
  (create?'本地修改与已验证内容一致。':'本地提交 '+esc(run.sha?.slice(0,12))+' 已核对。')+'未找到远端修复分支或 MR。';
 const next=recreate?'确认后重新核对并编译。通过后沿用原分支和本地提交 '+esc(run.sha.slice(0,12))+'，尝试创建新 MR 并关联问题单。'+history+' 保持关闭。':
  merged?'原 MR 已合入。只同步本地任务状态，不修改远端。':
  existing?'仅关联问题单、同步标题并补齐人员配置，不会重新上传。':
  '重新核对后编译服务。通过后'+(create?'提交现有修改':'复用原提交')+'，上传一次并创建 MR，关联问题单并核对人员配置。';
 return {ok,copy:`<span class="iv-tag iv-good">只读核对通过</span><p>${result}</p>
  <h3>${esc(run.repo)} · ${esc(run.branch)}</h3>
  ${merged?'':'<p>关联单号　'+esc(run.id)+'<br>MR 标题　'+esc(title)+(existing?'':'<br>简短描述　'+esc(description))+'</p>'}
  ${existing?'':compileField(run.repo,check.command,esc)}<p>${next}</p>`};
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
  if(view)dialog.querySelector('[data-publish-confirm]').onclick=()=>finish({token:check.token,...compileChoice(dialog,check.command)});
 });
}
