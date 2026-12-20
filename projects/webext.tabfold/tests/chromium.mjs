// Run against an unpacked build, using a new disposable profile and loopback fixtures.
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';

const dir = resolve('dist/chrome');
const profile = mkdtempSync(join(tmpdir(),'tabfold-'));
let hits = 0;
const server = createServer((req,res) => {
  hits++;
  res.setHeader('Content-Type','text/html');
  res.end('<title>Local fixture ' + req.url.slice(1) + '</title>');
});
server.listen(0, '127.0.0.1');
await once(server,'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const child = spawn('chromium', ['--headless','--disable-background-networking','--no-first-run',
  '--disable-default-apps','--no-default-browser-check','--remote-debugging-pipe',
  '--user-data-dir='+profile, '--disable-extensions-except='+dir, '--load-extension='+dir, 'about:blank'],
  {stdio:['ignore','ignore','inherit','pipe','pipe']});
let counter = 0, buffer = '';
const pending = new Map(), errors = [], network = [];
child.stdio[4].setEncoding('utf8').on('data', data => {
  buffer += data;
  const messages = buffer.split('\0');
  buffer = messages.pop();
  for (const raw of messages) {
    const {id,result,error,method,params} = JSON.parse(raw);
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails);
    if (method === 'Network.requestWillBeSent' && /^https?:/.test(params.request.url)) network.push(params.request.url);
    if (pending.has(id)) {
      pending.get(id)(result,error);
      pending.delete(id);
    }
  }
});
function send(method,params={},sessionId) {
  const id = ++counter;
  return new Promise((ok,fail) => {
    const timer = setTimeout(() => fail(Error('Timeout '+method)), 5000);
    pending.set(id,(result,error) => {
      clearTimeout(timer);
      if (error) fail(Error(error.message));
      else ok(result);
    });
    child.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');
  });
}
async function waitFor(fn) {
  for (let i=0;i<80;i++) {
    const value = await fn();
    if (value) return value;
    await sleep(80);
  }
  throw Error('Timed out waiting for ' + fn);
}
async function attach(targetId) {
  const {sessionId} = await send('Target.attachToTarget',{targetId,flatten:true});
  await send('Runtime.enable',{},sessionId);
  await send('Network.enable',{},sessionId);
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? 'Evaluation failed');
    return result.result.value;
  };
  return {evaluate,sessionId};
}
const targets = async () => (await send('Target.getTargets')).targetInfos;
try {
  const sw = await waitFor(async () => (await targets()).find(t => t.type === 'service_worker' && t.url.endsWith('/background.js')));
  const {evaluate:bg} = await attach(sw.targetId);
  assert.equal(await bg('chrome.action.onClicked.hasListeners()'),true);
  assert.equal(await bg('chrome.contextMenus.onClicked.hasListeners()'),true);
  // Updating an existing item by ID fails if installation never registered it.
  await waitFor(() => bg('chrome.contextMenus.update("library",{enabled:true}).then(()=>true,()=>false)'));
  const url = new URL('library.html',sw.url).href;
  for (const path of ['/a','/b','/pinned']) await bg('chrome.tabs.create({url:"'+base+path+'",pinned:'+ (path==='/pinned') +'}).then(t=>t.id)');
  const {targetId} = await send('Target.createTarget',{url});
  const {sessionId,evaluate:ui} = await attach(targetId);
  const click = selector => ui('document.querySelector("'+selector+'").click()');
  const count = () => ui('document.querySelectorAll(".tab").length');
  await waitFor(() => ui('!!document.querySelector("#save")?.onclick'));
  await waitFor(() => bg('chrome.tabs.query({}).then(ts=>ts.every(t=>t.status==="complete"))'));
  await sleep(300);
  const before = hits;
  await click('#save');
  await waitFor(async () => await count() === 2);
  await waitFor(() => bg('chrome.tabs.query({}).then(ts=>ts.filter(t=>t.url.startsWith("http")).length===1 && ts.some(t=>t.pinned))'));
  await click('.star');
  await waitFor(() => ui('document.querySelector(".star").textContent==="★"'));
  await send('Page.reload',{},sessionId);
  await sleep(300);
  await waitFor(async () => await count() === 2);
  assert.equal(await ui('document.querySelector(".star").textContent'),'★');
  assert.equal(hits,before);
  assert.deepEqual(network,[]);
  await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:profile});
  await click('#transfer');
  await click('#json');
  const file = await waitFor(() => readdirSync(profile).find(n => n.endsWith('.json') && n.startsWith('tabfold-')));
  const backup = readFileSync(join(profile,file),'utf8');
  assert.deepEqual(JSON.parse(backup).groups,await bg('chrome.storage.local.get("groups").then(d=>d.groups)'));
  await click('#manage .close');
  await click('.restore');
  await waitFor(async () => await count() === 0);
  await waitFor(() => bg('chrome.tabs.query({}).then(ts=>ts.filter(t=>t.url.startsWith("http")).length===3)'));
  await click('#transfer');
  await ui('document.querySelector("#paste").value="https://example.invalid/ | <b>literal</b>"');
  await click('#load');
  await waitFor(async () => await count() === 1);
  assert.equal(await ui('document.querySelector(".link").textContent'),'<b>literal</b>');
  assert.deepEqual(network,[]);
  await click('#transfer');
  await ui('document.querySelector("#paste").value='+JSON.stringify(backup));
  await click('#load');
  await waitFor(async () => await count()===3);
  await click('#settings');
  await click('#copy');
  await waitFor(() => bg('chrome.storage.local.get("copy").then(d=>d.copy)'));
  await click('#prefs .close');
  await click('#save');
  await waitFor(async () => await count()===5);
  assert.ok(await bg('chrome.tabs.query({}).then(ts=>ts.filter(t=>t.url.startsWith("http")).length===3)'));
  await click('#settings');
  await send('Page.enable',{},sessionId);
  const erase = click('#clear');
  await waitFor(() => send('Page.handleJavaScriptDialog',{accept:true},sessionId).then(()=>true,()=>false));
  await erase;
  await waitFor(async () => await count()===0);
  assert.deepEqual(await bg('chrome.storage.local.get(null)'),{});
  console.log('PASS: JSON download and reimport, leave-open setting, confirmed full erasure.');
  if (process.env.SCREENSHOT) {
    const examples = [
      ['Weekend reading','The architecture of a browser','Inside a rendering engine','Designing for the keyboard'],
      ['Next trip','Rail timetables','Cycling routes along the coast'],
      ['Kitchen','A guide to sourdough starters','No-knead bread']
    ];
    const groups = examples.map(([name,...titles],i)=>({
      name,created:Date.now()-i*86400000,starred:!i,locked:i===1,
      tabs:titles.map((title,n)=>({title,url:'https://'+['library','notes','journal'][n]+'.example/'+i}))
    }));
    await send('Emulation.setDeviceMetricsOverride',{width:1200,height:890,deviceScaleFactor:1,mobile:false},sessionId);
    await click('#transfer');
    await ui('document.querySelector("#paste").value='+JSON.stringify(JSON.stringify({format:'tabfold-1',groups})));
    await click('#load');
    await waitFor(async () => await count()===7);
    await send('Page.reload',{},sessionId);
    await sleep(400);
    const shot = await send('Page.captureScreenshot',{},sessionId);
    writeFileSync(process.env.SCREENSHOT,Buffer.from(shot.data,'base64'));
  }
  assert.deepEqual(network,[]);
  assert.deepEqual(errors,[]);
  console.log('PASS: Chromium worker registration, save/close, pinned exclusion, star, reload, no extension HTTP(S) observed, group restore, text import.');
} finally {
  const exited = once(child,'exit');
  if (child.exitCode === null) {
    await send('Browser.close').catch(() => child.kill());
    await exited;
  }
  server.close();
  rmSync(profile,{recursive:true,force:true});
}
