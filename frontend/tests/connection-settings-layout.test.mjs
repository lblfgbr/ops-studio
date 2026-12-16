import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
const pause=()=>new Promise(resolve=>setTimeout(resolve,60));
test('settings groups expose one entry per configuration, isolate drawers and save Grafana only',async t=>{
 const writes=[];let connection={url:'https://example.test/query',datasourceId:1,timeoutSeconds:30,parallel:2,auth:'none'};
 const dom=new JSDOM(html,{url:'http://localhost/#/automation/settings',runScripts:'dangerously',beforeParse(w){w.scrollTo=()=>{};w.fetch=async(url,options)=>{if(options?.method)writes.push({url,...options});if(url==='/api/quality/settings'&&options?.method==='PUT')connection=JSON.parse(options.body);return{ok:true,status:200,json:async()=>url==='/api/quality/settings'?{...connection}:url.endsWith('/codehub-settings')?{configured:true}:url.endsWith('/dts-settings')||url.endsWith('/welink-settings')?{configured:false}:url.endsWith('/welink-mcp-settings')?{config:{packageUrl:'https://example.test/pkg',indexUrl:'https://example.test/simple',insecureHosts:''},defaults:{}}:[]};};}});
 t.after(()=>dom.window.close());await pause();const d=dom.window.document;
 assert.deepEqual([...d.querySelectorAll('.studio-setting-section>h2')].map(e=>e.textContent),['执行配置','服务知识','MR 与通知']);
 assert.deepEqual([...d.querySelectorAll('.studio-setting-row [data-qw-drawer]')].map(e=>e.dataset.qwDrawer),['execution','versions','ut-tracking']);
 assert.equal(d.querySelector('[data-qw-drawer="dts"]'),null);
 d.querySelector('[data-portal-page="settings"]').click();await pause();
 assert.equal(dom.window.location.hash,'#/home/settings');
 assert.deepEqual([...d.querySelectorAll('.sc-row [data-qw-drawer]')].map(e=>e.dataset.qwDrawer),['shared-execution','shared-version','mr-settings','dts','codehub','welink','connection','java-settings']);
 assert.equal(d.querySelector('[data-connection-status="codehub"]').textContent,'已配置');assert.equal(d.querySelector('[data-connection-status="dts"]').textContent,'未配置');
 d.querySelector('[data-qw-drawer="dts"]').click();await pause();assert.ok(d.querySelector('#dts-token'));assert.equal(d.querySelector('#welink-token'),null);assert.equal(d.querySelector('[data-qw-save]'),null);d.querySelector('[data-qw-close]').click();
 d.querySelector('[data-qw-drawer="connection"]').click();await pause();assert.equal(d.querySelector('#codehub-token'),null);assert.equal(d.querySelector('#dts-token'),null);assert.equal(d.querySelector('[data-qw-save]').textContent,'保存 Grafana 配置');
 const input=d.querySelector('[data-q-connection="url"]');input.value='https://example.test/new';input.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
 d.querySelector('[data-qw-save]').click();await pause();assert.equal(writes.length,1);assert.equal(writes[0].url,'/api/quality/settings');assert.equal(JSON.parse(writes[0].body).url,'https://example.test/new');
 d.querySelector('[data-qw-drawer="connection"]').click();await pause();const draft=d.querySelector('[data-q-connection="url"]');draft.value='https://example.test/discard';draft.dispatchEvent(new dom.window.Event('input',{bubbles:true}));d.querySelector('[data-qw-close]').click();assert.equal(writes.length,1);
 d.querySelector('[data-qw-drawer="connection"]').click();await pause();assert.equal(d.querySelector('[data-q-connection="url"]').value,'https://example.test/new');
});
test('公共参数保留治理配置，仅更换工号时解绑各版本单号',async t=>{
 let config={username:'w123',workspaceRoot:'/before',ticket:'DTS1',versions:[{version:'R27C10',ticket:'DTS1',baseBranch:'main'}],maxClasses:7};
 const dom=new JSDOM(html,{url:'http://localhost/#/home/settings',runScripts:'dangerously',beforeParse(w){
  w.scrollTo=()=>{};
  w.fetch=async(url,options)=>({ok:true,status:200,json:async()=>{
   if(url!=='/api/auto-ut/report-settings')return [];
   if(options?.method==='PUT')config=JSON.parse(options.body);
   return {config:structuredClone(config)};
  }});
 }});
 t.after(()=>dom.window.close());await pause();
 const d=dom.window.document,open=()=>d.querySelector('[data-qw-drawer="shared-execution"]').click();
 function edit(id,value){const el=d.querySelector(id);el.value=value;el.dispatchEvent(new dom.window.Event('input'));}
 open();assert.equal(d.querySelector('#sc-employee').value,'w123');
 edit('#sc-path','/after');d.querySelector('[data-qw-save]').click();await pause();
 assert.equal(config.workspaceRoot,'/after');assert.equal(config.versions[0].ticket,'DTS1');
 open();edit('#sc-employee','bad');assert.equal(d.querySelector('#sc-employee').checkValidity(),false);
 edit('#sc-employee','a456');assert.equal(d.querySelector('#sc-owner-change').hidden,false);
 assert.equal(d.querySelector('#sc-branch-user').textContent,'a456');
 d.querySelector('[data-qw-save]').click();await pause();
 assert.equal(config.username,'a456');assert.equal(config.ticket,'');assert.equal(config.versions[0].ticket,'');
 assert.equal(config.versions[0].baseBranch,'main');assert.equal(config.maxClasses,7);assert.equal(config.managedSchedules,true);
});
