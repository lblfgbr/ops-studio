import assert from 'node:assert/strict';
import test from 'node:test';
import {designDiff} from '../src/modules/issues/fix-design-diff.js';

function single(path:string,original:string,content:string){
 const files=new Map([[path,{original,content,fresh:!original}]]);
 return designDiff(files,[{path,before:original,after:content}])[0]!;
}

test('深层目录和版本号保留仓库相对路径及代码差异，敏感内容仍隐藏',()=>{
 const root='src/main/java/com/example/container/operations/report/service/impl/';
 for(const path of [root+'ContainerReportServiceImpl.java','website/src/releases/1.2.3.4/index.ts']){
  const file=single(path,'return 1;','return 2;');
  assert.equal(file.path,path);
  assert.equal(file.redacted,undefined);
  assert.deepEqual(file.hunks[0]?.lines,['-return 1;','+return 2;']);
 }
 const key=single(root+'private.key','private-old','private-new');
 assert.equal(key.path,root+'private.key');
 assert.equal(key.redacted,true);
 assert.deepEqual(key.hunks,[]);
 const config=single(root+'Config.java','int retries = 1;','String password = "private-new";');
 assert.equal(config.path,root+'Config.java');
 assert.deepEqual(config.hunks[0]?.lines,['-int retries = 1;','+[已脱敏]']);
});

test('按最终文件生成行级差异，跟踪乱序、跨文件和多次修改同一片段的方案序号',()=>{
 const path='src/Count.java',unit='src/test/java/CountTest.java';
 const original='class Count {\r\n  int one = 1;\r\n  void keep(){}\r\n  int two = 2;\r\n}';
 const content='class Count {\r\n  int one = 10;\r\n  int count;\r\n  void keep(){}\r\n  int two = 20;\r\n}';
 const files=new Map([
  [path,{original,content,fresh:false}],
  [unit,{original:'',content:'class CountTest {}\n',fresh:true}]
 ]);
 const edits=[{path:'./'+path,before:'two = 2',after:'two = 20'},
  {path:unit,before:'',after:'class CountTest {}\n'},
  {path:'src\\Count.java',before:'one = 1;',after:'one = 9;\n  int count;'},
  {path,before:'one = 9',after:'one = 10'}];
 const data=designDiff(files,edits);
 assert.deepEqual(data,[
  {path,kind:'code',fresh:false,hunks:[
   {oldStart:2,newStart:2,lines:['-  int one = 1;','+  int one = 10;','+  int count;'],edits:[3,4]},
   {oldStart:4,newStart:5,lines:['-  int two = 2;','+  int two = 20;'],edits:[1]}
  ]},
  {path:unit,kind:'test',fresh:true,hunks:[{oldStart:1,newStart:1,lines:['+class CountTest {}'],edits:[2]}]}
 ]);
 assert.equal(files.get(path)!.original,original);
 assert.doesNotMatch(JSON.stringify(data),/one = 9|keep\(/);
});

test('同一替换中的多处变更独立定位，不对外提供未修改的上下文，支持删除和新增',()=>{
 const doc=single('docs/manual.md','表头\n删除\n保留\n脚注\n','表头\n保留\n新增\n脚注\n');
 assert.equal(doc.kind,'doc');
 assert.deepEqual(doc.hunks,[
  {oldStart:2,newStart:2,lines:['-删除'],edits:[1]},
  {oldStart:4,newStart:3,lines:['+新增'],edits:[1]}
 ]);
 assert.deepEqual(single('version.txt','old','').hunks[0]?.lines,['-old']);
 const unverified=designDiff(new Map([['a.js',{fresh:false,original:'1',content:'2'}]]),
  [{path:'a.js',before:'1',after:'incorrect'}]);
 assert.equal(unverified[0]?.truncated,true);
 assert.deepEqual(unverified[0]?.hunks,[]);
});

test('整份敏感文件、跨行私钥和凭据不会出现在差异中，普通文件的可疑行整行隐藏',()=>{
 for(const path of ['.env.production','.npmrc','config/private.key','.ssh/config','secrets/staging.yaml','credentials.json']){
  const result=single(path,'private-old','private-new');
  assert.equal(result.redacted,true,path);
  assert.deepEqual(result.hunks,[]);
 }
 for(const text of ['-----BEGIN PRIVATE KEY-----\nvalue\n-----END PRIVATE KEY-----','password: |\n  value','password: |-\n  value','token: >-\n  value','secret: [\n value\n]','const password = `text\nvalue`;','name: APP_TOKEN\nvalue: hidden','kind: Secret\ndata:\n  value: opaque']){
  const result=single('config.txt',text,text.replace('value','another'));
  assert.equal(result.redacted,true);
  assert.deepEqual(result.hunks,[]);
 }
 const result=single('settings.js','const apiKey = "old-value";','const id = 2;\nconst clientSecret = "hidden";\n// https://example.invalid/token?q=redacted\n// /home/demo/record');
 assert.equal(result.redacted,true);
 assert.deepEqual(result.hunks[0]?.lines,['-[已脱敏]','+const id = 2;','+[已脱敏]','+[已脱敏]','+[已脱敏]']);
});

test('限制长行、文件大小、行对齐开销及整份方案的预览预算，不截取超长行的前半段',()=>{
 const one=single('x.txt','','extremely-long'+'x'.repeat(601));
 assert.equal(one.truncated,true);
 assert.deepEqual(one.hunks[0]?.lines,['+[长行已省略]']);
 for(const [original,content] of [['','x'.repeat(2000001)],['left\n'.repeat(1000),'right\n'.repeat(1000)]] as const){
  const result=single('a.md',original,content);
  assert.equal(result.truncated,true);
  assert.deepEqual(result.hunks,[]);
 }
 const both=single('latest.ts','remove();\n'.repeat(130),'add();\n'.repeat(80));
 assert.equal(both.kind,'code');
 assert.equal(both.hunks[0]?.truncated,true);
 assert.equal(both.hunks[0]?.lines.length,100);
 assert.equal(both.hunks[0]?.lines[0],'-remove();');
 assert.equal(both.hunks[0]?.lines.at(-1),'+add();');
 const files=new Map(Array.from({length:20},(_,i)=>['test'+i+'.js',{original:'',content:'call();\n'.repeat(120),fresh:true}]));
 const data=designDiff(files,Array.from(files,([path,file])=>({path,before:'',after:file.content})));
 assert.equal(data.length,20);
 assert.ok(data.every(f=>f.truncated));
 assert.equal(data.flatMap(f=>f.hunks.flatMap(h=>h.lines)).length,900);
});
