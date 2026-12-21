import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {predict,type Prediction} from '../src/modules/issues/ai.js';
import {compile} from '../src/modules/issues/rules.js';

const text={active:true,model:'test',url:'https://text.example/v1/chat/completions'};
const providers={text,vision:{...text,model:'vision',images:true,docs:false}};
const cfg={text:true,vision:true,category:true,enabled:true,active:'',comments:false,mrs:false};
const ticket={id:'DTS10001',title:'归档任务缺少阶段日志，排障时无法判断哪个环节异常，建议补充记录',
 status:'',severity:'',feature:'',detail:'',solution:'',comments:'',projects:[],b:'',c:''};
const kb=compile(['### 1. 归档服务\n- **典型关键词**：归档任务']);
const business={业务:'归档服务',置信度:'中',判断依据:['标题：归档任务']};
const kind={分类:'易用性',置信度:'高',理由:'难以排障',分析依据:['标题：缺少阶段日志'],方案:'补充记录'};
const other={...kind,分类:'其它',理由:'初判原因'};
const run=(html?:string,module=false,previous?:Prediction)=>predict(ticket,cfg,kb,providers,'test',
 new AbortController().signal,{module,category:true},previous,html);

function mockModels(t:TestContext,answers:unknown[],imageAnswer='阶段二处理耗时 3 秒'){
 const downloads:string[]=[],requests:string[]=[],vision:string[]=[];
 const mock:typeof fetch=async(url,options)=>{
  if(!options?.body){
   downloads.push(String(url));
   assert.equal(options?.redirect,'manual');
   assert.equal(options?.headers,undefined);
   return String(url).endsWith('/bad')?new Response(null,{status:403}):new Response(Buffer.from('89504e470d0a1a0a','hex'));
  }
  const body=String(options.body),image=body.includes('image_url');
  (image?vision:requests).push(body);
  const answer=image?imageAnswer:answers.shift();
  const content=typeof answer==='string'?answer:JSON.stringify(answer);
  return Response.json({choices:[{message:{content}}]});
 };
 t.mock.method(globalThis,'fetch',mock);
 return {downloads,requests,vision};
}

test('分类读取最终回答并规范化列表和来源，保留方案及截图证据检查',async t=>{
 const result={...kind,分类:' 功能单 ',分析依据:['标题：归档异常',{来源:'截图分析',内容:'缺少日志'},{来源:'详情',证据:'归档结束'}],
  方案:[' 核对阶段记录 ','补充日志']};
 const reply='Assistant: <think>'+JSON.stringify(other)+'</think>\n```json\n'+JSON.stringify(result)+'\n```';
 const {requests}=mockModels(t,[reply,{...kind,分类:'其他'},kind]);
 const ai=await run();
 assert.equal(requests.length,1);
 assert.equal(ai.category?.result?.分类,'功能单');
 assert.equal(ai.category.result.方案,'核对阶段记录\n补充日志');
 assert.deepEqual(ai.category.result.分析依据,['标题：归档异常','截图分析：缺少日志','详情：归档结束']);
 assert.equal(ai.category.result.置信度,'低');
 assert.ok(ai.category.sources.includes('引用了未提供的截图'));
 assert.doesNotMatch(JSON.stringify(ai),/初判原因/);
 const reviewed=await run();
 assert.equal(requests.length,3);
 assert.match(requests[2]!,/独立复核/);
 assert.equal(reviewed.category?.result?.分类,'易用性');
});

test('分类和独立复核局部修正 JSON 分隔符及裸换行，不改写引文、转义字符和信息初判',async t=>{
 const quote='标题：缺少“阶段日志”，原文有 ,} 和 ,] 以及 "引号" 与 \\n';
 const reply='{"分类"："易用性"，"置信度":"高","理由":"难以排障","分析依据":['+JSON.stringify(quote)+',],'+
  '"方案":"补充日志\n记录\t阶段","信息初判":{"问题描述":{"状态":"清晰","说明":"标题已说明排障困难"}},}';
 const {requests}=mockModels(t,[reply,other,reply]);
 for(const total of [1,3]){
  const ai=await run();
  assert.equal(requests.length,total);
  const result=ai.category?.result;
  assert.equal(result?.分类,'易用性');
  assert.deepEqual(result.分析依据,[quote]);
  assert.equal(result.方案,'补充日志\n记录\t阶段');
  assert.equal(result.信息初判?.问题描述.状态,'清晰');
 }
 assert.match(requests[2]!,/独立复核/);
});

