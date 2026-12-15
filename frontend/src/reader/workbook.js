import {unzipSync,strFromU8} from 'fflate';
import {utils,read} from '@e965/xlsx';
import {checkArchive} from './office.js';

const visible=name=>!/^WpsReserved_/i.test(name);
const failure=previewReason=>Object.assign(Error(previewReason),{previewReason});

function pictureUrl(ctx,data,ext){
 const type=({png:'png',jpeg:'jpeg',jpg:'jpeg',gif:'gif',webp:'webp'})[ext?.toLowerCase()];
 if(!data||!type)return '';
 const url=URL.createObjectURL(new Blob([data],{type:'image/'+type}));
 ctx.clean.push(()=>URL.revokeObjectURL(url));
 return url;
}

// WPS DISPIMG formulas refer to images by name, not by their drawing coordinates.
function cellPictures(ctx){
 const files=unzipSync(new Uint8Array(ctx.bytes),{filter:f=>/^xl\/(cellimages\.xml|_rels\/cellimages\.xml\.rels)$/i.test(f.name)});
 if(!files['xl/cellimages.xml']||!files['xl/_rels/cellimages.xml.rels'])return;
 const elements=(node,name)=>Array.from(node.getElementsByTagNameNS('*',name));
 const parse=path=>new DOMParser().parseFromString(strFromU8(files[path]),'application/xml');
 const targets=new Map();
 for(const rel of elements(parse('xl/_rels/cellimages.xml.rels'),'Relationship')){
  const path=rel.getAttribute('Target')?.replace(/^\/?xl\//,'');
  if(/^media\/[\w.-]+\.(png|jpe?g|gif|webp)$/i.test(path))targets.set(rel.getAttribute('Id'),'xl/'+path);
 }
 const names=new Map();
 for(const pic of elements(parse('xl/cellimages.xml'),'pic')){
  const id=elements(pic,'blip')[0]?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','embed');
  if(targets.has(id))names.set(elements(pic,'cNvPr')[0]?.getAttribute('name'),targets.get(id));
 }
 const paths=new Set(names.values()),media=unzipSync(new Uint8Array(ctx.bytes),{filter:f=>paths.has(f.name)});
 const urls=new Map();
 return cell=>{
  const formula=cell?.value?.formula??cell?.formula;
  const id=typeof formula==='string'&&formula.match(/^(?:_xlfn\.)?DISPIMG\(\s*"([^"]+)"/i)?.[1];
  const path=id&&names.get(id);
  if(!path)return '';
  if(!urls.has(path))urls.set(path,pictureUrl(ctx,media[path],path.split('.').pop()));
  return urls.get(path);
 };
}

function alternate(bytes){
 const book=read(bytes,{type:'array',cellStyles:true,cellFormula:true});
 return book.SheetNames.flatMap((name,i)=>{
  if(!visible(name)||book.Workbook?.Sheets?.[i]?.Hidden)return [];
  const ws=book.Sheets[name],cells=new Map();
  let rows=0,cols=0;
  for(const key of Object.keys(ws)){
   if(key.startsWith('!'))continue;
   const {r,c}=utils.decode_cell(key),cell=ws[key];
   rows=Math.max(rows,r+1);cols=Math.max(cols,c+1);
   cells.set(r*16384+c,{text:utils.format_cell(cell),value:cell.v,formula:cell.f,fill:cell.s});
  }
  return [{name,rows,cols,merges:ws['!merges']||[],
   width:i=>ws['!cols']?.[i-1]?.hidden?0:ws['!cols']?.[i-1]?.wpx||95,
   height:i=>ws['!rows']?.[i-1]?.hidden?0:ws['!rows']?.[i-1]?.hpx||23,
   get:(r,c)=>cells.get((r-1)*16384+c-1),
   eachInColumn:(c,visit)=>cells.forEach((cell,key)=>{if(key%16384===c-1)visit(cell,Math.floor(key/16384)+1);}),
   each:visit=>cells.forEach((cell,key)=>visit(cell,Math.floor(key/16384)+1,key%16384+1))
  }];
 });
}

export async function workbook(ctx){
 const {bytes}=ctx;
 try{checkArchive(bytes);}catch(error){
  throw failure(error.message==='文件解压后过大'?error.message:'文件不是有效的 XLSX 压缩包，可能已加密或损坏');
 }
 const {default:Excel}=await import('exceljs/dist/exceljs.min.js');
 const book=new Excel.Workbook();
 let sheets;
 try{
  await book.xlsx.load(bytes);
  const urls=new Map();
  sheets=book.worksheets.filter(ws=>visible(ws.name)&&!['hidden','veryHidden'].includes(ws.state)).map(ws=>({
   name:ws.name,rows:ws.rowCount,cols:ws.columnCount,
   width:i=>ws.getColumn(i).hidden?0:(ws.getColumn(i).width||ws.properties.defaultColWidth||12)*7.4+6,
   height:i=>ws.findRow(i)?.hidden?0:(ws.findRow(i)?.height||ws.properties.defaultRowHeight||17)*4/3,
   get:(r,c)=>ws.findRow(r)?.findCell(c),merges:ws.model.merges.map(utils.decode_range),
   eachInColumn:(c,visit)=>ws.eachRow((row,r)=>visit(row.findCell(c),r)),
   each:visit=>ws.eachRow((row,r)=>row.eachCell((cell,c)=>visit(cell,r,c))),
   images:ws.getImages().flatMap(({imageId,range})=>{
    const image=book.getImage(imageId);
    if(!image||!range?.tl)return [];
    if(!urls.has(imageId))urls.set(imageId,pictureUrl(ctx,image.buffer,image.extension));
    return urls.get(imageId)?[{range,url:urls.get(imageId)}]:[];
   })
  }));
 }catch{
  // Use a second parser for non-standard workbooks, keeping the same reader.
  if(new Uint8Array(bytes)[0]!==80)throw failure('无法识别 XLSX 文件，可能已加密或损坏');
  try{sheets=alternate(bytes);}catch{throw failure('无法解析工作簿，请检查文件是否损坏或加密');}
 }
 if(!sheets.length)throw failure('工作簿中没有可显示的工作表');
 let picture;
 try{picture=cellPictures(ctx);}catch{/* Invalid optional image metadata must not hide worksheet data. */}
 for(const sheet of sheets){
  sheet.picture=picture;
  for(const {e} of sheet.merges){
   sheet.rows=Math.max(sheet.rows,e.r+1);sheet.cols=Math.max(sheet.cols,e.c+1);
  }
  for(const {range} of sheet.images||[]){
   sheet.rows=Math.max(sheet.rows,Math.ceil(range.br?.row??range.tl.row+1));
   sheet.cols=Math.max(sheet.cols,Math.ceil(range.br?.col??range.tl.col+1));
  }
  if(sheet.rows>1048576||sheet.cols>16384)throw failure('行列数超出 XLSX 工作表范围');
 }
 return sheets;
}
