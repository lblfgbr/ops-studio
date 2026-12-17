import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import Fastify from 'fastify';
import {ZodError} from 'zod';
import {TaskStore} from '../src/platform/store.js';
import {issueRoutes} from '../src/modules/issues/issues.js';
import {compile} from '../src/modules/issues/rules.js';
import {Models} from '../src/modules/models/models.js';

const path='/api/automation/development-version';
const settings='/api/issues/settings';
function setup(store:TaskStore){
 const app=Fastify();
 app.setErrorHandler((error,_req,reply)=>{
  if(error instanceof ZodError)return reply.code(400).send({message:'输入不符合接口约定'});
  return reply.send(error);
 });
 issueRoutes(app,store);
 return app;
}

test('公共在研版本沿用旧值，独立更新建议分支，不清除旧版模型结果与手工目标',async t=>{
 const store=new TaskStore(':memory:'),app=setup(store);
 t.after(async()=>{await app.close();store.close();});
 const doc=crypto.randomUUID(),id='DTS12345';
 const source='### 1. 故障助手\n- **典型关键词**：FM、告警\n- [服务](ssh://example.org/org/FaultService.git)';
 store.db.exec('CREATE TABLE knowledge_files(id TEXT PRIMARY KEY, content BLOB NOT NULL)');
 store.db.prepare('INSERT INTO knowledge_files VALUES (?,?)').run(doc,Buffer.from(source));
 store.putRecord('kc-document',doc,{name:'故障助手.md',status:'ready'});
 const recognition={enabled:true,documents:[doc],text:true,vision:false,category:true,comments:true,mrs:false};
 const legacy={active:'27B',...recognition};
 store.putRecord('issue-settings','main',legacy);
 const {text,vision}=new Models(store).current();
 const signature=createHash('sha256').update(JSON.stringify([legacy,text.active,text.model,text.url,vision.active,vision.images,vision.model,vision.url,compile([source]).fullText])).digest('hex');
 const ai={business:{result:{业务:'故障助手'},signature,review:false},category:{result:{分类:'功能单',置信度:'高'},signature}};
 store.putRecord('issue-data',id,{id,b:'MAE-MIE V100R027C10B041',c:'',title:'FM',feature:'',detail:'',solution:'',comments:'',projects:[],ai,targetBranch:'custom'});
 assert.deepEqual((await app.inject(path)).json(),{active:'27B'});
 const first=(await app.inject('/api/issues')).json();
 assert.equal(first.legacyRecognitionStamp,signature);
 assert.equal(first.items[0].version.branch,'master');
 assert.deepEqual(first.items[0].ai,ai);
 const updated=await app.inject({method:'PUT',url:path,payload:{active:' 27a ',previous:'27B'}});
 assert.equal(updated.statusCode,200);
 assert.deepEqual(updated.json(),{active:'27A'});
 assert.deepEqual(store.getRecord('issue-settings','main'),recognition);
 assert.equal((await app.inject(settings)).json().active,'27A');
 const list=(await app.inject('/api/issues?since='+first.revision)).json();
 assert.notEqual(list.revision,first.revision);
 assert.equal(list.items[0].version.branch,'br_MAEV100R027C10_release');
 assert.equal(list.items[0].targetBranch,'custom');
 assert.deepEqual(list.items[0].ai,ai);
 assert.equal(list.items[0].fixBlocked,'');
 assert.equal((await app.inject({method:'PUT',url:settings,payload:recognition})).json().active,'27A');
 assert.deepEqual((await app.inject('/api/issues')).json().items[0].ai,ai);
 assert.equal((await app.inject({method:'PUT',url:settings,payload:{...recognition,comments:false}})).statusCode,200);
 assert.equal((await app.inject('/api/issues')).json().items[0].ai.category,undefined);
});