const compactAnswer=['【分类开始】','分类：易用性','置信度：高','理由：难以排障','依据一：标题：缺少阶段日志',
 '依据二：标题：建议补充记录','方案：补充记录','【分类结束】'].join('\n');
const brokenAnswer='{"分类":"功能单","理由":"引用"private-reply"失败"}';

test('分类语法错误或截断时仅用原单据纠正一次，短格式保留证据检查，也可接收完整 JSON',async t=>{
 const missingImage=compactAnswer.replace('标题：建议补充记录','截图：缺少记录');
 const {requests}=mockModels(t,[brokenAnswer,compactAnswer,'{"分类":"功能单"',missingImage,brokenAnswer,kind]);
 const corrected=await run();
 assert.equal(requests.length,2);
 const [first,retry]=requests.map(body=>JSON.parse(body).messages);
 assert.match(retry[0].content,/【分类开始】[\s\S]*【分类结束】/);
 assert.deepEqual(retry[1],first[1]);
 assert.ok(retry[1].content.includes(ticket.title));
 assert.doesNotMatch(requests[1]!+JSON.stringify(corrected),/private-reply/);
 const result=corrected.category?.result;
 assert.equal(result?.分类,'易用性');
 assert.equal(result.置信度,'高');
 assert.deepEqual(result.分析依据,['标题：缺少阶段日志','标题：建议补充记录']);
 assert.equal(result.方案,'补充记录');
 assert.ok(result.信息初判);
 const uncertain=await run();
 assert.equal(requests.length,4);
 assert.match(requests[3]!,/【分类开始】/);
 assert.equal(uncertain.category?.result?.置信度,'低');
 assert.ok(uncertain.category.sources.includes('引用了未提供的截图'));
 assert.equal((await run()).category?.result?.分类,'易用性');
 assert.equal(requests.length,6);
});

test('短格式仅在纠正时有效，拒绝缺行、不完整及冲突的回答和重复分类键',async t=>{
 const duplicate='{"\\u5206\\u7c7b":"性能单",'+JSON.stringify(kind).slice(1);
 const invalid=[compactAnswer.replace('依据二：标题：建议补充记录\n',''),compactAnswer.replace('【分类结束】',''),
  compactAnswer.replace('置信度：高','分类：性能单\n置信度：高'),JSON.stringify(kind)+'\n'+compactAnswer,duplicate];
 const {requests}=mockModels(t,[compactAnswer,kind,...invalid.flatMap(answer=>[brokenAnswer,answer])]);
 assert.equal((await run()).category?.result?.分类,'易用性');
 assert.equal(requests.length,2);
 for(const answer of invalid){
  const ai=await run();
  assert.equal(ai.category?.result,null,answer);
  assert.ok(ai.category.error);
  assert.doesNotMatch(ai.category.error,/private-reply/);
 }
 assert.equal(requests.length,2+2*invalid.length);
});

test('分类纠正只传安全的字段提示，不转发无效回答，也不采纳思考过程或冲突结论',async t=>{
 const bad={...kind,分析依据:[{来源:'标题',内容:'private-reply',其他:'不可接受'}]};
 const {requests}=mockModels(t,[bad,kind,'<think>'+JSON.stringify(kind),JSON.stringify(kind)+JSON.stringify(other)]);
 const ai=await run();
 assert.equal(ai.category?.result?.分类,'易用性');
 assert.equal(requests.length,2);
 assert.match(requests[1]!,/上次回答未通过校验.*分析依据.*字符串数组/);
 assert.doesNotMatch(requests[1]!,/private-reply/);
 const failed=await run();
 assert.equal(requests.length,4);
 assert.equal(failed.category?.result,null);
 assert.match(failed.category.error,/单个有效的 JSON 对象/);
});

test('拒绝只有思考内容或结尾另有截断分类的回答，截图编号仍按截图来源检查',async t=>{
 const answer=JSON.stringify(kind);
 const {requests}=mockModels(t,['Assistant: <think>'+answer+'</think>无法判断',answer+'</think>',
  answer+'\n最终：{"分类":"性能单"',{...kind,分析依据:[{来源:'截图1',内容:'缺少记录'}]}]);
 assert.equal((await run()).category?.result,null);
 const ai=await run();
 assert.equal(requests.length,4);
 assert.equal(ai.category?.result?.置信度,'低');
 assert.ok(ai.category.sources.includes('引用了未提供的截图'));
});

