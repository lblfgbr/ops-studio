import {agentDisplayText} from './agent-display.js';

export function modelStatus(kind,provider){
 return provider.active?provider.model||'待配置':kind==='text'?'Agent':'未启用';
}

export async function openModels(dialog,onSaved,initialTab='text'){
 const kcEsc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const icons={picture:'<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="1.5"/><path d="m4 18 5-5 3 3 4-5 5 6"/>',chat:'<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2v-9A9 9 0 1 1 21 11.5Z"/><path d="M7 9h9M7 13h6"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>'};
 const kcIcon=name=>'<span class="kc-icon"><svg viewBox="0 0 24 24" aria-hidden="true">'+icons[name]+'</svg></span>';
 async function api(path,method='GET',body){
  const res=await fetch('/api'+path,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await res.json();
  if(!res.ok)throw Error(body?.kind==='pi'?agentDisplayText(data.message||'请求失败'):data.message||'请求失败');
  return data;
 }

 const saved=await api('/models');
 function providerDraft(p={}){
  const {id,url='',model='',hasKey=false,contextWindow,maxOutputTokens,active=true}=p;
  return {id,url,originalUrl:url,model,active,hasKey,key:'',contextWindow:String(contextWindow??''),maxOutputTokens:String(maxOutputTokens??'')};
 }
 function groupDraft({active,docs,images,fallbacks=[],...first}){
  return {active,docs,images,providers:[first,...fallbacks].map(providerDraft),selected:0};
 }
 const draft={text:groupDraft(saved.text),vision:groupDraft(saved.vision)};
 let tab=initialTab,busy=false;
 function draw(focus){
  const group=draft[tab];
  dialog.innerHTML=kcModelDialog(group);
  const key=dialog.querySelector('[data-mfield=key]');
  if(key)key.value=group.providers[group.selected].key;
  const row=dialog.querySelector('.km-row[aria-pressed=true]');
  if(focus){
   const target=focus==='row'?row:dialog.querySelector(focus);
   target?.focus({preventScroll:true});
   target?.scrollIntoView?.({block:'nearest'});
  }
 }
 function payload(p,active){
  // Omit an unchanged secret only for an existing, credentialed entry.
  // Explicitly send an empty key for a new or cleared model, including during tests.
  const {id,url,model,contextWindow,maxOutputTokens}=p;
  const key=p.key.trim()||(p.hasKey?undefined:'');
  return {id,active,url:url.trim(),model:model.trim(),key,
   contextWindow:contextWindow?Number(contextWindow):undefined,
   maxOutputTokens:maxOutputTokens?Number(maxOutputTokens):undefined};
 }
 function groupPayload(kind){
  // Keep edits and explicit removals when switching off. A half-entered
  // new endpoint must not replace a saved provider or persist its key.
  const {active,docs,images,providers}=draft[kind];
  const [first=providerDraft(),...rest]=active?providers:providers.filter(p=>
   p.id||p.originalUrl||p.url.trim()&&p.model.trim()&&!kcTokenError(p));
  return {...payload(first,active),fallbacks:rest.map(p=>payload(p,p.active)),
   ...(kind==='vision'?{docs,images}:{})};
 }
 function notice(message){
  const output=dialog.querySelector('.km-notice');
  output.textContent=message;
  if(message)output.scrollIntoView?.({block:'nearest'});
 }
 function hostname(url){
  try{return new URL(url).hostname}catch{return '';}
 }
 dialog.oninput=e=>{
  const name=e.target.dataset.mfield;
  if(!name||busy)return;
  const group=draft[tab],c=group.providers[group.selected];
  if(name==='active'){
   group.active=e.target.value==='api';
   draw('[data-mfield=active]');return;
  }
  if(name==='images'||name==='docs')group[name]=e.target.checked;
  else c[name]=e.target.value;
  if(name==='contextWindow'||name==='maxOutputTokens'){
   const tip=dialog.querySelector('#km-budget');
   tip.textContent=kcTokenBudget(c,tab==='vision');
   tip.dataset.invalid=String(Boolean(kcTokenError(c)));
  }
  const row=dialog.querySelector('.km-row[aria-pressed=true]');
  if(name==='model'){
   row.querySelector('strong').textContent=c.model||'待配置';
   if(!group.selected)dialog.querySelector('[data-summary="'+tab+'"]').textContent=c.model||'待配置';
  }
  if(name==='url')row.querySelector('small').textContent=hostname(c.url)||'未填写接口地址';
  notice('');
 };
 dialog.onclick=async e=>{
  const button=e.target.closest('[data-kmodel]'),action=button?.dataset.kmodel;
  if(!action||busy||button.disabled)return;
  if(action==='close'){dialog.close();return;}
  if(action==='text'||action==='vision'){tab=action;draw('.km-tabs [aria-pressed=true]');return;}
  const group=draft[tab],{providers,selected}=group,c=providers[selected];
  if(action==='clear'){c.key='';c.hasKey=false;draw('[data-mfield=key]');return;}
  if(action==='select'){group.selected=Number(button.dataset.index);draw('row');return;}
  if(action==='add'){
   providers.push(providerDraft());group.selected=providers.length-1;
   draw('[data-mfield=url]');return;
  }
  if(action==='remove'&&providers.length>1){
   providers.splice(selected,1);group.selected=Math.min(selected,providers.length-1);
   draw('row');return;
  }
  if(['first','up','down'].includes(action)){
   const to=action==='first'?0:selected+(action==='up'?-1:1);
   if(to<0||to>=providers.length)return;
   providers.splice(selected,1);providers.splice(to,0,c);group.selected=to;
   draw('row');return;
  }
  if(action!=='check'&&action!=='save')return;
  for(const k of action==='check'?[tab]:['text','vision']){
   const g=draft[k];
   if(!g.active)continue;
   for(const [i,p] of g.providers.entries()){
    if(action==='check'?i!==g.selected:i>0&&!p.active)continue;
    const issue=kcModelProblem(k,g,p);
    if(issue){
     tab=k;g.selected=i;draw('row');notice('第 '+(i+1)+' 个模型 · '+issue);return;
    }
   }
  }
  busy=true;
  const controls=dialog.querySelectorAll('button:enabled,input:enabled,select:enabled');
  for(const el of controls)el.disabled=true;
  try{
   if(action==='check'){
    notice('正在测试连接…');
    await api('/models/test','POST',group.active?{kind:tab,provider:payload(c,true)}:{kind:'pi'});
    notice('连接成功，模型已返回结果。');
   }else{
    const result=await api('/models','PUT',{text:groupPayload('text'),vision:groupPayload('vision')});
    dialog.close();
    onSaved(result,draft.vision.docs,draft.vision.images);
   }
  }catch(err){notice(err.message);}
  finally{
   busy=false;
   for(const el of controls)el.disabled=false;
  }
 };
 dialog.oncancel=e=>{if(busy)e.preventDefault();};
 dialog.onclose=()=>{
  dialog.oninput=dialog.onclick=dialog.oncancel=dialog.onclose=null;
  dialog.removeAttribute('aria-labelledby');dialog.replaceChildren();
 };
 dialog.setAttribute('aria-labelledby','kc-modal-title');
 draw();dialog.showModal();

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
 function kcModelDialog(group){
  const vision=tab==='vision',{providers,selected}=group,c=providers[selected];
  const status=k=>draft[k].active?draft[k].providers[0].model||'待配置':k==='text'?'Agent':'未启用';
  const rows=providers.map((p,i)=>`<button class="km-row" data-kmodel="select" data-index="${i}" aria-pressed="${selected===i}">
   <b>${i+1}</b><span><strong>${kcEsc(p.model||'待配置')}</strong><small>${kcEsc(hostname(p.url)||'未填写接口地址')}</small></span>${i===0?'<em>首选</em>':p.active?'':'<em>已停用</em>'}</button>`).join('');
  const move=(key,label,disabled)=>`<button class="kc-btn" data-kmodel="${key}" ${disabled?'disabled':''}>${label}</button>`;
  const toggle=(name,label)=>`<label><input type="checkbox" data-mfield="${name}" ${group[name]?'checked':''}>${label}</label>`;
  return `<section class="kc-models">
  <div class="kc-dialog-header"><div><h2 id="kc-modal-title">全局模型配置</h2><p>当前系统账号下已接入的功能共用此配置。知识中心仍使用本地 BGE 检索。</p></div><button class="kc-btn quiet icon" data-kmodel="close" aria-label="关闭">${kcIcon('close')}</button></div>
  <div class="kc-dialog-content">
  <div class="km-tabs">${['text','vision'].map(k=>`<button data-kmodel="${k}" aria-pressed="${k===tab}">${kcIcon(k==='text'?'chat':'picture')}<span>${k==='text'?'文本模型':'视觉模型'}<small data-summary="${k}">${kcEsc(status(k))}</small></span></button>`).join('')}</div>
  <div class="km-line"><strong>${vision?'图片识别':'回答生成'}</strong><select aria-label="接入方式" data-mfield="active"><option value="off" ${!group.active?'selected':''}>${vision?'不启用':'Agent'}</option><option value="api" ${group.active?'selected':''}>OpenAI 兼容 API</option></select></div>
  ${group.active?`<div class="km-chain">
   <section class="km-order">
    <div class="km-line"><strong>调用优先级</strong><button class="kc-link" data-kmodel="add">＋ 添加模型</button></div>
    <div class="km-list">${rows}</div>
    <div class="km-controls">${move('first','设为首选',!selected)}${move('up','上移',!selected)}${move('down','下移',selected===providers.length-1)}${move('remove','删除',providers.length===1)}</div>
    <p>每次从第 1 个模型开始。连接失败、超时、限流或服务端故障时，将同一份请求依次发给后续模型。请只添加可信接口。</p>
   </section>
   <section class="km-editor">
    <div class="km-line"><strong>第 ${selected+1} 个模型</strong><button class="kc-btn" data-kmodel="check">测试连接</button></div>
    <div class="km-fields">
  <label>接口地址 <small>完整的 Chat Completions 地址</small><input data-mfield="url" type="url" maxlength="2048" value="${kcEsc(c.url)}" placeholder="https://${tab}.example.com/v1/chat/completions" autocomplete="off"></label>
  <label>模型 ID<input data-mfield="model" value="${kcEsc(c.model)}" placeholder="${vision?'vision-model':'text-model'}" maxlength="160" autocomplete="off"></label>
   <label>API Key <small>${c.hasKey?'已设置，留空保留':'可选'}</small><input type="password" autocomplete="new-password" data-mfield="key" placeholder="${c.hasKey?'••••••••':'无需认证可留空'}" maxlength="4096"></label>
   ${c.hasKey?'<button class="kc-link" data-kmodel="clear">清除已保存的密钥</button>':''}
  <label>上下文窗口 <small>Token</small><input data-mfield="contextWindow" type="text" inputmode="numeric" placeholder="模型默认" value="${kcEsc(c.contextWindow)}" aria-describedby="km-budget"></label>
  <label>最大输出 Token<input data-mfield="maxOutputTokens" type="text" inputmode="numeric" placeholder="模型默认" value="${kcEsc(c.maxOutputTokens)}" aria-describedby="km-budget"></label>
  <div id="km-budget" role="status" data-invalid="${!!kcTokenError(c)}">${kcEsc(kcTokenBudget(c,vision))}</div>
  </div>${vision?`<div class="km-tasks">${toggle('docs','识别文档插图和扫描页')}${toggle('images','允许带图提问')}</div>`:''}</section></div>`:
  `<div class="km-default">${kcIcon(vision?'picture':'chat')}<div><strong>${vision?'仅处理可提取的文字':'使用本机 Agent 的模型、上下文窗口和输出设置'}</strong><p>${vision?'选择 OpenAI 兼容 API 后，可以独立开启文档识别和带图提问。':'也可以切换到 OpenAI 兼容 API，直接指定回答问题的模型。'}</p></div></div>`}
  <p class="km-hint">${vision?(group.active?'图片发给视觉模型。文档识别结果加入知识库，提问配图仅用于当前问答。':'未启用时，扫描页和图片不参与检索。'):'文本模型接收问题、对话历史和检索到的资料。配图只传识别文字。'}</p>
  ${!group.active&&!vision?'<button class="kc-btn" data-kmodel="check">测试连接</button>':''}
  <p class="km-notice" role="status"></p>
  </div><div class="kc-dialog-footer"><small>仅限本机管理 · 测试仅发送示例内容</small><button class="kc-btn" data-kmodel="close">取消</button><button class="kc-btn primary" data-kmodel="save">保存配置</button></div></section>`;
 }
 function kcModelProblem(k,group,c){
  const tokenError=kcTokenError(c);
  if(tokenError)return tokenError;
  let url;
  try{url=new URL(c.url.trim())}catch{return '请输入完整的接口地址。'}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||!url.pathname.endsWith('/v1/chat/completions'))return '请使用以 /v1/chat/completions 结尾的 HTTP(S) 地址，不要包含密钥或参数。';
  if(c.hasKey&&!c.key.trim()&&url.href!==c.originalUrl)return '地址已变更，请重新填写或清除 API Key。';
  if(!c.model.trim())return '请填写模型 ID。';
  if(k==='vision'&&!group.docs&&!group.images)return '请选择至少一种图片用途，或关闭视觉模型。';
  return '';
 }
}