test('升级后沿用旧识别同步缓存，轻量规则签名忽略文档正文和地址变化',async t=>{
 const store=new TaskStore(':memory:'),app=Fastify(),doc=crypto.randomUUID(),id='DTS20001';
 t.after(async()=>{await app.close();store.close();});
 const source='### 1. 故障助手\n- **典型关键词**：告警\n- [服务](ssh://example.org/org/FaultService.git)';
 store.db.exec('CREATE TABLE knowledge_files(id TEXT PRIMARY KEY, content BLOB NOT NULL)');
 const save=(value:string)=>store.db.prepare('INSERT OR REPLACE INTO knowledge_files VALUES (?,?)').run(doc,Buffer.from(value));
 save(source);
 store.putRecord('kc-document',doc,{name:'模块.md',status:'ready'});
 const cfg={active:'27A',enabled:true,documents:[doc],text:false,vision:false,category:true,comments:false,mrs:false};
 store.putRecord('issue-settings','main',cfg);
 const row={dtsBizNo:id,updateAt:'2026-12-16',dtsStatus:'open',currentHandler:'测试'};
 let details=0;
 issueRoutes(app,store,async()=>async(_,params)=>{
  if(params.name==='batchQueryTicket')details++;
  return {content:[{text:JSON.stringify({status:'success',result:{datas:[row],total:1}})}]};
 });
 const list=async()=>(await app.inject('/api/issues')).json();
 const {legacyRecognitionStamp,recognitionStamp}=await list();
 const syncKey=createHash('sha256').update(JSON.stringify([row.updateAt,row.dtsStatus,row.currentHandler,legacyRecognitionStamp])).digest('hex');
 store.putRecord('issue-data',id,{id,b:'',c:'',title:'告警',feature:'',detail:'',solution:'',comments:'',projects:[],warnings:[],syncKey});
 const sync=async()=>(await app.inject({method:'POST',url:'/api/issues/sync'})).json();
 assert.equal((await sync()).updated,0);
 assert.equal(details,0);
 save(source+'\n- **区分点**：只匹配网元诊断');
 assert.notEqual((await list()).recognitionStamp,recognitionStamp);
 assert.equal((await sync()).updated,1);
 save(source.replace('example.org','mirror.example.org')+'\n- **区分点**：只匹配网元诊断\n- **排障步骤**：查日志');
 assert.equal((await sync()).updated,0);
 assert.equal(details,1);
});

test('在研版本拒绝非法值及过期写入，兼容旧识别接口并允许清空',async t=>{
 const store=new TaskStore(':memory:'),app=setup(store);
 t.after(async()=>{await app.close();store.close();});
 const save=(payload:object)=>app.inject({method:'PUT',url:path,payload});
 assert.deepEqual((await app.inject(path)).json(),{active:''});
 for(const body of [{active:'xx'},{active:27},{active:'1027B'},{active:'1C'},{active:'27A',text:false},{}]){
  assert.equal((await save(body)).statusCode,400);
 }
 assert.equal((await app.inject({method:'PUT',url:settings,payload:{active:'27B',comments:true}})).statusCode,200);
 assert.deepEqual((await app.inject(path)).json(),{active:'27B'});
 assert.equal((await save({active:'26A',previous:''})).statusCode,409);
 assert.deepEqual((await app.inject(path)).json(),{active:'27B'});
 assert.equal((await save({active:''})).statusCode,200);
 const cfg=(await app.inject(settings)).json();
 assert.equal(cfg.active,'');
 assert.equal(cfg.comments,true);
});

test('版本切换使建议分支变化时先拒绝旧方案，保留待审状态并允许暂缓',async t=>{
 const store=new TaskStore(':memory:'),app=setup(store);
 t.after(async()=>{await app.close();store.close();});
 const id='DTS76543',seq='aaaaaaaaaaaa',username='w00000001';
 store.putRecord('auto-ut-report-config','main',{config:{username}});
 store.putRecord('issue-data',id,{id,b:'MAE-MIE V100R027C10B041',c:'',title:'告警',feature:'',detail:'',solution:'',
  comments:'',projects:[],warnings:[],manual:{module:'故障助手',category:'功能单'}});
 store.putRecord('issue-fix',seq,{id,seq,branch:'master',source:'master_'+username+'_'+id,created:new Date().toISOString(),
  activeVersion:'27B',suggestedBranch:'master',state:'待确认',review:true,plan:{version:1}});
 await app.inject({method:'PUT',url:path,payload:{active:'27A'}});
 const decide=(action:string)=>app.inject({method:'POST',url:'/api/issues/runs/'+seq+'/'+action,payload:{version:1}});
 const response=await decide('approve');
 assert.equal(response.statusCode,409);
 assert.match(response.json().message,/在研版本已变更/);
 assert.equal(store.getRecord<{state:string}>('issue-fix',seq)?.state,'待确认');
 assert.equal((await decide('hold')).statusCode,200);
});
