import http from 'node:http';

// This URL comes only from trusted scene state, never from the browser.
// Restrict it to a single file on IPv4 loopback with no redirect or query.
export function remoteSplatURL(value) {
  if (typeof value !== 'string' || !/^http:\/\/127\.0\.0\.1:[0-9]+\/[a-z0-9][a-z0-9-]{0,63}\/splat\.ply$/.test(value)) return null;
  try {
    const url = new URL(value);
    const port = Number(url.port);
    return Number.isInteger(port) && port >= 1024 && port <= 65535 ? url : null;
  } catch { return null; }
}

export function remoteSplatHead(url, request = http.request) {
  return new Promise(resolve => {
    const upstream = request(url, {method:'HEAD'}, response => {
      response.resume();
      resolve(response.statusCode === 200 ? response.headers : null);
    });
    upstream.setTimeout(3000, () => upstream.destroy());
    upstream.on('error', () => resolve(null));
    upstream.end();
  });
}

export function proxyRemoteSplat(req, res, url, request = http.request, cache = {}) {
  if (!['GET','HEAD'].includes(req.method)) { res.statusCode=405; res.end(); return; }
  const headers={};
  if(cache.etag)headers['if-match']=cache.etag;
  if (req.headers.range) {
    if (!/^bytes=\d*-\d*$/.test(req.headers.range) || req.headers.range === 'bytes=-') { res.statusCode=416; res.end(); return; }
    headers.range=req.headers.range;
  }
  const upstream=request(url,{method:req.method,headers},response=>{
    if (![200,206,416].includes(response.statusCode)) { response.resume(); res.statusCode=502; res.end('Splat source unavailable'); return; }
    res.statusCode=response.statusCode;
    for (const name of ['content-type','content-length','content-range','accept-ranges']) if(response.headers[name]!==undefined) res.setHeader(name,response.headers[name]);
    res.setHeader('Cache-Control',cache.version?'private, max-age=31536000, immutable':'no-store');
    if(cache.version)res.setHeader('ETag',`"${cache.version}"`);
    response.on('error',()=>res.destroy());
    response.pipe(res);
  });
  upstream.setTimeout(30000,()=>upstream.destroy());
  upstream.on('error',()=>{if(!res.headersSent){res.statusCode=502;res.end('Splat source unavailable')}else res.destroy()});
  res.on('close',()=>upstream.destroy());
  upstream.end();
}
