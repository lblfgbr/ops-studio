import assert from 'node:assert/strict';
import test from 'node:test';
import {readScreenshot,screenshotSources} from '../src/modules/issues/screenshot-source.js';

const png=Buffer.from('89504e470d0a1a0a','hex');
const inline=(bytes:Buffer,type='png')=>`<img src="data:image/${type};base64,${bytes.toString('base64')}">`;
const run=(html:string)=>Promise.all(screenshotSources(html).map(s=>readScreenshot(s,new AbortController().signal)));

test('按出现顺序解析内嵌 PNG、JPEG、WebP，接受大小写、换行和省略尾部填充，按字节去重，不访问网络',async t=>{
 const fetchMock=t.mock.method(globalThis,'fetch',async()=>{throw Error('不应联网');});
 const jpeg=Buffer.from('ffd8ff','hex'),webp=Buffer.from('RIFF0000WEBP');
 const results=await run('<IMG SRC=" DATA:Image/PNG ; Base64 , iVBO\n Rw0K Ggo ">'+inline(jpeg,'jpg')+
  inline(png)+inline(jpeg,'jpeg')+inline(webp,'webp'));
 assert.deepEqual(results,[{data:png,mime:'image/png'},{data:jpeg,mime:'image/jpeg'},{data:webp,mime:'image/webp'}]);
 assert.equal(fetchMock.mock.callCount(),0);
});

test('编辑器附带媒体参数和不可用的懒加载地址时仍可读取有效内嵌图',async t=>{
 const fetchMock=t.mock.method(globalThis,'fetch',async()=>{throw Error('不应联网');});
 const results=await run('<img src="data:image/png;charset=UTF-8;base64,iVBORw0KGgo=" data-src="https://external.example/test">');
 assert.deepEqual(results,[{data:png,mime:'image/png'}]);
 assert.equal(fetchMock.mock.callCount(),0);
});

test('内嵌图跳过非法 Base64、格式伪装、非图片和主动内容，诊断不回显原文',async t=>{
 const fetchMock=t.mock.method(globalThis,'fetch',async()=>{throw Error('不应联网');});
 const results=await run('<img src="data:image/png;base64,iVBORw0KGgo=private"><img src="data:image/png;base64,iVBO!Rw0KGgo=">'+
  '<img src="data:image/svg+xml;base64,cHJpdmF0ZQ=="><img src="data:text/html,private">'+
  inline(png,'jpeg')+inline(Buffer.from('private'))+'<img src="data:image/png;base64,"><img>');
 assert.equal(results.length,8);
 for(const r of results){
  assert.ok('reason' in r);
  assert.equal(r.state,'skipped');
  assert.doesNotMatch(r.reason,/private|data:|iVBOR|cHJp/);
 }
 assert.equal(fetchMock.mock.callCount(),0);
});

test('内嵌图片按解码后 5 MiB 限制，超限不消耗识别名额',async()=>{
 const full=Buffer.alloc(5*1024*1024+1);
 png.copy(full);
 const results=await run(inline(full)+inline(full.subarray(0,-1)));
 assert.equal(results.length,2);
 const [over,limit]=results;
 assert.ok(over&&'reason' in over&&over.state==='skipped');
 assert.match(over.reason,/5 MB/);
 assert.ok(limit&&'data' in limit);
 assert.equal(limit.data.length,5*1024*1024);
});

test('内嵌占位优先使用原图，允许可信主机，网络图和内嵌图共用 5 张名额',async t=>{
 const hosts=process.env.OPS_DTS_IMAGE_HOSTS;
 process.env.OPS_DTS_IMAGE_HOSTS=' cdn.example, other.example ';
 t.after(()=>{if(hosts===undefined)delete process.env.OPS_DTS_IMAGE_HOSTS;else process.env.OPS_DTS_IMAGE_HOSTS=hosts;});
 const requests:string[]=[];
 t.mock.method(globalThis,'fetch',async(url:string,options:RequestInit)=>{
  requests.push(url);
  assert.equal(options.redirect,'error');
  assert.equal(options.headers,undefined);
  return new Response(png);
 });
 const results=await run('<img src="data:image/png;base64,xxx" data-original="/real?a=1&amp;b=2"><img src="/real?a=1&amp;b=2#dup">'+
  inline(png)+'<img data-src="https://cdn.example/lazy"><img src="/3"><img src="/4"><img src="/5">');
 assert.deepEqual(requests,['https://dts-szv.clouddragon.huawei.com/real?a=1&b=2','https://cdn.example/lazy',
  'https://dts-szv.clouddragon.huawei.com/3','https://dts-szv.clouddragon.huawei.com/4']);
 assert.equal(results.filter(r=>'data' in r).length,5);
 assert.equal(results.length,6);
 const last=results.at(-1);
 assert.ok(last&&'reason' in last&&last.state==='skipped');
 assert.match(last.reason,/5 张/);
});