test('分类校验拒绝空方案、嵌套对象和超长列表，报错仅含字段和长度上限',async t=>{
 const {requests}=mockModels(t,[{...kind,方案:[]},{...kind,方案:[{建议:'private-reply'}]},
  {...kind,方案:' '},{...kind,方案:['private-reply','改'.repeat(4000)]}]);
 for(const expected of [/方案.*非空字符串/,/方案.*4000/]){
  const ai=await run();
  assert.equal(ai.category?.result,null);
  assert.match(ai.category.error,expected);
  assert.doesNotMatch(JSON.stringify(ai),/private-reply/);
 }
 assert.equal(requests.length,4);
});

test('模型明确报告输出被截断时只请求一次精简重答，仍截断则提示输出上限',async t=>{
 const requests:string[]=[];
 const mock:typeof fetch=async(_url,options)=>{
  requests.push(String(options?.body));
  const content=[null,JSON.stringify(kind),'{"分类":"功能单"',JSON.stringify(kind)][requests.length-1];
  const finish_reason=['length','stop','max_tokens','length'][requests.length-1];
  return Response.json({choices:[{message:{content},finish_reason}]});
 };
 t.mock.method(globalThis,'fetch',mock);
 assert.equal((await run()).category?.result?.分类,'易用性');
 assert.match(requests[1]!,/输出达到长度上限.*精简/);
 const failed=await run();
 assert.equal(failed.category?.result,null);
 assert.match(failed.category.error,/长度上限.*最大输出 Token/);
 assert.equal(requests.length,4);
});

test('其它仅追加一次独立复核，使用同一份原始资料，允许保留其它',async t=>{
 const {requests}=mockModels(t,[other,kind,other,other,{...kind,分类:'功能单'}]);
 const ai=await run();
 assert.equal(ai.category?.result?.分类,'易用性');
 assert.equal(requests.length,2);
 assert.match(requests[0]!,/可诊断性.*易用性/);
 assert.match(requests[0]!,/审计记录丢失属于功能单/);
 assert.match(requests[1]!,/独立复核/);
 assert.doesNotMatch(requests[1]!,/初判原因/);
 for(const body of requests)assert.ok(body.includes(ticket.title));
 assert.equal((await run()).category?.result?.分类,'其它');
 assert.equal(requests.length,4);
 assert.equal((await run()).category?.result?.分类,'功能单');
 assert.equal(requests.length,5);
});

test('其它复核格式错误或证据无效时保留初判，以低置信度待复核',async t=>{
 const {requests}=mockModels(t,[other,{},other,{...kind,分析依据:['截图中显示异常']}]);
 for(let i=0;i<2;i++){
  const ai=await run();
  assert.ok(ai.category?.result);
  const {信息初判,...original}=ai.category.result;
  assert.deepEqual(original,{...other,置信度:'低'});
  assert.ok(信息初判);
  assert.equal(信息初判.发生时间.状态,'未提供');
  assert.equal(信息初判.详情截图.状态,'未评估');
  assert.ok(Array.isArray(信息初判.建议补充));
  assert.equal(ai.category?.error,'');
  assert.match(ai.category?.sources.join(' ' )||'',/复核失败/);
 }
 assert.equal(requests.length,4);
});

