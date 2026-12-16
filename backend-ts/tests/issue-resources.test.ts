import test from 'node:test';
import assert from 'node:assert/strict';
import {FixError} from '../src/modules/issues/fix-log.js';
import {validateResource} from '../src/modules/issues/fix-resources.js';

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
