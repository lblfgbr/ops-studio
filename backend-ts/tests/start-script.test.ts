import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

test('Windows 启动按 lock 校验依赖且日志由 cmd 合并 stderr',async()=>{
 const [start,runner,installer]=await Promise.all([
  readFile('start.bat','utf8'),readFile('scripts/run-logged.ps1','utf8'),readFile('scripts/install-locked.mjs','utf8')
 ]);
 assert.doesNotMatch(start,/npm ci/);
 assert.match(start,/install-locked\.mjs \./);
 assert.match(start,/install-locked\.mjs frontend/);
 assert.match(runner,/\$executionCommand \+ ' 2>&1'/);
 assert.match(installer,/installation skipped/);
 assert.match(installer,/without deleting node_modules/);
});

test('start.bat 内嵌唯一清理逻辑，兼容入口和端口参数一致',async()=>{
 const start=await readFile('start.bat','utf8'),compat=await readFile('scripts/stop-previous.ps1','utf8');
 const marker='# BEGIN EMBEDDED PROCESS CLEANUP';
 const offset=start.lastIndexOf(marker),script=start.slice(offset+marker.length);
 assert.ok(offset>start.lastIndexOf('exit /b 1'));
 assert.match(script,/^\s*param\(/);
 assert.match(script,/\[int\]\$BackendPort = 8080/);
 assert.match(script,/\[int\]\$FrontendPort = 5173/);
 assert.match(compat,/LastIndexOf\(\$marker\)/);
 assert.doesNotMatch(compat,/taskkill/);
 assert.match(start,/--port %FRONTEND_PORT% --strictPort/);
 // Exercise the actual legacy command patterns: generic Vite/host arguments
 // and another checkout's absolute script must not establish ownership.
 const legacy=script.slice(script.indexOf('function Test-LegacyPortOwner'),script.indexOf('function Stop-VerifiedProcess'));
 const patterns=[...legacy.matchAll(/\$line -match '(\(\?i\).*?)'/g)].map(m=>new RegExp(m[1]!.replace('(?i)',''),'i'));
 assert.equal(patterns.length,2);
 assert.ok(patterns[0]!.test('node "dist\\backend-ts\\src\\main.js"'));
 assert.ok(patterns[1]!.test('node .\\node_modules\\vite\\bin\\vite.js --host 127.0.0.1'));
 for(const command of ['node other.js --host 127.0.0.1','node C:\\another\\node_modules\\vite\\bin\\vite.js','node C:\\another\\dist\\backend-ts\\src\\main.js'])assert.ok(patterns.every(pattern=>!pattern.test(command)));
});


test('Windows 启动允许受支持的 Node 22 和 24，拒绝低版本与未验证主版本',async()=>{
 const start=await readFile('start.bat','utf8'),check=start.match(/node -e "([^"\r\n]+)"/);
 assert.ok(check);
 for(const [version,expected]of [['22.22.3',0],['22.23.0',0],['24.15.0',0],['24.19.0',0],['22.22.2',1],['22.21.9',1],['24.14.9',1],['20.19.0',1],['23.0.0',1],['25.0.0',1]] as const){
  let code:number|undefined;runInNewContext(check[1]!,{process:{versions:{node:version},exit:(value:number)=>{code=value;}}});assert.equal(code,expected,version);
 }
});

test('Windows runs the local RAG probe after compilation and before the backend',async()=>{
 const start=await readFile('start.bat','utf8');
 const check=start.indexOf('-LoggedCommand "node dist/backend-ts/src/modules/knowledge/check-rag.js"');
 const backend=start.indexOf('start "Ops Studio Backend"');
 assert.ok(start.indexOf('-LoggedCommand "npm run build"')<check&&check<backend);
 assert.match(start.slice(0,check),/Checking local RAG model[\s\S]*startup\\startup\.log/);
 assert.match(start.slice(check,backend),/if not "%ERRORLEVEL%"=="0" [\s\S]*set "OPS_RAG_KEYWORD_ONLY=1"/);
 assert.doesNotMatch(start.slice(check,backend),/goto|exit \/b/i);
});

test('RAG probe verifies real embeddings and diagnoses missing tokenizer without accessing business data',async()=>{
 const {spawnSync}=await import('node:child_process');
 const {resolve,join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const {mkdtemp,rm,readdir}=await import('node:fs/promises');
 const entry=resolve('dist/backend-ts/src/modules/knowledge/check-rag.js');
 const run=(cwd:string)=>spawnSync(process.execPath,[entry],{cwd,encoding:'utf8',timeout:35000});
 const ok=run(process.cwd());
 assert.equal(ok.status,0,ok.stdout);
 assert.match(ok.stdout,/BGE model file found[\s\S]*ONNX Runtime available[\s\S]*Tokenizer loaded[\s\S]*Embedding test passed \(512 dimensions\)/);
 const scratch=await mkdtemp(join(tmpdir(),'ops-rag-test-'));
 try{
  const missing=run(scratch);
  assert.equal(missing.status,1);
  assert.match(missing.stdout,/Cannot load tokenizer/);
  assert.match(missing.stdout,/keyword search only/);
  assert.deepEqual(await readdir(scratch),[]);
 }finally{await rm(scratch,{recursive:true,force:true});}
});

test('keyword-only startup bypasses the encoder and still matches documents',async()=>{
 const {Retrieval}=await import('../src/modules/knowledge/retrieval.js');
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(':memory:');
 const previous=process.env.OPS_RAG_KEYWORD_ONLY;
 try{
  process.env.OPS_RAG_KEYWORD_ONLY='1';
  let calls=0;
  const retrieval=new Retrieval(db,async()=>{calls++;throw Error('unexpected inference');});
  const result=await retrieval.search([{id:'sample',name:'sample.md',folderId:null,status:'ready',error:'',updatedAt:'',
   sections:[{location:'正文',text:'知识检索启动检查'}]}],'启动检查','',new AbortController().signal);
  assert.equal(result[0]?.documentId,'sample');
  assert.equal(calls,0);
 }finally{
  if(previous===undefined)delete process.env.OPS_RAG_KEYWORD_ONLY;
  else process.env.OPS_RAG_KEYWORD_ONLY=previous;
  db.close();
 }
});