test('分类同步核对环境和故障时间，分别评估问题描述、详情文字及截图',async t=>{
 const 发生环境='测试环境中归档失败',发生时间='2026-04-12 09:15 再次复现';
 const detail=发生环境+'。'+发生时间+'。日志见图。仅批量归档受影响。单个文件也失败。';
 const 信息初判={发生环境,发生时间,问题描述:{状态:'清晰',说明:'标题说明归档排障缺少阶段日志'},
  复现条件:['测试环境中归档失败'],影响范围:['仅批量归档受影响'],
  资料矛盾:[{涉及:'影响范围',同一场景:true,依据一:'仅批量归档受影响',依据二:'单个文件也失败'}],
  详情文本:{状态:'部分清晰',说明:'仅说明归档失败，未给出任务标识'},建议补充:['请提供归档任务标识']};
 const {requests,vision}=mockModels(t,[{...kind,信息初判}],'清晰度：部分清晰\n任务阶段可见，任务标识模糊。');
 const ai=await predict({...ticket,detail},cfg,kb,providers,'test',new AbortController().signal,
  {module:false,category:true},{},detail+'<img src=/shot>');
 assert.equal(requests.length,1);
 assert.match(requests[0]!,/信息初判/);
 assert.equal(vision.length,1);
 for(const status of ['清晰','部分清晰','不清晰','无法判断'])assert.ok(vision[0]!.includes('清晰度：'+status));
 const info=ai.category?.result?.信息初判;
 assert.ok(info);
 assert.equal(info.发生环境.状态,'已提供');
 assert.equal(info.发生时间.状态,'已提供');
 assert.match(info.发生环境.说明,/测试环境/);
 assert.match(info.发生时间.说明,/2026-04-12 09:15/);
 assert.equal(info.问题描述.状态,'清晰');
 assert.equal(info.复现条件.状态,'已提供');
 assert.equal(info.影响范围.状态,'待核实');
 assert.match(info.资料矛盾[0]!,/仅批量归档受影响.*单个文件也失败/);
 assert.equal(info.详情文本.状态,'部分清晰');
 assert.equal(info.详情截图.状态,'部分清晰');
 assert.ok(info.建议补充.some(line=>line.includes('归档任务标识')));
});

test('未提供的环境和时间不能成为证据，旧模型缺少初判或截图清晰度仍可分类',async t=>{
 const 信息初判={发生环境:'生产环境',发生时间:'2026-06-08 10:30',问题描述:{状态:'清晰',说明:'标题已说明排障困难'},
  详情文本:{状态:'不清晰',说明:'未提供详情文字'},建议补充:[]};
 const {requests}=mockModels(t,[{...kind,信息初判},kind]);
 const current=await run('无图');
 const info=current.category?.result?.信息初判;
 assert.ok(info);
 assert.equal(info.发生环境.状态,'未提供');
 assert.equal(info.发生时间.状态,'未提供');
 assert.equal(info.详情截图.状态,'未提供');
 assert.doesNotMatch(JSON.stringify([info.发生环境,info.发生时间]),/生产环境|2026-06-08/);
 assert.equal(info.问题描述.状态,'清晰');
 assert.equal(current.category?.result?.置信度,'高');
 const legacy=await run('<img src=/old>');
 assert.equal(legacy.category?.result?.分类,'易用性');
 assert.equal(legacy.category?.result?.置信度,'高');
 assert.ok(legacy.category?.result?.信息初判);
 assert.equal(legacy.category.result.信息初判.详情截图.状态,'未评估');
 assert.equal(requests.length,2);
});

test('两张截图从旧 HTTP 和占位地址恢复，下载后都进入视觉模型且不泄露原始链接',async t=>{
 const {downloads,vision,requests}=mockModels(t,[kind]);
 const ai=await run('<img src="http://dts-szv.clouddragon.huawei.com/one?sig=secret">'+
  '<img src="blob:https://example.org/temporary" data-src="cid:attachment" data-original="/two">');
 assert.deepEqual(downloads,['https://dts-szv.clouddragon.huawei.com/one?sig=secret','https://dts-szv.clouddragon.huawei.com/two']);
 assert.equal(vision.length,2);
 assert.deepEqual(ai.images?.items?.map(item=>item.state),['recognized','recognized']);
 assert.match(requests[0]!,/阶段二处理耗时/);
 assert.doesNotMatch(JSON.stringify([ai,vision,requests]),/sig=secret|temporary|cid:attachment/);
});

