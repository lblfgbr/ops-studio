import {el,norm} from './index.js';
import {read,utils,SSF} from '@e965/xlsx';
import {checkArchive} from './office.js';

const rgb=color=>color?.argb?.match(/^[a-f\d]{8}$/i)?'#'+color.argb.slice(2):'';
function style(node,c){
 const s=node.style,font=c.font||{};
 if(font.bold)s.fontWeight='bold';
 if(font.italic)s.fontStyle='italic';
 if(font.underline)s.textDecoration='underline';
 if(font.size)s.fontSize=font.size+'pt';
 if(font.name)s.fontFamily=font.name;
 s.color=rgb(font.color);s.backgroundColor=rgb(c.fill?.fgColor);
 s.textAlign=c.alignment?.horizontal||(typeof c.value==='number'?'right':'left');
 if(c.alignment?.wrapText)s.whiteSpace='pre-wrap';
 for(const side of ['top','bottom','left','right']){
  const b=c.border?.[side];
  if(b?.style)s.setProperty('border-'+side,(b.style==='thick'?3:1)+'px solid '+(rgb(b.color)||'#53655f'));
 }
}
function formatted(c){
 const v=c.result??c.value;
 try{
  if(c.numFmt&&(typeof v==='number'||v instanceof Date))return SSF.format(c.numFmt,v);
 }catch{/* Use Excel's cached text. */}
 return c.text;
}
export async function grid(ctx){
 const {pages,stage,button,bytes,ext}=ctx;
 let sheets;
 if(ext==='xlsx'){
  checkArchive(bytes);
  const {default:Excel}=await import('exceljs/dist/exceljs.min.js');
  const book=new Excel.Workbook();
  await book.xlsx.load(bytes);
  sheets=book.worksheets.map(ws=>({
   name:ws.name,rows:ws.rowCount,cols:ws.columnCount,
   width:i=>ws.getColumn(i).hidden?0:(ws.getColumn(i).width||12)*7.4+6,
   height:i=>ws.findRow(i)?.hidden?0:(ws.findRow(i)?.height||17)*4/3,
   get:(r,c)=>ws.findRow(r)?.findCell(c),merges:ws.model.merges.map(utils.decode_range)
  }));
 }else{
  let csv='';
  if(ext==='csv'){
   try{csv=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{csv=new TextDecoder('gb18030').decode(bytes);}
  }
  const book=ext==='csv'?read(csv,{type:'string',dense:true,raw:true}):read(bytes,{type:'array',dense:true});
  sheets=book.SheetNames.map(name=>{
   const ws=book.Sheets[name],end=utils.decode_range(ws['!ref']||'A1').e;
   return {name,rows:end.r+1,cols:end.c+1,width:()=>125,height:()=>25,merges:ws['!merges']||[],
    get:(r,c)=>({text:utils.format_cell(ws['!data']?.[r-1]?.[c-1])})};
  });
 }
 if(!sheets.length||sheets.length>100||sheets.some(s=>s.rows>50000||s.cols>256)||sheets.reduce((n,s)=>n+s.rows*s.cols,0)>200000)throw Error('工作表超出预览范围');
 ctx.grid=true;pages.style.padding=0;
 let draw,frame;
 const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(draw);};
 stage.addEventListener('scroll',schedule);ctx.clean.push(()=>cancelAnimationFrame(frame));
 ctx.onScale=schedule;
 function open(sheet){
  const {rows,cols,merges,get}=sheet;
  ctx.sheet=sheet.name;
  for(const tab of ctx.tabs.children)tab.classList.toggle('active',tab.textContent===ctx.sheet);
  pages.replaceChildren();stage.scrollTo(0,0);
  const grid=el(pages,'div','grid'),x=[0,54],y=[0,26];
  for(let i=1;i<=cols;i++)x.push(x[i]+sheet.width(i));
  for(let i=1;i<=rows;i++)y.push(y[i]+sheet.height(i));
  ctx.width=x.at(-1);ctx.height=y.at(-1);
  grid.style.cssText='width:'+ctx.width+'px;height:'+ctx.height+'px';
  const spans=new Map();
  for(const {s,e} of merges)spans.set(s.r+1+','+(s.c+1),e);
  let match='',last='',start=0;
  function row(r){
   const line=el(grid,'div','row');
   line.style.cssText='top:'+y[r]+'px;height:'+(y[r+1]-y[r])+'px';
   for(let c=0;c<=cols;c++){
    const value=r&&c?get(r,c):null;
    const node=el(line,'div',r&&c?'cell':'cell head',!c?(r||''):!r?utils.encode_col(c-1):value?formatted(value):'');
    node.style.width=x[c+1]-x[c]+'px';
    if(!r||!c)continue;
    if(value)style(node,value);
    if(value?.isMerged&&value.master!==value)node.textContent='';
    const end=spans.get(r+','+c);
    if(end){
     node.style.position='relative';node.style.zIndex=2;
     node.style.width=x[end.c+2]-x[c]+'px';node.style.marginRight=x[c+1]-x[end.c+2]+'px';
     node.style.height=y[end.r+2]-y[r]+'px';
    }
    if(match===r+','+c)node.classList.add('hit');
   }
  }
  row(0);
  draw=()=>{
   const top=stage.scrollTop/ctx.zoom(),bottom=top+stage.clientHeight/ctx.zoom()+100;
   let lo=1,hi=rows;
   while(lo<hi){const mid=(lo+hi)>>1;if(y[mid+1]<top-100)lo=mid+1;else hi=mid;}
   while(grid.childElementCount>1)grid.lastChild.remove();
   const crossing=new Set(merges.filter(m=>m.s.r+1<lo&&m.e.r+1>=lo).map(m=>m.s.r+1));
   for(const r of crossing)row(r);
   for(let i=lo;i<=rows&&y[i]<bottom;i++)if(y[i+1]>y[i])row(i);
  };
  draw();
  ctx.reset=()=>{match=last='';draw();};
  ctx.find=(q,info)=>{
   if(q!==last){last=q;start=0;}
   for(let i=0;i<rows*cols;i++){
    const index=(start+i)%(rows*cols),r=Math.floor(index/cols)+1,c=index%cols+1,cell=get(r,c);
    if(!cell||(cell.isMerged&&cell.master!==cell)||!norm(formatted(cell)).includes(q))continue;
    match=r+','+c;start=index+1;stage.scrollTo((x[c]-54)*ctx.zoom(),(y[r]-26)*ctx.zoom());draw();
    info.textContent=utils.encode_col(c-1)+r;return;
   }
   info.textContent='未找到';
  };
 }
 for(const sheet of sheets)button(sheet.name,()=>{open(sheet);ctx.resize();},ctx.tabs);
 open(sheets.find(s=>s.name===(ctx.source?.location||ctx.saved.sheet))||sheets[0]);
}
