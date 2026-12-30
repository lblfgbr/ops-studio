import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import {strToU8,unzipSync,zipSync} from 'fflate';
import {TaskStore} from '../src/platform/store.js';
import {createSkill,listSkills,resolveSkills,skillFiles,skillPrompt,skillRoutes,updateSkill,withSkillFiles} from '../src/modules/skills/skills.js';
import {parseUpload} from '../src/modules/skills/documents.js';

const modules=()=>['近端探测','故障助手'];
const example={title:'探测日志核对',desc:'按时间排序',text:'先检查最早的失败',refs:[{name:'reference/示例.txt',body:'参考样例'}],
 route:{mr:'off',issue:'off',biz:{近端探测:'auto'}}};
const header='---\nname: demo\ndescription: |\n  日志对齐\nlicense: MIT\n---';
const source=header+'\n\n# 示例\n按时间对齐\n';

test('the project review Skill is immediately editable and pinned files survive changes and restart',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ops-skill-'));
 let store=new TaskStore(join(dir,'db'));
 t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
 const initial=listSkills(store);
 assert.equal(initial.length,1);
 const original=initial[0]!;
 assert.equal(original.id,'code-review-skill');
 const selected=resolveSkills(store,'mr','');
 assert.equal(selected[0]?.id,original.id);
 assert.deepEqual(resolveSkills(store,'issue','近端探测'),[]);
 const files=skillFiles(store,selected[0]!);
 assert.ok(files.some(f=>f.name==='reference/java.md'));
 const newer=updateSkill(store,original.id,{revision:original.revision,desc:'自定义检视',text:'新检视要求',
  refs:files.map(f=>f.name==='reference/java.md'?{...f,body:'新参考'}:f)},modules);
 assert.equal(newer.version,'1.1');
 assert.throws(()=>updateSkill(store,original.id,{revision:original.revision,on:false},modules),{statusCode:409});
 store.close();store=new TaskStore(join(dir,'db'));
 const current=resolveSkills(store,'mr','');
 assert.equal(current[0]?.title,'code-review-skill');
 assert.match(skillPrompt(store,current),/新检视要求/);
 assert.doesNotMatch(skillPrompt(store,current),/skill_reference|reference\/java\.md/);
 assert.match(skillPrompt(store,current,'skill_reference'),/skill_reference.*reference\/java\.md/);
 assert.doesNotMatch(skillPrompt(store,selected),/新检视要求/);
 assert.notEqual(skillFiles(store,selected[0]!).find(f=>f.name==='reference/java.md')?.body,'新参考');
 let path='';
 await assert.rejects(withSkillFiles(store,current,async root=>{
  path=root;
  assert.equal(await readFile(join(root,original.id,'reference/java.md'),'utf8'),'新参考');
  assert.match(await readFile(join(root,original.id,'SKILL.md'),'utf8'),/自定义检视/);
  throw Error('stop');
 }),/stop/);
 assert.ok(path);await assert.rejects(readFile(join(path,original.id,'SKILL.md')),{code:'ENOENT'});
 for(const patch of [{on:false},{title:'其他'},{route:{...newer.route,mr:'off'}},{rawHeader:header},
  {refs:[{name:'scripts/new.py',body:'pass'}]},{refs:[{name:'ref.txt',body:'AA==',encoding:'base64'}]}]){
  assert.throws(()=>updateSkill(store,newer.id,{revision:newer.revision,...patch},modules),{statusCode:400});
 }
 assert.throws(()=>updateSkill(store,newer.id,{revision:newer.revision,refs:[{name:'large.txt',body:'x'.repeat(512*1024+1)}]},modules),{statusCode:413});
 assert.equal(resolveSkills(store,'mr','')[0]?.version,'1.1');
});

