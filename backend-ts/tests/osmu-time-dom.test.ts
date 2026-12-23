import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {fillCollectionTime} from '../src/modules/osmu/time.js';

const executablePath=[chromium.executablePath(),'/usr/bin/chromium','/usr/bin/google-chrome'].find(path=>existsSync(path));
test('Chromium 自动填写 OSMU 时间，保持用户指定的起止秒且不提交表单',
 {skip:executablePath?false:'未安装测试用 Chromium'},async t=>{
 const browser=await chromium.launch({headless:true,executablePath:executablePath!});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 const target={start:'2026-12-19 10:00:05',end:'2026-12-19 11:00:09'};
 async function render(start:string,end:string,attrs=''){
  await page.setContent('<form onsubmit="event.preventDefault();this.dataset.submitted=1">'+
   '<input hidden class="eui-datepicker-input" value="hidden">'+
   '<input id="start" class="eui-datepicker-input" value="'+start+'" '+attrs+'>'+
   '<input id="end" class="eui-datepicker-input" value="'+end+'" '+attrs+'>'+
   '<button type="submit">开始采集</button></form>');
 }
 async function attempt(success:boolean,expected:string[],range=target){
  const codes:string[]=[],input={...range,signal:new AbortController().signal};
  const result=await fillCollectionTime(page,input,code=>codes.push(code));
  assert.equal(await page.locator('form').getAttribute('data-submitted'),null);
  assert.equal(await page.locator('[hidden]').inputValue(),'hidden');
  assert.deepEqual([input.start,input.end],[range.start,range.end]);
  assert.equal(result,success);
  assert.deepEqual([await page.locator('#start').inputValue(),await page.locator('#end').inputValue()],expected);
  return codes;
 }
 await t.test('新时间晚于旧区间时先填写结束，避免单字段失焦校验拒绝倒置的区间',async()=>{
  await render('2026-12-18 10:00:00','2026-12-18 11:00:00');
  await page.evaluate(()=>{
   const start=document.querySelector<HTMLInputElement>('#start')!,end=document.querySelector<HTMLInputElement>('#end')!;
   for(const field of [start,end]){
    field.addEventListener('input',()=>{document.body.dataset.first??=field.id;});
    field.addEventListener('blur',()=>{
     if(start.value>=end.value){
      field.value=field.defaultValue;
      document.body.dataset.rejected='1';
     }
    });
   }
  });
  const codes=await attempt(true,[target.start,target.end]);
  assert.equal(await page.locator('body').getAttribute('data-first'),'end');
  assert.equal(await page.locator('body').getAttribute('data-rejected'),null);
  assert.ok(codes.includes('time_end_first'));
 });
 await t.test('禁止批量输入的控件只在收到真实逐键输入并失焦后接受时间',async()=>{
  await render('2026-12-19 08:00:00','2026-12-19 12:00:00');
  await page.evaluate(()=>{
   for(const field of document.querySelectorAll<HTMLInputElement>('input:not([hidden])')){
    let digits='';
    field.addEventListener('beforeinput',event=>{
     if(event instanceof InputEvent&&(event.data?.length??0)>1)event.preventDefault();
    });
    field.addEventListener('keydown',event=>{if(event.isTrusted&&/^\d$/.test(event.key))digits+=event.key;});
    field.addEventListener('blur',event=>{
     if(event.isTrusted&&digits.length===14&&digits===field.value.replace(/\D/g,''))field.dataset.confirmed=field.value;
     else field.value=field.defaultValue;
     digits='';
    });
   }
  });
  const codes=await attempt(true,[target.start,target.end]);
  assert.ok(codes.includes('time_keyboard'));
  assert.equal(await page.locator('#start').getAttribute('data-confirmed'),target.start);
  assert.equal(await page.locator('#end').getAttribute('data-confirmed'),target.end);
 });
 await t.test('点击获得焦点后才允许直接输入日期',async()=>{
  await render('2026-12-19 08:00:00','2026-12-19 12:00:00','readonly');
  await page.evaluate(()=>{
   for(const field of document.querySelectorAll<HTMLInputElement>('input:not([hidden])')){
    field.addEventListener('focus',()=>{field.readOnly=false;});
    field.addEventListener('blur',()=>{field.readOnly=true;});
   }
  });
  await attempt(true,[target.start,target.end]);
 });
 await t.test('只读输入框相差一秒也不能通过，不覆盖值或移除只读属性',async()=>{
  const end='2026-12-19 11:00:08';
  await render(target.start,end,'readonly');
  await page.evaluate(()=>{
   const form=document.querySelector('form')!;
   new MutationObserver(()=>{form.dataset.changed='1';}).observe(form,{subtree:true,attributeFilter:['readonly','value']});
  });
  const codes=await attempt(false,[target.start,end]);
  assert.ok(codes.includes('not_editable'));
  assert.equal(await page.locator('form').getAttribute('data-changed'),null);
 });
 await t.test('可编辑控件在失焦时丢失秒数，不能按分钟放行',async()=>{
  await render('2026-12-19 08:00:00','2026-12-19 12:00:00');
  await page.evaluate(()=>{
   for(const field of document.querySelectorAll<HTMLInputElement>('input:not([hidden])')){
    field.addEventListener('blur',()=>{field.value=field.value.slice(0,17)+'00';});
   }
  });
  const codes=await attempt(false,['2026-12-19 10:00:00','2026-12-19 11:00:00']);
  assert.ok(codes.includes('time_rejected'));
 });
 await t.test('原生 datetime-local 保留非零秒，整分可以省略零秒',async()=>{
  await render('2026-12-19T08:00','2026-12-19T12:00','type="datetime-local" step="1"');
  await attempt(true,['2026-12-19T10:00:05','2026-12-19T11:00'],{...target,end:'2026-12-19 11:00:00'});
 });
});
