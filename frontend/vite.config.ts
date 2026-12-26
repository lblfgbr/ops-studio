import {defineConfig} from 'vite'
import {readFileSync,readdirSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const frontendDirectory=resolve(fileURLToPath(import.meta.url),'..')

export default defineConfig({
 root:frontendDirectory,
 plugins:[{
  name:'knowledge-pdf-assets',
  apply:'build',
  buildStart(){
   const pdfDirectory=resolve(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')),'..')
   for(const directory of ['cmaps','standard_fonts','wasm']){
    const base=resolve(pdfDirectory,directory)
    for(const name of readdirSync(base)){
     if(!/^(LICENSE|.*\.(bcmap|ttf|pfb|wasm)$)/.test(name))continue
     this.emitFile({type:'asset',fileName:'assets/pdf/'+directory+'/'+name,source:readFileSync(resolve(base,name))})
    }
   }
  }
 },{
  name:'studio-runtime',
  transformIndexHtml:{
   order:'pre',
   handler(html){
    // Only the main entry renders a base layout synchronously. Fetch its
    // deferred module early and let the browser paint after it has run.
    if(html.includes('id="app"'))return html.replace('</head>','<script type="module" blocking="render" src="/src/studio-runtime.js"></script></head>')
    if(!html.includes('id="issues-app"')&&!html.includes('id="knowledge-app"'))return html;
    return html.replace('</body>','<script type="module" src="/src/studio-runtime.js"></script></body>')
   }
  }
 },{
  name:'studio-first-paint',
  apply:'build',
  transformIndexHtml:{
   order:'post',
   handler(html){
    // Vite rewrites the single main module tag and drops its blocking attribute.
    if(!html.includes('id="app"'))return html
    return html.replace(/<script type="module"(?![^>]*\bblocking=)(?=[^>]*\bsrc=)/,'<script type="module" blocking="render"')
   }
  }
 }],
 server:{proxy:{'/api':{target:process.env.OPS_BACKEND_URL||'http://localhost:8080',configure(proxy){
  proxy.on('proxyReq',(outgoing,req)=>{
   if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||''))outgoing.setHeader('x-kc-remote','1')
  })
 }}}},
 build:{modulePreload:{polyfill:false},rollupOptions:{input:{issues:resolve(frontendDirectory,'issues.html'),main:resolve(frontendDirectory,'index.html'),knowledge:resolve(frontendDirectory,'knowledge.html')}},outDir:resolve(frontendDirectory,'dist'),emptyOutDir:true}
})
