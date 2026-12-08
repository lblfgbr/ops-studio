import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
const source=readFileSync(new URL('../src/knowledge-center.js',import.meta.url),'utf8').replace("import './knowledge-center.css';",'');
const tick=()=>new Promise(r=>setTimeout(r,20));
test('tool loads real data, navigates nested directories and escapes untrusted filenames',async()=>{const dom=new JSDOM('<div id="knowledge-app"></div>',{url:'http://localhost/knowledge.html',runScripts:'outside-only'});try{const {window:w}=dom;w.fetch=async()=>({ok:true,json:async()=>({folders:[{id:'a',parentId:null,name:'业务'},{id:'b',parentId:'a',name:'FMEMate'}],documents:[{id:'d',folderId:'b',name:'<img src=x onerror=alert(1)>.pdf',status:'ready',updatedAt:'2026-12-07'}]})});w.eval(source);await tick();assert.match(w.document.body.textContent,/业务/);assert.equal(w.document.querySelectorAll('img').length,0);w.document.querySelector('[data-action="folder"][data-value="a"]').click();assert.match(w.location.hash,/library/);assert.ok(w.document.querySelector('[data-action="folder"][data-value="b"]'));w.document.querySelector('[data-action="folder"][data-value="b"]').click();assert.match(w.document.body.textContent,/全部资料 \/ 业务 \/ FMEMate/);assert.match(w.document.body.textContent,/可检索/);}finally{dom.window.close();}});
