import {parentPort,workerData} from 'node:worker_threads';
import {createRequire} from 'node:module';

// Isolate the legacy binary parser from the HTTP event loop.
const WordExtractor:new()=>{extract(bytes:Buffer):Promise<{getBody():string}>}=
 createRequire(import.meta.url)('word-extractor');
if(!(workerData instanceof Uint8Array))throw Error('Invalid document');
const doc=await new WordExtractor().extract(Buffer.from(workerData));
parentPort?.postMessage(doc.getBody());
