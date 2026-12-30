import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {TaskStore} from '../src/platform/store.js';
import {issueSkills} from '../src/modules/issues/issue-skills.js';
import {createSkill,resolveSkills,updateSkill,withSkillFiles} from '../src/modules/skills/skills.js';

test('只允许调用本单锁定版本的文本脚本，二进制资源按原字节挂载且不发往文本通道',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ops-issue-package-'));
 const store=new TaskStore(join(dir,'db'));
 t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
 const name='scripts/a.py',refs=[{name,body:'print(1)'},{name:'other/b.py',body:'print(2)'},
  {name:'scripts/b.py',body:'AP8=',encoding:'base64'},{name:'assets/x.bin',body:'AQID',encoding:'base64'}];
 const skill=createSkill(store,{title:'log-helper',desc:'logs',text:'查阅日志',refs,route:{mr:'off',issue:'auto',biz:{}}},()=>[]);
 const selected=resolveSkills(store,'issue','module');
 updateSkill(store,skill.id,{revision:skill.revision,refs:[{name:'scripts/new.py',body:'print(3)'}]},()=>[]);
 const id=skill.id,signal=new AbortController().signal,args=['a b','--opt'];
 let path='',runs=0,checks=0;
 await withSkillFiles(store,selected,async(root,documents)=>{
  path=join(root,id,name);
  const instance=issueSkills(root,documents,selected,async()=>{checks++;return join(dir,'logs');},
   async(request,passed)=>{
    runs++;
    assert.equal(signal,passed);
    assert.deepEqual(request,{root:join(root,id),name,args,logs:join(dir,'logs')});
    assert.equal(await readFile(path,'utf8'),'print(1)');
    assert.deepEqual(await readFile(join(request.root,'assets/x.bin')),Buffer.from([1,2,3]));
    return {ok:true,output:'checked'};
   });
  assert.deepEqual(instance.references.map(f=>f.name),[name,'other/b.py']);
  assert.ok(instance.contains(dir,path));
  assert.ok(!instance.contains(dir,root+'-outside'));
  assert.doesNotMatch(instance.prompt(),/skill_script|AP8=|AQID|new.py|print\(/);
  assert.ok(instance.script);
  for(const denied of [{name:'other/b.py'},{name:'scripts/new.py'},{name:'scripts/b.py'},{id:'code-review-skill'}]){
   await assert.rejects(instance.script({name,id,args,...denied},signal));
  }
  assert.equal((await instance.script({id,name,args},signal)).output,'checked');
 });
 assert.equal(runs,1);
 assert.equal(checks,1);
 await assert.rejects(readFile(path),{code:'ENOENT'});
});

test('即使内置检视 Skill 包含脚本，问题单和 MR 也不获得调用它的权限',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ops-issue-review-'));
 const store=new TaskStore(join(dir,'db'));
 t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
 const selected=resolveSkills(store,'mr','');
 const controller=new AbortController();
 let path='';
 await assert.rejects(withSkillFiles(store,selected,async(root,documents)=>{
  path=join(root,'code-review-skill','SKILL.md');
  const pkg=issueSkills(root,documents,selected,undefined);
  assert.equal(pkg.script,undefined);
  controller.abort();
  controller.signal.throwIfAborted();
 },controller.signal),{name:'AbortError'});
 await assert.rejects(readFile(path),{code:'ENOENT'});
});
