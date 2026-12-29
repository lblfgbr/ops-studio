import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import {TaskStore} from '../src/platform/store.js';
import {SshOperations} from '../src/infrastructure/ssh.js';
import {EnvironmentService,environmentInput} from '../src/modules/environment/environment.js';
import {issueEnvironments,type EnvironmentLink} from '../src/modules/issues/issue-environment.js';
import {assessInformation} from '../src/modules/issues/issue-information.js';
import {issueRoutes} from '../src/modules/issues/issues.js';

const config={releaseVersionId:1,type:'CONTAINER',name:'深圳实验室',host:'192.0.2.1',sshPort:22,
 password:'sensitive-ssh',rootPassword:'sensitive-root',
 businessPlaneUrl:'https://portal.example.test:443/ui?user=sensitive',businessPlaneUser:'sensitive-user',businessPlanePassword:'sensitive-pass',
 managementPlaneUrl:'https://192.0.2.2:8443/osmu',managementPlaneUser:'sensitive-id',managementPlanePassword:'sensitive-web'};
const vm={...config,type:'VM',sshUser:'sensitive-user',name:'上海实验室',host:'192.0.2.10',managementPlaneUrl:'https://vm.example.test'};
const matched=({id,name,type}:{id:number;name:string;type:string},match:string)=>({state:'matched',id,name,type,match});

test('识别已配置环境名和前后台地址，地址须完整命中，多命中和资料冲突不猜测',t=>{
 const store=new TaskStore(':memory:'),service=new EnvironmentService(store,new SshOperations());
 t.after(()=>store.close());
 const first=service.create(environmentInput.parse(config));
 service.create(environmentInput.parse(vm));
 const envs=issueEnvironments(store);
 function link(detail:string,title='',warnings:string[]=[],comments='',notes:string[]=[]){
  const input={title,detail,warnings,comments};
  return envs.resolve(input,assessInformation(input,undefined),notes);
 }
 assert.deepEqual(link('【发生环境】深圳实验室'),matched(first,'名称'));
 assert.deepEqual(link('发送环境：深圳实验室 发生时间：2026-10-23'),matched(first,'名称'));
 assert.deepEqual(link('前台IP：192.0.2.2 后台IP：192.0.2.10'),{state:'ambiguous'});
 assert.deepEqual(link('','【深圳实验室】导出失败'),matched(first,'名称'));
 assert.deepEqual(link('后台IP：192.0.2.1:22'),matched(first,'后台地址'));
 assert.deepEqual(link('管理面地址：https://192.0.2.2:8443/my/url'),matched(first,'管理面地址'));
 assert.deepEqual(link('','',[],'前台：192.0.2.2'),matched(first,'管理面地址'));
 assert.deepEqual(link('','',[],'',['发生环境：深圳实验室']),matched(first,'名称'));
 assert.deepEqual(link('发生环境： https://PORTAL.example.test:8443/login'),{state:'ambiguous'});
 assert.deepEqual(link('发生环境：深圳实验室，前台：https://PORTAL.example.test:8443/login'),matched(first,'名称'));
 assert.deepEqual(link('发生环境：深圳实验室，后台：192.0.2.10'),{state:'ambiguous'});
 assert.deepEqual(link('发生环境：深圳实验室，发生环境：上海实验室'),{state:'ambiguous'});
 assert.deepEqual(link('发生环境：深圳实验室','',['详情未更新']),{state:'unknown'});
 assert.deepEqual(link('深圳实验室 未复现。'),{state:'unknown'});
 assert.deepEqual(link('参考链接 https://192.0.2.2/path'),{state:'unknown'});
 for(const detail of ['发生环境：深圳实验室2','后台：192.0.2.100','发生环境：https://192.0.2.2.other.test',
  '发生环境：https://other.example.test/192.0.2.2','前台：https://portal.example.test@192.0.2.2'])
  assert.deepEqual(link(detail),{state:'missing'},detail);
});

