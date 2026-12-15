import {el,norm} from './index.js';
import {read,utils,SSF} from '@e965/xlsx';
import {cellInspector} from './cell-inspector.js';
import {workbook} from './workbook.js';

const rgb=color=>{
 const hex=color?.argb||color?.rgb;
 return /^(?:[a-f\d]{2})?[a-f\d]{6}$/i.test(hex)?'#'+hex.slice(-6):'';
};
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
 return String(c.text??'');
}
export async function grid(ctx){
 const {pages,stage,button,bytes,ext}=ctx;
 let sheets;
 if(ext==='xlsx'){
  sheets=await workbook(ctx);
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
  if(!sheets.length||sheets.length>100||sheets.some(s=>s.rows>50000||s.cols>256)||sheets.reduce((n,s)=>n+s.rows*s.cols,0)>200000)throw Error('工作表超出预览范围');
 }
 ctx.grid=true;pages.style.padding=0;
 let draw,frame,inspector;
 const dimensions=new Map();
 const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(draw);};
 stage.addEventListener('scroll',schedule);ctx.clean.push(()=>cancelAnimationFrame(frame));
 ctx.onScale=schedule;
 function open(sheet){
  const {rows,cols,merges,get}=sheet;
  ctx.sheet=sheet.name;
  for(const tab of ctx.tabs.children)tab.classList.toggle('active',tab.textContent===ctx.sheet);
  inspector?.remove();
  pages.replaceChildren();stage.scrollTo(0,0);
  const grid=el(pages,'div','grid'),x=[0,54],y=[0,26];
  inspector=cellInspector(ctx.tools||pages,grid);
  if(!dimensions.has(sheet))dimensions.set(sheet,{width:new Map(),height:new Map()});
  const sizes=dimensions.get(sheet);
  for(let i=1;i<=cols;i++)x.push(x[i]+(sizes.width.get(i)??sheet.width(i)));
  for(let i=1;i<=rows;i++)y.push(y[i]+(sizes.height.get(i)??sheet.height(i)));
  const spans=new Map();
  for(const {s,e} of merges)spans.set(s.r+1+','+(s.c+1),e);
  const header=el(grid,'div','row');
  const body=el(grid,'div','grid-body');
  const position=(axis,n)=>{
   const i=Math.floor(n)+1;
   return axis[i]+(n%1?(axis[i+1]-axis[i])*(n%1):0);
  };
  function layout(){
   ctx.width=x.at(-1);ctx.height=y.at(-1);
   grid.style.cssText='width:'+ctx.width+'px;height:'+ctx.height+'px';
   for(const {range:{tl,br,ext},url} of sheet.images||[]){
    const left=position(x,tl.col),top=position(y,tl.row);
    const w=br?position(x,br.col)-left:ext?.width,h=br?position(y,br.row)-top:ext?.height;
    if(!(w>0&&h>0))continue;
    const img=el(grid,'img','grid-picture');
    img.style.cssText='left:'+left+'px;top:'+top+'px;width:'+w+'px;height:'+h+'px';
    img.loading='lazy';img.src=url;
   }
  }
  layout();
  function resize(column,index,size){
   const axis=column?x:y,delta=size-(axis[index+1]-axis[index]);
   if(!delta)return;
   (column?sizes.width:sizes.height).set(index,size);
   for(let i=index+1;i<axis.length;i++)axis[i]+=delta;
   grid.querySelectorAll('.grid-picture').forEach(img=>img.remove());
   layout();previous='';draw();
  }
  function fitColumn(c){
   const measure=document.createElement('canvas').getContext('2d');
   const font=getComputedStyle(grid);
   let width=32;
   function include(cell,r){
    if(!cell||y[r]===y[r+1]||cell.isMerged&&cell.master!==cell||sheet.picture?.(cell))return;
    const f=cell.font||{},end=spans.get(r+','+c);
    const other=end?x[end.c+2]-x[c+1]:0;
    measure.font=(f.italic?'italic ':'')+(f.bold?'bold ':'')+(f.size?f.size+'pt':font.fontSize)+' '+(f.name||font.fontFamily);
    for(const line of formatted(cell).split(/\r?\n/)){
     width=Math.max(width,Math.ceil(measure.measureText(line).width)+12-other);
    }
   }
   if(sheet.eachInColumn)sheet.eachInColumn(c,include);
   else for(let r=1;r<=rows;r++)include(get(r,c),r);
   resize(true,c,width);
  }
  function handle(node,column,index){
   const grip=el(node,'span','grip '+(column?'col':'row-size'));
   grip.title=column?'拖动调整列宽，双击适应内容':'拖动调整行高';
   if(column)grip.ondblclick=()=>fitColumn(index);
   grip.onpointerdown=e=>{
    if(e.button!==0)return;
    const axis=column?x:y,zoom=ctx.zoom(),start=column?e.clientX:e.clientY;
    const initial=axis[index+1]-axis[index];
    let size=initial;
    const guide=el(grid,'div','size-guide');
    grip.setPointerCapture(e.pointerId);
    grip.onpointermove=m=>{
     const delta=((column?m.clientX:m.clientY)-start)/zoom;
     if(Math.abs(delta)<2&&size===initial)return;
     size=Math.max(column?32:18,initial+delta);
     const edge=axis[index]+size+'px';
     guide.style.cssText=column?'top:0;height:100%;width:1px;left:'+edge:'left:0;width:100%;height:1px;top:'+edge;
    };
    grip.onlostpointercapture=()=>{guide.remove();grip.onpointermove=grip.onpointerup=null;};
    grip.onpointerup=()=>{guide.remove();resize(column,index,size);};
   };
  }
  let match='',last='',start=0,hits=[];
  function row(r,columns){
   const line=r?el(body,'div','row'):header;
   line.style.cssText='top:'+y[r]+'px;height:'+(y[r+1]-y[r])+'px';
   const label=el(line,'div','cell head',r||'');
   label.style.width=x[1]+'px';
   if(r)handle(label,false,r);
   for(const c of columns){
    const value=r?get(r,c):null,end=spans.get(r+','+c);
    if(value?.isMerged&&value.master!==value)continue;
    const node=el(line,'div',r?'cell':'cell head',!r?utils.encode_col(c-1):value?formatted(value):'');
    node.style.position='absolute';node.style.left=x[c]+'px';
    node.style.width=x[end?end.c+2:c+1]-x[c]+'px';
    if(!r){handle(node,true,c);continue;}
    node.dataset.address=utils.encode_col(c-1)+r;
    inspector.mark(node);
    if(value)style(node,value);
    if(end){
     node.style.zIndex=2;
     node.style.height=y[end.r+2]-y[r]+'px';
    }
    const url=sheet.picture?.(value);
    if(url){node.textContent='';el(node,'img','cell-picture').src=url;}
    if(match===r+','+c)node.classList.add('hit');
   }
  }
  function first(axis,min){
   let lo=1,hi=axis.length-1;
   while(lo<hi){const mid=(lo+hi)>>1;if(axis[mid+1]<=min)lo=mid+1;else hi=mid;}
   return lo;
  }
  let previous='';
  draw=()=>{
   const zoom=ctx.zoom(),top=stage.scrollTop/zoom,left=stage.scrollLeft/zoom;
   const bottom=top+stage.clientHeight/zoom+100,right=left+stage.clientWidth/zoom+100;
   const lo=first(y,top-100),from=first(x,left-100);
   const key=[from,first(x,right),lo,first(y,bottom),match].join(':');
   if(key===previous)return;
   previous=key;
   const columns=[],extra=new Map();
   for(let c=from;c<=cols&&x[c]<=right;c++)if(x[c+1]>x[c])columns.push(c);
   // Keep the master cell when only the right or bottom part of a merge is visible.
   for(const {s,e} of merges){
    const r=s.r+1,c=s.c+1;
    if(x[c]>right||y[r]>bottom||e.r+1<lo||e.c+1<from)continue;
    if(r>=lo&&c>=from&&x[c+1]>x[c]&&y[r+1]>y[r])continue;
    if(!extra.has(r))extra.set(r,[]);
    extra.get(r).push(c);
   }
   header.replaceChildren();body.replaceChildren();
   row(0,columns);
   for(const [r,cells] of extra)if(r<lo||y[r+1]===y[r])row(r,cells);
   for(let i=lo;i<=rows&&y[i]<=bottom;i++)if(y[i+1]>y[i])row(i,extra.has(i)?columns.concat(extra.get(i)):columns);
  };
  draw();
  ctx.reset=()=>{match=last='';hits=[];draw();};
  ctx.find=(q,info)=>{
   if(q!==last){
    last=q;start=0;hits=[];
    const visit=(cell,r,c)=>{
     if(!cell||cell.isMerged&&cell.master!==cell||x[c]===x[c+1]||y[r]===y[r+1])return;
     if(norm(formatted(cell)).includes(q))hits.push({r,c});
    };
    if(sheet.each)sheet.each(visit);
    else for(let r=1;r<=rows;r++)for(let c=1;c<=cols;c++)visit(get(r,c),r,c);
   }
   if(!hits.length){match='';draw();info.textContent='未找到';return;}
   const {r,c}=hits[start++%hits.length];
   match=r+','+c;stage.scrollTo((x[c]-54)*ctx.zoom(),(y[r]-26)*ctx.zoom());draw();
   info.textContent=utils.encode_col(c-1)+r;
  };
 }
 for(const sheet of sheets)button(sheet.name,()=>{open(sheet);ctx.resize();},ctx.tabs);
 open(sheets.find(s=>s.name===(ctx.source?.location||ctx.saved.sheet))||sheets[0]);
}
