import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {applyReview,reviewCode} from '../src/modules/issues/fix-code.js';
import {FixError} from '../src/modules/issues/fix-log.js';
import {normalizeResource,ResourceError,validateResource} from '../src/modules/issues/fix-resources.js';

const en='service/src/main/resources/i18n/helpResource_en_US.properties';
const zh=en.replace('en_US','zh_CN');
const json='website/src/locales/en-US.json';
const key='help.suggestion.guide.text=';

test('国际化英文值允许末尾冒号，中文资源识别 Unicode 转义并允许新增键与文件',()=>{
 const before=key+'To diagnose the problem, follow these steps';
 const after=key+'Follow these steps to check the connection:';
 assert.equal(validateResource(en,before,after),true);
 assert.equal(validateResource('src/main/resources/messages_en_US.properties',before,after),true);
 assert.throws(()=>validateResource(en,'\uFEFF'+before,after),/编码/);
 const encoded=key+String.raw`\u73B0\u573A\u6392\u67E5\uFF1A`;
 assert.equal(validateResource(zh,'',encoded),true);
 assert.equal(validateResource(zh,encoded,encoded+'\nother=ok'),true);
 assert.throws(()=>validateResource(zh,encoded,key+'现场排查：'),/Unicode/);
 assert.equal(validateResource(zh,key+'现场',key+'现场排查：'),true);
 assert.equal(validateResource(json,'','{"new":"{0}"}'),true);
});

test('properties 按逻辑行解析转义键、注释、续行和占位符，允许占位符换序',()=>{
 const before='  # comment\\\r\n!note\r\nkey\\:a\\ b : {0}\\\r\n  %1$s {0}\r\n';
 const after='key\\u003aa\\ b={0} {0} %1$s:';
 assert.equal(validateResource(en,before,after),true);
 assert.equal(validateResource('src/main/resources/messages_en_US.properties',before,after),true);
 assert.throws(()=>validateResource(en,'\uFEFF'+before,after),/编码/);
 assert.throws(()=>validateResource(en,before,after.replace('%1$s','%s')),/占位符/);
 assert.throws(()=>validateResource(en,before,after.replace('{0}','')),/占位符/);
 assert.throws(()=>validateResource(en,'a=1','b=1'),/键/);
 assert.throws(()=>validateResource(en,'a=1','a=2\n\\u0061=3'),/重复键/);
 for(const invalid of ['\\u123','\\u12xz','\\uD800','bad\\','\uFFFD','\0'])
  assert.throws(()=>validateResource(en,'','key='+invalid),FixError);
 assert.equal(validateResource(en,'','key=\\\\u123'),true);
});

test('嵌套翻译 JSON 校验原键层级、占位符、重复键和转义，报错不包含资源内容',()=>{
 const before=JSON.stringify({a:{b:['{{name}} {0} ${count}']},'a/b':'标题'});
 const ok=JSON.stringify({a:{b:['${count} {{name}} {0}'],'more':'ok'},'a/b':'"quote":'});
 assert.equal(validateResource(json,before,ok),true);
 for(const invalid of [
  ok.replace('{0}','private-token'),ok.replace('{{name}}','private-token'),ok.replace('${count}','private-token'),
  '{"private-token":1}','{"private-token":"\\x45"}','{"private-token":"\\udc00"}',
  '{"private-token":1,"private-token":2}','{"private-token":'
 ])assert.throws(()=>validateResource(json,before,invalid),error=>error instanceof FixError&&!error.message.includes('private-token'));
 assert.throws(()=>validateResource(json,'','{"k":1,"\\u006b":2}'),/重复键/);
 assert.throws(()=>validateResource(json,'{"a":{"b":"no"}}','{"a/b":"no"}'),/键/);
 assert.equal(validateResource(json,'','{"ok":"\\uD83D\\uDE03"}'),true);
});

test('普通配置、脚本和其他文本不套用翻译键约束',()=>{
 for(const path of ['service/src/main/resources/application.properties','service/src/main/resources/config.json',
  'webpack.config.json','src/i18n.ts','i18n/index.js','docs/readme.md','.env','build.xml','config/app.json','config/labels.json','fixtures/messages.json'])
  assert.equal(validateResource(path,'key=old','other=new'),false);
});

test('原有纯 ASCII 转义资源仅转换非 ASCII 字符，保留 BOM、换行、既有转义与占位符',()=>{
 const before='\uFEFFhint=\\u6709\\u6548{0}\r\n';
 const proposed=before+'# 说明\r\nnew=\\u004a：过期😃\\\\中\r\n';
 const expected=before+'# \\u8BF4\\u660E\r\nnew=\\u004a\\uFF1A\\u8FC7\\u671F\\uD83D\\uDE03\\\\\\u4E2D\r\n';
 for(const path of [zh,'messages.properties','src\\main\\resources\\messages_zh_CN.properties']){
  assert.throws(()=>validateResource(path,before,proposed),/Unicode/);
  const normalized=normalizeResource(path,before,proposed);
  assert.equal(normalized,expected);
  assert.equal(normalizeResource(path,before,normalized),expected);
  assert.equal(validateResource(path,before,normalized),true);
  const broken=normalizeResource(path,before,'\uFEFFhint=过期\r\n');
  assert.throws(()=>validateResource(path,before,broken),/占位符/);
 }
});

test('不自动改动新资源、非目标资源、混合编码、字面量反斜杠、歧义转义及损坏字符',()=>{
 const before='hint=\\u0041',after='hint=新';
 for(const path of ['config/application.properties','i18n/zh.ts',json])
  assert.equal(normalizeResource(path,before,after),after);
 for(const original of ['','hint=old',before+'文','hint=\\\\u0041','\uFEFF'+before])
  assert.equal(normalizeResource(zh,original,after),after);
 for(const proposed of [after+'\\字',after+'\\\\\\字',after+'\uFFFD',after+'\uD800',after+'\uFEFF','\uFEFF'+after]){
  assert.equal(normalizeResource(zh,before,proposed),proposed);
  assert.throws(()=>validateResource(zh,before,proposed),ResourceError);
 }
});