test('issue modules, per-run replacement, global defaults and MR selection are independent',t=>{
 const store=new TaskStore(':memory:');t.after(()=>store.close());
 const s=createSkill(store,example,modules);
 assert.throws(()=>createSkill(store,example,modules),{statusCode:409});
 assert.deepEqual(resolveSkills(store,'mr','').map(r=>r.id),['code-review-skill']);
 assert.throws(()=>resolveSkills(store,'mr','',[s.id]),{statusCode:400});
 assert.throws(()=>createSkill(store,{...example,title:'替代检视',route:{...s.route,mr:'auto'}},modules),{statusCode:400});
 assert.throws(()=>updateSkill(store,s.id,{revision:s.revision,route:{...s.route,mr:'auto'}},modules),{statusCode:400});
 assert.deepEqual(resolveSkills(store,'issue','近端探测',[]),[]);
 assert.equal(resolveSkills(store,'issue','近端探测')[0]?.origin,'模块默认');
 assert.deepEqual(resolveSkills(store,'issue','故障助手'),[]);
 assert.throws(()=>resolveSkills(store,'issue','故障助手',[s.id]),{statusCode:400});
 assert.throws(()=>resolveSkills(store,'issue','近端探测',[s.id,s.id]));
 for(const route of [{...s.route,issue:'manual'},{...s.route,biz:{未配置:'auto'}},
  {...s.route,biz:{近端探测:'manual',故障助手:'auto'}},{...s.route,mr:'bad'}]){
  assert.throws(()=>updateSkill(store,s.id,{revision:s.revision,route},modules));
 }
 const manual=updateSkill(store,s.id,{revision:s.revision,route:{mr:'off',issue:'manual',biz:{}}},modules);
 assert.equal(manual.version,'1.0');
 assert.deepEqual(resolveSkills(store,'issue','近端探测'),[]);
 assert.equal(resolveSkills(store,'issue','故障助手',[s.id])[0]?.origin,'本单指定');
 assert.throws(()=>resolveSkills(store,'mr','',[s.id]),{statusCode:400});
 const auto=updateSkill(store,s.id,{revision:manual.revision,route:{mr:'off',issue:'auto',biz:{}}},modules);
 assert.equal(resolveSkills(store,'issue','新业务')[0]?.origin,'全局默认');
 updateSkill(store,s.id,{revision:auto.revision,on:false},modules);
 assert.throws(()=>resolveSkills(store,'issue','近端探测',[s.id]),{statusCode:400});
});

test('import validates front matter, ZIP boundaries, UTF-8, entry sizes and normalized paths before saving',async t=>{
 const store=new TaskStore(':memory:');t.after(()=>store.close());
 const pack=(files:Record<string,Uint8Array>)=>Buffer.from(zipSync({'demo/SKILL.md':strToU8(source),...files}));
 const valid=await parseUpload('demo.zip',pack({'demo/reference/规则.md':strToU8('第一条')}));
 assert.equal(valid.rawHeader,header);
 assert.equal(valid.desc,'日志对齐');
 assert.deepEqual(valid.refs,[{name:'reference/规则.md',body:'第一条'}]);
 for(const name of ['../out.md','demo/../out.txt','demo/scripts/../main.py','other/SKILL.md','out.md','demo/NUL.txt','demo/C:/foo.txt','demo/a\\b.txt']){
  await assert.rejects(parseUpload('demo.zip',pack({[name]:strToU8('x')})));
 }
 await assert.rejects(parseUpload('demo.zip',pack({'demo/x.txt':new Uint8Array(8*1024*1024+1)})),{statusCode:413});
 const oversized=new Uint8Array(8*1024*1024);
 await assert.rejects(parseUpload('demo.zip',pack({'demo/assets/a':oversized,'demo/assets/b':oversized})),{statusCode:413});
 await assert.rejects(parseUpload('demo.zip',pack(Object.fromEntries(Array.from({length:257},(_,i)=>['demo/'+i,strToU8('x')])))),{statusCode:413});
 const link=zipSync({'SKILL.md':strToU8(source),'scripts/link.py':[strToU8('../../file'),{attrs:0xa1ff0000,os:3}]});
 await assert.rejects(parseUpload('link.zip',Buffer.from(link)),{statusCode:400});
 const corrupt=Buffer.from(zipSync({'SKILL.md':strToU8(source),'assets/data':strToU8('original')},{level:0}));
 corrupt[corrupt.indexOf('original')]=0;
 await assert.rejects(parseUpload('broken.zip',corrupt),{statusCode:400});
 await assert.rejects(parseUpload('demo.md',Buffer.from([255])));
 await assert.rejects(parseUpload('demo.md',Buffer.from('bad header')));
 await assert.rejects(parseUpload('demo.zip',Buffer.from('not a zip')));
 for(const name of ['../x.md','x/../../a.md','/abs.txt','SKILL.md','tools/SKILL.MD','a\\b.md','s.txt:evil.md','conin$.txt','dir./run.js','LPT¹']){
  assert.throws(()=>createSkill(store,{...example,refs:[{name,body:'x'}]},modules));
 }
 for(const names of [['a','A/read.py'],['references/report','References'],['scripts/é.py','scripts/e\u0301.py'],['skill.md/run.js']]){
  assert.throws(()=>createSkill(store,{...example,refs:names.map(name=>({name,body:'x'}))},modules),{statusCode:400});
 }
 for(const body of ['AA','not base64','AA==junk','AB==','AA-+']){
  assert.throws(()=>createSkill(store,{...example,refs:[{name:'assets/image.png',body,encoding:'base64'}]},modules),{statusCode:400});
 }
 assert.throws(()=>createSkill(store,{...example,refs:[{name:'assets/x',body:'AA==',encoding:'hex'}]},modules));
 assert.equal(listSkills(store).length,1);
});

