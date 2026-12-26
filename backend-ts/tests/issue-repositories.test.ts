import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {TaskStore} from '../src/platform/store.js';
import {issueRoutes} from '../src/modules/issues/issues.js';
import {resolveSources} from '../src/modules/issues/fix-repositories.js';
import {compile,findCard,identify} from '../src/modules/issues/rules.js';

test('总览与卡片合并并保留实际路径，显式共享的前端不参与归属预扫描',()=>{
 const api='ssh://git@code.example.org:2222/Cloud/Analytics/QueryService.git';
 const web='ssh://git@other.example.org:2222/Portal/UI/HomeWebsite.git';
 const extra='https://code.example.org/Cloud/Tools/Export.git';
 const kb=compile([[
  '| # | 业务名称 | Git 仓库 | 备注 |',
  '|---|---|---|---|',
  '| 1 | 查询面板 | [QueryService]('+api+')<br>[Export]('+extra+') | 对照 https://code.example.org/Other.git |',
  '| 2 | 应用门户 | [PortalUI]('+web+') | |',
  '### 1. 数据检索（Query）',
  '- **业务名称**：数据检索（Excel 登记名：数据查询）｜知识库目录：查询/',
  '- **Git 仓库**：',
  '  - '+api+'（后端，Java；前端展示层位于 PortalUI，见业务 2）',
  '- **易混淆业务及区分点**：',
  '  - vs 其它模块：前端页面代码在 OtherPage 仓',
  '  - [无关说明](https://example.org/Unrelated.git)',
  '### 2. 应用门户',
  '- **Git 仓库**：[主页]('+web+')（前端，含检索展示层）',
  '### 3. 设置页',
  '- [OtherPage](https://example.org/OtherPage.git)'
 ].join('\n')]);
 const search=kb.cards[0]!;
 for(const name of ['数据检索（Query）','数据检索','  query ','数据查询','查询面板'])assert.equal(findCard(kb,name),search);
 assert.deepEqual(search.repos,['QueryService','Export']);
 assert.deepEqual(search.dependencies,[
  {name:'QueryService',url:api,role:'后端',shared:false},
  {name:'Export',url:extra,role:'',shared:false},
  {name:'HomeWebsite',url:web,role:'前端',shared:true}
 ]);
 assert.deepEqual(kb.cards[1]!.repos,['HomeWebsite']);
 assert.equal(identify(kb,{},['HomeWebsite']).name,'应用门户');
 assert.equal(identify(kb,{标题:'HomeWebsite'},[]).name,'应用门户');
 assert.equal(identify(kb,{},['QueryService']).name,search.name);
});

test('不同文档的相同编号互不影响，重名别名和不同路径的同名仓库不猜测',()=>{
 const kb=compile([
  '### 1. 交付平台(Ops)\n- **Git 仓库**：ssh://example.org/first/Console.git\n- 前端位于 console 仓',
  '### 1. 调度平台（Ops）\n- **Git 仓库**：ssh://example.org/second/Console.git',
  '### 1. 接口服务\n- **Git 仓库**：git@code.example.org:Group/Api.git（后端；前端位于 Console）'
 ]);
 assert.equal(findCard(kb,'ops'),undefined);
 assert.equal(findCard(kb,'平台'),undefined);
 assert.equal(findCard(kb,'交付平台')?.name,'交付平台(Ops)');
 assert.equal(findCard(undefined,'调度平台'),undefined);
 assert.deepEqual(kb.cards[2]!.dependencies,[{name:'Api',url:'ssh://git@code.example.org/Group/Api.git',role:'后端',shared:false}]);
 assert.equal(identify(kb,{},['Console']).candidates.length,2);
});

test('明确的共享 Git 链接保留角色，后端服务名包含 Frontend 时按服务或显式标注判断',()=>{
 const kb=compile([[
  '### 1. 图表',
  '- **典型关键词**：图表、dashboard',
  '- **Git 仓库**：https://code.example.org/team/ChartFrontendService.git',
  '- **共享仓库**：',
  '  - [页面](https://code.example.org/shared/Dashboard.git)（前端）',
  '  - https://code.example.org/shared/ChartPack.git（构建插件）',
  '- **Git 仓库**：https://code.example.org/team/ChartCfg.git（配置仓库）'
 ].join('\n')]);
 const card=kb.cards[0]!;
 assert.deepEqual(card.dependencies.map(d=>d.role),['后端','前端','构建','配置']);
 assert.deepEqual(card.repos,['ChartFrontendService','ChartCfg']);
 assert.equal(identify(kb,{标题:'Dashboard'},['ChartPack']).candidates.length,0);
 assert.doesNotMatch(JSON.stringify(kb.rules),/Dashboard|ChartPack|code.example.org/i);
});

test('忽略内嵌凭据、非法路径及非合规的 Git URL，不能将其当作仓库或别名',()=>{
 const kb=compile([[
  '### 1. 订单',
  '- **典型关键词**：订单',
  '- https://user:password@example.org/team/Private.git',
  '- ssh://person@example.org/team/Private.git',
  '- https://example.org/team/Secret.git?token=secret',
  '- ssh://git@example.org/team/Other.git#main',
  '- https://example.org/team/../Outside.git',
  '- https://example.org/team/%2e%2e/Encoded.git',
  '- file:///team/Local.git',
  '- ssh://example.org:99999/team/Invalid.git'
 ].join('\n')]);
 assert.deepEqual(kb.cards[0]!.dependencies,[]);
 assert.deepEqual(kb.cards[0]!.repos,[]);
 assert.deepEqual(kb.cards[0]!.aliases,[]);
});

