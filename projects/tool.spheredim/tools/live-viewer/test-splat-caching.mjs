import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rename,unlink,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'vite';
const root=path.dirname(new URL(import.meta.url).pathname),dir=await mkdtemp(path.join(tmpdir(),'viewer-cache-'));
const state=path.join(dir,'state.json'),ply=path.join(dir,'splat.ply'),spz=path.join(dir,'splat.spz'),rad=path.join(dir,'splat.rad');
await writeFile(ply,'old-ply');await writeFile(spz,'spz-data');
await writeFile(state,JSON.stringify({version:1,artifacts:{splat:{file:ply,spzFile:spz,radFile:rad}}}));process.env.SPHEREDIM_STATE=state;
const server=await createServer({root,configFile:path.join(root,'vite.config.mjs'),server:{host:'127.0.0.1',port:0,strictPort:true},logLevel:'silent'});
try{
 await server.listen();const base=`http://127.0.0.1:${server.httpServer.address().port}`;
 let response=await fetch(base+'/api/state');let s=await response.json();assert.equal(s.splatFormat,'spz');const spzVersion=s.splatVersion;
 response=await fetch(base+'/api/splat.spz?v='+spzVersion);assert.equal(await response.text(),'spz-data');assert.match(response.headers.get('cache-control'),/immutable/);
 await writeFile(rad,'0123456789');s=await (await fetch(base+'/api/state')).json();assert.equal(s.splatFormat,'rad');let v=s.splatVersion;
 response=await fetch(base+'/api/splat.rad?v='+v,{headers:{Range:'bytes=2-5'}});assert.equal(response.status,206);assert.equal(response.headers.get('content-range'),'bytes 2-5/10');assert.equal(await response.text(),'2345');assert.match(response.headers.get('cache-control'),/immutable/);
 response=await fetch(base+'/api/splat.rad?v='+v,{headers:{Range:'bytes=20-30'}});assert.equal(response.status,416);
 await writeFile(path.join(dir,'new'),'abcdefghij');await rename(path.join(dir,'new'),rad);response=await fetch(base+'/api/splat.rad?v='+v);assert.equal(response.status,409,'old version must not retrieve replacement bytes');
 s=await (await fetch(base+'/api/state')).json();assert.notEqual(s.splatVersion,v);v=s.splatVersion;response=await fetch(base+'/api/splat.rad?v='+v);assert.equal(await response.text(),'abcdefghij');
 await unlink(rad);await unlink(spz);s=await (await fetch(base+'/api/state')).json();assert.equal(s.splatFormat,'ply');response=await fetch(base+'/api/splat.ply?v='+s.splatVersion);assert.equal(await response.text(),'old-ply');
 response=await fetch(base+'/api/state?geometry='+s.geometryVersion);const etag=response.headers.get('etag');assert.ok(etag);response=await fetch(base+'/api/state?geometry='+s.geometryVersion,{headers:{'If-None-Match':etag}});assert.equal(response.status,304);
 console.log('RAD range and version replacement, SPZ priority, PLY fallback, and poll ETag checks passed');
}finally{await server.close();await rm(dir,{recursive:true,force:true})}
