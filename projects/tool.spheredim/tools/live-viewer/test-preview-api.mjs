import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build,preview} from 'vite';
const root=path.dirname(fileURLToPath(import.meta.url)),dir=await mkdtemp(path.join(tmpdir(),'viewer-preview-'));
const state=path.join(dir,'state.json'),rad=path.join(dir,'fixture.rad');
await writeFile(rad,'0123456789');await writeFile(state,JSON.stringify({version:1,artifacts:{splat:{radFile:rad}}}));process.env.SPHEREDIM_STATE=state;
const outDir=path.join(dir,'dist');
await build({root,configFile:path.join(root,'vite.config.mjs'),build:{outDir,emptyOutDir:true},logLevel:'silent'});
const server=await preview({root,configFile:path.join(root,'vite.config.mjs'),build:{outDir},preview:{host:'127.0.0.1',port:0,strictPort:true},logLevel:'silent'});
try{
 const base=`http://127.0.0.1:${server.httpServer.address().port}`;
 let r=await fetch(base+'/');assert.equal(r.status,200);
 const stateResponse=await fetch(base+'/api/state'),s=await stateResponse.json();assert.equal(s.splatFormat,'rad');assert.equal(s.splatAvailable,true);
 r=await fetch(base+'/api/splat.rad?v='+s.splatVersion,{headers:{Range:'bytes=1-3'}});assert.equal(r.status,206);assert.equal(await r.text(),'123');
 r=await fetch(base+'/api/reference-frame?frame=0');assert.equal(r.status,404);
 console.log('Vite preview serves viewer APIs and RAD ranges');
}finally{await new Promise(resolve=>server.httpServer.close(resolve));await rm(dir,{recursive:true,force:true})}