test('仓库地址优先使用显式映射，再取模块中的准确路径，手动指定未关联仓仍可使用默认路径',t=>{
 const store=new TaskStore(':memory:');
 t.after(()=>store.close());
 const name='Report',url='ssh://git@demo.codehub.huawei.com:2222/Archive/Report.git';
 const dep={name,url,shared:false,role:''};
 const scope={repositories:[name]};
 assert.deepEqual(resolveSources(store,[dep],scope),[{name,url}]);
 assert.deepEqual(resolveSources(store,[dep],{repo:name}),[{name,url}]);
 assert.match(resolveSources(store,[dep],{repo:'Manual'})[0]!.url,/\/Manual\.git$/);
 const custom='https://demo.codehub.huawei.com/Other/Report.git';
 store.putRecord('auto-ut-repository','report',{url:custom});
 assert.deepEqual(resolveSources(store,[dep],scope),[{name,url:custom}]);
});

test('不能把模块中的任意地址或有冲突的目录交给 Git',t=>{
 const store=new TaskStore(':memory:');
 t.after(()=>store.close());
 const dep={name:'App',url:'https://demo.codehub.huawei.com/Project/App.git',role:'',shared:false};
 for(const url of ['https://example.org/App.git','http://demo.codehub.huawei.com/App.git',
  'ssh://git@demo.codehub.huawei.com:9999/Project/App.git',dep.url+'?x=1',dep.url.replace('App','Other')]){
  assert.throws(()=>resolveSources(store,[{...dep,url}],{repositories:['App']}),/CodeHub/);
 }
 assert.throws(()=>resolveSources(store,[dep,{...dep,name:'app'}],{repositories:['app','App']}),/冲突/);
 assert.throws(()=>resolveSources(store,[dep,{...dep,url:dep.url.replace('Project','Other')}],{repo:'App'}),/多个地址/);
 const api={...dep,name:'Api',url:dep.url.replace('App.git','Api.git')};
 store.putRecord('auto-ut-repository','api',{url:dep.url});
 assert.throws(()=>resolveSources(store,[dep,api],{repositories:['App','Api']}),/自定义地址与模块仓库名不一致/);
 assert.deepEqual(resolveSources(store,[],{repo:'Api'}),[{name:'Api',url:dep.url}]);
});

test('问题单按当前业务模块展示仓名与角色，手动修正立即换仓，列表不返回克隆地址',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:'),doc=crypto.randomUUID();
 t.after(async()=>{await app.close();store.close();});
 const content=['### 1. 统计（Reports）','- **Git 仓库**：https://demo.codehub.huawei.com/Team/ReportService.git（后端；前端位于 SiteUI）',
  '### 2. 门户','- **Git 仓库**：https://demo.codehub.huawei.com/Web/SiteUI.git（前端）'].join('\n');
 store.db.exec('CREATE TABLE knowledge_files(id TEXT PRIMARY KEY, content BLOB NOT NULL)');
 store.db.prepare('INSERT INTO knowledge_files VALUES (?,?)').run(doc,Buffer.from(content));
 store.putRecord('kc-document',doc,{name:'example.md',status:'ready'});
 issueRoutes(app,store,async()=>{throw Error('unexpected request');});
 const settings=await app.inject({method:'PUT',url:'/api/issues/settings',payload:{enabled:true,documents:[doc],text:false,mrs:false}});
 assert.equal(settings.statusCode,200);
 const id='DTS20001';
 store.putRecord('issue-data',id,{id,title:'SiteUI',detail:'',status:'',severity:'',feature:'',solution:'',comments:'',projects:[],updated:'2026-01-01',warnings:[],b:'',c:''});
 async function list(){
  const response=await app.inject('/api/issues');
  assert.equal(response.statusCode,200);
  assert.doesNotMatch(response.body,/codehub|\.git/);
  return response.json<{items:{module:{repositories:unknown[]}}[]}>().items[0]!.module.repositories;
 }
 assert.deepEqual(await list(),[{name:'SiteUI',role:'前端',shared:false}]);
 const logTargets=async(repositories:string[])=>{
  const res=await app.inject({method:'POST',url:'/api/issues/analysis/preview',payload:{id,branch:'main',repositories}});
  assert.equal(res.statusCode,200,res.body);
  const plan=res.json();
  assert.deepEqual(plan.available,[]); // 本例没有配置任何补充资料服务
  return plan.osmuServices;
 };
 assert.deepEqual(await logTargets(['SiteUI']),['siteui']);
 assert.deepEqual(await logTargets(['ReportService']),[]);
 const corrected=await app.inject({method:'PUT',url:'/api/issues/'+id+'/correction',payload:{raw:'',module:'Reports'}});
 assert.equal(corrected.statusCode,200);
 assert.deepEqual(await list(),[{name:'ReportService',role:'后端',shared:false},{name:'SiteUI',role:'前端',shared:true}]);
 assert.deepEqual(await logTargets(['ReportService','SiteUI']),['reportservice','siteui']);
 // 还未确认问题类型时可以检查分析资料，但不能提前开始分析。别名必须沿用正式模块的绑定。
 const target={id,branch:'main',repositories:['ReportService']};
 const preview=await app.inject({method:'POST',url:'/api/issues/analysis/preview',payload:target});
 assert.equal(preview.statusCode,200);
 assert.equal(preview.json().moduleName,'统计（Reports）');
 assert.deepEqual(preview.json().osmuServices,['reportservice']);
 assert.equal(preview.json().version,'');
 assert.doesNotMatch(preview.body,/codehub|\.git/);
 const blocked=await app.inject({method:'POST',url:'/api/issues/runs',payload:{items:[target],review:true}});
 assert.equal(blocked.statusCode,409);
 assert.match(blocked.body,/类型/);
 assert.deepEqual(store.records('issue-fix'),[]);
});
