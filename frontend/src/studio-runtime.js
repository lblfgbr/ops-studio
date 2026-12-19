// Single production entry: real API runtimes first, accepted presentation last.
import './prototype-runtime.js';
import './container-resource-runtime.js';
import './studio/workspace.css';
import './studio/developer-tools.css';
import './studio/workspace-polish.css';
import './studio/automation-refinements.css';
import './studio/record-layout.css';
import './studio/portal-refinements.css';
import './studio/workspace-navigation.css';
import './studio/workspace-experience.js';
import './environment-alerts.css';
import {mountEnvironmentAlerts} from './environment-alerts.js';
import './environment-probes.css';
import {mountEnvironmentProbes} from './environment-probes.js';
import './osmu-logs.css';
import {mountOsmuLogs} from './osmu-logs.js';
import './studio/review-rules.css';
import {mountReviewRules} from './studio/review-rules.js';
window.mountReviewRules=mountReviewRules;

import './model-settings.css';
import {openModels} from './model-settings.js';

let modelRequest;
async function refreshModelStatus(){
 const rows=document.querySelectorAll('[data-model-status]');
 if(!rows.length)return;
 try{
  modelRequest??=fetch('/api/models').then(res=>{
   if(!res.ok)throw Error();
   return res.json();
  }).finally(()=>{modelRequest=null;});
  const models=await modelRequest;
  for(const row of rows){
   const kind=row.dataset.modelStatus;
   const provider=models[kind];
   row.textContent=provider.active?provider.model||'待配置':kind==='text'?'Pi CLI':'未启用';
  }
 }catch{
  for(const row of rows)row.textContent='读取失败';
 }
}
document.addEventListener('studio-render-layout',mountEnvironmentAlerts);
mountEnvironmentAlerts();
document.addEventListener('studio-render-layout',mountEnvironmentProbes);
mountEnvironmentProbes();
document.addEventListener('studio-render-layout',mountOsmuLogs);
mountOsmuLogs();
document.addEventListener('studio-render-layout',refreshModelStatus);
refreshModelStatus();
document.addEventListener('click',async event=>{
 const button=event.target.closest('[data-global-models]');
 if(!button||button.disabled||document.querySelector('.global-model-dialog'))return;
 const dialog=document.createElement('dialog');
 dialog.className='global-model-dialog';
 dialog.addEventListener('close',()=>dialog.remove(),{once:true});
 document.body.append(dialog);
 try{
  await openModels(dialog,()=>{
   window.showToast('全局模型配置已保存');
   void refreshModelStatus();
  },button.dataset.globalModels);
 }catch(error){
  dialog.remove();
  window.showToast(error.message);
 }
});
