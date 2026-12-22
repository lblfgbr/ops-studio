import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runProcess,type ProcessResult} from '../src/infrastructure/process.js';
import type {Execute} from '../src/modules/issues/fix-code.js';
import {pushRepairBranch} from '../src/modules/issues/fix-mr-create.js';

const source='release/27A_w00000001_DTS10001',ref='refs/heads/'+source;

async function fixture(t:TestContext){
 const root=await mkdtemp(join(tmpdir(),'issue-retry-push-')),dir=join(root,'work'),origin=join(root,'remote.git');
 t.after(()=>rm(root,{recursive:true,force:true}));
 const command=(cwd:string,args:string[])=>runProcess(['git','-c','protocol.allow=never','-c','protocol.file.allow=always',...args],cwd,10000);
 async function git(cwd:string,...args:string[]){
  const result=await command(cwd,args);
  assert.equal(result.exitCode,0,result.output);
  return result.output.trim();
 }
 await git(root,'init','--bare',origin);
 await git(root,'init','-b',source,dir);
 await git(dir,'remote','add','origin',origin);
 await git(dir,'config','user.email','test@example.com');
 await git(dir,'config','user.name','test');
 await git(dir,'commit','--allow-empty','-m','base');
 const base=await git(dir,'rev-parse','HEAD');
 await git(dir,'commit','--allow-empty','-m','repair');
 const sha=await git(dir,'rev-parse','HEAD');
 const pushes:ProcessResult[]=[];
 const run:Execute=async args=>{
  assert.equal(args[0],'git');
  assert.ok(args.includes('push')&&args.includes('origin'));
  const result=await command(dir,args.slice(1));
  pushes.push(result);
  if(result.exitCode!==0)throw Error('git push failed');
  return result.output.trim();
 };
 const push=()=>pushRepairBranch({sha,source},run);
 const seed=(commit:string)=>git(dir,'push','origin',commit+':'+ref);
 const refs=()=>git(origin,'for-each-ref','--format=%(objectname) %(refname)');
 return {dir,git,sha,base,push,pushes,seed,refs};
}

test('手动重建只新建指定提交的修复分支，开启 push.followTags 时也不上传附注标签',async t=>{
 const {dir,git,sha,push,pushes,refs}=await fixture(t);
 await git(dir,'tag','-a','private-tag','-m','local only');
 await git(dir,'config','push.followTags','true');
 await push();
 assert.equal(pushes.length,1);
 assert.equal(await refs(),sha+' '+ref);
});

test('其他人抢先推送同一提交，Git 返回成功且标为已同步时不能认领分支',async t=>{
 const {sha,push,pushes,seed,refs}=await fixture(t);
 await seed(sha);
 await assert.rejects(push());
 assert.deepEqual(pushes.map(p=>p.exitCode),[0]);
 assert.match(pushes[0]!.output,/^=\t/m);
 assert.equal(await refs(),sha+' '+ref);
});

test('其他人抢先创建修复分支时即使可以快进也不得更新或重复推送',async t=>{
 const {base,push,pushes,seed,refs}=await fixture(t);
 await seed(base);
 await assert.rejects(push());
 assert.equal(pushes.length,1);
 assert.notEqual(pushes[0]!.exitCode,0);
 assert.equal(await refs(),base+' '+ref);
});