test('可信 HTTP 地址只用 HTTPS 读取，保留签名、去重，不回退明文或跟随重定向',async t=>{
 const host='dts-szv.clouddragon.huawei.com';
 const calls:string[]=[];
 t.mock.method(globalThis,'fetch',async(url:string,options:RequestInit)=>{
  calls.push(url);
  assert.equal(options.redirect,'error');
  assert.equal(options.headers,undefined);
  if(url.endsWith('/fail'))throw Error('private');
  return new Response(png);
 });
 const results=await run(`<img src="HTTP://${host}:80/a?sig=abc%2F123&amp;n=2#x"><img src="/a?sig=abc%2F123&amp;n=2"><img src="http://${host}/fail">`);
 assert.deepEqual(calls,[`https://${host}/a?sig=abc%2F123&n=2`,`https://${host}/fail`]);
 assert.deepEqual(results[0],{data:png,mime:'image/png'});
 assert.ok(results[1]&&'state' in results[1]&&results[1].state==='failed');
});

test('浏览器临时地址和附件引用不联网，跳过原因区分来源且无原文',async t=>{
 const mock=t.mock.method(globalThis,'fetch',async()=>{throw Error('不应联网')});
 const results=await run('<img src="blob:https://example.org/private"><img src="cid:private"><img src="file:///private">');
 assert.equal(results.length,3);
 for(const [i,pattern] of [/blob/,/cid/,/本地文件/].entries()){
  const result=results[i];
  assert.ok(result&&'reason' in result&&result.state==='skipped');
  assert.match(result.reason,pattern);
  assert.doesNotMatch(result.reason,/private|example/);
 }
 assert.equal(mock.mock.callCount(),0);
});

test('禁止不支持的协议、非默认端口、凭据、不可信主机和无效地址，不回显地址和查询参数',async t=>{
 const fetchMock=t.mock.method(globalThis,'fetch',async()=>{throw Error('不应联网');});
 const host='dts-szv.clouddragon.huawei.com';
 const results=await run([`ftp://${host}`,`http://${host}:8080`,`http://private@${host}`,`http://${host}.invalid`,`https://${host}:8443`,`https://private@${host}`,`//${host}.invalid`,'https://[']
  .map(url=>`<img src="${url}/image?signature=private">`).join(''));
 assert.equal(results.length,8);
 for(const r of results){
  assert.ok('reason' in r);
  assert.equal(r.state,'skipped');
  assert.doesNotMatch(r.reason,/signature|private|huawei|invalid/);
 }
 assert.equal(fetchMock.mock.callCount(),0);
});

test('区分下载错误、格式、响应大小、权限，调用方取消时继续传播中止信号',async t=>{
 const controller=new AbortController();
 t.mock.method(globalThis,'fetch',async(url:string)=>{
  switch(new URL(url).pathname){
   case '/auth':return new Response(null,{status:403,statusText:'private'});
   case '/html':return new Response('<html>private</html>');
   case '/huge':return new Response(Buffer.alloc(5*1024*1024+1));
   case '/empty':return new Response(null,{status:204});
   case '/cancel':controller.abort();break;
  }
  throw Error('private');
 });
 const results=await run('<img src=/auth><img src=/html><img src=/huge><img src=/empty><img src=/error>');
 assert.equal(results.length,5);
 const patterns=[/403/,/PNG/,/5 MB/,/为空/,/下载失败/];
 results.forEach((r,i)=>{
  assert.ok('reason' in r);
  assert.equal(r.state,'failed');
  assert.match(r.reason,patterns[i]!);
  assert.doesNotMatch(r.reason,/private/);
 });
 await assert.rejects(readScreenshot(screenshotSources('<img src=/cancel>')[0]!,controller.signal),{name:'AbortError'});
 await assert.rejects(readScreenshot(screenshotSources(inline(png))[0]!,controller.signal),{name:'AbortError'});
});

test('限制异常描述中的图片标签数量，保留省略提示',async()=>{
 const results=await run('<img>'.repeat(1000));
 assert.equal(results.length,51);
 const last=results.at(-1);
 assert.ok(last&&'reason' in last);
 assert.match(last.reason,/50.*省略/);
 assert.deepEqual(screenshotSources(null),[]);
});
