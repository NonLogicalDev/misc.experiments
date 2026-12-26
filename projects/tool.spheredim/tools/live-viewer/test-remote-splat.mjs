import assert from 'node:assert/strict';
import http from 'node:http';
import {remoteSplatURL,remoteSplatHead,proxyRemoteSplat} from './remote-splat.mjs';

for (const bad of ['http://127.0.0.1:65536/job/splat.ply','http://localhost:5196/job/splat.ply','http://127.0.0.1:80/job/splat.ply','http://127.0.0.2:5196/job/splat.ply','http://127.0.0.1:5196/job/splat.ply?x=1','http://127.0.0.1:5196/job/../splat.ply','http://127.0.0.1:5196/job/splat.ply#x','http://user@127.0.0.1:5196/job/splat.ply','https://127.0.0.1:5196/job/splat.ply']) assert.equal(remoteSplatURL(bad),null,bad);
const data=Buffer.from('sample splat bytes');
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const close=server=>new Promise(resolve=>server.close(resolve));
const source=http.createServer((req,res)=>{
  if(req.url.startsWith('/redirect/')){res.writeHead(302,{location:'http://example.com/'});res.end();return}
  res.setHeader('Accept-Ranges','bytes');
  if(req.headers.range){const m=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range);if(!m){res.writeHead(416);res.end();return}const start=+m[1],end=+m[2];res.writeHead(206,{'Content-Range':`bytes ${start}-${end}/${data.length}`,'Content-Length':end-start+1});res.end(data.subarray(start,end+1));return}
  res.writeHead(200,{'Content-Length':data.length});res.end(req.method==='HEAD'?undefined:data);
});
await listen(source);
const url=remoteSplatURL(`http://127.0.0.1:${source.address().port}/job/splat.ply`);
const redirect=remoteSplatURL(`http://127.0.0.1:${source.address().port}/redirect/splat.ply`);
const proxy=http.createServer((req,res)=>proxyRemoteSplat(req,res,req.url==='/redirect'?redirect:url));
await listen(proxy);
try {
 assert.equal((await remoteSplatHead(url))['content-length'],String(data.length));
 assert.equal(await remoteSplatHead(redirect),null);
 const root=`http://127.0.0.1:${proxy.address().port}`;
 let r=await fetch(root);assert.equal(r.status,200);assert.deepEqual(Buffer.from(await r.arrayBuffer()),data);
 r=await fetch(root,{headers:{Range:'bytes=2-6'}});assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),`bytes 2-6/${data.length}`);assert.deepEqual(Buffer.from(await r.arrayBuffer()),data.subarray(2,7));
 r=await fetch(root,{method:'HEAD'});assert.equal(r.status,200);assert.equal(r.headers.get('content-length'),String(data.length));
 r=await fetch(root+'/redirect');assert.equal(r.status,502);
 r=await fetch(root,{headers:{Range:'bytes=1-2,4-5'}});assert.equal(r.status,416);
 console.log('remote splat URL, streaming, range, HEAD and redirect checks passed');
} finally {await close(proxy);await close(source)}