test('library API previews imports, saves once, edits files and retrieves immutable version content',async t=>{
 const store=new TaskStore(':memory:'),app=Fastify();
 await app.register(multipart);skillRoutes(app,store,modules);
 t.after(async()=>{await app.close();store.close();});
 const base='/api/skills';
 const preview=await app.inject({method:'POST',url:base+'/import',headers:{'content-type':'multipart/form-data; boundary=BOUNDARY'},
  payload:'--BOUNDARY\r\nContent-Disposition: form-data; name="file"; filename="SKILL.md"\r\nContent-Type: text/markdown\r\n\r\n'+source+'\r\n--BOUNDARY--\r\n'});
 assert.equal(preview.statusCode,200,preview.body);
 const first=await app.inject(base);
 assert.deepEqual(first.json().modules,modules());
 assert.equal(first.json().skills.length,1);
 assert.ok(!first.body.includes('reference/java.md'));
 const saved=await app.inject({method:'POST',url:base,payload:preview.json()});
 assert.equal(saved.statusCode,200,saved.body);
 const {id,revision}=saved.json();
 const uri=base+'/'+id;
 const result=await app.inject({method:'PUT',url:uri,payload:{revision,title:'日志分析',text:'新的检查项'}});
 assert.equal(result.statusCode,200,result.body);
 const current=(await app.inject(uri)).json();
 assert.equal(current.version,'1.1');
 assert.equal(current.history.length,1);
 assert.match(current.rawHeader,/license: MIT/);
 assert.match(current.rawHeader,/name: 日志分析/);
 const prior=(await app.inject(uri+'/versions/1.0')).json();
 assert.equal(prior.rawHeader+'\n'+prior.text,source);
});

