import {createHash} from 'node:crypto';
import {open,stat} from 'node:fs/promises';
import {remoteSplatURL,remoteSplatHead,proxyRemoteSplat} from './remote-splat.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function localVersion(format,file,info) {
  return hash([format,file,String(info.dev),String(info.ino),String(info.size),String(info.mtimeNs),String(info.ctimeNs)]);
}
// State selects the source; clients may only request a scene and a format.
export async function splatArtifact(loaded,format) {
  const desc=loaded?.scene.artifacts?.splat;if(!desc)return null;
  const file=loaded.resolveScene(format==='rad'?desc.radFile:format==='spz'?desc.spzFile:desc.file);
  if(file){try{const info=await stat(file,{bigint:true});if(info.isFile())return {format,file,version:localVersion(format,file,info)};}catch{}return null}
  if(format!=='ply')return null;
  const remote=remoteSplatURL(desc.remoteUrl);if(!remote)return null;
  const headers=await remoteSplatHead(remote);if(!headers)return null;
  const expected=desc.bytes;
  if(Number.isSafeInteger(expected)&&expected>0&&Number(headers['content-length'])!==expected)return null;
  const etag=typeof headers.etag==='string'&&!headers.etag.startsWith('W/')?headers.etag:null;
  return {format,remote,etag,version:hash([format,remote.href,desc.checkpoint,expected??headers['content-length'],etag,headers['last-modified']])};
}
export async function selectedSplat(loaded) {
  for(const format of ['rad','spz','ply']){const a=await splatArtifact(loaded,format);if(a)return a}
  return null;
}
export async function sendSplat(req,res,loaded,format) {
  if (!['GET','HEAD'].includes(req.method)) { res.statusCode=405; res.end(); return; }
  const a=await splatArtifact(loaded,format);
  if(!a){res.statusCode=404;res.end('Not available');return}
  const url=new URL(req.url,'http://localhost'), requested=url.searchParams.get('v');
  if(requested&&requested!==a.version){res.statusCode=409;res.end('Splat version changed');return}
  if(a.remote){proxyRemoteSplat(req,res,a.remote,undefined,{version:requested&&a.etag?a.version:null,etag:a.etag});return}
  let file;
  try{
    file=await open(a.file,'r');const info=await file.stat({bigint:true});
    if(localVersion(format,a.file,info)!==a.version){await file.close();res.statusCode=409;res.end('Splat version changed');return}
    const size=Number(info.size);if(!Number.isSafeInteger(size))throw Error('File too large');
    let start=0,end=size-1;const range=req.headers.range;
    if(range){const m=/^bytes=(\d*)-(\d*)$/.exec(range);if(!m||(!m[1]&&!m[2])){res.setHeader('Content-Range',`bytes */${size}`);res.statusCode=416;await file.close();res.end();return}
      if(!m[1]){const suffix=Number(m[2]);start=Math.max(0,size-suffix)}else{start=Number(m[1]);if(m[2])end=Math.min(end,Number(m[2]))}
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=size){res.setHeader('Content-Range',`bytes */${size}`);res.statusCode=416;await file.close();res.end();return}
      res.statusCode=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`);
    }
    res.setHeader('Accept-Ranges','bytes');res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Length',Math.max(0,end-start+1));
    res.setHeader('Cache-Control',requested?'private, max-age=31536000, immutable':'no-store');
    res.setHeader('ETag',`"${a.version}"`);
    if(req.method==='HEAD'||size===0){await file.close();res.end();return}
    const stream=file.createReadStream({start,end,autoClose:true});stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
  }catch{if(file)await file.close().catch(()=>{});if(!res.headersSent){res.statusCode=404;res.end('Not available')}else res.destroy()}
}
