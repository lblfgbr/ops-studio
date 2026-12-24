import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {listCounts,pageListCounts} from '../src/modules/osmu/browser.js';

const executablePath=[chromium.executablePath(),'/usr/bin/chromium','/usr/bin/google-chrome'].find(path=>existsSync(path));
test('Chromium 采集对象只读取统计值，忽略服务行、搜索回显和紧贴已选数的页码',
 {skip:executablePath?false:'未安装测试用 Chromium'},async t=>{
 const browser=await chromium.launch({headless:true,executablePath:executablePath!});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 const move=page.locator('button');
 const footer=(text:string)=>'<span class="eui_doubleSelect_footer">'+text+'</span>';
 const left=footer('总计: 377，已选: <span>0</span><span>1/4</span>');
 const right=footer('Total records: 4 Selected records: <span>4</span><span>1/1</span>');
 async function render(content:string){
  await page.setContent('<div class="eui_doubleSelect"><button>&gt;&gt;</button>'+content+'</div>');
 }
 for(const rows of [
  '', '<li>全选</li>'+('<li role="option">不符合旧格式</li>').repeat(4),
  '<ul><li>搜索词</li><li>总计: 777，已选: 31/1</li></ul>',
  '<table><tr><td>其他服务</td></tr></table>'
 ]){
  await render(rows+left);
  assert.deepEqual(await listCounts(move,false),{total:377,picked:0,busy:false});
  await render(rows+right);
  assert.deepEqual(await listCounts(move,true),{total:4,picked:4,busy:false});
 }
 await render(left+right);
 assert.deepEqual(await listCounts(move,false),{total:377,picked:0,busy:false});
 assert.deepEqual(await listCounts(move,true),{total:4,picked:4,busy:false});
 await render(left.replace('377','--')+right);
 assert.ok(Number.isNaN((await listCounts(move,false)).total));
 await render(left+right.replace('>4<','>--<').replace('<span>1/1</span>',''));
 assert.ok(Number.isNaN((await listCounts(move,true)).picked));
 await render('<div aria-busy="true">总计：4 已选：0</div>');
 assert.deepEqual(await listCounts(move,false),{total:4,picked:0,busy:true});
 await render('<span>总计: 0，已选: 4</span>');
 assert.deepEqual(await listCounts(move,true),{total:0,picked:4,busy:false});
 await render('<div>没有统计信息</div>');
 assert.ok(Number.isNaN((await listCounts(move,false)).total));
});

test('Chromium 无头采集兼容独立统计区、隐藏模板和分页粘连',
 {skip:executablePath?false:'未安装测试用 Chromium'},async t=>{
 const browser=await chromium.launch({headless:true,executablePath:executablePath!});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.setContent(`
  <section><div class="eui_doubleSelect" hidden>总计: 999，已选: 11/1</div></section>
  <div class="eui_doubleSelect">
   <input class="eui_searchInput"><button>&gt;&gt;</button>
   <li role="option">Total records: 42, Selected: 01/4</li>
  </div>
  <input class="eui-datepicker-input">
  <div><div aria-busy="true">总计: 77，已选: 11/1</div></div>
  <div style="display:contents" id="stats"></div>
  <div hidden>Total records: 80, Selected: 01/1</div>
 `);
 const move=page.locator('button');
 const stats=page.locator('#stats');
 const missing=await pageListCounts(page,false);
 assert.ok(Number.isNaN(missing.total)&&missing.busy);
 for(const [text,total,picked,after] of [
  ['Total records: 307, Selected: 01/4',307,0,false],
  ['Total records: 3, Selected: 01/1',3,0,false],
  ['Total records: 3, Selected: 31/1',3,3,true],
  ['Total records: 11, Selected records: 111/1',11,11,true],
  ['总计：4，已选：<span>4</span><span>1/1</span>',4,4,true],
  ['总计：0，已选：4 1/1',0,4,true]
 ] as const){
  await stats.evaluate((el,text)=>{el.innerHTML=text;},text);
  assert.deepEqual(await pageListCounts(page,after),{total,picked,busy:false,inside:false});
 }
 await page.locator('li').evaluate(el=>el.remove());
 assert.ok(Number.isNaN((await listCounts(move,false)).total));
 await page.setContent('<div class="eui_doubleSelect"><span>总计: 377，已选: 01/4</span><span>Total records: 4, Selected: 41/1</span></div>');
 assert.deepEqual(await pageListCounts(page,false),{total:377,picked:0,busy:false,inside:true});
 assert.deepEqual(await pageListCounts(page,true),{total:4,picked:4,busy:false,inside:true});
});
