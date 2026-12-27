import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createIssueDrawer} from '../src/issue-drawer.js';

test('任务分栏可跨进度重绘拖动，独立于抽屉宽度，审阅时可键盘调整和双击复位',t=>{
 const {window:w}=new JSDOM('<main><dialog id="ixdialog" open></dialog></main>');
 const root=w.document.querySelector('main'),dialog=root.querySelector('dialog');
 const drawer=createIssueDrawer({root,esc:String,icon:()=>''});
 t.after(()=>{drawer.stop();w.close()});
 const get=selector=>dialog.querySelector(selector);
 const left=()=>dialog.style.getPropertyValue('--iq-left');
 const key=(selector,key)=>get(selector).dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true}));
 const pointer=(name,target,x,id=1)=>{
  const event=new w.MouseEvent(name,{bubbles:true,clientX:x,clientY:100,button:0});
  Object.assign(event,{pointerId:id,isPrimary:true});
  target.dispatchEvent(event);
 };
 const run={seq:'123456789abc',id:'DTS12345',state:'分析中'};
 dialog.setPointerCapture=id=>assert.equal(id,1);
 Object.defineProperty(dialog,'offsetWidth',{get:()=>parseInt(dialog.style.getPropertyValue('--drawer-width'))||1000});
 function mount(stage){
  dialog.innerHTML=drawer.panel(run,{stage,primary:'',footer:''});
  const grid=get('.iq-review-grid'),handle=get('.iq-split');
  // jsdom has no layout. Supply the measured widths used by the handles.
  Object.defineProperty(grid,'clientWidth',{get:()=>dialog.offsetWidth});
  Object.defineProperty(get('.iq-primary'),'offsetWidth',{get:()=>Math.min(parseInt(left())||400,grid.clientWidth-380)});
  Object.defineProperty(handle,'offsetWidth',{value:14});
  drawer.mount(dialog,run);
  return handle;
 }
 const first=mount('analysis');
 assert.equal(first.getAttribute('role'),'separator');
 assert.equal(first.getAttribute('aria-valuenow'),'400');
 assert.equal(first.getAttribute('aria-valuemax'),'620');
 pointer('pointerdown',first,404);
 assert.ok(dialog.classList.contains('iq-splitting'));
 pointer('pointermove',dialog,504);
 assert.equal(left(),'500px');
 assert.notEqual(mount('analysis'),first);
 pointer('pointermove',dialog,604);
 pointer('lostpointercapture',dialog,604);
 pointer('pointermove',dialog,400);
 assert.equal(left(),'600px');
 assert.ok(!dialog.classList.contains('iq-splitting'));
 assert.equal(dialog.style.getPropertyValue('--drawer-width'),'');
 run.state='待确认';run.plan={version:1};
 const handle=mount('review');
 assert.equal(handle.getAttribute('aria-valuenow'),'600');
 key('.iq-resize','ArrowLeft');
 assert.equal(handle.getAttribute('aria-valuenow'),'596');
 key('.iq-resize','ArrowRight');
 assert.equal(handle.getAttribute('aria-valuenow'),'600');
 key('.iq-split','End');
 assert.equal(left(),'620px');
 key('.iq-split','Home');
 assert.equal(left(),'340px');
 key('.iq-split','ArrowRight');
 assert.equal(left(),'364px');
 handle.getBoundingClientRect=()=>({left:357,right:371,top:50,bottom:500});
 pointer('dblclick',dialog,380);
 assert.equal(left(),'364px');
 pointer('dblclick',dialog,365);
 assert.equal(left(),'');
 assert.equal(handle.getAttribute('aria-valuenow'),'400');
 assert.equal(dialog.style.getPropertyValue('--drawer-width'),'1000px');
 drawer.ticket(dialog,'普通问题单');
 assert.equal(get('.iq-split'),null);
});
