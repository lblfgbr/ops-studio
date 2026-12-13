import {defineConfig} from 'vite'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const frontendDirectory=resolve(fileURLToPath(import.meta.url),'..')

export default defineConfig({
 root:frontendDirectory,
 plugins:[{
  name:'studio-runtime',
  transformIndexHtml:{
   order:'pre',
   handler(html){
    if(!html.includes('id="app"'))return html;
    return html.replace('</body>','<script type="module" src="/src/studio-runtime.js"></script></body>')
   }
  }
 }],
 server:{proxy:{'/api':{target:process.env.OPS_BACKEND_URL||'http://localhost:8080',configure(proxy){
  proxy.on('proxyReq',(outgoing,req)=>{
   if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||''))outgoing.setHeader('x-kc-remote','1')
  })
 }}}},
 build:{modulePreload:{polyfill:false},rollupOptions:{input:{main:resolve(frontendDirectory,'index.html'),knowledge:resolve(frontendDirectory,'knowledge.html')}},outDir:resolve(frontendDirectory,'dist'),emptyOutDir:true}
})