test('环境信息段识别各入口，旧初判未提供时仍核对地址，不采纳密码、参考链接或其他段落',t=>{
 const store=new TaskStore(':memory:'),service=new EnvironmentService(store,new SshOperations());
 t.after(()=>store.close());
 const first=service.create(environmentInput.parse(config));
 const second=service.create(environmentInput.parse({...vm,businessPlaneUrl:'https://vm.example.test'}));
 const envs=issueEnvironments(store);
 const prior=assessInformation({title:'',detail:''},undefined);
 assert.equal(prior.发生环境.状态,'未提供');
 const link=(detail:string,manualEnvironmentId?:number)=>envs.resolve({title:'',comments:'',detail,...manualEnvironmentId?{manualEnvironmentId}:{}},prior,[]);
 const backend=matched(first,'后台地址');
 assert.deepEqual(link('【环境信息】 OSMU：https://192.0.2.31:31945 MAE： https://192.0.2.34:31943 OM 192.0.2.1 后台密码：…'),backend);
 assert.deepEqual(link('【环境信息】\nOSMU：https://192.0.2.31:31945\nMAE：https://192.0.2.34:31943\nOM：192.0.2.1'),backend);
 assert.deepEqual(link('【环境信息】OSMU：https://192.0.2.2:31945'),matched(first,'管理面地址'));
 assert.deepEqual(link('【环境信息】MAE:https://portal.example.test:31943'),matched(first,'业务面地址'));
 const empty={title:'',detail:'',comments:''},entry='OM 192.0.2.1';
 for(const field of ['title','detail','comments'])
  assert.deepEqual(envs.resolve({...empty,[field]:entry},prior,[]),backend,field);
 assert.deepEqual(envs.resolve(empty,prior,[entry]),backend);
 assert.deepEqual(link('导出失败。\nMAE:https://portal.example.test:31943'),matched(first,'业务面地址'));
 assert.deepEqual(link('OSMU：https://192.0.2.2:31945 OM 192.0.2.10'),{state:'ambiguous'});
 assert.deepEqual(link('OM 查询失败'),{state:'unknown'});
 assert.deepEqual(link('对照环境：\nOM 192.0.2.10'),{state:'unknown'});
 assert.deepEqual(link('【环境信息】OM 192.0.2.31 参考资料： OM 192.0.2.1'),{state:'missing'});
 assert.deepEqual(link('OM 192.0.2.1 备注： OM 192.0.2.10'),backend);
 assert.deepEqual(link('【参考资料】\nOM 192.0.2.10'),{state:'unknown'});
 assert.deepEqual(link('参考链接：\nMAE：https://vm.example.test'),{state:'unknown'});
 const conflict='【环境信息】OSMU：https://192.0.2.2:31945 OM 192.0.2.10';
 assert.deepEqual(link(conflict),{state:'ambiguous'});
 assert.deepEqual(link(conflict,second.id),matched(second,'手动关联'));
 assert.deepEqual(link('【环境信息】后台IP：192.0.2.1 OM 192.0.2.10'),{state:'ambiguous'});
 assert.deepEqual(link('【环境信息】后台IP：192.0.2.31 后台密码： 192.0.2.10'),{state:'missing'});
 assert.deepEqual(link('【环境信息】OM 192.0.2.31\n问题描述：\nOM 192.0.2.10'),{state:'missing'});
 assert.deepEqual(link('环境信息：OSMU：https://192.0.2.31；OM:192.0.2.1:22'),backend);
 assert.deepEqual(link('【环境信息】深圳实验室'),matched(first,'名称'));
 assert.deepEqual(link('【环境信息】待补充'),{state:'unknown'});
 assert.deepEqual(link('【环境信息】OM 192.0.2.1 未复现'),{state:'unknown'});
 assert.deepEqual(link('【环境信息】MAE：https://user@192.0.2.1:8443'),{state:'missing'});
 for(const suffix of ['后台密码： 192.0.2.10','参考链接 https://vm.example.test','【参考资料】OM 192.0.2.10'])
  assert.deepEqual(link('【环境信息】 OM 192.0.2.1 '+suffix),backend,suffix);
});

