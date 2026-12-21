import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {FixError} from '../src/modules/issues/fix-log.js';
import {piStream} from '../src/modules/issues/fix-pi.js';
import {independentChanges,remoteBases,reviewReads} from '../src/modules/issues/fix-remote.js';

const old='a'.repeat(40),next='b'.repeat(40);
const first={name:'Website',sha:old},second={name:'Service',sha:old};
const page='website/src/features/alert/Panel.vue';
const unrelated='website/src/features/report/Chart.vue';
const raw=':100644 100644 '+old+' '+next+' M\0';
const delta=(path:string)=>raw+path+'\0'+'1\t2\t'+path+'\0';

test('变更判断同时核对文件类型、统计及目录边界，不以文件名不同直接放行',()=>{
 const files=[page,'docs/alert.md'];
 for(const path of [unrelated,'reports/src/main/java/Report.java','guides/reports/report.md'])
  assert.ok(independentChanges(delta(path),files),path);
 for(const path of [page,page.toUpperCase(),'website/src/features/alert/dialogs/Help.vue','website/src/features/report/Panel.vue',
  'website/src/router/alertRoutes.ts','website/src/features/report/store/state.ts','website/src/utils/http.ts',
  'website/src/components/Alert.vue','website/src/features/report/vite.config.ts','docs/other.md','AGENTS.md','pom.xml',
  '.github/workflows/report.md','app/src/../report.md','app/src/name\nTest.java','docs/\uFFFD.md'])
  assert.equal(independentChanges(delta(path),files),false,path);
 const valid=delta(unrelated);
 assert.equal(independentChanges(valid,['AGENTS.md']),false);
 assert.equal(independentChanges(valid,files,'对照 Chart.vue 的实现'),false);
 for(const output of ['',valid.slice(0,-1),valid.replace('1\t2','-\t-'),valid.replace('100644','120000'),
  valid.replace('100644','100755'),valid.replace(' M\0',' R\0'),valid.replace(' M\0',' A\0'),
  valid.replace(' M\0',' D\0'),valid.replace(unrelated,'other.md'),valid+'trailing'])
  assert.equal(independentChanges(output,files),false,output);
 assert.equal(independentChanges(valid,[]),false);
});

test('方案依据合并 Pi 读取、仓内知识和上版记录，保留完整相对路径但不进入展示事件',()=>{
 const reads=reviewReads(),cwd=resolve('work'),events:string[]=[];
 const stream=piStream(e=>events.push(e.body),undefined,path=>reads.observe(cwd,path));
 const read=(path:string)=>stream.line(JSON.stringify({type:'tool_execution_start',toolName:'read',toolCallId:'call',args:{path}}));
 read(join(cwd,'Website','more','File.vue'));
 read('.\\Service\\src\\Logic.java');
 const scope=reads.scope([first,second],['Website/'+page,'Service/src/Api.java'],{
  moduleName:'Test',version:'V1',services:[],repositoryEnabled:true,knowledgeStatus:'',knowledge:[],logStatus:'',log:undefined,
  repositories:[{repository:'Website',revision:old,status:'ok',summary:'',refs:[{location:'docs/rule.md#L6',excerpt:'note'}]}]
 },[{name:'Service',files:['legacy/Rule.java']}]);
 assert.deepEqual(scope,[{name:'Website',files:['docs/rule.md','more/File.vue',page]},
  {name:'Service',files:['legacy/Rule.java','src/Api.java','src/Logic.java']}]);
 assert.doesNotMatch(events.join(','),/more|src|Service|Website/);
 assert.deepEqual(reads.scope([first,second],undefined),[]);
 assert.deepEqual(reads.scope([first,second],['Service/../Other.java']),[]);
 assert.deepEqual(reads.scope([first,second],['Service/src/Api.java']).map(r=>r.name),['Service']);
 read('../outside');
 assert.deepEqual(reads.scope([first,second],['Service/src/Api.java']),[]);
});

test('缺少已核验路径、伪造路径、远端历史重写及查询出错均保留带仓名的拦截原因',async()=>{
 const scope=reviewReads().scope([first],[page]);
 assert.deepEqual(scope,[{name:first.name,files:[page]}]);
 for(const fail of ['ls-tree','merge-base','history','diff','ls-remote','edit','missing']){
  const commands:string[]=[];
  await assert.rejects(remoteBases('.',[first],'master',async args=>{
   commands.push(args[1]!);
   switch(args[1]){
    case 'ls-remote':return next+'\trefs/heads/master'+(fail==='ls-remote'?'\nextra':'');
    case 'ls-tree':return fail==='ls-tree'?'':'100644 blob '+old+'\t'+page+'\0';
    case 'fetch':return '';
    case 'rev-parse':return next;
    case 'merge-base':
     if(fail==='merge-base')throw new FixError('private git failure');
     return fail==='history'?'c'.repeat(40):old;
    case 'diff':return fail==='diff'?'truncated':delta(unrelated);
    default:assert.fail('意外命令');
   }
  },{repo:first.name,citations:'',edits:fail==='edit'?[unrelated]:[],scope:fail==='missing'?[]:scope}),
  {message:'Website 远端目标分支已变化，请重新发起分析'});
  if(['ls-remote','missing','ls-tree'].includes(fail))assert.ok(!commands.includes('fetch'));
 }
});
