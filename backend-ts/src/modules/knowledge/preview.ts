import mammoth from 'mammoth';
import {parse} from 'csv-parse/sync';
import {unzipSync} from 'fflate';
import {read,utils} from '@e965/xlsx';
import {marked} from 'marked';
import sanitize from 'sanitize-html';

type Sheet={name:string;rows:string[][]};
const invalid=(message:string)=>Object.assign(new Error(message),{statusCode:400});
const limit=()=>invalid('表格过大，请拆分为每份不超过 20 万个单元格、每表不超过 5 万行和 256 列的文件');
export const isTable=(name:string)=>/\.(csv|xlsx?)$/i.test(name);

function csv(buffer:Buffer):Sheet[]{
 let source:string;
 try{source=new TextDecoder('utf-8',{fatal:true}).decode(buffer);}
 catch{source=new TextDecoder('gb18030',{fatal:true}).decode(buffer);}
 if(source.includes('\0'))throw invalid('CSV 文件编码无效');
 const rows:string[][]=[];
 let columns=0;
 parse(source,{bom:true,relax_column_count:true,max_record_size:1000000,on_record:(row:string[])=>{
  columns=Math.max(columns,row.length);
  if(columns>256||rows.length>=50000||(rows.length+1)*columns>200000)throw limit();
  rows.push(row);
  return null;
 }});
 for(const row of rows)while(row.length<columns)row.push('');
 return [{name:'CSV',rows}];
}

export function readSheets(buffer:Buffer,name:string):Sheet[]{
 if(/\.csv$/i.test(name))return csv(buffer);
 if(/\.xlsx$/i.test(name)){
  let size=0;
  let workbook=false;
  unzipSync(buffer,{filter:file=>{
   size+=file.originalSize;
   if(size>80*1024*1024||file.originalSize>20*1024*1024)throw invalid('工作簿解压内容超过限制');
   if(file.name==='xl/workbook.xml')workbook=true;
   return false;
  }});
  if(!workbook)throw invalid('无效的 XLSX 工作簿');
 }else if(!buffer.subarray(0,8).equals(Buffer.from('d0cf11e0a1b11ae1','hex')))throw invalid('无效的 XLS 工作簿');
 const book=read(Buffer.from(buffer),{type:'buffer',cellHTML:false,cellFormula:false});
 if(book.SheetNames.length>100)throw invalid('工作簿不能超过 100 个工作表');
 let cells=0,characters=0;
 return book.SheetNames.map(name=>{
  const sheet=book.Sheets[name];
  if(!sheet?.['!ref'])return {name,rows:[]};
  // A worksheet dimension can include entire formatted, empty rows or columns.
  const range={s:{r:Infinity,c:Infinity},e:{r:-1,c:-1}};
  for(const key of Object.keys(sheet)){
   if(!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(key))continue;
   const cell=sheet[key];
   if(!cell||cell.v==null||cell.v==='')continue;
   const {r,c}=utils.decode_cell(key);
   range.s.r=Math.min(range.s.r,r);range.e.r=Math.max(range.e.r,r);
   range.s.c=Math.min(range.s.c,c);range.e.c=Math.max(range.e.c,c);
  }
  if(range.e.r<0)return {name,rows:[]};
  const width=range.e.c-range.s.c+1,height=range.e.r-range.s.r+1;
  cells+=width*height;
  if(width>256||height>50000||cells>200000)throw limit();
  const rows=utils.sheet_to_json<string[]>(sheet,{range,header:1,raw:false,defval:'',blankrows:true});
  for(const row of rows)for(const value of row){
   characters+=value.length;
   if(characters>3600000)throw invalid('表格正文过长，请拆分后上传');
  }
  return {name,rows};
 });
}

export function rasterType(bytes:Uint8Array){
 const data=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const type=data.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'png':
  data.subarray(0,3).toString('hex')==='ffd8ff'?'jpeg':
  /^GIF8[79]a/.test(data.toString('latin1',0,6))?'gif':
  /^RIFF[\s\S]{4}WEBP/.test(data.toString('latin1',0,12))?'webp':'';
 return type;
}
export function raster(bytes:Uint8Array){
 const type=rasterType(bytes),data=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 return type?'data:image/'+type+';base64,'+data.toString('base64'):'';
}

function inert(html:string){
 return sanitize(html,{
  allowedTags:['p','h1','h2','h3','h4','h5','h6','blockquote','pre','code','strong','em','del','s','u','sup','sub','hr','br','ul','ol','li','table','thead','tbody','tr','th','td','img'],
  allowedAttributes:{img:['src','alt'],th:['rowspan','colspan','align'],td:['rowspan','colspan','align'],ol:['start'],p:['class']},
  allowedClasses:{p:['caption']},allowedSchemesByTag:{img:['data']},
  exclusiveFilter:({tag,attribs})=>{
   if(tag!=='img')return false;
   const src=attribs.src||'';
   return !/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/.test(src)
    ||raster(Buffer.from(src.slice(src.indexOf(',')+1),'base64'))!==src;
  }
 });
}

export function markdownPreview(buffer:Buffer){
 const source=new TextDecoder('utf-8',{fatal:true}).decode(buffer);
 return {source,html:inert(marked.parse(source,{async:false}))};
}

export async function wordPreview(buffer:Buffer){
 let remaining=50*1024*1024;
 const result=await mammoth.convertToHtml({buffer},{
  includeEmbeddedStyleMap:false,externalFileAccess:false,ignoreEmptyParagraphs:false,
  styleMap:["p[style-name='Caption'] => p.caption:fresh","p[style-name='题注'] => p.caption:fresh",
   "p[style-name='List Number'] => ol > li:fresh","p[style-name='List Bullet'] => ul > li:fresh",
   ...Array.from({length:6},(_,i)=>"p[style-name='标题 "+(i+1)+"'] => h"+(i+1)+":fresh"),"u => u"],
  convertImage:mammoth.images.imgElement(async image=>{
   const bytes=await image.readAsBuffer();
   remaining-=bytes.length;
   return {src:remaining>=0?raster(bytes):''};
  })
 });
 return inert(result.value);
}
