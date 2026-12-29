const path='/api/automation/group-mr/rules';
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const labels=['检视目标','变更影响分析','意见表达规范'];
const priority=r=>r.high?'<span class="group-mr-status warn">↑ 高</span>':'<span class="group-mr-status muted">普通</span>';
const scope=r=>escape(r.repo||'全部仓库');

export function mountReviewRules(root,request,json){
 const find=s=>root.querySelector(s),view=find('#view'),drawer=find('#drawer'),notice=find('[data-rule-message]');
 let config,selected='',tab=0,busy=false,sequence=0,previewRepo='',incremental=false,knowledge=true;
 function message(text='',error=false){
  const node=drawer.open?find('[data-error]'):notice;
  node.textContent=text;node.setAttribute('role',error?'alert':'status');
 }
 function repositories(){
  const names=new Set(config.rules.map(r=>r.repo).filter(Boolean));
  return [...names].sort().map(r=>`<option value="${escape(r)}">${escape(r)}</option>`).join('');
 }
 function lock(on){
  busy=on;
  root.querySelectorAll('button,input,select,textarea').forEach(el=>{
   if(on&&!el.disabled){el.dataset.locked='';el.disabled=true;}
   else if(!on&&el.hasAttribute('data-locked')){el.disabled=false;delete el.dataset.locked;}
  });
 }
 async function load(){
  if(busy)return;
  lock(true);sequence++;
  try{
   config=await request(path);
   find('[data-action=new]').disabled=false;
   message();display(tab);
  }catch(error){message(error.message,true);}
  finally{lock(false);}
 }
 async function save(rules,base=config.base,next=selected){
  if(busy)return;
  lock(true);
  try{
   const result=await request(path,json('PUT',{revision:config.revision,rules,base}));
   Object.assign(config,result);selected=next;
   if(drawer.open)drawer.close();
   display(tab);message('已保存 · 配置版本 '+config.revision);
  }catch(error){message(error.message,true);}
  finally{lock(false);}
 }
 function display(index){
  tab=index;sequence++;message();
  find('#tabs').innerHTML=['重点检视规则 '+config.rules.length,'基础提示词','最终提示词预览'].map((name,i)=>`<button data-tab="${i}" class="${i===tab?'active':''}">${name}</button>`).join('');
  if(tab===1)return basic();
  if(tab===2)return preview();
  view.innerHTML=`<div class="layout"><div class="panel rule-list"><div class="tools group-mr-toolbar">
   <input data-query type="search" placeholder="搜索规则名称或内容" aria-label="搜索规则">
   <select data-scope aria-label="适用范围"><option value="">全部仓库</option><option value="*">仅全局规则</option>${repositories()}</select>
   <select data-state aria-label="状态"><option value="">全部状态</option><option value="on">已启用</option><option value="off">已停用</option></select>
   </div><div id="list"></div></div><aside class="panel detail" aria-label="规则详情"></aside></div>`;
  find('[data-query]').oninput=rows;
  find('[data-scope]').onchange=rows;find('[data-state]').onchange=rows;rows();
 }
 function rows(){
  const query=find('[data-query]').value.trim().toLowerCase(),repo=find('[data-scope]').value,status=find('[data-state]').value;
  const items=config.rules.filter(r=>(!repo||!r.repo||r.repo===repo)&&(!status||r.enabled===(status==='on'))&&(r.name+r.body).toLowerCase().includes(query)).sort((a,b)=>Number(b.high)-Number(a.high));
  const current=items.find(r=>r.id===selected)||items[0];selected=current?.id||'';
  if(!items.length){find('#list').innerHTML=`<div class="rule-empty">${config.rules.length?'没有匹配的规则':'暂无重点规则，点击「新增规则」开始配置'}</div>${config.rules.length?'<footer class="row"><button class="qw-link" data-action="reset">重置筛选</button></footer>':''}`;details();return;}
  find('#list').innerHTML=`<div class="scroll"><table class="group-mr-table"><thead><tr><th>规则名称</th><th>适用范围</th><th>优先级</th><th>启用</th><th>操作</th></tr></thead>
   <tbody>${items.map(r=>`<tr data-id="${escape(r.id)}" class="${r===current?'sel':''}"><td><button class="group-mr-record-link name" data-action="select">${escape(r.name)}</button></td><td>${scope(r)}</td><td>${priority(r)}</td>
   <td><button role="switch" aria-label="${escape(r.name)}" aria-checked="${r.enabled}" class="switch ${r.enabled?'on':''}" data-action="toggle"></button></td><td><button class="qw-link" data-action="edit">编辑</button></td></tr>`).join('')}</tbody></table></div>
   <footer class="row">${'共 '+items.length+' 条规则 · 已启用 '+items.filter(r=>r.enabled).length+' 条'}<span class="grow"></span><button class="qw-link" data-action="reset">重置筛选</button></footer>`;
  details(current);
 }
 function details(current){
  find('aside').innerHTML=`<div class="panel-head"><b>规则详情</b>${current?`<span class="stamp">${escape(current.id.slice(0,8))}</span>`:''}</div>`+(current?`<div class="panel-body">
   <h2>${escape(current.name)}</h2><div class="rule-meta"><span class="rule-scope">${scope(current)}</span>${priority(current)}<span class="group-mr-status ${current.enabled?'success':'muted'}">${current.enabled?'已启用':'已停用'}</span></div>
   ${current.updatedAt?`<small>最近修改 · ${escape(new Date(current.updatedAt).toLocaleString('zh-CN'))}</small>`:''}<h3>检视要求</h3><div class="body">${escape(current.body)}</div>
   </div><div class="row rule-actions"><button class="button" data-action="edit">编辑规则</button><button class="qw-link" data-action="copy">复制为新规则</button><button class="qw-link danger" data-action="delete">删除</button></div>
   <button class="qw-link rule-preview" data-action="inspect">查看所在仓库的提示词 →</button>`:'<p class="rule-empty">请选择一条规则</p>');
 }
 function edit(r,copy=false){
  const fresh=!r||copy;
  drawer.innerHTML=`<form><div class="row"><h2 class="grow">${fresh?'新增':'编辑'}重点规则</h2><button class="button" type="button" data-action="cancel">关闭</button></div>
   <label>规则名称<input required maxlength="80" name="title" value="${escape(r?.name||'')}${copy?'（副本）':''}"></label>
   <label>适用仓库<input name="repo" maxlength="500" placeholder="全部仓库" value="${escape(r?.repo||'')}"></label>
   <small>默认适用于全部仓库。仅需限定范围时填写完整路径。</small>
   <label>优先级<select name="priority"><option value="high">高</option><option value="normal" ${r&&!r.high?'selected':''}>普通</option></select></label>
   <label>检视要求<textarea name="body" required maxlength="4000" rows="10" placeholder="描述触发条件、检查步骤和判断依据，支持 Markdown">${escape(r?.body||'')}</textarea></label>
   <label><input type="checkbox" name="enabled" ${!r||r.enabled?'checked':''}> 启用此规则</label>
   <p data-error></p><div class="line"></div><div class="row"><span class="grow"></span><button type="button" class="button" data-action="cancel">取消</button><button class="button primary">保存规则</button></div></form>`;
  drawer.showModal();drawer.oncancel=e=>{if(busy)e.preventDefault();};
  find('form').onsubmit=e=>{
   e.preventDefault();
   const f=new FormData(e.target),name=f.get('title').trim(),body=f.get('body').trim();
   if(!name||!body||config.rules.some(x=>x.name===name&&(fresh||x.id!==r.id)))return message('请填写完整内容，并确保规则名称唯一。',true);
   const id=fresh?newId():r.id;
   const item={id,name,body,repo:f.get('repo').trim(),high:f.get('priority')==='high',enabled:f.has('enabled')};
   save(fresh?[item,...config.rules]:config.rules.map(x=>x===r?item:x),config.base,id);
  };
 }
 function basic(){
  const skillName=skill=>'检视 Skill · '+escape(skill?.title||'code-review-skill')+(skill?.version?' v'+escape(skill.version):'');
  view.innerHTML=`<div class="panel group-mr-config"><div class="row"><h2 class="grow">基础提示词</h2><button class="button" data-action="undo">取消修改</button><button class="button primary" data-action="save">保存修改</button></div>
   <small>适用于所有仓库。切换页签前请保存修改。</small>
   ${labels.map((name,i)=>`<div class="pair"><b>${name}</b><button class="qw-link" data-default="${i}">恢复默认</button></div><textarea maxlength="4000" aria-label="${name}" rows="3">${escape(config.base[i])}</textarea>`).join('')}
   <details><summary>系统约束 · 只读</summary><p class="body">仅使用只读工具，按提交范围检视，复核并去重历史意见。平台校验结构化结果后提交意见。完整约束见最终提示词预览。</p></details>
   <div class="mr-review-skill"><details data-skill><summary>${skillName(config.skill)}</summary><pre></pre></details>
    <a class="qw-link" href="/knowledge.html#skills" data-manage-mr-skills>管理 Skill</a></div></div>`;
  const panel=find('[data-skill]'),body=panel.querySelector('pre');
  panel.ontoggle=async()=>{
   if(!panel.open||panel.dataset.loaded)return;
   body.textContent='正在读取…';
   try{
    const data=await request(path+'/skill');
    if(data.skill){config.skill=data.skill;panel.querySelector('summary').innerHTML=skillName(config.skill);}
    body.textContent=data.content;panel.dataset.loaded='true';
   }
   catch(error){body.textContent=error.message;}
  };
 }
 function preview(){
  view.innerHTML=`<div class="panel group-mr-config"><div class="row">
   <input data-repo placeholder="全部仓库" aria-label="目标仓库" value="${escape(previewRepo)}">
   <select aria-label="检视方式"><option>首次全量检视</option><option ${incremental?'selected':''}>增量复检</option></select>
   <label><input type="checkbox" ${knowledge?'checked':''}> 展示服务知识</label><button class="button" data-action="preview">刷新预览</button>
   <button class="button" data-action="clipboard" disabled>复制提示词</button></div><div class="hint"></div><pre></pre></div>`;
  view.onchange=()=>{if(tab===2)refresh();};refresh();
 }
 async function refresh(){
  const current=++sequence;
  previewRepo=find('[data-repo]').value.trim();incremental=view.querySelector('select').selectedIndex===1;knowledge=view.querySelector('input[type=checkbox]').checked;
  find('pre').textContent='';find('[data-action=clipboard]').disabled=true;find('.hint').textContent='正在生成…';
  try{
   const data=await request(path+'/preview',json('POST',{repo:previewRepo,incremental,knowledge}));
   if(sequence!==current)return;
   find('.hint').textContent='配置版本 '+data.revision+' · 匹配 '+data.count+' 条规则 · 运行时数据使用占位符'+(data.revision!==config.revision?' · 配置已更新，请重新加载':'');
   find('pre').textContent=data.prompt;find('[data-action=clipboard]').disabled=false;
  }catch(error){if(sequence===current)find('.hint').textContent=error.message;}
 }
 root.addEventListener('click',async event=>{
  if(busy)return;
  const el=event.target.closest('button,tr[data-id]');if(!el)return;
  if(el.dataset.tab!==undefined)return display(Number(el.dataset.tab));
  if(el.dataset.default!==undefined){const i=Number(el.dataset.default);view.querySelectorAll('textarea')[i].value=config.defaults[i];return;}
  const id=el.closest('tr')?.dataset.id||selected,r=config?.rules.find(x=>x.id===id);
  switch(el.dataset.action||el.dataset.id&&'select'){
   case 'new':return edit();
   case 'edit':return edit(r);
   case 'copy':return edit(r,true);
   case 'cancel':return drawer.close();
   case 'select':
    selected=id;
    for(const row of view.querySelectorAll('tr[data-id]'))row.classList.toggle('sel',row.dataset.id===id);
    details(r);
    if(innerWidth<=1120)find('aside').scrollIntoView({block:'nearest'});
    return;
   case 'toggle':return save(config.rules.map(x=>x===r?{...x,enabled:!x.enabled}:x),config.base,id);
   case 'delete':if(confirm('确定删除规则「'+r.name+'」？历史检查结果将保留。'))return save(config.rules.filter(x=>x!==r));return;
   case 'inspect':previewRepo=r.repo;return display(2);
   case 'reset':return display(0);
   case 'reload':return load();
   case 'undo':return display(1);
   case 'save':return save(config.rules,[...view.querySelectorAll('textarea')].map(t=>t.value.trim()));
   case 'preview':return refresh();
   case 'clipboard':try{await navigator.clipboard.writeText(find('pre').textContent);message('已复制提示词');}catch{getSelection().selectAllChildren(find('pre'));message('已选中提示词，请复制');}
  }
 });
 load();
}

// LAN HTTP deployments may not provide crypto.randomUUID.
function newId(){
 const bytes=crypto.getRandomValues(new Uint8Array(16));
 bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
 return [...bytes].map((n,i)=>([4,6,8,10].includes(i)?'-':'')+n.toString(16).padStart(2,'0')).join('');
}
