export function cellInspector(owner,grid){
 const bar=document.createElement('div');
 bar.className='cell-bar';
 bar.innerHTML='<output>—</output><textarea readonly rows="1" aria-label="单元格内容" placeholder="单击查看内容，双击查看全文"></textarea><button type="button" aria-expanded="false">展开</button>';
 const dialog=document.createElement('dialog');
 dialog.className='cell-detail';
 dialog.innerHTML='<strong></strong><pre tabindex="0"></pre><button type="button">复制全文</button> <button type="button">关闭</button>';
 owner.after(bar,dialog);
 const area=bar.querySelector('textarea'),toggle=bar.lastChild,pre=dialog.querySelector('pre'),copy=dialog.querySelector('button');
 toggle.onclick=()=>{
  const expand=area.rows===1;
  area.rows=expand?5:1;toggle.textContent=expand?'收起':'展开';
  toggle.setAttribute('aria-expanded',String(expand));
 };
 dialog.lastChild.onclick=()=>dialog.close();
 dialog.onkeydown=e=>{if(e.key==='Escape')e.stopPropagation();};
 let selected=null,value='';
 grid.tabIndex=0;
 grid.onclick=e=>{
  const cell=e.target.closest('[data-address]');
  if(!cell)return;
  selected?.classList.remove('selected');
  selected=cell;cell.classList.add('selected');
  bar.firstChild.textContent=cell.dataset.address;
  value=cell.textContent;
  area.value=value;area.scrollTop=area.scrollLeft=0;
  grid.focus({preventScroll:true});
 };
 grid.ondblclick=e=>{
  if(!e.target.closest('[data-address]'))return;
  grid.onclick(e);
  dialog.firstChild.textContent='单元格 '+bar.firstChild.textContent;
  pre.textContent=value;copy.textContent='复制全文';dialog.showModal();pre.scrollTop=0;
 };
 function onCopy(e){
  if(e.clipboardData){e.clipboardData.setData('text/plain',value);e.preventDefault();}
 }
 grid.oncopy=e=>{if(selected)onCopy(e);};
 copy.onclick=async()=>{
  try{await navigator.clipboard.writeText(value);}
  catch{
   dialog.addEventListener('copy',onCopy,{once:true});
   const ok=document.execCommand?.('copy');
   dialog.removeEventListener('copy',onCopy);
   if(!ok){copy.textContent='请选中文本复制';return;}
  }
  copy.textContent='已复制';
 };
 return {
  mark(cell){if(selected&&cell.dataset.address===bar.firstChild.textContent){selected=cell;cell.classList.add('selected');}},
  remove(){bar.remove();dialog.remove();}
 };
}
