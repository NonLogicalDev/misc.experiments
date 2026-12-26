import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const data=Buffer.from('remote ply fixture');
let hits=0;
const upstream=http.createServer((req,res)=>{hits++;res.writeHead(200,{'Content-Length':data.length});res.end(req.method==='HEAD'?undefined:data)});
await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
const dir=await mkdtemp(path.join(tmpdir(),'spheredim-remote-'));
const state=path.join(dir,'state.json');
const remote=`http://127.0.0.1:${upstream.address().port}/fixture/splat.ply`;
const write=async bytes=>writeFile(state,JSON.stringify({version:1,artifacts:{splat:{remoteUrl:remote,checkpoint:3000,bytes}}}));
await write(data.length);
process.env.SPHEREDIM_STATE=state;
const root=path.dirname(fileURLToPath(import.meta.url));
const viewer=await createServer({root,configFile:path.join(root,'vite.config.mjs'),server:{host:'127.0.0.1',port:0,strictPort:true},logLevel:'silent'});
try {
 await viewer.listen();
 const port=viewer.httpServer.address().port;
 const endpoint=`http://127.0.0.1:${port}`;
 let s=await (await fetch(endpoint+'/api/state')).json();assert.equal(s.splatAvailable,true);assert.ok(s.splatVersion);
 const response=await fetch(endpoint+'/api/splat.ply?url=http://example.com/evil');assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),data);
 await write(data.length+1);s=await (await fetch(endpoint+'/api/state')).json();assert.equal(s.splatAvailable,false,'published size mismatch must not advertise availability');
 assert.ok(hits>=3);console.log('remote scene state and viewer endpoint integration passed');
} finally {await viewer.close();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})}
