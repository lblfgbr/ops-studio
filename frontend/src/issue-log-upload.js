const maxFiles=100,maxBytes=64*1024*1024;
const logName=/(?:\.(log|txt|out|trace|jsonl)|^(?:messages|syslog|stdout|stderr))(?:[._-][\d._-]+)?$|\.(zip|gz)$/i;
const displayName=file=>file.webkitRelativePath||file.name;
const sizeLabel=bytes=>bytes<1024*1024?Math.ceil(bytes/1024)+' KB':(bytes/1024/1024).toFixed(2)+' MB';
const required='请选择日志文件或文件夹。';

// One selection per ticket. Keep the browser's files across preview refreshes,
// but never include local names or directory paths in the upload or run.
export function createLogUpload({esc,request,api,icon=()=>''}){
 const files=[];
 let box,receipt,pending,warning='';
 const find=selector=>box.querySelector(selector);
 const total=()=>files.reduce((bytes,{file})=>bytes+file.size,0);
 function status(){
  const log=receipt?.result.log;
  find('[role=status]').textContent=pending?'正在上传并生成统计摘要…':
   log?'已处理 '+log.files+' 个文件'+(log.skipped?'，跳过 '+log.skipped+' 个文件':'')+' · 已获取统计摘要':
   files.length?'已选 '+files.length+' 个文件 · '+sizeLabel(total())+' · 待上传':'';
  find('[role=alert]').textContent=warning;
 }
 function draw(){
  find('ul').innerHTML=files.map(({file},i)=>{
   const name=esc(displayName(file));
   return `<li>${icon('file')}<span>${name}</span><button type="button" data-remove-log="${i}" aria-label="移除 ${name}">移除</button></li>`;
  }).join('');
  status();
 }
 function clearReceipt(){
  receipt=pending=undefined;
  if(box)status();
 }
 function changed(){
  receipt=pending=undefined;
  draw();
  box.dispatchEvent(new box.ownerDocument.defaultView.Event('logselectionchange',{bubbles:true}));
 }
 function add(items){
  let ignored=0,bytes=total();
  const before=files.length;
  for(const file of items){
   const match=logName.exec(file.name);
   if(!file.size||!match){ignored++;continue;}
   if(files.some(item=>displayName(item.file)===displayName(file)&&item.file.size===file.size&&item.file.lastModified===file.lastModified))continue;
   if(files.length>=maxFiles||bytes+file.size>maxBytes){ignored++;continue;}
   files.push({file,extension:(match[1]||match[2]||'log').toLowerCase()});
   bytes+=file.size;
  }
  warning=ignored?'已忽略 '+ignored+' 个空文件、不支持或超过限制的文件。':'';
  if(files.length!==before)changed();
  else status();
 }
 function attach(container){
  box=container;
  box.innerHTML=`<p>自己采集好日志后，在这里选择文件或文件夹。点击「生成修复方案」时上传，AI 只接收统计摘要。</p>
   <div class="ia-log-files">
    <div class="ia-line ia-log">
     <button type="button" class="kc-btn" data-pick-logs="files">选择文件</button>
     <button type="button" class="kc-btn" data-pick-logs="directory">选择文件夹</button>
    </div>
    <input type="file" data-log-files="files" multiple hidden>
    <input type="file" data-log-files="directory" webkitdirectory multiple hidden>
    <small>支持 LOG、TXT、OUT、TRACE、JSONL、GZ 和 ZIP。最多 100 个文件，合计 64 MB。文件夹会包含子目录中的日志。</small>
    <div role="status"></div><ul></ul><div role="alert"></div>
   </div>`;
  for(const input of box.querySelectorAll('[data-log-files]')){
   input.onchange=()=>{
    if(box===container&&input.files.length)add(input.files);
    input.value='';
   };
  }
  box.onclick=e=>{
   if(box!==container)return;
   const pick=e.target.closest('[data-pick-logs]');
   if(pick)return find('[data-log-files='+pick.dataset.pickLogs+']').click();
   const remove=e.target.closest('[data-remove-log]');
   if(!remove)return;
   const index=Number(remove.dataset.removeLog);
   files.splice(index,1);warning='';changed();
   (box.querySelectorAll('[data-remove-log]')[Math.min(index,files.length-1)]||find('[data-pick-logs]')).focus({preventScroll:true});
  };
  draw();
 }
 function validate(){
  if(files.length)return true;
  find('[role=alert]').textContent=warning+required;
  find('[data-pick-logs]').focus({preventScroll:true});
  box.scrollIntoView?.({block:'center'});
  return false;
 }
 async function submit({id,branch,repositories,materials}){
  if(!validate())throw Error(required);
  const target=JSON.stringify({id,branch,repositories,materials:{services:materials?.services||[]}});
  if(receipt?.target===target&&Date.now()-receipt.at<14*60_000)return receipt.result;
  if(pending?.target===target)return pending.promise;
  const data=new box.ownerDocument.defaultView.FormData();
  data.append('target',target);
  files.forEach(({file,extension},i)=>data.append('files',file.slice(),'log-'+(i+1)+'.'+extension));
  const task={target};
  pending=task;receipt=undefined;warning='';status();
  task.promise=upload(task,data);
  return task.promise;
 }
 async function upload(task,data){
  try{
   const result=await request(api+'/upload','POST',data);
   if(pending!==task)throw Error('日志选择已变化，请重新生成修复方案。');
   if(!result?.logId||result.log?.source!=='upload'||!result.log.summary||!result.log.files)throw Error('没有获取到有效的日志摘要，请重新选择文件。');
   receipt={target:task.target,result,at:Date.now()};
   return result;
  }catch(error){
   if(pending===task)warning=error.message;
   throw error;
  }finally{
   if(pending===task){pending=undefined;status();}
  }
 }
 return {attach,validate,submit,clearReceipt};
}