test('properties 键、占位符与非法转义错误区分原文件和新文件行，资源键不进入诊断',()=>{
 const before='# private\r\nprivate\\:token={0}\\\r\n  {1}\r\nother=ok';
 const positions=(line?:number,beforeLine?:number)=>(error:unknown)=>error instanceof ResourceError&&
  error.key==='private:token'&&error.line===line&&error.beforeLine===beforeLine&&
  !error.message.includes('private')&&!JSON.stringify(error).includes('private');
 assert.throws(()=>validateResource(zh,before,'other=ok'),positions(undefined,2));
 assert.throws(()=>validateResource(zh,before,'\n'+before.replace('{1}','')),positions(3,2));
 assert.throws(()=>validateResource(zh,before,before+'\nprivate\\u003atoken=ok'),positions(5));
 assert.throws(()=>validateResource(zh,before,before.replace('{1}','\\uXYZ')),positions(2));
 assert.throws(()=>validateResource(zh,'a=one\na=two','a=two'),error=>error instanceof FixError&&!(error instanceof ResourceError));
});

test('JSON 定位区分嵌套键、数组下标及同名键，拒绝将原始 JSON 或错误内容写入诊断',()=>{
 const before='{\r\n"a/b": [{"~":false},\r\n {"~":"{0}"}],\r\n"~":null}';
 const at=(line?:number,beforeLine?:number)=>(error:unknown)=>error instanceof ResourceError&&
  error.key==='/a~1b/1/~0'&&error.line===line&&error.beforeLine===beforeLine;
 assert.throws(()=>validateResource(json,before,before.replace('{"~":"{0}"}','{}')),at(undefined,3));
 assert.throws(()=>validateResource(json,before,before.replace('"{0}"','\n"x"')),at(4,3));
 assert.throws(()=>validateResource(json,before,before.replace('"{0}"','"{0}",\n"\\u007e":true')),at(4));
 assert.throws(()=>validateResource(json,before,'{\n"private":]'),error=>error instanceof ResourceError&&
  !error.message.includes('private')&&!JSON.stringify(error).includes('private'));
 const nested='['.repeat(10000)+'"{0}"'+']'.repeat(10000);
 assert.throws(()=>validateResource(json,nested,nested.replace('{0}','')),/占位符/);
});

test('只读分析本地保留 Unicode 转义，差异、签名和审批写入一致，不增加 Agent 请求',async t=>{
 const root=await mkdtemp(join(tmpdir(),'resource-escape-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const path='messages_zh_CN.properties',file=join(root,path),before='hint=\\u6709\\u6548 {0}';
 const original='\uFEFF# keep\r\n'+before+'\r\nother=ok\r\n';
 await writeFile(file,original);
 const propose=(after:string)=>JSON.stringify({cause:'授权已过期',solution:'调整提示',edits:[{path,before,after}]});
 const escaped='hint=\\u5DF2\\u8FC7\\u671F\\uFF1A{0}';
 let calls=0;
 const review=await reviewCode(root,async()=>{calls++;return propose('hint=已过期：{0}');},'');
 assert.deepEqual([calls,review.attempts,review.escaped,review.automatic],[1,0,1,false]);
 assert.deepEqual(review.detail.files[0]?.hunks[0]?.lines,['-'+before,'+'+escaped]);
 assert.equal(review.draft.proposal.edits[0]?.after,escaped);
 const explicit=await reviewCode(root,async()=>propose(escaped),'');
 assert.deepEqual(review.draft,explicit.draft);
 const tampered=structuredClone(review.draft);
 tampered.proposal.edits[0]!.after='hint=changed {0}';
 await assert.rejects(applyReview(root,tampered),/已变化/);
 assert.equal(await readFile(file,'utf8'),original);
 await applyReview(root,review.draft);
 assert.equal(await readFile(file,'utf8'),original.replace(before,escaped));
});

test('同一资源有多处修改时按前后行号定位丢失键和占位符，只纠正出错片段',async t=>{
 const root=await mkdtemp(join(tmpdir(),'resource-correct-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const path='messages.properties',file=join(root,path);
 const before='must.stay={0}\nother=ok',fixed='must.stay={0}\nother=changed';
 const original='note=old\ntitle=keep\n'+before+'\n';
 const first={path,before:'note=old',after:'note=first\nadded=not-for-retry'};
 for(const after of ['other=changed','must.stay=broken\nother=changed']){
  await writeFile(file,original);
  const proposal={cause:'文案不准确',solution:'修正提示',edits:[first,{path,before,after}]};
  let calls=0;
  const review=await reviewCode(root,async(_args,_label,_cwd,input)=>{
   if(++calls===1)return JSON.stringify(proposal);
   assert.match(input??'',/must\.stay/);
   assert.match(input??'',after.includes('broken')?/占位符/:/缺少原有键/);
   assert.doesNotMatch(input??'',/not-for-retry|private-context/);
   return JSON.stringify({index:2,before,after:fixed});
  },'private-context');
  assert.deepEqual([calls,review.attempts,review.escaped,review.automatic],[2,1,0,false]);
  assert.deepEqual(review.draft.proposal.edits,[first,{path,before,after:fixed}]);
  assert.equal(await readFile(file,'utf8'),original);
  await applyReview(root,review.draft);
  assert.equal(await readFile(file,'utf8'),original.replace(first.before,first.after).replace(before,fixed));
 }
});
