import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {invalid} from './models.js';

export const officeEnabled=()=>process.env.OPS_KNOWLEDGE_LIBREOFFICE==='1';
let converting=false;
export async function officePdf(buffer:Buffer,ext:'doc'|'ppt'|'pptx'){
 if(!officeEnabled())throw invalid('旧版 PPT 请启用 LibreOffice 转换或另存为 PPTX');
 if(converting)throw invalid('正在转换其他资料，请稍后再试');
 const executable=process.platform==='win32'
  ?join(process.env.ProgramFiles||'C:\\Program Files','LibreOffice','program','soffice.com'):'soffice';
 converting=true;
 let dir:string|undefined;
 try{
  dir=await mkdtemp(join(tmpdir(),'ops-preview-'));
  const input=join(dir,'input.'+ext),output=join(dir,'input.pdf');
  await writeFile(input,buffer);
  await promisify(execFile)(executable,[
   '-env:UserInstallation='+pathToFileURL(join(dir,'profile')).href,
   '--headless','--norestore','--convert-to','pdf','--outdir',dir,input
  ],{cwd:dir,timeout:60000,windowsHide:true,maxBuffer:65536});
  if((await stat(output)).size>50*1024*1024)throw Error();
  return await readFile(output);
 }catch{throw invalid('Office 转换失败，请检查 LibreOffice 安装和文件格式');}
 finally{
  converting=false;
  if(dir)await rm(dir,{recursive:true,force:true,maxRetries:2}).catch(()=>undefined);
 }
}
