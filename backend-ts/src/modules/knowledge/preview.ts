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
  const range=utils.decode_range(sheet['!ref']);
  const width=range.e.c-range.s.c+1,height=range.e.r-range.s.r+1;
  cells+=width*height;
  if(width>256||height>50000||cells>200000)throw limit();
  const rows=utils.sheet_to_json<string[]>(sheet,{header:1,raw:false,defval:'',blankrows:true});
  for(const row of rows)for(const value of row){
   characters+=value.length;
   if(characters>3600000)throw invalid('表格正文过长，请拆分后上传');
  }
  return {name,rows};
 });
}

export function markdownPreview(buffer:Buffer){
 const source=new TextDecoder('utf-8',{fatal:true}).decode(buffer);
 // Only inert formatting. Uploaded HTML cannot create controls, links or remote requests.
 const html=sanitize(marked.parse(source,{async:false}),{
  allowedTags:['p','h1','h2','h3','h4','h5','h6','blockquote','pre','code','strong','em','del','hr','br','ul','ol','li','table','thead','tbody','tr','th','td'],
  allowedAttributes:{}
 });
 return {source,html};
}
