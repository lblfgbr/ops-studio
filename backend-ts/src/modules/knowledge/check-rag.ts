import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {loadModel,type ModelStage} from './retrieval.js';

const stages:Record<ModelStage,{ok:string;next:string}>={
 model:{ok:'BGE model file found',next:'Cannot load ONNX Runtime. Check the Windows Visual C++ runtime and Node architecture.'},
 runtime:{ok:'ONNX Runtime available',next:'Cannot load tokenizer. Check backend-ts/assets/bge/tokenizer.json and @huggingface/tokenizers.'},
 tokenizer:{ok:'Tokenizer loaded',next:'Cannot initialize BGE. Check the ONNX model file and runtime.'},
 session:{ok:'BGE inference session ready',next:'Embedding test failed. Expected a finite, normalized 512-dimensional vector.'}
};

async function probe(){
 let failure='Missing or empty BGE model. Check node_modules/dsh-recall-models/model_merged.onnx.';
 try{
  const encode=await loadModel(stage=>{
   console.log('[OK] '+stages[stage].ok);
   failure=stages[stage].next;
  });
  const vector=await encode('知识中心本地向量检索自检');
  const norm=Math.hypot(...vector);
  if(vector.length!==512||!Number.isFinite(norm)||Math.abs(norm-1)>0.001)throw Error();
  console.log('[OK] Embedding test passed (512 dimensions)');
 }catch{
  console.log('[WARN] '+failure);
  process.exitCode=1;
 }
}

// Isolate native crashes and hangs from the startup runner. No database or remote model is needed.
if(process.argv[2]==='--probe'){
 await probe();
}else{
 const result=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--probe'],{
  timeout:30000,killSignal:'SIGKILL',stdio:['ignore','inherit','ignore'],windowsHide:true
 });
 if(result.error&&'code' in result.error&&result.error.code==='ETIMEDOUT')console.log('[WARN] RAG self-check timed out after 30 seconds.');
 else if(result.status!==0&&result.status!==1)console.log('[WARN] RAG self-check process stopped unexpectedly.');
 if(result.status!==0||result.error){
  console.log('[WARN] Windows startup will use keyword search only. Fix the issue and restart to check again.');
  process.exitCode=1;
 }
}
