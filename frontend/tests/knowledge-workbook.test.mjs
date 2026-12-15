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
