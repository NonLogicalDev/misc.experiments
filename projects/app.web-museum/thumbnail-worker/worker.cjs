'use strict';

// Replay archive content in an isolated browser profile. A local allow-list proxy
// prevents unrecorded network resources from becoming part of the preview.
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright-core');

const port = Number(process.env.WEB_LIBRARY_THUMBNAIL_APP_PORT || 8080);
const upstreamHost = process.env.WEB_LIBRARY_THUMBNAIL_APP_HOST || '127.0.0.1';
const dataDir = process.env.WEB_LIBRARY_DATA_DIR || '/data';
const browserPath = process.env.WEB_LIBRARY_CHROMIUM || '/usr/bin/chromium';
const interval = 60_000;
const retryAfter = 15 * 60_000;
const retryTimes = new Map();
const origin = `http://127.0.0.1:${port}`;
let currentArchiveId = null;

function proxyServer() {
  const server = http.createServer((req, res) => {
    let url;
    try { url = new URL(req.url); } catch { res.writeHead(400).end(); return; }
    const allowedPath = currentArchiveId && (
      url.pathname === `/archives/${currentArchiveId}` ||
      url.pathname === `/api/archives/${currentArchiveId}` ||
      url.pathname === `/api/archives/${currentArchiveId}/file` ||
      url.pathname === `/api/archives/${currentArchiveId}/content` ||
      url.pathname.startsWith(`/api/archives/${currentArchiveId}/content/`) ||
      url.pathname === `/api/archives/${currentArchiveId}/replay.warc` ||
      url.pathname === `/api/archives/${currentArchiveId}/replay.warc.gz` ||
      url.pathname.startsWith('/assets/') || url.pathname.startsWith('/replay-web-page/')
    );
    if (url.origin !== origin || req.method !== 'GET' || !allowedPath) {
      if (process.env.WEB_LIBRARY_THUMBNAIL_DEBUG) console.error(`blocked ${req.method} ${url.origin}${url.pathname}`);
      res.writeHead(403).end(); return;
    }
    const upstream = http.request({ hostname: upstreamHost, port, path: url.pathname + url.search,
      method: 'GET', headers: { ...req.headers, host: `127.0.0.1:${port}` } }, response => {
      res.writeHead(response.statusCode, response.headers); response.pipe(res);
    });
    upstream.on('error', () => res.writeHead(502).end());
    upstream.end();
  });
  server.on('connect', (_req, socket) => socket.destroy());
  return server;
}

async function capture(proxy, archive, dir) {
  currentArchiveId = archive.id;
  let browser;
  let context;
  try {
    browser = await chromium.launch({ executablePath: browserPath, headless: true,
      args: [`--proxy-server=http://127.0.0.1:${proxy.address().port}`, '--proxy-bypass-list=<-loopback>',
        '--disable-quic', '--disable-background-networking'] });
    context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    if (process.env.WEB_LIBRARY_THUMBNAIL_DEBUG) {
      page.on('console', message => console.error(`browser ${message.type()}: ${message.text()}`));
      page.on('requestfailed', request => console.error(`browser request failed: ${request.url()} ${request.failure()?.errorText}`));
    }
    const temp = path.join(dir, `${archive.sha256}.${process.pid}.tmp`);
    if (archive.format === 'html') {
      await page.goto(`${origin}/api/archives/${encodeURIComponent(archive.id)}/content`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForTimeout(3_000);
      try {
        await page.screenshot({ path: temp, type: 'png', timeout: 20_000 });
        await fs.rename(temp, path.join(dir, `${archive.sha256}.png`));
      } finally { await fs.rm(temp, { force: true }); }
      return;
    }
    await page.goto(`${origin}/archives/${encodeURIComponent(archive.id)}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // The iframe can load the SPA fallback before its replay service worker is
    // active. Reload after registration so the replay scope controls the iframe.
    const workerDeadline = Date.now() + 30_000;
    while (!await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration('/replay-web-page/');
      return Boolean(registration?.active);
    })) {
      if (Date.now() > workerDeadline) throw new Error('replay service worker did not activate');
      await page.waitForTimeout(250);
    }
    if (process.env.WEB_LIBRARY_THUMBNAIL_DEBUG) console.error('worker registration:', await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration('/replay-web-page/');
      return { scope: registration?.scope, script: registration?.active?.scriptURL };
    }));
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    if (process.env.WEB_LIBRARY_THUMBNAIL_DEBUG) console.error(`browser URL: ${page.url()}`);
    const replay = page.locator('replay-web-page');
    await replay.waitFor({ timeout: 30_000 });
    // ReplayWeb.page runs two nested frames and a service worker. A frame URL
    // containing /w/ establishes that replay started, rather than saving loading UI.
    const deadline = Date.now() + 30_000;
    while (!page.frames().some(frame => frame.url().includes('/replay-web-page/w/'))) {
      if (Date.now() > deadline) {
        if (process.env.WEB_LIBRARY_THUMBNAIL_DEBUG) console.error(`timeout URL: ${page.url()} body: ${(await page.locator('body').innerText()).slice(0, 500)}`);
        throw new Error('archive replay did not start');
      }
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(5_000);
    try {
      await replay.screenshot({ path: temp, type: 'png', timeout: 20_000 });
      await fs.rename(temp, path.join(dir, `${archive.sha256}.png`));
    } finally { await fs.rm(temp, { force: true }); }
  } finally {
    currentArchiveId = null;
    if (context) await context.close();
    if (browser) await browser.close();
  }
}

async function main() {
  const dir = path.join(dataDir, 'thumbnails');
  await fs.mkdir(dir, { recursive: true });
  const proxy = proxyServer();
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve); });
  try {
    for (;;) {
      try {
        const response = await fetch(`http://${upstreamHost}:${port}/api/archives`);
        if (!response.ok) throw new Error(`archive listing returned ${response.status}`);
        for (const archive of await response.json()) {
          if (!/^[0-9a-f]{64}$/.test(archive.sha256) || (archive.format !== 'html' && !archive.original_url)) continue;
          const file = path.join(dir, `${archive.sha256}.png`);
          if (await fs.stat(file).catch(() => null)) continue;
          if ((retryTimes.get(archive.sha256) || 0) > Date.now()) continue;
          try { await capture(proxy, archive, dir); console.log(`thumbnail ready: ${archive.id}`); }
          catch (err) { retryTimes.set(archive.sha256, Date.now() + retryAfter); console.error(`thumbnail failed: ${archive.id}: ${err.message}`); }
        }
      } catch (err) { console.error(`thumbnail scan: ${err.message}`); }
      await new Promise(resolve => setTimeout(resolve, interval));
    }
  } finally { proxy.close(); }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