test('完整 Skill 包按版本保留 YAML、脚本、依赖、参考资料和二进制，导出原始字节且导入不执行',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'skill-version-')),marker=join(dir,'executed');
 const store=new TaskStore(join(dir,'db')),app=Fastify();
 await app.register(multipart);skillRoutes(app,store,modules);
 t.after(async()=>{await app.close();store.close();await rm(dir,{recursive:true,force:true});});
 const main='\ufeff'+source.replaceAll('\n','\r\n');
 const files={
  'SKILL.md':Buffer.from(main),
  'scripts/start.js':Buffer.from('require("node:fs").writeFileSync('+JSON.stringify(marker)+',"executed")'),
  'scripts/start.cjs':Buffer.from('require("./lib/util.cjs")'),
  'scripts/lib/util.cjs':Buffer.from('module.exports = 42'),
  'scripts/start.mjs':Buffer.from('export const ok = true'),
  'scripts/start.sh':Buffer.from('#!/bin/sh\nprintf "ready"\n'),
  'scripts/start.py':Buffer.from('from helpers.check import run\n'),
  'scripts/helpers/check.py':Buffer.from('def run(): pass\n'),
  'package.json':Buffer.from('{"scripts":{"postinstall":"node scripts/start.js"}}'),
  'pyproject.toml':Buffer.from('[project]\nname = "package"'),
  'requirements.txt':Buffer.from('sample==1.0\n'),
  'agents/openai.yaml':Buffer.from('display_name: 示例\n'),
  'templates/sample.jinja2':Buffer.from('{{ label }}'),
  'references/使用说明.md':Buffer.from('\ufeff# 说明\r\n'),
  'references/examples/read.py':Buffer.from('print("sample")'),
  'references/report.pdf':Buffer.from('%PDF-1.4\n%%EOF'),
  'assets/image.png':Buffer.from([0x89,0x50,0x4e,0x47,0,0xff]),
  'assets/font':Buffer.from([0x00,0x01,0xfe,0xff])
 };
 const zip=zipSync(Object.fromEntries(Object.entries(files).map(([name,data])=>['demo/'+name,data])));
 const base='/api/skills';
 const preview=await app.inject({method:'POST',url:base+'/import',headers:{'content-type':'multipart/form-data; boundary=BOUNDARY'},
  payload:Buffer.concat([Buffer.from('--BOUNDARY\r\nContent-Disposition: form-data; name="file"; filename="demo.zip"\r\nContent-Type: application/zip\r\n\r\n'),
   zip,Buffer.from('\r\n--BOUNDARY--\r\n')])});
 assert.equal(preview.statusCode,200,preview.body);
 const parsed=preview.json<Awaited<ReturnType<typeof parseUpload>>>();
 assert.equal(parsed.rawHeader+'\n'+parsed.text,main);
 assert.equal(parsed.refs.length,Object.keys(files).length-1);
 for(const [name,data] of Object.entries(files)){
  if(name==='SKILL.md')continue;
  const expected=['assets/font','assets/image.png','references/report.pdf'].includes(name)?
   {body:data.toString('base64'),encoding:'base64'}:{body:data.toString()};
  assert.deepEqual(parsed.refs.find(file=>file.name===name),{name,...expected});
 }
 assert.equal(listSkills(store).length,1);
 const saved=await app.inject({method:'POST',url:base,payload:{...parsed,route:example.route}});
 assert.equal(saved.statusCode,200,saved.body);
 const {id,revision}=saved.json(),uri=base+'/'+id;
 const [pinned]=resolveSkills(store,'issue','近端探测');
 assert.deepEqual(skillFiles(store,pinned!),parsed.refs);
 const bodyOnly=await app.inject({method:'PUT',url:uri,payload:{revision,text:'新指令'}});
 assert.equal(bodyOnly.statusCode,200,bodyOnly.body);
 const v11=(await app.inject(uri+'/versions/1.1')).json();
 assert.equal(v11.rawHeader,parsed.rawHeader);
 assert.deepEqual(v11.refs,parsed.refs);
 const replacement='---\nname: new-name\ndescription: 新说明\nmetadata:\n  owner: demo\n---';
 const refs=[{name:'assets/replaced.png',body:'AQID',encoding:'base64'}];
 const replace=await app.inject({method:'PUT',url:uri,payload:{revision:bodyOnly.json().revision,rawHeader:replacement,refs}});
 assert.equal(replace.statusCode,200,replace.body);
 const latest=(await app.inject(uri)).json();
 assert.equal(latest.title,'new-name');
 assert.equal(latest.desc,'新说明');
 assert.equal(latest.rawHeader,replacement);
 assert.deepEqual(latest.refs,refs);
 assert.equal(latest.history.length,2);
 assert.deepEqual(skillFiles(store,pinned!),parsed.refs);
 const download=await app.inject(uri+'/versions/1.0/export');
 assert.equal(download.statusCode,200);
 assert.equal(download.headers['content-type'],'application/zip');
 assert.equal(download.headers['content-disposition'],'attachment; filename="skill-'+id+'-v1.0.zip"');
 assert.match(String(download.headers['cache-control']),/no-store/);
 const extracted=unzipSync(download.rawPayload);
 assert.deepEqual(Object.keys(extracted).sort(),Object.keys(files).sort());
 for(const [name,data] of Object.entries(files))assert.deepEqual(Buffer.from(extracted[name]!),data);
 assert.deepEqual(await parseUpload('roundtrip.zip',download.rawPayload),parsed);
 const newer=await app.inject(uri+'/versions/1.2/export');
 assert.deepEqual((await parseUpload('new.zip',newer.rawPayload)).refs,refs);
 assert.equal((await app.inject(uri+'/versions/1.3/export')).statusCode,404);
 await assert.rejects(readFile(marker),{code:'ENOENT'});
});

test('JSON 编辑以解码后的附件大小计费，历史版本保留超过原 JSON 上限的二进制文件',async t=>{
 const store=new TaskStore(':memory:'),app=Fastify();
 skillRoutes(app,store,modules);
 t.after(async()=>{await app.close();store.close();});
 const skill=createSkill(store,example,modules),uri='/api/skills/'+skill.id;
 const body=Buffer.alloc(8*1024*1024,0xff).toString('base64');
 const file={name:'assets/sample.bin',body,encoding:'base64'};
 const result=await app.inject({method:'PUT',url:uri,payload:{revision:skill.revision,refs:[file]}});
 assert.equal(result.statusCode,200,result.body);
 const revision=result.json().revision;
 const tooMany=await app.inject({method:'PUT',url:uri,payload:{revision,refs:[file,{...file,name:'assets/second.bin'}]}});
 assert.equal(tooMany.statusCode,413);
 const next=await app.inject({method:'PUT',url:uri,payload:{revision,refs:[]}});
 assert.equal(next.statusCode,200,next.body);
 const old=await app.inject(uri+'/versions/1.1');
 assert.equal(old.statusCode,200);
 assert.deepEqual(old.json().refs,[file]);
 assert.equal((await app.inject(uri)).json().version,'1.2');
});
