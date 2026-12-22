import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {link,mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {TaskStore} from '../src/platform/store.js';
import {defaultCompileCommand} from '../src/modules/autout/compile-command.js';
import type {Execute} from '../src/modules/issues/fix-code.js';
import {compileDefaults,compileService,saveServiceCommand,serviceCommand,serviceCommandSnapshot,validateServiceCommand} from '../src/modules/issues/fix-compile.js';
import {FixError} from '../src/modules/issues/fix-log.js';

const build='{"scripts":{"build":"vite build"}}';
async function fixture(t:TestContext){
 const dir=await mkdtemp(join(tmpdir(),'issue-compile-')),store=new TaskStore(':memory:');
 t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
 async function file(path:string,body=''){
  const target=join(dir,path);
  await mkdir(dirname(target),{recursive:true});
  await writeFile(target,body);
 }
 const calls:{args:string[];cwd:string|undefined}[]=[];
 const run:Execute=async(args,_label,cwd)=>{calls.push({args,cwd});return '';};
 const compile=(files:string[]=[],execute=run)=>compileService(dir,'MyService',store,execute,files);
 const defaults=(files:string[]=[])=>compileDefaults(dir,'MyService',store,files);
 return {dir,store,file,calls,run,compile,defaults};
}

test('默认命令预览只读且与实际编译顺序、工作目录和 UT 模块选择一致',async t=>{
 const {dir,store,file,calls,defaults,compile}=await fixture(t);
 const files=['website/src/Page.vue'];
 await file('package.json',build);
 assert.deepEqual(await defaults(files),[{dir:'.',command:'npm run build'}]);
 await file('website/package.json',build);
 assert.deepEqual(await defaults(files),[{dir:'website',command:'npm run build'}]);
 await file('website/pom.xml');
 const website={dir:'website',command:'mvn clean install'};
 assert.deepEqual(await defaults(files),[website]);
 await file('pom.xml');
 const baseline={dir:'.',command:defaultCompileCommand.join(' ').replace('-s .ci/settings.xml ','')};
 assert.deepEqual(await defaults(['tables.gs']),[baseline]);
 assert.deepEqual(await defaults(files),[baseline,website]);
 const inherited=defaultCompileCommand.join(' ')+' -pl core,web -am';
 store.putRecord('auto-ut-service-compile','myservice',{command:inherited});
 saveServiceCommand(store,'MyService','npm run build');
 assert.deepEqual(await defaults(files),[{dir:'.',command:baseline.command+' -pl core,web -am'},website]);
 await file('.ci/settings.xml');
 const preview=await defaults(files);
 assert.deepEqual(preview,[{dir:'.',command:inherited},website]);
 assert.deepEqual(calls,[]);
 assert.equal(serviceCommand(store,'MyService'),'npm run build');
 saveServiceCommand(store,'MyService','');
 await compile(files);
 assert.deepEqual(calls,preview.map(step=>({args:step.command.split(' '),cwd:join(dir,step.dir)})));
});

test('文档和建表脚本也必须编译服务，沿用 UT 治理的安全模块选择',async t=>{
 const {dir,file,store,calls,compile}=await fixture(t);
 await file('pom.xml');
 assert.equal(await compile(['docs/guide.md','tables.gs']),'服务编译通过');
 assert.deepEqual(calls[0],{cwd:dir,args:['mvn','-B','-ntp','-U','test-compile','-DskipTests','-Djacoco.skip=true']});
 await file('.ci/settings.xml');
 store.putRecord('auto-ut-service-compile','myservice',{command:defaultCompileCommand.join(' ')+' -pl core,web -am'});
 await compile();
 assert.deepEqual(calls[1],{cwd:dir,args:[...defaultCompileCommand,'-pl','core,web','-am']});
});

test('不信任已保存的编译命令，参数异常或含路径穿越时不执行',async t=>{
 const {file,store,calls,compile}=await fixture(t);
 await file('pom.xml');
 for(const command of [null,'npm run build',defaultCompileCommand.join(' ')+' -pl ../other',defaultCompileCommand.join(' ')+' -pl mod && secret']){
  store.putRecord('auto-ut-service-compile','myservice',{command});
  await assert.rejects(compile(),{message:'服务编译命令无效，请检查 UT 治理保存的模块配置'});
 }
 assert.deepEqual(calls,[]);
});

test('JS 使用 UT 治理的 website 构建命令，无需 npm build，不重复同一次验证已执行的构建',async t=>{
 const {dir,file,store,run,calls,compile}=await fixture(t);
 await file('website/pom.xml');
 assert.equal(await compile(['docs/change.md']),'前端编译通过');
 const buildStep={cwd:join(dir,'website'),args:['mvn','clean','install']};
 assert.deepEqual(calls,[buildStep]);
 await file('website/package.json','{"scripts":{"test":"jest"}}');
 const files=['website/src/feature.js'];
 assert.equal(await compileService(dir,'MyService',store,run,files,'',true),'前端编译通过');
 assert.deepEqual(calls,[buildStep]);
 await compile(files);
 assert.deepEqual(calls,[buildStep,buildStep]);
});

test('混合仓前端变更同时编译服务与前端，已有依赖时不重复安装',async t=>{
 const {dir,file,compile,calls}=await fixture(t);
 await file('pom.xml');
 await file('website/package.json',build);
 await mkdir(join(dir,'website','node_modules'));
 assert.equal(await compile(['src/Logic.java']),'服务编译通过');
 assert.equal(await compile(['website/src/Page.vue']),'服务和前端编译通过');
 assert.deepEqual(calls.map(row=>row.args[0]),['mvn','mvn','npm']);
 assert.deepEqual(calls[2],{cwd:join(dir,'website'),args:['npm','run','build']});
});

test('无 website POM 时 npm 项目仍须安装依赖并构建，不能因前置测试通过而豁免',async t=>{
 const {dir,file,store,run,calls}=await fixture(t);
 await file('website/package.json',build);
 await compileService(dir,'MyService',store,run,[],'',true);
 assert.deepEqual(calls.map(row=>row.args),[
  ['npm','install','--force','--ignore-engines','--package-lock=false'],
  ['npm','run','build']
 ]);
 assert.ok(calls.every(row=>row.cwd===join(dir,'website')));
});

test('根目录前端入口缺失、清单无效或只有测试脚本时阻止发布',async t=>{
 const {dir,file,calls,compile}=await fixture(t);
 await assert.rejects(compile(),/未找到可用的编译入口/);
 for(const json of ['{','{"scripts":{"test":"jest"}}','{"scripts":{"build":" "}}']){
  await file('package.json',json);
  await assert.rejects(compile(),/缺少构建脚本/);
 }
 assert.deepEqual(calls,[]);
 await file('package.json',build);
 await mkdir(join(dir,'node_modules'));
 await assert.rejects(compile([],async args=>{
  assert.deepEqual(args,['npm','run','build']);
  throw new FixError('编译前端失败');
 }),/编译前端失败/);
});

test('拒绝链接重定向的构建目录和清单',async t=>{
 const {dir,file,calls,compile,defaults}=await fixture(t);
 await file('other/package.json',build);
 await symlink(join(dir,'other'),join(dir,'website'),'junction');
 await assert.rejects(defaults(),/链接/);
 await assert.rejects(compile(),/链接/);
 await file('pom.xml');
 await mkdir(join(dir,'.ci'));
 await link(join(dir,'other','package.json'),join(dir,'.ci','settings.xml'));
 await assert.rejects(defaults(['src/Logic.java']),/链接/);
 await assert.rejects(compile(['src/Logic.java']),/链接/);
 assert.deepEqual(calls,[]);
});

test('编译命令按服务隔离，清除后恢复 UT 治理原配置',async t=>{
 const {dir,file,store,calls,compile}=await fixture(t);
 const ut=[...defaultCompileCommand,'-pl','core','-am'];
 assert.equal(serviceCommand(store,'MyService'),'');
 store.putRecord('auto-ut-service-compile','myservice',{command:ut.join(' ')});
 assert.equal(serviceCommand(store,'MyService'),ut.join(' '));
 saveServiceCommand(store,'MyService','  mvn   clean install -DskipTests -pl "core,web" -am ');
 saveServiceCommand(store,'Other','npm run build');
 const expected='mvn clean install -DskipTests -pl core,web -am';
 assert.equal(serviceCommand(store,'MYSERVICE'),expected);
 assert.equal(serviceCommand(store,'other'),'npm run build');
 await file('pom.xml');
 await file('.ci/settings.xml');
 await file('website/package.json',build);
 await compile(['website/src/Page.vue']);
 assert.deepEqual(calls,[{cwd:dir,args:expected.split(' ')}]);
 saveServiceCommand(store,'MYSERVICE',' ');
 assert.equal(serviceCommand(store,'myservice'),ut.join(' '));
 await compile(['tables.gs']);
 assert.deepEqual(calls[1],{cwd:dir,args:ut});
 assert.equal(serviceCommand(store,'other'),'npm run build');
});

test('只接受白名单 Maven 目标、选项和 npm 构建脚本，非法配置不能覆盖旧值或执行',async t=>{
 const {store,file,compile,calls}=await fixture(t);
 for(const valid of [defaultCompileCommand.join(' '),'mvn compile','mvn -U clean package -Dmaven.test.skip=true','mvn install -pl src/main','npm run build'])
  assert.equal(validateServiceCommand(valid),valid);
 assert.equal(validateServiceCommand(' \t '),'');
 saveServiceCommand(store,'MyService','mvn compile');
 for(const command of [
  'mvn','mvn clean','mvn deploy','mvn exec:java','mvn package clean','mvn clean compile package',
  'mvn compile -am','mvn -pl ../other compile','mvn -pl a//b package','mvn -pl -other compile',
  'mvn -s other/settings.xml compile','mvn compile -f ../pom.xml','mvn compile -Dpassword=hidden',
  'mvn compile && bad','mvn compile | bad','mvn compile\nnpm run build','mvn compile\0',
  'npm run build;bad','npm run test','npm run build --prefix website','mvn compile'+' '.repeat(4096)
 ]){
  assert.throws(()=>saveServiceCommand(store,'MyService',command),FixError);
  assert.equal(serviceCommand(store,'MyService'),'mvn compile');
 }
 await file('pom.xml');
 store.putRecord('issue-service-compile','myservice',{command:'mvn compile && bad'});
 assert.throws(()=>serviceCommand(store,'MyService'),FixError);
 await assert.rejects(compile(),FixError);
 assert.deepEqual(calls,[]);
});

test('指定的编译命令仅在服务根目录执行，缺少对应入口和设置时禁止自动切换',async t=>{
 const {dir,store,file,calls,compile}=await fixture(t);
 await file('website/package.json',build);
 saveServiceCommand(store,'MyService',defaultCompileCommand.join(' '));
 await assert.rejects(compile(),/缺少 pom.xml/);
 await file('pom.xml');
 await assert.rejects(compile(),/缺少 .ci\/settings.xml/);
 saveServiceCommand(store,'MyService','npm run build');
 await assert.rejects(compile(),/缺少前端依赖清单/);
 assert.deepEqual(calls,[]);
 await file('package.json',build);
 await mkdir(join(dir,'node_modules'));
 assert.equal(await compile(),'前端编译通过');
 assert.deepEqual(calls,[{cwd:dir,args:['npm','run','build']}]);
});

test('一次编译只按确认时的快照执行，空串强制自动识别，后续重试可以换命令',async t=>{
 const {dir,store,file,calls,run,compile}=await fixture(t);
 await file('pom.xml');
 await file('.ci/settings.xml');
 store.putRecord('auto-ut-service-compile','myservice',{command:defaultCompileCommand.join(' ')+' -pl other'});
 saveServiceCommand(store,'MyService','mvn package');
 const snapshot=serviceCommand(store,'MyService');
 saveServiceCommand(store,'MyService','mvn compile');
 await compileService(dir,'MyService',store,run,[],snapshot);
 await compileService(dir,'MyService',store,run,[],'');
 await assert.rejects(compileService(dir,'MyService',store,run,[],'mvn package;bad'),FixError);
 await assert.rejects(compile([],async()=>{throw new FixError('编译服务失败');}),/编译服务失败/);
 await compile();
 assert.deepEqual(calls.map(row=>row.args),[['mvn','package'],defaultCompileCommand,['mvn','compile']]);
});

test('UT 继承命令的快照仍按默认方式识别设置与混合工程，显式保存同一命令时严格检查设置',async t=>{
 const {dir,file,store,run,calls}=await fixture(t);
 const files=['website/src/feature.js'];
 await file('pom.xml');
 await file('website/pom.xml');
 assert.deepEqual(serviceCommandSnapshot(store,'MyService'),{command:'',fromUt:false});
 const command=defaultCompileCommand.join(' ')+' -pl core -am';
 store.putRecord('auto-ut-service-compile','myservice',{command});
 const snapshot=serviceCommandSnapshot(store,'MyService');
 assert.deepEqual(snapshot,{command,fromUt:true});
 saveServiceCommand(store,'MyService',command);
 store.deleteRecord('auto-ut-service-compile','myservice');
 const custom=serviceCommandSnapshot(store,'MyService');
 assert.deepEqual(custom,{command,fromUt:false});
 await assert.rejects(compileService(dir,'MyService',store,run,files,custom.command,false,custom.fromUt),/缺少 .ci\/settings.xml/);
 await assert.rejects(compileService(dir,'MyService',store,run,files,'mvn package',false,true),/UT 治理/);
 await compileService(dir,'MyService',store,run,files,snapshot.command,false,snapshot.fromUt);
 const java={cwd:dir,args:command.replace('-s .ci/settings.xml ','').split(' ')};
 assert.deepEqual(calls,[java,{cwd:join(dir,'website'),args:['mvn','clean','install']}]);
 await compileService(dir,'MyService',store,run,files,snapshot.command,true,snapshot.fromUt);
 assert.deepEqual(calls.slice(2),[java]);
});
