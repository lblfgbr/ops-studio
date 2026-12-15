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
import './studio/review-rules.css';
import {mountReviewRules} from './studio/review-rules.js';
window.mountReviewRules=mountReviewRules;

import './model-settings.css';
import {openModels} from './model-settings.js';

document.addEventListener('click',async event=>{
 const button=event.target.closest('[data-global-models]');
 if(!button||button.disabled||document.querySelector('.global-model-dialog'))return;
 const dialog=document.createElement('dialog');
 dialog.className='global-model-dialog';
 dialog.addEventListener('close',()=>dialog.remove(),{once:true});
 document.body.append(dialog);
 try{
  await openModels(dialog,()=>window.showToast('全局模型配置已保存'));
 }catch(error){
  dialog.remove();
  window.showToast(error.message);
 }
});
