import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import {strToU8,zipSync} from 'fflate';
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
 for(const patch of [{on:false},{title:'其他'},{route:{...newer.route,mr:'off'}}]){
  assert.throws(()=>updateSkill(store,newer.id,{revision:newer.revision,...patch},modules),{statusCode:400});
 }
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
 for(const name of ['../out.md','demo/../out.txt','demo/X.py','other/SKILL.md','out.md','demo/NUL.txt','demo/C:/foo.txt','demo/a\\b.txt']){
  await assert.rejects(parseUpload('demo.zip',pack({[name]:strToU8('x')})));
 }
 await assert.rejects(parseUpload('demo.zip',pack({'demo/x.txt':new Uint8Array(600000)})),{statusCode:413});
 await assert.rejects(parseUpload('demo.md',Buffer.from([255])));
 await assert.rejects(parseUpload('demo.md',Buffer.from('bad header')));
 await assert.rejects(parseUpload('demo.zip',Buffer.from('not a zip')));
 for(const name of ['../x.md','x/../../a.md','/abs.txt','SKILL.md','AGENT.js','a\\b.md','s.txt:evil.md']){
  assert.throws(()=>createSkill(store,{...example,refs:[{name,body:'x'}]},modules));
 }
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
