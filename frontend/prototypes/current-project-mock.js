/* Isolated in-memory adapter for the unchanged project UI. Never falls through to network. */
(()=>{
// Some file:// browser environments reject History API updates even for a hash.
// Keep the offline demo's navigation in this document and preserve back/forward behavior.
if(location.protocol==='file:')for(const method of ['pushState','replaceState']){
  const original=window.history[method].bind(window.history);
  window.history[method]=(state,title,url)=>{
    if(url==null)return original(state,title,url);
    const target=new URL(url,location.href),current=new URL(location.href);
    if(target.protocol!==current.protocol||target.host!==current.host||target.pathname!==current.pathname||target.search!==current.search)throw new Error('离线演示只允许当前文件内导航');
    try{return original(state,title,url)}catch(error){
      if(error.name!=='SecurityError')throw error;
      if(method==='replaceState')location.replace(target.href);else location.hash=target.hash;
    }
  };
}
for(const key of ['localStorage','sessionStorage']){const data=new Map();Object.defineProperty(window,key,{value:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k),clear:()=>data.clear()}})}
const now=()=>new Date().toISOString(),sha='a'.repeat(40),clone=x=>JSON.parse(JSON.stringify(x));
const versions=[{id:1,code:'R27C10',name:'R27C10',locked:false},{id:2,code:'R27C00',name:'R27C00',locked:false}];
const environments=Array.from({length:6},(_,i)=>({id:i+1,version:0,releaseVersion:versions[i<4?0:1],type:i%2?'CONTAINER':'BUILD',name:['研发构建 X86','集成容器集群','研发构建 ARM','验证容器集群','历史版本构建','历史版本集群'][i],host:'192.0.2.'+(21+i),sshPort:22,password:'mock-only',workDirectory:'/workspace/demo',architecture:i===2?'AARCH64':'X86_64',rootPassword:'mock-root-only',businessPlaneUrl:'https://business.example.test',businessPlaneUser:'demo-business',businessPlanePassword:'mock-only',managementPlaneUrl:'https://management.example.test',managementPlaneUser:'demo-admin',managementPlanePassword:'mock-only',connectionStatus:i===2?'FAILED':'REACHABLE',lastTestedAt:now(),lastTestLatencyMs:i===2?null:28+i*7,lastTestError:i===2?'SSH 连接超时':'',mae:'mock-mae',maeUser:'demo',maePassword:'mock',osmu:'mock-osmu',osmuUser:'demo',osmuPassword:'mock'}));
const repos=['access-core','gateway-service','platform-api','scheduler','resource-center'];
const pending=Array.from({length:24},(_,i)=>{const phase=['ISSUES','HUMAN','REVIEW','FAILED','INTERRUPTED','NO_PERMISSION'][i%6];return {id:String(i+1),repo:'Demo/Platform/'+repos[i%5],iid:String(246+i),title:['修复连接池释放异常','补充健康检查边界用例','优化任务并发控制','修复配置校验遗漏'][i%4],url:'https://codehub-y.huawei.com/Demo/Platform/mock/merge_requests/'+(246+i),sha,phase,status:{ISSUES:'仍有检视意见待确认',HUMAN:'等待人工审核',REVIEW:'审核通过，等待合入',FAILED:'流水线失败',INTERRUPTED:'进程重启，需人工处理',NO_PERMISSION:'当前账号无合并权限'}[phase],stage:phase==='FAILED'?'PIPELINE':phase,sender:'demo-developer',createdAt:now(),updatedAt:now(),writePending:'',pipelinePassed:phase!=='FAILED',humanReviewRequired:true,humanReview:phase==='REVIEW'?{sha,decision:'pass',reason:'已核对边界处理'}:undefined,piReview:{sha,source:'codehub',ok:true,findings:[]},reviewComments:[],events:[{at:now(),time:now(),stage:'READ',message:'读取模拟 MR 与提交内容',status:'SUCCESS'}],readiness:{sha,checkedAt:now(),ready:['HUMAN','REVIEW'].includes(phase),reason:phase==='ISSUES'?'仍有未关闭的检视意见':''}}});
const ruleDefaults=['结合业务调用链检查正确性、异常处理和测试覆盖。','检查大 SQL 和大规格数据量风险。','一条意见聚焦一个根因。'];
const ruleSettings={base:ruleDefaults,defaults:ruleDefaults,revision:1,repositories:[...new Set(pending.map(r=>r.repo))],rules:[
 {id:'db4bbe7c-4519-47a1-93aa-a183e23eac08',name:'共享对象生命周期检查',repo:'',enabled:true,high:true,body:'追溯对象的创建方式和持有方，检查清理操作对单例、缓存及重复调用的影响。'},
 {id:'1eb010f8-35d5-4a53-9f35-1b2d79ffa7e3',name:'SQL 批量操作检查',repo:'',enabled:true,high:true,body:'检查单批参数总量、数据库限制和事务边界。'},
 {id:'1eb010f8-35d5-4a53-9f35-1b2d79ffa7e4',name:'线程池使用规范',repo:pending[0].repo,enabled:true,high:false,body:'检查队列容量、拒绝策略以及任务超时后的资源释放。'}
]};
const ruleSnapshot={sha,time:now(),revision:1,checks:ruleSettings.rules.slice(0,2).map((r,i)=>({id:r.id,name:r.name,status:i?'NA':'RISK',reason:i?'本次没有修改 SQL。':'共享对象清理后可能影响下一次调用。'}))};
const history=[{...clone(pending[2]),id:'history-1',iid:'240',phase:'DONE',status:'已合入',mergedAt:now()}];const workspaces={};
function workspace(r){if(!workspaces[r.id]){const threads=r.phase==='ISSUES'?[{id:'thread-'+r.id,body:'异常路径也需要释放连接，请补充 finally 并增加断言。',author:'demo-reviewer',resolved:false,resolvable:true,path:'src/connection.ts',line:4,headSha:sha,fingerprint:'f'.repeat(64),notes:[{id:'note-1',body:'异常路径也需要释放连接，请补充 finally 并增加断言。',author:'demo-reviewer'}]},{id:'general-'+r.id,body:'请确认本次变更兼容既有 API 状态码。',author:'demo-owner',resolved:true,resolvable:true,headSha:sha,fingerprint:'e'.repeat(64),notes:[]}]:[];workspaces[r.id]={sha,title:r.title,state:r.phase==='DONE'?'merged':'opened',files:[{path:'src/connection.ts',oldPath:'src/connection.ts',status:'modified',diff:'@@ -1,6 +1,8 @@\n export async function execute(pool) {\n   const connection = await pool.acquire();\n-  await connection.query();\n+  try {\n+    await connection.query();\n+  } finally {\n+    connection.release();\n+  }\n }',unavailable:false},{path:'tests/connection.test.ts',status:'added',diff:'@@ -0,0 +1,4 @@\n+test("releases after failure", async () => {\n+  await execute(mockPool);\n+  expect(release).toHaveBeenCalledOnce();\n+});'},{path:'assets/diagram.bin',status:'added',diff:'',binary:true,unavailable:true},{path:'src/old-connection.ts',oldPath:'src/old-connection.ts',status:'deleted',diff:'@@ -1,2 +0,0 @@\n-export const legacy = true;\n-export function close() {}'}],threads,capabilities:{create:true,reply:true},writePending:'',readAt:now()};}const w=workspaces[r.id];r.reviewComments=w.threads;r.readiness={sha:r.sha,checkedAt:now(),ready:w.threads.every(t=>t.resolved)&&r.pipelinePassed,reason:w.threads.some(t=>!t.resolved)?'仍有未关闭的检视意见':r.pipelinePassed?'':'流水线未通过'};return {...w,sha:r.sha,readiness:r.readiness,pipelinePassed:r.pipelinePassed}}
pending.forEach(workspace);let config={enabled:true,groupId:'demo-group',repositoryPrefix:'Demo/Platform',intervalSeconds:30,authorizedSender:'demo-owner',humanReviewRequired:true};
const applications=[
  ['演示监控','观察集群 CPU、内存与服务健康，定位资源异常。','monitor','监控诊断','container','集成环境','平台运维组'],
  ['研发日志检索','按服务、时间和追踪 ID 查询日志，关联请求链路。','logs','日志检索','container','研发环境','平台运维组'],
  ['流水线工作台','查看构建与验证流水线，跟踪版本交付结果。','pipelines','研发工具','automation','研发环境','研发效能组'],
  ['接口调试台','维护接口示例和测试集合，验证服务响应。','api','研发工具','tools','集成环境','服务开发组'],
  ['链路诊断','查看跨服务调用耗时，分析慢请求与异常分布。','traces','监控诊断','','验证环境','平台运维组'],
  ['团队知识库','查阅部署说明、故障处理记录和常见问题。','wiki','其他应用','','全环境','研发效能组'],
  ['审计日志','检索模拟操作记录，核对变更时间与执行结果。','audit','日志检索','','验证环境','平台运维组'],
  ['测试报告中心','汇总测试用例、覆盖率及版本质量报告。','reports','研发工具','automation','研发环境','质量团队']
].map(([name,description,path,category,workspace,environment,owner],i)=>({id:'10000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),revision:0,name,description,url:'https://example.test/'+path,category,openMode:i%2?'newtab':'embedded',workspace,owner,environment}));
localStorage.setItem('ops-application-favorites',JSON.stringify(applications.slice(0,3).map(app=>app.id)));
const reportConfig={versions:versions.map(v=>({version:v.code,baseBranch:'release/'+v.code,ticket:'DEMO-2026'})),dateMode:'yesterday',username:'demo',ticket:'DEMO-2026',workspaceRoot:'/workspace/demo',teams:['Demo 平台组'],domain:'Access',schedule:{enabled:false,frequency:'weekdays',weekday:1,time:'09:00',timezone:'Asia/Shanghai',action:'FETCH'}};
const reports=[{id:'report-1',jobId:'quality-1',status:'READY',createdAt:now(),config:reportConfig,trigger:'MANUAL',messages:[],claimed:[],taskIds:[],plan:repos.map((r,i)=>({version:'R27C10',repository:r,baseBranch:'release/R27C10',repairBranch:'demo/ut-'+r,failedTests:i+1,lineCoverage:.62+i*.04,lineGoal:.8,branchCoverage:.48+i*.05,branchGoal:.7,language:i===3?'Cpp':i%2?'TypeScript':'Java',team:i%2?'Access_网络优化开放组':'Access_智能驾舱组',configured:true,repositoryUrl:'https://example.test/'+r+'.git'}))}];
const stores={'/api/platform/applications':applications,'/api/release-versions':versions,'/api/environments':environments,'/api/auto-ut/reports':reports,'/api/auto-ut/tasks':[],'/api/auto-ut/tickets':[],'/api/quality/jobs':[],'/api/automation/schedules':[],'/api/build-tasks':[],'/api/build-artifacts':[],'/api/deployment-tasks':[]};const settings={};settings['/api/auto-ut/mr-settings']={roles:{reviewers:['demo-reviewer'],approvers:['demo-owner'],assignees:[]},repositories:[],notifications:true,autoRepair:true,contact:'demo-owner',pipelineSeconds:60,reviewSeconds:300,maxRepairRounds:3,reminderMinutes:120,workHours:{weekdaysOnly:true,start:9,end:18},welinkAccounts:{}};settings['/api/automation/language-settings']={java:{mavenRepository:'/workspace/demo/cache'}};settings['/api/auto-ut/welink-mcp-settings']={config:{packageUrl:'https://example.test/mock.tar.gz',indexUrl:'https://example.test/simple',insecureHosts:''},defaults:{packageUrl:'https://example.test/mock.tar.gz',indexUrl:'https://example.test/simple',insecureHosts:''}};const knowledge={items:[{id:'k1',repo:pending[0].repo,title:'连接必须在异常路径释放',content:'使用 finally 释放连接，确保异常路径不会泄漏。',scope:'连接池调用',status:'active',sources:[]}],reviews:[]};

function qualityParts(input){return (input.versions||['R27C10']).flatMap(version=>(input.kinds||['ut','api','static']).map(kind=>{const teams=input.teams?.length?input.teams:['Demo 平台组'];const rows=kind==='static'?teams.map((team,i)=>({'组名':team,'Checkstyle':i+2,'ESLint':i+1,'SpotBugs':i,'安全扫描':1})):repos.map((repository,i)=>({'代码仓':repository,'组名':teams[i%teams.length],'语言':i===3?'Cpp':i%2?'TypeScript':'Java',...(kind==='ut'?{'失败用例':i%3,'行覆盖率':(62+i*4)+'%','行覆盖率目标':'80%','分支覆盖率':(48+i*5)+'%','分支覆盖率目标':'70%'}:{'失败用例数':i+1,'状态':i%3,'是否达标':1})}));return {version,kind,status:'SUCCEEDED',message:'模拟报告读取完成',columns:Object.keys(rows[0]||{}),rows}}))}
const qualityInput={domain:'Access',versions:['R27C10'],date:'2026-10-24',teams:['Demo 平台组'],kinds:['ut','api','static']};
const qualityJob={id:'quality-1',status:'SUCCEEDED',createdAt:now(),input:qualityInput,parts:qualityParts(qualityInput)};stores['/api/quality/jobs'].push(qualityJob);
stores['/api/build-artifacts'].push({id:1,taskId:'build-1',buildTaskId:'build-1',archDesignBranch:'release/R27C10',module:'gateway-service',branch:'release/R27C10',createdAt:now(),environmentId:1,status:'SUCCEEDED'});
stores['/api/build-tasks'].push({id:'build-1',mode:'SINGLE',module:'gateway-service',status:'SUCCEEDED',createdAt:now(),environmentId:1,baseline:{archDesignBranch:'release/R27C10',businessRepositories:[]},logs:[],steps:[]});
stores['/api/automation/schedules'].push({id:'schedule-1',name:'每日质量检查',enabled:true,revision:0,task:{kind:'quality',query:qualityJob.input},timing:{frequency:'daily',time:'09:00',timezone:'Asia/Shanghai'},nextRunAt:now(),running:false});

const event=(message,sequence=1,status='SUCCEEDED')=>({type:'LOG',sequence,occurredAt:now(),message,progress:status==='SUCCEEDED'?100:50,taskStatus:status});
stores['/api/build-tasks'][0]= {...stores['/api/build-tasks'][0],environmentName:'研发构建 X86',workspaceRoot:'/workspace/demo/build-1',progress:100,message:'模拟构建成功',events:[event('检出代码完成'),event('编译与打包完成',2)]};
stores['/api/build-tasks'].push({...clone(stores['/api/build-tasks'][0]),id:'build-compare',mode:'COMPARE',candidate:{archDesignBranch:'feature/upgrade',businessRepositories:[]},message:'双分支构建完成'},{...clone(stores['/api/build-tasks'][0]),id:'build-failed',status:'FAILED',progress:65,message:'模拟编译失败',events:[event('编译失败：示例依赖未就绪',1,'FAILED')]});
stores['/api/auto-ut/tasks'].push(...repos.map((repository,i)=>({id:'ut-'+(i+1),repository,repositoryUrl:'https://example.test/'+repository,reportVersion:'R27C10',baseBranch:'release/R27C10',repairBranch:'demo/ut-'+repository,status:i===0?'MR_PENDING':i===1?'FAILED':'NO_CHANGE',nextStage:i===0?'TRACK':i===1?'VERIFY':'DONE',progress:i===0?92:i===1?65:100,message:i===0?'等待 MR 检视与合入':i===1?'模拟编译失败，需要调整参数':'已完成检查，无需修改',createdAt:now(),updatedAt:now(),workspace:'/workspace/demo/'+repository,events:[event('读取仓库与执行计划'),event('模拟检查完成',2)],mr:i===0?{iid:'246',phase:'REVIEW',paused:false,rounds:1,config:{maxRepairRounds:3}}:undefined,governance:{mrState:i===0?'PENDING':'NONE'}})));
stores['/api/auto-ut/tickets'].push({id:'ticket-1',ticket:'DEMO-2026',version:'R27C10',username:'demo',status:'SUCCEEDED',createdAt:now(),message:'模拟工单已创建'});
stores['/api/deployment-tasks'].push(...['SUCCEEDED','FAILED','AWAITING_REVIEW'].map((status,i)=>({id:'deploy-history-'+i,status,mode:'REVIEW',revision:1,environmentId:2,artifactId:1,module:'gateway-service',namespace:'demo',serviceCount:2,canDelete:status!=='AWAITING_REVIEW',createdAt:now(),services:Object.fromEntries(repos.slice(0,2).map(service=>[service,{service,stage:status==='AWAITING_REVIEW'?'ANALYZED':status,values:'replicas: 2\nimage:\n  repository: mock.local/gateway\n  tag: 27.10\nservice:\n  port: 8080\n',replaceItems:[{location:'values.yaml',key:'image.tag',oldValue:'27.09',newValue:'27.10'}],unresolvedImages:[],errors:status==='FAILED'?['模拟健康检查超时']:[]}])),events:[event('读取部署配置'),event(status==='FAILED'?'健康检查超时':'模拟执行完成',2,status)]})));
stores['/api/deployment-tasks'].push({...clone(stores['/api/deployment-tasks'][1]),id:'deploy-quick-failed',mode:'QUICK',services:{'gateway-service':{service:'gateway-service',stage:'ANALYZED',values:'image: {version:gateway}\nreplicas: 2',replaceItems:[],unresolvedImages:['gateway'],errors:[]}}});
stores['/api/automation/schedules'].push(
{id:'schedule-2',name:'工作日 UT 报告',enabled:true,revision:0,task:{kind:'auto-ut',config:clone(reportConfig)},timing:{frequency:'weekdays',time:'10:00',timezone:'Asia/Shanghai'},nextRunAt:new Date(Date.now()+86400000).toISOString(),running:false},
{id:'schedule-3',name:'每周版本质量巡检',enabled:false,revision:0,task:{kind:'quality',query:{...clone(qualityInput),versions:['R27C10','R27C00']}},timing:{frequency:'weekly',weekday:1,time:'14:00',timezone:'Asia/Shanghai'},nextRunAt:null,running:false});
const scheduleRuns={};
// Delivery navigation validates UUIDs before loading an existing task.
let deliverySequence=0;
const deliveryId=()=>`00000000-0000-4000-8000-${String(++deliverySequence).padStart(12,'0')}`;
const deliveryIds=new Map();
for(const path of ['/api/build-tasks','/api/deployment-tasks'])for(const task of stores[path]){const previous=task.id;task.id=deliveryId();deliveryIds.set(previous,task.id)}
for(const artifact of stores['/api/build-artifacts'])for(const key of ['taskId','buildTaskId'])if(deliveryIds.has(artifact[key]))artifact[key]=deliveryIds.get(artifact[key]);
let resourceYaml='apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: gateway-config\n  namespace: demo\ndata:\n  logLevel: info\n';
const resourceTypes=[{kind:'Deployment',group:'apps',version:'v1',resource:'deployments',category:'WORKLOAD'},{kind:'StatefulSet',group:'apps',version:'v1',resource:'statefulsets',category:'WORKLOAD'},{kind:'Pod',group:'',version:'v1',resource:'pods',category:'WORKLOAD'},{kind:'Service',group:'',version:'v1',resource:'services',category:'NETWORK'},{kind:'Ingress',group:'networking.k8s.io',version:'v1',resource:'ingresses',category:'NETWORK'},{kind:'ConfigMap',group:'',version:'v1',resource:'configmaps',category:'CONFIG'},{kind:'Secret',group:'',version:'v1',resource:'secrets',category:'CONFIG'},{kind:'PersistentVolumeClaim',group:'',version:'v1',resource:'persistentvolumeclaims',category:'CONFIG'}].map(t=>({...t,namespaced:true}));
const resourceWorld=new Map();
function world(environmentId,namespace){const key=String(environmentId)+'/'+namespace;if(!resourceWorld.has(key)){const rows=[];for(const service of [...repos,'group:shared','group:unassigned','group:cluster']){const base=service.replace('group:','');for(const type of resourceTypes){const name=base+(type.kind==='ConfigMap'?'-config':'-'+type.resource);const object={apiVersion:type.group?type.group+'/'+type.version:type.version,kind:type.kind,metadata:{name,namespace,labels:{app:base}},...(type.kind==='ConfigMap'?{data:{logLevel:'info',environment:String(environmentId)}}:type.kind==='Secret'?{type:'Opaque',stringData:{demo:'mock-only'}}:{spec:type.category==='WORKLOAD'?{replicas:2,selector:{matchLabels:{app:base}},template:{metadata:{labels:{app:base}},spec:{containers:[{name:base,image:'mock.local/'+base+':27.10',ports:[{containerPort:8080}]}]}}}:{ports:[{port:8080}],selector:{app:base}}})};rows.push({...type,name,namespace,serviceKey:service,status:type.category==='WORKLOAD'?'2/2 Ready':'Active',yaml:window.__prototypeYaml.stringify(object),resourceVersion:'1',managedByHelm:!service.startsWith('group:')})}}resourceWorld.set(key,rows)}return resourceWorld.get(key)}
function resourceDocument(row){return {yaml:row.yaml,resourceVersion:row.resourceVersion,managedByHelm:row.managedByHelm,coordinates:{name:row.name,namespace:row.namespace,group:row.group,version:row.version,resource:row.resource}}}
function parseResource(body){try{const obj=window.__prototypeYaml.parse(body.yaml);const type=resourceTypes.find(t=>t.kind===obj?.kind);if(!type||!obj?.metadata?.name)throw Error('请提供支持的 kind 和 metadata.name');return {type,obj}}catch(error){return {error:error.message}}}

const builtinCommands=window.__prototypeBinlog.builtinDefinitions.map(c=>({...c,builtin:true,revision:'mock-1'}));
const commands=clone(builtinCommands);let commandRevision=1;
function mockCommand(input){
  if(!input||typeof input.code!=='string'||!/^[a-fA-F0-9]{4}$/.test(input.code)||typeof input.name!=='string'||!input.name.trim()||input.name.trim().length>100)throw Error('请提供有效的命令码和名称');
  const code=input.code.toLowerCase(),sample=input.sample??'';
  if(typeof sample!=='string'||sample.length>262144)throw Error('命令示例无效或过长');
  return {code,name:input.name.trim(),sample,fields:window.__prototypeBinlog.validateFields(input.fields,code)};
}

const ok=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});const fail=(message,status=409)=>ok({message},status);window.__mockRequests=[];
window.fetch=async(input,options={})=>{const url=new URL(typeof input==='string'?input:input.url,'http://studio.test'),p=url.pathname,method=options.method||'GET';let body={};if(typeof options.body==='string'){try{body=JSON.parse(options.body)}catch{}}window.__mockRequests.push({path:p,url:url.pathname+url.search,method,body:typeof options.body==='string'?clone(body):null});
if(!['http://studio.test','http://mock.local'].includes(url.origin)||!p.startsWith('/api/'))return fail('独立原型禁止外部网络请求',403);


if(p.match(/\/environments\/[^/]+\/(test|test-connection|connection-test)$/)){const e=environments.find(e=>String(e.id)===p.split('/')[3]);if(e){e.connectionStatus='REACHABLE';e.lastTestedAt=now();e.lastTestLatencyMs=32;e.lastTestError='';return ok({...e,status:'REACHABLE',latencyMs:32})}}
if(p.match(/\/auto-ut\/reports\/[^/]+\/tasks$/)){const report=reports.find(r=>r.id===p.split('/')[4]);if(!report)return fail('报告不存在',404);for(const key of body.selected||[]){const repository=key.split('/').at(-1),task={...clone(stores['/api/auto-ut/tasks'][0]),id:'ut-'+Date.now()+'-'+repository,repository,status:'MR_PENDING',nextStage:'TRACK',progress:92};stores['/api/auto-ut/tasks'].unshift(task);report.taskIds.push(task.id)}return ok(report)}
if(p.match(/\/auto-ut\/tasks\/[^/]+\/(retry|compile-retry|continue|mr-control)$/)){const t=stores['/api/auto-ut/tasks'].find(t=>t.id===p.split('/')[4]);if(!t)return fail('任务不存在',404);t.status='MR_PENDING';t.nextStage='TRACK';t.message='模拟处理完成，等待 MR 检视';t.progress=92;t.mr={iid:'246',phase:'REVIEW',paused:body.action==='pause',rounds:1,config:{maxRepairRounds:3}};return ok(t)}
if(p==='/api/build-tasks'&&method==='POST'){const t={...body,id:deliveryId(),status:'SUCCEEDED',progress:100,createdAt:now(),environmentName:'研发构建 X86',workspaceRoot:'/workspace/demo/build',events:[event('准备构建目录'),event('模拟构建完成',2)]};stores[p].unshift(t);stores['/api/build-artifacts'].unshift({id:Date.now(),buildTaskId:t.id,module:t.module,archDesignBranch:t.baseline?.archDesignBranch||'release/R27C10',createdAt:now()});return ok(t)}
if(p.includes('/deployment-tasks/')&&p.endsWith('/values')){const t=stores['/api/deployment-tasks'].find(t=>t.id===p.split('/')[3]);const service=decodeURIComponent(p.split('/')[5]);if(!t?.services[service])return fail('服务不存在',404);t.services[service].values=body.values;t.revision++;return ok(t)}
if(p.match(/\/automation\/schedules\/[^/]+\/(run|runs|toggle)$/)){const id=p.split('/')[4],plan=stores['/api/automation/schedules'].find(x=>x.id===id);if(p.endsWith('/runs')&&method==='GET')return ok(scheduleRuns[id]||[]);if(!plan)return fail('计划不存在',404);if(p.endsWith('/toggle')){plan.enabled=body.enabled??!plan.enabled;return ok(plan)}const run={id:'run-'+Date.now(),status:'SUCCEEDED',createdAt:now(),finishedAt:now(),message:'模拟计划执行完成',trigger:'MANUAL',taskIds:[],jobId:plan.task.kind==='quality'?'quality-1':undefined,reportId:plan.task.kind==='auto-ut'?'report-1':undefined,kind:plan.task.kind};(scheduleRuns[id]??=[]).unshift(run);plan.lastRun=run;return ok(run)}


if(p.match(/\/deployment-tasks\/[^/]+\/execution$/)){const t=stores['/api/deployment-tasks'].find(t=>t.id===p.split('/')[3]);if(!t)return fail('任务不存在',404);if(body.expectedRevision!==t.revision)return fail('任务版本已变化');if(!body.services?.length)return fail('请选择服务');for(const name of body.services){if(!t.services[name])return fail('服务不在任务内');t.services[name].stage='SUCCEEDED'}t.status='SUCCEEDED';t.revision++;t.events=[event('模拟 Helm 渲染通过'),event('模拟所选服务部署成功',2)];return ok(t)}
if(p.match(/\/environments\/[^/]+$/)&&method==='PUT'){const e=environments.find(e=>String(e.id)===p.split('/')[3]);if(!e)return fail('环境不存在',404);Object.assign(e,body,{releaseVersion:versions.find(v=>v.id===body.releaseVersionId)||e.releaseVersion,version:(e.version||0)+1});return ok(e)}

if(p==='/api/tools/binlog/export')return new Response(Uint8Array.from(atob(window.__mockXlsx),c=>c.charCodeAt(0)),{headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}});
if(p==='/api/tools/binlog/commands/validate'){
  try{const value=mockCommand(body),existing=commands.find(c=>c.code===value.code);return ok({...value,builtin:false,revision:'mock-preview',conflict:existing?{name:existing.name,revision:existing.revision,builtin:existing.builtin}:null})}catch(error){return fail(error.message,400)}
}
if(p==='/api/tools/binlog/commands'){
  if(method==='GET')return ok(commands);
  if(method==='POST'){
    try{const value=mockCommand(body.definition),index=commands.findIndex(c=>c.code===value.code),existing=commands[index];if((existing?.revision??null)!==(body.expectedRevision??null))return fail('命令已存在或已更新，请重新校验并确认覆盖');const saved={...value,builtin:false,revision:'mock-'+(++commandRevision)};if(index<0)commands.push(saved);else commands[index]=saved;return ok(saved,201)}catch(error){return fail(error.message,400)}
  }
}
if(p.startsWith('/api/tools/binlog/commands/')){
  const code=p.split('/').at(-1).toLowerCase(),index=commands.findIndex(c=>c.code===code),current=commands[index];if(!current)return fail('命令不存在',404);
  if(method==='DELETE'){if(current.builtin)return fail('内置命令不能删除',400);if(current.revision!==body.revision)return fail('配置已更新，请刷新');const builtin=builtinCommands.find(c=>c.code===code);if(builtin)commands[index]=clone(builtin);else commands.splice(index,1);return new Response(null,{status:204})}
  return ok(current);
}
if(p==='/api/tools/binlog/parse'){const c=commands.find(c=>c.code===body.code);if(!c)return fail('未知命令',400);const records=(body.batch?body.text.split(/\r?\n/):[body.text]).filter(t=>t.trim()).map((text,i)=>{try{const result=window.__prototypeBinlog.parseFrame(c.code,c.fields,text,body.feature);return {line:i+1,status:result.matched?'success':'filtered',result}}catch(e){return {line:i+1,status:'error',error:e.message}}});return ok({revision:c.revision,summary:{total:records.length,success:records.filter(r=>r.status==='success').length,errors:records.filter(r=>r.status==='error').length,filtered:records.filter(r=>r.status==='filtered').length},records})}
if(p==='/api/container-resource-namespaces')return ok({namespaces:['demo','default','kube-system']});
if(p==='/api/container-resource-types')return ok(resourceTypes);
if(p==='/api/container-resource-services'){const rows=world(url.searchParams.get('environmentId'),url.searchParams.get('namespace')||'demo');return ok({services:repos.map(name=>({name,key:name,source:'HELM',resourceCount:rows.filter(r=>r.serviceKey===name).length})),groups:[['SHARED','共享资源','shared'],['UNASSIGNED','未归属资源','unassigned'],['CLUSTER','集群资源','cluster']].map(([type,name,key])=>({type,name,resourceCount:rows.filter(r=>r.serviceKey==='group:'+key).length}))})}
if(p==='/api/container-service-resources')return ok({resources:world(url.searchParams.get('environmentId'),url.searchParams.get('namespace')||'demo').filter(r=>r.serviceKey===url.searchParams.get('serviceKey'))});
if(p==='/api/container-resources/preview'||p==='/api/container-resource-changes/preview'){const parsed=parseResource(body);if(parsed.error)return fail(parsed.error,400);return ok({diff:'--- 当前配置\n+++ 模拟新配置\n'+body.yaml.split('\n').map(l=>'+'+l).join('\n'),warnings:['仅修改原型内存数据'],valid:true})}
if(p==='/api/container-resources'&&method==='POST'){const parsed=parseResource(body);if(parsed.error)return fail(parsed.error,400);const rows=world(body.environmentId,body.namespace);if(rows.some(r=>r.name===parsed.obj.metadata.name&&r.kind===parsed.type.kind))return fail('同名资源已存在');const row={...parsed.type,name:parsed.obj.metadata.name,namespace:body.namespace,serviceKey:body.serviceKey,yaml:body.yaml,resourceVersion:'1',status:'Created',managedByHelm:false};rows.push(row);return ok(resourceDocument(row))}
if(p==='/api/container-resources'){const row=world(url.searchParams.get('environmentId'),url.searchParams.get('namespace')||'demo').find(r=>r.name===url.searchParams.get('name')&&r.resource===url.searchParams.get('resource'));return row?ok(resourceDocument(row)):fail('资源不存在',404)}
if(p==='/api/container-resource-changes/apply'){const c=body.coordinates||{};const row=world(body.environmentId,c.namespace||'demo').find(r=>r.name===c.name&&r.resource===c.resource);if(!row)return fail('资源不存在',404);if(String(body.expectedResourceVersion)!==row.resourceVersion)return fail('资源版本已变化，请重新读取');const parsed=parseResource(body);if(parsed.error)return fail(parsed.error,400);row.yaml=body.yaml;row.resourceVersion=String(Number(row.resourceVersion)+1);return ok(resourceDocument(row))}

if(p==='/api/deployment-candidates')return ok({module:'gateway-service',namespaces:['demo','default'],services:repos.map(service=>({service,name:service,version:'27.10'})),workloads:repos.map(name=>({name,kind:'Deployment',deployable:true,reason:'',service:name}))});
if(p.includes('/build-environments/')&&p.endsWith('/storage'))return ok({path:'/workspace/demo',totalBytes:100000000000,availableBytes:68000000000,freeBytes:68000000000,usedBytes:32000000000,usedPercent:32,filesystemUsage:"32%"});
if(p.endsWith('/packages'))return new Response(Uint8Array.from(atob(window.__mockPackage),c=>c.charCodeAt(0)),{headers:{'Content-Type':'application/gzip','Content-Disposition':'attachment; filename=mock-build.tar.gz'}});
if(p.endsWith('/results')){const task=stores['/api/build-tasks'].find(t=>t.id===p.split('/')[3]);const packages=repos.map(service=>({service,filename:service+'.tgz',kind:'directory',size:2048,version:'27.10'}));return ok({packages,comparison:task?.mode==='COMPARE'?repos.map((service,i)=>({service,status:i?'UNCHANGED':'MODIFIED',baseline:packages[i],candidate:packages[i],files:i?[]:[{path:'values.yaml',status:'MODIFIED',binary:false,patch:'-replicas: 1\n+replicas: 2'}]})):null})}
if(p==='/api/quality/jobs'&&method==='POST'){const j={...clone(qualityJob),input:body,parts:qualityParts(body),createdAt:now(),id:'quality-'+Date.now()};stores[p].unshift(j);return ok(j)}
if(p==='/api/deployment-tasks'&&method==='POST'){const t={...body,id:deliveryId(),createdAt:now(),module:'gateway-service',namespace:body.namespace||'demo',revision:1,status:body.mode==='QUICK'?'SUCCEEDED':'AWAITING_REVIEW',events:[event('读取产物与目标环境配置'),event(body.mode==='QUICK'?'模拟快速部署成功':'已生成配置，等待审阅',2,body.mode==='QUICK'?'SUCCEEDED':'AWAITING_REVIEW')],services:Object.fromEntries((body.services||[]).map(service=>[service,{service,stage:body.mode==='QUICK'?'SUCCEEDED':'ANALYZED',values:'replicas: 2\nimage:\n  repository: mock.local/gateway\n  tag: 27.10\nservice:\n  port: 8080\n',replaceItems:[{location:'values.yaml',key:'image.tag',oldValue:'27.09',newValue:'27.10'}],unresolvedImages:[],errors:[]}]))};stores[p].unshift(t);return ok(t)}

if(p==='/api/automation/group-mr/rules'){
 if(method==='PUT'){
  if(body.revision!==ruleSettings.revision)return fail('配置已更新，请重新加载');
  Object.assign(ruleSettings,body,{revision:ruleSettings.revision+1});
 }
 return ok(ruleSettings);
}
if(p==='/api/automation/group-mr/rules/preview'){
 const rules=ruleSettings.rules.filter(r=>r.enabled&&(!r.repo||r.repo===body.repo)).sort((a,b)=>Number(b.high)-Number(a.high));
 return ok({revision:ruleSettings.revision,count:rules.length,prompt:['离线示例 · '+(body.incremental?'增量复检':'首次全量检视'),'MR：${MR_URL}　提交：${CURRENT_SHA}',...ruleSettings.base,...rules.map(r=>r.name+'\n'+r.body),body.knowledge?'服务知识：${KNOWLEDGE}':'','仅使用只读工具，逐条返回 ruleChecks，新增意见放入 findings。'].join('\n\n')});
}
if(p==='/api/automation/group-mr/rules/skill')return ok({content:'离线示例 · 检查逻辑、边界、异常处理、并发、安全、性能、测试和可维护性。'});
if(p.endsWith('/rule-checks'))return ok([ruleSnapshot]);
if(p==='/api/automation/group-mr/submit'&&method==='POST'){
  let target;try{target=new URL(body.url)}catch{return fail('请输入合法的 CodeHub MR 链接',400)}
  const match=target.pathname.match(/^\/(.+)\/merge_requests\/([1-9]\d*)\/?$/);
  if(target.protocol!=='https:'||target.hostname!=='codehub-y.huawei.com'||!match||target.username||target.password||target.search||target.hash)return fail('请输入合法的 CodeHub MR 链接',400);
  const duplicate=pending.find(r=>r.repo===match[1]&&r.iid===match[2]);if(duplicate)return ok({entryId:duplicate.id,duplicate:true});
  const record={id:'manual-'+Date.now(),repo:match[1],iid:match[2],url:target.href,title:'手动提交的演示 MR',sha,previousSha:'',phase:'HUMAN',stage:'HUMAN',status:'模拟检视完成，等待人工审核',source:'manual',notificationReceiver:config.authorizedSender,sender:config.authorizedSender,createdAt:now(),updatedAt:now(),writePending:'',pipelinePassed:true,humanReviewRequired:true,manualGateRequired:true,piReview:{sha,source:'codehub',ok:true,findings:[]},reviewComments:[],events:[{time:now(),phase:'HUMAN',message:'模拟 Agent 检视完成；通知仅在演示中记录'}]};
  pending.unshift(record);workspace(record);return ok({entryId:record.id,duplicate:false});
}
if(['/api/automation/group-mr','/api/automation/group-mr/status'].includes(p)){pending.forEach(workspace);return ok({config,pending,history,metrics:{pending:pending.length,issues:pending.filter(r=>r.phase==='ISSUES').length,mergedToday:history.length},monitor:{lastPollAt:now(),lastSuccessAt:now(),running:false,state:'idle',readCount:30,newCount:24,matchedCount:24,filteredCount:6,message:'模拟监听已连接，等待新消息',logs:[{time:now(),level:'info',message:'模拟读取完成：24 条 MR 已加入检视列表'}]}})}
if(p.endsWith('/group-mr/config')){config={...config,...body};return ok(config)}
if(p.endsWith('/group-mr/records/delete')){for(const id of body.ids||[]){for(const list of [pending,history]){const at=list.findIndex(r=>r.id===id);if(at>=0)list.splice(at,1)}}return ok({deleted:body.ids?.length||0})}
const mr=p.match(/\/group-mr\/records\/([^/]+)\/([^/]+)$/);if(mr){const r=[...pending,...history].find(r=>r.id===decodeURIComponent(mr[1]));if(!r)return fail('模拟 MR 不存在',404);const action=mr[2],w=workspace(r);if(body.sha&&body.sha!==r.sha)return fail('MR 提交已变化，请刷新后核对');
if(action.startsWith('acknowledge-')){r.writePending='';r.phase='HUMAN';return ok(r)}
if(action==='file-context'){const f=w.files.find(f=>f.path===url.searchParams.get('path'))||w.files[0];return ok({sha:r.sha,path:f.path,originalDiff:f.diff,diff:f.diff+'\n // 模拟完整文件上下文\n // additional context'})}
if(action==='workspace'){if(method==='GET')return ok(w);const thread=w.threads.find(t=>t.id===body.discussionId||t.id===body.threadId||t.id===body.id);if(body.action==='resolve'){if(!body.confirmed)return fail('需要确认关闭意见');if(thread)thread.resolved=true;else return fail('意见不存在')}else if(body.action==='reply'){if(!thread)return fail('意见不存在');thread.notes.push({id:'note-'+Date.now(),body:body.body,author:'demo-owner'})}else{w.threads.push({id:'new-'+Date.now(),body:body.body,author:'demo-owner',resolved:false,resolvable:true,path:body.path,line:body.line,headSha:r.sha,fingerprint:'d'.repeat(64),notes:[{id:'new-note',body:body.body,author:'demo-owner'}]})}workspaces[r.id].confirmedOperationId=body.operationId;return ok({ok:true})}
if(action==='review-jobs'){
if(r.running||r.queued||['queued','checking','running'].includes(r.reviewJob?.status))return fail('当前正在执行或排队');
const job=r.reviewJob={id:'job-'+r.id,sha:r.sha,status:'queued'};r.status='审核任务已提交，等待核验';r.queued=true;
setTimeout(()=>{
if(!pending.includes(r)||r.sha!==job.sha)return;
r.queued=false;const current=workspace(r);
if(!current.readiness.ready){job.status='failed';job.error=current.readiness.reason;r.status=job.error;return;}
r.humanReview={...body,sha:r.sha,at:now()};r.phase='REVIEW';r.status='人工审核已通过，后台继续核对门禁与合入';r.running=true;job.status='running';knowledge.reviews.push({id:'review-'+Date.now(),repo:r.repo,iid:r.iid,sha:r.sha,...body});
setTimeout(()=>{if(!pending.includes(r)||r.sha!==job.sha)return;r.running=false;r.updatedAt=now();const latest=workspace(r);if(!latest.readiness.ready){r.phase='ISSUES';r.status=latest.readiness.reason;job.status='failed';job.error=r.status;return;}r.phase='DONE';r.status='检视、审核与合并已完成';r.mergedAt=now();job.status='completed';r.events.push({time:now(),phase:'DONE',message:r.status});pending.splice(pending.indexOf(r),1);history.unshift(r)},350);
},50);
return ok(r,202)}
if(action==='human-review'){
if(r.running||r.queued)return fail('当前正在执行或排队');
if(!w.readiness.ready)return fail('存在未关闭意见或流水线未通过');
const lacksMergePermission=r.phase==='NO_PERMISSION';r.humanReview={...body,at:now()};r.phase=body.decision==='pass'?'REVIEW':'HUMAN';r.status=body.decision==='pass'?'人工审核已通过，正在重新核对提交和门禁':'审核不通过';r.running=body.decision==='pass';knowledge.reviews.push({id:'review-'+Date.now(),repo:r.repo,iid:r.iid,sha:r.sha,...body});
// Match submitReview: acknowledge the human decision, then continue the existing checked workflow.
if(body.decision==='pass')setTimeout(()=>{
if(!pending.includes(r)||r.sha!==body.sha||r.humanReview?.decision!=='pass')return;
r.running=false;r.updatedAt=now();const current=workspace(r);
if(!current.readiness.ready){r.phase='ISSUES';r.status=current.readiness.reason;return;}
if(lacksMergePermission){r.phase='NO_PERMISSION';r.status='当前账号无合并权限';return;}
r.phase='DONE';r.status='检视、审核与合并已完成';r.mergedAt=now();r.events.push({time:now(),phase:'DONE',message:r.status});pending.splice(pending.indexOf(r),1);history.unshift(r);
},400);
return ok(r)}
if(action==='merge'){if(!body.confirmed)return fail('请明确确认合入');if(r.phase==='NO_PERMISSION')return fail('模拟账号没有合并权限');if(!w.readiness.ready||r.humanReview?.decision!=='pass')return fail('请完成检视意见、流水线与人工审核');r.phase='DONE';r.status='已合入';r.mergedAt=now();pending.splice(pending.indexOf(r),1);history.unshift(r);return ok(r)}
if(['continue-review','retry','refresh','recheck'].includes(action)){r.phase=w.readiness.ready?'HUMAN':'ISSUES';r.status='模拟重新检查完成';return ok(r)}r.events.push({at:now(),stage:action,message:'模拟执行 '+action});return ok(r)}
if(p.startsWith('/api/automation/effectiveness')){
  const records=[...pending,...history],reviews=knowledge.reviews,waits=reviews.map(review=>review.waitMs).filter(Number.isFinite).sort((a,b)=>a-b);
  const percentile=portion=>waits.length?waits[Math.ceil(waits.length*portion)-1]:null;
  const taskCount=['/api/auto-ut/tasks','/api/quality/jobs','/api/auto-ut/reports'].reduce((count,path)=>count+stores[path].length,0);
  return ok({days:Number(url.searchParams.get('days')||30),tasks:taskCount+records.length,humanTouches:reviews.length,total:records.length,merged:records.filter(record=>record.phase==='DONE').length,pending:records.filter(record=>!['DONE','FAILED','NO_PERMISSION','INTERRUPTED'].includes(record.phase)).length,anomalies:records.filter(record=>['FAILED','NO_PERMISSION','INTERRUPTED'].includes(record.phase)).length,reviews:reviews.length,rejected:reviews.filter(review=>review.decision==='reject').length,waitMedianMs:percentile(.5),waitP90Ms:percentile(.9),waitMeanMs:waits.length?waits.reduce((sum,value)=>sum+value,0)/waits.length:null,missed:reviews.filter(review=>review.category==='AI 漏检').length,falsePositive:reviews.filter(review=>review.category==='AI 误报').length,knowledge:knowledge.items.filter(item=>item.status==='active').length,knowledgeUses:records.reduce((count,record)=>count+(record.knowledgeIds?.length?1:0),0),stages:{},aiConfirmedRate:null});
}
if(p==='/api/automation/knowledge')return ok(knowledge);if(p.startsWith('/api/automation/knowledge/')){const k=knowledge.items.find(k=>p.includes(k.id));if(k)Object.assign(k,body);return ok(k||{})}
if(p==='/api/platform/overview'){
  const todos=[],utActive=new Set(['DISCOVERED','PREPARING','BASELINE_RUNNING','REPAIRING','VERIFYING','PR_CREATING','MR_PENDING','MR_REPAIRING']);let running=0;
  const add=(item,kind,title,reason,domain,page)=>todos.push({id:item.id,kind,title,reason,time:item.updatedAt||item.createdAt,domain,page});
  for(const task of stores['/api/auto-ut/tasks']){if(utActive.has(task.status)||(task.status==='RESOLVED'&&task.governance?.mrState==='PENDING'))running++;else if(!['RESOLVED','NO_CHANGE'].includes(task.status)||task.governance?.classResults?.some(result=>result.status==='FAILED'))add(task,'ut',task.repository||'UT 治理','UT 任务需要处理','automation','tasks')}
  for(const record of pending){if(record.running||record.phase==='QUEUED')running++;else add(record,'mr',record.repo+' !'+record.iid,record.phase==='HUMAN'?'等待人工审核':record.status,'automation','group-mr')}
  for(const [kind,path] of [['build','/api/build-tasks'],['deploy','/api/deployment-tasks']])for(const task of stores[path]){if(['PENDING','RUNNING','ANALYZING','PREPARING','DEPLOYING'].includes(task.status))running++;if(['FAILED','AWAITING_REVIEW'].includes(task.status))add(task,kind,task.module||task.id,task.status==='AWAITING_REVIEW'?'部署等待确认':kind==='build'?'构建失败':'部署失败','container',kind)}
  for(const [kind,path] of [['quality','/api/quality/jobs'],['report','/api/auto-ut/reports']])for(const task of stores[path]){if(['RUNNING','QUEUED','FETCHING'].includes(task.status))running++;if(['FAILED','PARTIAL','INTERRUPTED'].includes(task.status))add(task,kind,kind==='quality'?'质量检查':'UT 报告获取',kind==='quality'?'质量检查需要处理':'报告获取需要处理','automation','tasks')}
  todos.sort((left,right)=>right.time.localeCompare(left.time));
  return ok({updatedAt:now(),running,attention:todos.length,todos,environments:{total:environments.length,reachable:environments.filter(environment=>environment.connectionStatus==='REACHABLE').length},applications:applications.length});
}
if(p==='/api/auto-ut/report-settings')return ok({config:Object.assign(reportConfig,method==='PUT'?body:{}),nextRunAt:null});
if(p==='/api/quality/settings')return ok(settings[p]||{url:'https://example.test/api/query',datasourceId:4,timeoutSeconds:60,parallel:2,auth:'none'});
if(p.includes('settings')){if(method==='DELETE'){settings[p]={configured:false};return ok(settings[p])}if(method!=='GET')settings[p]={...settings[p],...body};return ok(settings[p]||{configured:true,enabled:false,config:{enabled:false,versions:[],languages:[],command:'mock-only',args:[]}})}
if(p==='/api/connection-tests/preview'||p.endsWith('/test-connection'))return ok({status:'REACHABLE',connectionStatus:'REACHABLE',architecture:'x86_64',latencyMs:32,message:'模拟连接成功'});
if(p==='/api/build-configuration')return ok({cbbWebDevRepository:'https://example.test/CBB-Web-Dev.git',archDesignRepository:'https://example.test/ArchDesign.git',buildCommand:'./build.sh (模拟，不执行)',modules:repos.map(name=>({name})),defaultBranch:'release/R27C10',repositories:repos.map((name,i)=>({id:String(i),name,url:'https://example.test/'+name+'.git',branch:'release/R27C10',enabled:true})),businessRepositories:repos.map(name=>({name,url:'https://example.test/'+name+'.git'})),baseBranch:'release/R27C10'});
if(p.endsWith('/runs'))return ok([]);
if(p.endsWith('/cleanup'))return ok({deleted:0,retained:0});
if(p==='/api/auto-ut/governance'&&method==='GET'){
  const version=url.searchParams.get('version')||'',days=Number(url.searchParams.get('days')||0),cutoff=days?Date.now()-days*86400000:0;
  const records=stores['/api/auto-ut/tasks'].filter(task=>(!version||task.reportVersion===version)&&Date.parse(task.createdAt)>=cutoff);
  const successful=records.filter(task=>['RESOLVED','MR_PENDING','MR_REPAIRING'].includes(task.status)&&task.governance?.mrState!=='CLOSED');
  const services=key=>new Set(successful.filter(task=>task.governance?.[key]?.length).map(task=>task.repository.toLowerCase())).size;
  const cases=key=>new Set(successful.flatMap(task=>(task.governance?.[key]||[]).map(id=>[task.repository.toLowerCase(),task.reportVersion||task.baseBranch,id].join('|')))).size;
  const day=time=>new Date(time+8*3600000).toISOString().slice(0,10),recordDays=new Set(records.map(task=>day(Date.parse(task.governance?.startedAt||task.createdAt))));
  let cursor=Date.now(),streak=0;if(!recordDays.has(day(cursor)))cursor-=86400000;while(recordDays.has(day(cursor))){streak++;cursor-=86400000}
  return ok({records,blockedRecords:[],metrics:{streak,fixedServices:services('fixedIds'),fixedCases:cases('fixedIds'),supplementedServices:services('addedIds'),addedCases:cases('addedIds')}});
}
for(const [base,list]of Object.entries(stores)){if(p!==base&&!p.startsWith(base+'/'))continue;const tail=p.slice(base.length+1),id=tail.split('/')[0],record=list.find(r=>String(r.id)===id);if(method==='GET')return ok(p===base?list:record||[]);if(method==='DELETE'){const at=list.indexOf(record);if(at>=0)list.splice(at,1);return ok({ok:true})}if(record){if(tail.endsWith('/deploy')){record.status='SUCCEEDED';for(const service of Object.values(record.services||{}))service.stage='SUCCEEDED'}if(tail.endsWith('/review'))record.status='AWAITING_REVIEW';Object.assign(record,body);return ok(record)}const created={...body,id:'mock-'+Date.now(),createdAt:now(),updatedAt:now(),status:'SUCCEEDED',revision:0,version:0};if(base.endsWith('/environments'))Object.assign(created,{id:Math.max(0,...environments.map(e=>Number(e.id)))+1,releaseVersion:versions.find(v=>v.id===body.releaseVersionId)||versions[0],connectionStatus:'UNTESTED'});if(base.endsWith('/reports'))Object.assign(created,clone(reports[0]),{id:'report-'+Date.now()});if(base==='/api/platform/applications')created.id=crypto.randomUUID();list.unshift(created);return ok(created)}
return fail('该接口尚未构造模拟响应：'+method+' '+p,501)};
// Block every live transport; external applications remain a local placeholder.
window.XMLHttpRequest=class{open(){throw Error('离线演示禁止真实网络请求')}};
document.addEventListener('submit',event=>event.preventDefault(),true);
window.EventSource=class {constructor(url){this.readyState=1;this.listeners={};this.timer=setTimeout(()=>{if(this.readyState===2)return;const parts=url.split('/'),base='/api/'+parts[2]+'/'+(parts[2]==='auto-ut'?'tasks':''),id=parts[2]==='auto-ut'?parts[4]:parts[3];const list=stores[parts[2]==='auto-ut'?base:'/api/'+parts[2]]||[];const task=list.find(t=>t.id===id);for(const item of task?.events||[event('模拟任务连接成功')]){const payload=parts[2]==='auto-ut'?{...item,type:'message_delta',content:item.message+'\n'}:item;const e={data:JSON.stringify(payload),lastEventId:String(item.sequence)};this.onmessage?.(e);for(const fn of this.listeners.message||[])fn(e)}},80)}addEventListener(type,fn){(this.listeners[type]??=[]).push(fn)}removeEventListener(type,fn){this.listeners[type]=(this.listeners[type]||[]).filter(f=>f!==fn)}close(){this.readyState=2;clearTimeout(this.timer)}};window.WebSocket=class{constructor(){throw Error('原型禁用真实 WebSocket')}};navigator.sendBeacon=()=>false;window.open=()=>{alert('模拟外部链接：本原型不打开真实系统');return null};document.addEventListener('click',e=>{const a=e.target.closest('a');if(a&&a.getAttribute('href')?.startsWith('/api/')){e.preventDefault();const blob=new Blob(['模拟导出记录\nservice,status\ngateway-service,SUCCEEDED'],{type:'text/csv;charset=utf-8'});const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download='mock-export.csv';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);return}if(a&&/^https?:/.test(a.href)&&!a.href.startsWith(location.origin)){e.preventDefault();alert('此链接指向模拟外部系统。')}},true);
window.addEventListener('DOMContentLoaded',()=>{if(typeof tasks!=='undefined'){tasks.push(...stores['/api/build-tasks'].map(t=>({_apiId:t.id,id:'build-'+t.id,kind:'build',input:t.module,environment:t.environmentName,status:t.status==='FAILED'?'failed':'success',statusLabel:t.status==='FAILED'?'失败':'成功',updated:'模拟记录'})));if(typeof render==='function')render(false)}const note=document.createElement('div');note.id='prototype-mode-note';note.textContent='离线交互演示 · 模拟数据 · 刷新重置';note.style='position:fixed;right:12px;bottom:10px;z-index:99999;background:#263347;color:white;padding:6px 12px;border-radius:5px;font:12px system-ui;pointer-events:none';document.body.append(note)});
})();
