import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {selected,selection} from '../src/modules/osmu/browser.js';

// Exercise the real DOM reader. The collector tests mock Locator.evaluate,
// which cannot detect reading an outer layout row or the pagination instead.
const executablePath=[chromium.executablePath(),'/usr/bin/chromium','/usr/bin/google-chrome'].find(path=>existsSync(path));
test('Chromium 逐行核对服务列表，区分外层表格、分页、辅助列、搜索回显及实际选项',
 {skip:executablePath?false:'未安装测试用 Chromium'},async t=>{
 const browser=await chromium.launch({headless:true,executablePath:executablePath!});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 const service='demo-api';
 const logs=['others','app','access','error'].map(kind=>service+'-'+kind+'-log');
 const labels=logs.map(log=>service+'('+log+')');
 const move=page.locator('.eui_doubleSelect_button_all2R');
 const list=(names:string[])=>'<div class="eui_doubleSelect_list">'+names.map(v=>'<div>'+v+'</div>').join('')+'</div>';
 const paging='<ul class="eui_doubleSelect_page"><li>上一页</li><li>1/1</li><li>下一页</li></ul>';
 async function read(content:string,after=false){
  await page.setContent('<div class="eui_doubleSelect">'+
   '<div class="eui_doubleSelect_left"><input class="eui_searchInput">'+(after?'':content)+'</div>'+
   '<button class="eui_doubleSelect_button_all2R">&gt;&gt;</button>'+
   '<div class="eui_doubleSelect_right">'+(after?content:'')+'</div>'+
   '<div>总计: 4，已选: <span>'+(after?4:0)+'</span><span>1/1</span></div></div>');
  return selected(move,after);
 }
 const options='<ul role="listbox">'+labels.map(v=>'<li role="option">'+v+'</li>').join('')+'</ul>';
 for(const html of [
  '<table><tr><td>'+options+'</td></tr></table>',
  '<ul><li class="eui_doubleSelect_items">'+options+'</li></ul>',
  '<ul role="tree"><li role="treeitem">服务日志'+options+'</li></ul>',
  list(labels)+paging,
  '<table>'+labels.map((v,i)=>'<tr><td>'+(i+1)+'</td><td>'+v+'</td><td>ns</td></tr>').join('')+'</table>',
  list(logs.map(v=>'<span>'+service+'</span><span>'+v+'</span>')),
  list(logs.map(v=>service+' / '+v)),
  list(labels.map(v=>'<span class="eui_doubleSelect_item_name">'+v+'</span><small> 运行中</small>')),
  list(labels.map(v=>'<span title="'+v+'">应用日志</span>')),
  list(labels.map(v=>'<span aria-hidden="true">☐ </span>'+v.replaceAll('demo','demo\u200b')))
 ]){
  assert.deepEqual(selection(await read(html),service,undefined,true),new Set(logs));
  assert.deepEqual(selection(await read(html,true),service,4,true),new Set(logs));
 }
 const unknown=await read(list(labels.map(v=>'other-'+v)));
 assert.throws(()=>selection(unknown,service,undefined,true),{code:'service_mismatch',
  counts:{total:4,picked:0,matched:0,rows:4,withService:4}});
 const other='demo-api2(demo-api2-error-log)';
 for(const html of [
  '<table><tr><td>'+options.replace(labels[3]!,other)+'</td></tr></table>',
  '<span>搜索词 '+service+'</span>'+list([...labels.slice(0,3),'other'])+paging,
  list([...labels.slice(0,3),'<span title="'+labels[3]+'">'+other+'</span>'])
 ]){
  const state=await read(html);
  assert.throws(()=>selection(state,service,undefined,true),{code:'service_mismatch',counts:{total:4,picked:0,matched:3,rows:4,
   withService:html.includes('搜索词')?3:4}});
 }
});
