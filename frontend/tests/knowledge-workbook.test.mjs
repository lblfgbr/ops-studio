import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import Excel from 'exceljs';
import {unzipSync,zipSync,strToU8,strFromU8} from 'fflate';
import {JSDOM} from 'jsdom';

const css=registerHooks({load(url,context,next){
 if(url.endsWith('/reader.css?raw'))return {format:'module',source:"export default ''",shortCircuit:true};
 return next(url,context);
}});
const {grid}=await import('../src/reader/grid.js');
css.deregister();

test('XLSX 大范围稀疏工作簿保留合并、样式和 WPS 图片，隐藏内部表并能定位远处单元格',async t=>{
 const book=new Excel.Workbook(),sheet=book.addWorksheet('业务表');
 sheet.mergeCells('A1:P2');
 sheet.getCell('A1').value='现网问题';
 sheet.getCell('A1').fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFFFC000'}};
 sheet.getCell('A3').value={formula:'_xlfn.DISPIMG("ID_1",1)',result:'图片'};
 sheet.getCell('KK60001').value='远处内容';
 book.addWorksheet('WpsReserved_CellImgList');
 book.addWorksheet('隐藏',{state:'hidden'});
 book.addWorksheet('汇总').getCell('A1').value='工作表二';
 const files=unzipSync(await book.xlsx.writeBuffer());
 files['xl/cellimages.xml']=strToU8('<root xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><pic><cNvPr name="ID_1"/><blip r:embed="rId1"/></pic></root>');
 files['xl/_rels/cellimages.xml.rels']=strToU8('<Relationships><Relationship Id="rId1" Target="media/test.png"/></Relationships>');
 files['xl/media/test.png']=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=','base64');
 const dom=new JSDOM('<main></main><footer></footer>');
 const doc=dom.window.document;
 const saved={document:globalThis.document,DOMParser:globalThis.DOMParser,cancelAnimationFrame:globalThis.cancelAnimationFrame};
 Object.assign(globalThis,{document:doc,DOMParser:dom.window.DOMParser,cancelAnimationFrame:()=>{}});
 const pages=doc.querySelector('main'),tabs=doc.querySelector('footer');
 const stage={clientWidth:600,clientHeight:400,addEventListener(){},scrollTo(x,y){this.scrollLeft=x;this.scrollTop=y;}};
 const ctx={bytes:zipSync(files).buffer,ext:'xlsx',pages,tabs,stage,saved:{},clean:[],zoom:()=>1,resize(){},
  button(label,click){const b=doc.createElement('button');b.textContent=label;b.onclick=click;tabs.append(b);}};
 t.after(()=>{
  ctx.clean.forEach(fn=>fn());dom.window.close();
  for(const [key,value] of Object.entries(saved))if(value===undefined)delete globalThis[key];else globalThis[key]=value;
 });
 await grid(ctx);
 assert.deepEqual(Array.from(tabs.children,b=>b.textContent),['业务表','汇总']);
 assert.ok(pages.querySelectorAll('.cell').length<300);
 const master=pages.querySelector('.grid-body .cell:not(.head)');
 assert.equal(master.textContent,'现网问题');
 assert.equal(master.style.backgroundColor,'rgb(255, 192, 0)');
 assert.ok(parseFloat(master.style.width)>600);
 assert.match(pages.querySelector('.cell-picture').src,/^blob:/);
 const info={};
 ctx.find('远处内容',info);
 assert.equal(info.textContent,'KK60001');
 assert.equal(pages.querySelector('.hit').textContent,'远处内容');
 tabs.lastChild.click();
 assert.match(pages.textContent,/工作表二/);

 // ExcelJS rejects a colon in a sheet name. The secondary parser must still use the reader.
 files['xl/workbook.xml']=strToU8(strFromU8(files['xl/workbook.xml']).replace('业务表','业务:表'));
 tabs.replaceChildren();
 ctx.bytes=zipSync(files).buffer;
 await grid(ctx);
 assert.deepEqual(Array.from(tabs.children,b=>b.textContent),['业务:表','汇总']);
 assert.ok(pages.querySelector('.cell-picture'));
 ctx.find('远处内容',info);
 assert.equal(pages.querySelector('.hit').textContent,'远处内容');
});