test('新增环境即时命中，手动关联独立于推断、抓取、忽略和 DTS 同步，分析预览使用当前关联',async t=>{
 const app=Fastify(),store=new TaskStore(':memory:'),service=new EnvironmentService(store,new SshOperations());
 t.after(async()=>{await app.close();store.close();});
 const api='/api/issues',id='DTS12345';
 const row={dtsBizNo:id,briefDesc:'无法保存',dtsStatus:'DTS009',detailDesc:'前台地址：https://portal.example.test/'};
 const response=(result:unknown)=>({content:[{text:JSON.stringify({status:'success',result})}]});
 let calls=0;
 issueRoutes(app,store,async()=>async(method,params)=>{
  if(method==='initialize'){calls++;return {};}
  if(params.name==='getUserInfo')return response({displayName:'测试账号'});
  if(params.name==='listByVersionAndHead')return response({total:1,datas:[row]});
  assert.equal(params.name,'batchQueryTicket');
  return response({datas:[row]});
 });
 const post=(path:string,payload:object)=>app.inject({method:'POST',url:api+path,payload});
 const list=async(since='')=>(await app.inject(api+'?since='+since)).json<{revision:string;items:{environmentLink:EnvironmentLink;ignored:boolean}[]}>();
 const link=(environmentId:number|null)=>post('/'+id+'/environment',{environmentId});
 const preview=()=>post('/analysis/preview',{id,branch:'master',repositories:[]});
 const fetch=()=>post('/fetch',{ids:[id]});
 assert.equal((await app.inject({method:'PUT',url:api+'/settings',payload:{mrs:false}})).statusCode,200);
 assert.deepEqual((await fetch()).json().items[0].environmentLink,{state:'missing'});
 const before=await list();
 assert.deepEqual(await list(before.revision),{unchanged:true});
 const first=service.create(environmentInput.parse(config));
 const auto=matched(first,'业务面地址');
 const ready=await list(before.revision);
 assert.deepEqual(ready.items[0]?.environmentLink,auto);
 const choices=await app.inject(api+'/environments');
 assert.deepEqual(choices.json(),{items:[{id:first.id,name:config.name,host:config.host,type:config.type,version:'R27C10'}]});
 const initial=await preview();
 assert.equal(initial.statusCode,200,initial.body);
 assert.deepEqual(initial.json().environmentLink,auto);
 assert.doesNotMatch(choices.body+initial.body+JSON.stringify(ready),/sensitive|192\.0\.2\.2|managementPlane|businessPlane|password/i);
 assert.equal(calls,1);
 const second=service.create(environmentInput.parse({...vm,businessPlaneUrl:'https://vm.example.test'}));
 for(const value of [{},{environmentId:'1'},{environmentId:0},{environmentId:first.id,host:'host'}]){
  assert.equal((await post('/'+id+'/environment',value)).statusCode,400);
 }
 assert.equal((await post('/DTS12346/environment',{environmentId:first.id})).statusCode,404);
 assert.equal((await link(999)).statusCode,409);
 const manual=matched(second,'手动关联');
 const chosen=await link(second.id);
 assert.equal(chosen.statusCode,200);
 assert.deepEqual(chosen.json(),{environmentLink:manual});
 assert.deepEqual((await preview()).json().environmentLink,manual);
 assert.deepEqual((await link(null)).json(),{environmentLink:auto});
 await post('/ignore',{ids:[id],ignored:true});
 await link(second.id);
 assert.equal(calls,1);
 assert.deepEqual((await fetch()).json().items[0].environmentLink,manual);
 assert.equal((await post('/sync',{})).statusCode,200);
 const saved=await list();
 assert.equal(saved.items[0]?.ignored,true);
 assert.deepEqual(saved.items[0]?.environmentLink,manual);
 const renamed=service.update(second.id,environmentInput.parse({...vm,businessPlaneUrl:'https://vm.example.test',name:'异地实验室',version:second.version}));
 const changed=await list(saved.revision);
 assert.deepEqual(changed.items[0]?.environmentLink,matched(renamed,'手动关联'));
 service.delete(second.id);
 assert.deepEqual((await list(changed.revision)).items[0]?.environmentLink,auto);
 assert.equal((await link(second.id)).statusCode,409);
 assert.deepEqual((await preview()).json().environmentLink,auto);
 assert.equal(calls,3);

 row.detailDesc='<p>【环境信息】</p><p>OSMU：https://192.0.2.31:31945<br>MAE：https://192.0.2.34:31943</p><p>OM 192.0.2.1 后台密码：…</p><p>备注： OM 192.0.2.2</p>';
 const backend=matched(first,'后台地址');
 assert.deepEqual((await fetch()).json().items[0].environmentLink,backend);
 assert.deepEqual((await list()).items[0]?.environmentLink,backend);
 assert.deepEqual((await preview()).json().environmentLink,backend);
 assert.equal(calls,4);
});
