import assert from 'node:assert/strict';
import test from 'node:test';
import {piStream,type PiActivity} from '../src/modules/issues/fix-pi.js';
import {endTool,startTool} from '../src/modules/issues/fix-pi-tools.js';

function fixture(){
 const events:PiActivity[]=[];
 const stream=piStream(event=>events.push(event));
 const send=(event:unknown)=>stream.line(JSON.stringify(event));
 function run(toolName:string,args:unknown,text:string,details:unknown={},isError=false){
  const call={toolName,toolCallId:'private-call'};
  send({...call,type:'tool_execution_start',args});
  send({...call,type:'tool_execution_end',isError,durationMs:9.6,result:{content:[{type:'text',text}],details}});
  const start=events.at(-2)!,end=events.at(-1)!;
  assert.equal(start.kind,'text');
  assert.equal(end.kind,'tool');
  assert.equal(end.tool,toolName);
  assert.match(end.body,/10 ms$/);
  return {start,end};
 }
 return {run,events,send};
}

test('读取进度区分请求范围和实际返回的行，不计续读提示或把上限当作行数',()=>{
 const {run,events}=fixture();
 const args={path:'src/core/Panel.vue',offset:68,limit:30};
 const {start,end}=run('read',args,'private-one\r\nprivate-two\r\n');
 assert.match(start.body,/Panel\.vue.*第 68 行.*最多 30 行/);
 assert.equal(end.title,'读取 Panel.vue');
 assert.match(end.body,/第 68–69 行 · 2 行/);
 const partial=run('read',args,'private-one\nprivate-two\n\n[Showing lines 68-69 of 123 (50.0KB limit). Use offset=70 to continue.]',
  {truncation:{truncated:true,outputLines:2}});
 assert.match(partial.end.body,/第 68–69 行 · 2 行 · 达到读取上限，可从第 70 行继续/);
 assert.match(run('read',args,'private-one\n\n[12 more lines in file. Use offset=69 to continue.]').end.body,/第 68 行 · 1 行/);
 assert.doesNotMatch(run('read',args,'private-one\n\n[12 more lines in file. Use offset=900 to continue.]').end.body,/900|第 68–/);
 assert.match(run('read',args,'private-error',{},true).end.body,/未成功/);
 assert.doesNotMatch(JSON.stringify(events),/private|src|core|123|50\.0KB/);
});

test('按请求分段读取时文件仍有后文，也只显示本次返回的范围、行数和耗时',()=>{
 const {run}=fixture();
 for(const [offset,limit] of [[1600,130],[1890,120]] as const){
  const next=offset+limit;
  const text='private-row\r\n'.repeat(limit)+'\r\n[25 more lines in file. Use offset='+next+' to continue.]\r\n';
  const {end}=run('read',{path:'src/routes.yaml',offset,limit},text);
  assert.equal(end.body,'已读取 routes.yaml · 第 '+offset+'–'+(next-1)+' 行 · '+limit+' 行 · 10 ms');
 }
});

test('达到读取上限时仅给出经行数和偏移核对的续读位置，不跳过不完整的末行',()=>{
 const {run,events}=fixture();
 const args={path:'src/routes.yaml',offset:1600,limit:130};
 const rows=Array.from({length:72},()=>'private-row').join('\n');
 const footer='\n\n[Showing lines 1600-1671 of 3000. Use offset=1672 to continue.]';
 const read=(suffix:string,truncation?:unknown)=>run('read',args,rows+suffix,{truncation}).end.body;
 assert.match(read(footer),/第 1600–1671 行 · 72 行 · 达到读取上限，可从第 1672 行继续 · 10 ms$/);
 assert.match(read('',{truncated:true,outputLines:72}),/达到读取上限 · 10 ms$/);
 assert.doesNotMatch(read(footer.replace('1672','1900'),{truncated:true}),/可从|1900/);
 assert.doesNotMatch(read(footer.replace('3000','1671')),/可从|1672/);
 assert.doesNotMatch(read(footer,{truncated:true,outputLines:71}),/可从|1672/);
 assert.doesNotMatch(read(footer,{truncated:true,lastLinePartial:true}),/可从|1672/);
 assert.match(read('',{firstLineExceedsLimit:true}),/首行超出读取上限 · 10 ms$/);
 assert.doesNotMatch(JSON.stringify(events),/private|src|offset=|3000|结果已截断/);
});

test('只把实际读取成功的安全文件名和范围交给阶段发现核对',()=>{
 const ranges:[string,number,number][]=[];
 function read(path:string,text:string,isError=false,truncation:unknown={}){
  const start=startTool('read','读取相关代码',{path,offset:10,limit:40});
  const result={content:[{type:'text',text}],details:{truncation}};
  endTool(start,'读取相关代码',{isError,result},(...range)=>ranges.push(range));
 }
 read('repo/src/Main.java','one\ntwo\n\n[Showing lines 10-11 of 90. Use offset=12 to continue.]\n');
 read('repo/src/Main.java','error',true);
 read('repo/src/Main.java','one\ntwo\n\n[Showing lines 10-11 of 2. Use offset=12 to continue.]');
 read('repo/src/Main.java','one\ntwo\n\n[90 more lines in file. Use offset=50 to continue.]');
 read('repo/src/Main.java','one\ntwo',false,{outputLines:99,truncated:true});
 read('repo/src/Main.java','one',false,{lastLinePartial:true});
 read('repo/src/Secret.java','private-code');
 read('/home/user/Unknown.java','private-code');
 assert.deepEqual(ranges,[['Main.java',10,11]]);
});