test('详情图片按 HTML 语义解析并去重，限制主机及数量，两个模型共用摘要，重跑不再下载',async t=>{
 const {downloads,requests,vision}=mockModels(t,[business,kind,kind]);
 const html='<IMG alt="a > b" src=/shot?a=1&amp;b=2><img src="/shot?a=1&amp;b=2#z">'+
  '<!-- <img src="/comment"> --><img data-src="/lazy"><img src="data:image/png;base64,xxx" data-original="/real">'+
  '<img src="https://other.example/img"><img src="http://other.example/unsafe">'+
  '<img src="https://user@dts-szv.clouddragon.huawei.com/auth"><img src="/4"><img src="/5"><img src="/6">';
 const ai=await run(html,true);
 assert.deepEqual(downloads,['/shot?a=1&b=2','/lazy','/real','/4','/5'].map(path=>'https://dts-szv.clouddragon.huawei.com'+path));
 assert.equal(ai.images?.failed,0);
 assert.equal(ai.business?.review,false);
 assert.equal(ai.category?.result?.置信度,'高');
 assert.match(vision[0]!,/耗时及单位/);
 assert.doesNotMatch(vision[0]!,/仅在收到非空截图分析/);
 await run(undefined,false,ai);
 assert.equal(vision.length,5);
 assert.equal(downloads.length,5);
 assert.equal(requests.length,3);
 for(const body of requests){
  assert.match(body,/阶段二处理耗时 3 秒/);
  assert.doesNotMatch(body,/\/shot\?|base64/);
 }
});

test('部分或全部识图失败进入复核，无图和无关外域不误降，旧失败记录重新推断仍需复核',async t=>{
 const {requests}=mockModels(t,[business,kind,kind,kind,kind,kind,kind]);
 const ai=await run('<img src=/ok><img src=/bad>',true);
 assert.equal(ai.images?.failed,1);
 assert.deepEqual(ai.images?.notes,['阶段二处理耗时 3 秒']);
 assert.equal(ai.business?.review,true);
 assert.equal(ai.category?.result?.置信度,'低');
 assert.match(requests[1]!,/阶段二处理/);
 assert.equal((await run(undefined,false,ai)).category?.result?.置信度,'低');
 assert.equal((await run('<img src=/bad>')).category?.result?.置信度,'低');
 assert.equal((await run('<img src=https://other.example/out>')).category?.result?.置信度,'高');
 assert.equal((await run('无图')).category?.result?.置信度,'高');
 const old={images:{model:'vision',notes:[],status:'跳过或失败 1 张'}};
 assert.equal((await run(undefined,false,old)).category?.result?.置信度,'低');
});

test('空白依据及引用未提供的截图触发复核，描述图片显示功能不受影响',async t=>{
 mockModels(t,[{...business,判断依据:['  ']},{...kind,分析依据:[]},
  {...business,判断依据:['【截图分析】归档服务']},{...kind,理由:'根据截图确定'},
  {...kind,分析依据:['标题：图片显示功能异常']}]);
 for(let i=0;i<2;i++){
  const ai=await run('',true);
  assert.equal(ai.business?.review,true);
  assert.equal(ai.category?.result?.置信度,'低');
 }
 assert.equal((await run('')).category?.result?.置信度,'高');
});

test('模块与分类仅使用单据可见信息，不发送地址、口令、映射负责人及详细知识',async t=>{
 const {requests}=mockModels(t,[{...business,建议路由责任人:'模型猜测'},kind]);
 const rules=compile([[
  '### 1. 归档服务（Excel 登记名：备份中心）',
  '- **责任人**：现网问题 张三 12345678',
  '- **典型关键词**：归档任务、https://code.example.org/secret',
  '- **Git 仓库**：[归档](ssh://git@code.example.org:2222/project/Archive.git)',
  '- **共享仓库**：[前端](ssh://git@code.example.org:2222/project/CommonUI.git)',
  '- **易混淆业务及区分点**：按备份时间判断，参见 git@code.example.org:org/Other.git',
  '- **详细文档**：'+('大段排障知识'.repeat(1000))
 ].join('\n')]);
 const input={...ticket,comments:'地址 https://example.org/private token=secret',detail:'归档任务 192.0.2.1:9000 Authorization: Bearer secret',
  projects:['Archive','https://example.org/secret']};
 const ai=await predict(input,{...cfg,mrs:true,comments:true},rules,providers,'test',
  new AbortController().signal,{module:true,category:true});
 assert.equal(ai.business?.result?.建议路由责任人,'张三 12345678');
 assert.equal(requests.length,2);
 for(const request of requests)assert.doesNotMatch(request,/example.org|192\.0\.2\.1|CommonUI|张三|12345678|大段排障知识|secret|\.git/);
 assert.match(requests[0]!,/备份中心/);
 assert.match(requests[0]!,/按备份时间判断/);
 assert.match(requests[0]!,/MR 仓库 · Archive/);
 assert.doesNotMatch(requests[1]!,/备份中心|按备份时间判断|MR 仓库 · Archive/);
});
