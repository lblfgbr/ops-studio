import {CFB} from '@e965/xlsx';
import {z} from 'zod';
import {invalid} from './models.js';

// Binary PowerPoint text fallback. Read only bounded text atoms inside slide
// containers. Never execute embedded content or interpret byte strings as HTML.
export function legacySlides(buffer:Buffer){
 const error=()=>invalid('无法提取旧版 PPT 正文，请另存为 PPTX');
 if(!buffer.subarray(0,8).equals(Buffer.from('d0cf11e0a1b11ae1','hex')))throw error();
 const stream:unknown=CFB.find(CFB.read(buffer,{type:'buffer'}),'PowerPoint Document');
 const parsed=z.object({content:z.instanceof(Uint8Array)}).safeParse(stream);
 if(!parsed.success)throw error();
 const data=Buffer.from(parsed.data.content);
 const slides:string[][]=[],outline:string[][]=[];
 let count=0,chars=0;
 function visit(start:number,end:number,depth:number,slide?:string[],list=false){
  if(depth>40)throw error();
  for(let pos=start;pos+8<=end;){
   const flags=data.readUInt16LE(pos),type=data.readUInt16LE(pos+2);
   const next=pos+8+data.readUInt32LE(pos+4);
   if(next>end||++count>500000)throw error();
   if((flags&15)===15){
    if(type===1006){
     const page:string[]=[];
     slides.push(page);visit(pos+8,next,depth+1,page);
    }else if(type===4080&&flags>>4===0)visit(pos+8,next,depth+1,undefined,true);
    else visit(pos+8,next,depth+1,slide,list);
   }else if(list&&type===1011){
    slide=[];outline.push(slide);
   }else if(slide&&(type===4000||type===4008)){
    const text=data.toString(type===4000?'utf16le':'latin1',pos+8,next).replace(/\r/g,'\n').trim();
    chars+=text.length;
    if(chars>3600000)throw error();
    if(text)slide.push(text);
   }
   pos=next;
  }
 }
 visit(0,data.length,0);
 return Array.from({length:Math.max(slides.length,outline.length)},(_,i)=>({
  location:'第 '+(i+1)+' 页',text:[...new Set([...(outline[i]??[]),...(slides[i]??[])])].join('\n')
 }));
}
