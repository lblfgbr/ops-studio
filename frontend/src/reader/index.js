import styles from './reader.css?raw';

export function el(parent,tag,cls='',text=''){
 const node=document.createElement(tag);
 node.className=cls;node.textContent=text;parent.append(node);
 return node;
}
export const norm=s=>s.toLowerCase().replace(/\s/g,'');

export async function mountReader(host,{bytes,name,id,source,plain}){
 const ext=name.split('.').pop().toLowerCase(),key='kc-reader-'+(id||name+bytes.byteLength);
 const box=el(host,'div','kc-reader'),root=box.attachShadow({mode:'open'});
 el(root,'style','',styles);
 const reader=el(root,'div','reader');
 reader.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&reader.classList.contains('focus')){
   event.preventDefault();event.stopPropagation();focus.click();
  }
 });
 const tools=el(reader,'div','tools'),body=el(reader,'div','body');
 const nav=el(body,'nav'),stage=el(body,'div','stage'),pages=el(stage,'div','pages'),tabs=el(reader,'div','tabs');
 const clean=[],items=[];
 let zoom=1,fit='width',page=0,seq=0,timer,saved={};
 try{saved=JSON.parse(localStorage.getItem(key))||{};}catch{}
 function dispose(){
  seq++;clearTimeout(timer);
  for(const fn of clean.splice(0))fn();
  box.remove();
 }
 const watch=new MutationObserver(()=>{if(!box.isConnected)dispose();});
 watch.observe(document.body,{childList:true,subtree:true});
 clean.push(()=>watch.disconnect());
 function button(label,fn,parent=tools){
  const b=el(parent,'button','',label);
  b.type='button';b.onclick=()=>fn(b);return b;
 }
 const ctx={stage,pages,tabs,nav,tools,bytes,ext,button,clean,items,saved,source,plain,
  add(node,text,show,label){
   const entry={node,text,show},i=items.length;
   items.push(entry);
   entry.link=button(label||'第 '+(i+1)+' 页',()=>go(i),nav);
   return entry;
  },resize:()=>scale(fit,zoom),zoom:()=>zoom};
 function reveal(node,y=0){
  stage.scrollTop+=node.getBoundingClientRect().top-stage.getBoundingClientRect().top+y*zoom-14;
 }
 function go(i){
  page=Math.min(items.length-1,Math.max(0,i));
  const item=items[page];
  if(item){reveal(item.node);item.show?.();}
 }
 const toggle=button('目录',()=>{nav.hidden=!nav.hidden;});
 const num=el(tools,'input');num.type='number';num.min='1';num.title='跳转页码';num.onchange=()=>go(Number(num.value)-1);
 const total=el(tools,'span');
 button('−',()=>scale('',zoom-.1));
 const ratio=el(tools,'output');
 button('＋',()=>scale('',zoom+.1));
 button('适应宽度',()=>scale('width'));
 button('整页',()=>scale('page'));
 function scale(mode,value=1){
  fit=mode;
  const y=stage.scrollTop/zoom,x=stage.scrollLeft/zoom;
  const factor=mode?Math.min((stage.clientWidth-30)/(ctx.width||840),mode==='page'?(stage.clientHeight-30)/(ctx.height||1):1.5):value;
  zoom=Math.min(4,Math.max(.1,factor));
  pages.style.zoom=zoom;ratio.value=Math.round(zoom*100)+'%';
  stage.scrollTo(x*zoom,y*zoom);ctx.onScale?.();
 }
 const query=el(tools,'input');query.placeholder='查找正文';query.type='search';
 const info=el(tools,'span');
 let last='',cursor=0,marked=[],lastPage=0;
 async function search(value,from=0){
  const token=++seq,q=norm(value);
  marked.forEach(n=>n.classList.remove('hit'));marked=[];
  info.textContent='';
  if(!q){last='';ctx.reset?.();return;}
  if(ctx.find)return ctx.find(q,info);
  if(q!==last){cursor=0;last=q;}else from=lastPage;
  for(let k=0;k<=items.length&&items.length;k++){
   const i=(from+k)%items.length,entry=items[i];
   const all=norm(await entry.text());
   if(token!==seq)return;
   const start=all.indexOf(q,k===0?cursor:0);
   if(start<0)continue;
   cursor=start+q.length;lastPage=i;
   await entry.show?.();
   if(token!==seq)return;
   const area=entry.node.contentDocument?.body||entry.node;
   const walk=area.ownerDocument.createTreeWalker(area,NodeFilter.SHOW_TEXT);
   let offset=0;
   while(walk.nextNode()){
    const n=walk.currentNode,len=norm(n.data).length;
    if(len&&offset+len>start&&offset<cursor){
     n.parentElement.classList.add('hit');marked.push(n.parentElement);
    }
    offset+=len;if(offset>=cursor)break;
   }
   if(area!==entry.node)reveal(entry.node,marked[0]?.getBoundingClientRect().top||0);
   else reveal(marked[0]||entry.node);
   info.textContent='已定位';
   return;
  }
  info.textContent='未找到';
 }
 const find=button('查找',()=>search(query.value,page));
 query.onkeydown=e=>{if(e.key==='Enter')search(query.value,page);};
 query.oninput=()=>search('');
 const focus=button('专注',b=>{b.textContent=reader.classList.toggle('focus')?'退出专注':'专注';});
 button('全屏',async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await reader.requestFullscreen();}catch{if(!reader.classList.contains('focus'))focus.click();}});
 try{
  if(ext==='pdf')await (await import('./pdf.js')).pdf(ctx);
  else if(['docx','pptx'].includes(ext))await (await import('./office.js')).office(ctx);
  else if(['xls','xlsx','csv'].includes(ext))await (await import('./grid.js')).grid(ctx);
  else await (await import('./text.js')).article(ctx);
  if(!box.isConnected){dispose();return;}
  if(ctx.grid)query.placeholder='查找当前表';
  const multi=items.length>1;
  nav.hidden=!nav.childElementCount||reader.clientWidth<850;toggle.hidden=!nav.childElementCount;
  num.hidden=total.hidden=!multi;num.max=String(items.length);total.textContent='/ '+items.length;
  if(ctx.image)query.hidden=find.hidden=true;
  const observer=new ResizeObserver(()=>{if(fit)scale(fit);});
  observer.observe(stage);clean.push(()=>observer.disconnect());
  scale(saved.fit??(ctx.grid?'':'width'),saved.zoom||1);
  function track(){
   if(items.length){
    const top=stage.getBoundingClientRect().top+60;
    page=Math.max(0,items.findLastIndex(e=>e.node.getBoundingClientRect().top<=top));
    if(root.activeElement!==num)num.value=String(page+1);
    for(const e of items)e.link.classList.toggle('active',items[page]===e);
   }
   clearTimeout(timer);
   timer=setTimeout(()=>{try{localStorage.setItem(key,JSON.stringify({fit,zoom,y:stage.scrollTop/zoom,x:stage.scrollLeft/zoom,sheet:ctx.sheet}));}catch{}},100);
  }
  stage.addEventListener('scroll',track);
  if(source){
   const p=Number(source.location?.match(/第\s*(\d+)\s*页/)?.[1]);
   if(p)go(p-1);
   const snippet=source.text?.split(/[\n\t]/).map(s=>s.replace(/^#+\s*/, '').trim()).find(Boolean)?.slice(0,32);
   if(snippet){query.value=snippet;await search(snippet,p?p-1:0);}
  }else stage.scrollTo((saved.x||0)*zoom,(saved.y||0)*zoom);
  track();
  return dispose;
 }catch(err){dispose();throw err;}
}
