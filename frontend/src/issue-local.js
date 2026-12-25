import {localVersion} from '../../shared/issue-version.ts';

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
  <label>问题版本<input id="ix-local-version" maxlength="160" placeholder="如 27B 或完整版本" value="${esc(t?.manual?.raw||t?.b)}"></label>
  <label>发生时间<input id="ix-local-time" type="datetime-local" step="1" value="${esc(t?.occurredAt?.replace(' ','T'))}"></label>
  <label class="ix-full">发生环境<select id="ix-local-env">${localEnvironmentOptions(t,envItems)}</select></label>
  <small class="ix-full">${t?esc(t.id)+' · 保存后将重新识别。':'系统自动编号，仅保存在本地，不会提交到 DTS。'}</small>
 </div>
 <div id="ixerr" role="alert"></div><div class="ixline ixactions">
  <button type="button" class="kc-btn" data-ix="close">取消</button>
  <button type="button" class="kc-btn primary" data-ix="saveLocal" data-id="${esc(t?.id)}">保存并识别</button></div>`;
}

export function readLocal(d,t){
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
 return {title,detail,version,occurredAt,environmentId,...(t?{localRevision:t.localRevision}:{})};
}