test('搜索只显示可见文件的匹配行，去重并排除上下文、隐藏文件和截断提示',()=>{
 const {run,events}=fixture();
 const args={path:'repo/src',glob:'**/*.java',pattern:'private-keyword',context:1};
 const {start,end}=run('grep',args,[
  'repo/src/A.java-6- private-context','repo/src/A.java:7: private-hit','repo/src/A.java:7: private-duplicate',
  'repo/src/A.java:8: private-hit','repo/tests/ATest.java:22: private-hit','../../Hidden.java:2: private-result',
  'D:\\Work\\Hidden.java:4: private-hit','/home/Hidden.java:6: private-hit','repo/Token.java:3: private-hit',
  'repo/.git/Hidden.java:8: private-hit','[100 matches limit reached. Use limit=200 for more.]'
 ].join('\n'),{matchLimitReached:100});
 assert.match(start.body,/指定范围.*\.java 文件/);
 assert.equal(end.title,'匹配到 3 行');
 assert.match(end.body,/A\.java:7、A\.java:8、ATest\.java:22.*2 个文件.*测试相关 1 个文件.*截断/);
 assert.match(run('grep',args,'No matches found').end.body,/未命中/);
 assert.doesNotMatch(run('grep',args,'private-unrecognized').end.body,/未命中|匹配到/);
 assert.doesNotMatch(JSON.stringify(events),/private|repo|src|Hidden|Token|home|Work|100|200/);
});

test('目录和文件检索展示有限的文件样例，不回显目录名、模式、敏感路径或原始内容',()=>{
 const {run,events}=fixture();
 const list=run('ls',{path:'repo/src'},'internal/\ncore/\n.git/\nPanel.vue\n.env\npassword.json');
 assert.equal(list.end.title,'找到 2 个目录、1 个文件');
 assert.match(list.end.body,/Panel\.vue/);
 const files=run('find',{pattern:'**/*Test.java'},'repo/ATest.java\nrepo/BTest.java\nrepo/ATest.java\n../Hidden.java');
 assert.match(files.start.title,/测试文件/);
 assert.equal(files.end.title,'找到 2 个文件');
 assert.match(files.end.body,/ATest\.java、BTest\.java/);
 assert.match(run('find',{},'No files found matching pattern').end.body,/未找到/);
 assert.match(run('ls',{},'(empty directory)').end.body,/目录为空/);
 assert.doesNotMatch(JSON.stringify(events),/private|repo|src|internal|core|\.git|\.env|password|Hidden|\*/);
});

test('经验查询仅显示新增片段数量和受控状态，失败的工具不解析结果',()=>{
 const {run,events}=fixture(),args={query:'private-keyword'};
 const search=(message:string,refs:unknown[]=[],error=false)=>run('experience_search',args,JSON.stringify({message,refs}),{},error).end;
 const refs=[{name:'private-title',excerpt:'private-content',service:'private-service',location:'private-location'}];
 assert.match(search('private-message',refs).body,/新增 1 条/);
 assert.match(search('当前版本暂无其他匹配的问题解决经验。').body,/没有新的匹配/);
 assert.match(search('已达到本次补查次数上限。').body,/上限/);
 assert.match(run('experience_search',args,'本次补充检索不可用，请依据已有证据继续分析。').end.body,/不可用/);
 assert.match(search('private-message',refs,true).body,/未成功/);
 assert.doesNotMatch(JSON.stringify(events),/private/);
});

test('未配对、异常格式或超长的工具返回只用通用摘要',()=>{
 const {send,run,events}=fixture();
 const call={toolName:'grep',toolCallId:'private-id'};
 const hit={type:'text',text:'repo/Hidden.java:8: private-code'};
 const end={...call,type:'tool_execution_end',result:{content:[hit]}};
 send(end);
 send({...call,type:'tool_execution_start',args:{path:'repo/A.java'}});
 send({...end,result:{content:[hit,{type:'image',data:'private-image'}]}});
 run('grep',{},hit.text+'\n'+'x'.repeat(140000));
 assert.doesNotMatch(JSON.stringify(events),/Hidden|private|repo|匹配到/);
});

test('工具摘要不展示包含地址或个人号码的文件名',()=>{
 const {run,events}=fixture();
 const names=['13800000000.json','User_13800000000.java','10.12.40.1.conf','138-0000-0000.md','１３８００００００００.txt'];
 for(const path of names)run('read',{path},'unused');
 for(const tool of ['find','ls','grep'])run(tool,{},names.map(n=>tool==='grep'?n+':7: unused':n).join('\n'));
 for(const name of names)assert.ok(!JSON.stringify(events).includes(name));
});