test('非法 XLSX 文件给出明确原因',async()=>{
 await assert.rejects(grid({bytes:strToU8('invalid').buffer,ext:'xlsx'}),error=>/损坏/.test(error.previewReason));
});

test('只读表格保留完整多行内容，虚拟滚动后恢复选中，切表时隔离尺寸和内容',async t=>{
 const book=new Excel.Workbook(),sheet=book.addWorksheet('明细');
 const value='巡检记录 <b>原文</b>\n'.repeat(80);
 sheet.mergeCells('A1:B2');
 sheet.getCell('A1').value=value;
 sheet.getCell('A500').value='远处'.repeat(100);
 book.addWorksheet('其他').getCell('A1').value='另一页';
 const dom=new JSDOM('<header></header><main></main><footer></footer>');
 const doc=dom.window.document;
 const saved={document:globalThis.document,DOMParser:globalThis.DOMParser,cancelAnimationFrame:globalThis.cancelAnimationFrame,getComputedStyle:globalThis.getComputedStyle};
 Object.assign(globalThis,{document:doc,DOMParser:dom.window.DOMParser,cancelAnimationFrame:()=>{},getComputedStyle:dom.window.getComputedStyle});
 dom.window.HTMLCanvasElement.prototype.getContext=()=>({measureText:line=>({width:line.length*10})});
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 const pages=doc.querySelector('main'),tabs=doc.querySelector('footer');
 const stage={clientWidth:500,clientHeight:200,addEventListener(){},scrollTo(x,y){this.scrollLeft=x;this.scrollTop=y;}};
 const ctx={bytes:await book.xlsx.writeBuffer(),ext:'xlsx',pages,tabs,tools:doc.querySelector('header'),stage,saved:{},clean:[],zoom:()=>2,resize(){},
  button(label,click){const b=doc.createElement('button');b.textContent=label;b.onclick=click;tabs.append(b);}};
 t.after(()=>{
  ctx.clean.forEach(fn=>fn());dom.window.close();
  for(const [key,v] of Object.entries(saved))if(v===undefined)delete globalThis[key];else globalThis[key]=v;
 });
 await grid(ctx);
 const first=()=>pages.querySelector('[data-address="A1"]');
 first().click();
 const area=doc.querySelector('textarea');
 assert.ok(area.readOnly);
 assert.equal(area.value,value);
 assert.equal(doc.querySelector('output').textContent,'A1');
 doc.querySelector('.cell-bar button').click();
 assert.equal(area.rows,5);
 first().dispatchEvent(new dom.window.MouseEvent('dblclick',{bubbles:true}));
 assert.equal(doc.querySelector('dialog pre').textContent,value);
 assert.equal(doc.querySelector('dialog pre b'),null);
 doc.querySelector('dialog').open=false;
 ctx.find('远处',{});
 assert.equal(first(),null);
 let copied;
 pages.querySelector('.grid').oncopy({clipboardData:{setData(type,text){copied=[type,text];}},preventDefault(){}});
 assert.deepEqual(copied,['text/plain',value]);
 ctx.find('巡检',{});
 assert.ok(first().classList.contains('selected'));
 const grip=pages.querySelector('.row-size');
 grip.setPointerCapture=()=>{};
 const height=parseFloat(first().style.height);
 grip.onpointerdown({button:0,clientY:10});
 grip.onpointermove({clientY:70});
 grip.onpointerup();
 assert.equal(parseFloat(first().style.height),height+30);
 pages.querySelector('.col').ondblclick();
 assert.equal(pages.querySelector('.col').parentNode.style.width,'2012px');
 tabs.lastChild.click();
 assert.equal(doc.querySelector('textarea').value,'');
 assert.equal(doc.querySelectorAll('.cell-bar').length,1);
 assert.notEqual(pages.querySelector('.col').parentNode.style.width,'2012px');
 tabs.firstChild.click();
 assert.equal(pages.querySelector('.col').parentNode.style.width,'2012px');
 assert.equal(parseFloat(first().style.height),height+30);
});
