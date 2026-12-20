// Run against an unpacked build, using a new disposable profile and loopback fixtures.
import {Readable, Writable} from 'node:stream';
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';

type Target = {targetId: string, type: string, url: string};
type Evaluation = {result: {value: unknown}, exceptionDetails?: {exception?: {description: string}}};
type Reply = (result: unknown, error?: {message: string}) => void;

const dir = resolve('dist/chrome');
const profile = mkdtempSync(join(tmpdir(),'tabfold-'));
let hits = 0;
const server = createServer((req,res) => {
  hits++;
  res.setHeader('Content-Type','text/html');
  res.end('<title>Local fixture ' + req.url?.slice(1) + '</title>');
});
server.listen(0, '127.0.0.1');
await once(server,'listening');
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = 'http://127.0.0.1:' + address.port;
const child = spawn('chromium', ['--headless','--disable-background-networking','--no-first-run',
  '--disable-default-apps','--no-default-browser-check','--remote-debugging-pipe',
  '--user-data-dir='+profile, '--disable-extensions-except='+dir, '--load-extension='+dir, 'about:blank'],
  {stdio:['ignore','ignore','inherit','pipe','pipe']});
let counter = 0, buffer = '';
const pending = new Map<number,Reply>(), errors: unknown[] = [], network: string[] = [];
const commands = child.stdio[3] as Writable;
assert.ok(commands instanceof Writable && child.stdio[4] instanceof Readable);
child.stdio[4].setEncoding('utf8').on('data', data => {
  buffer += data;
  const messages = buffer.split('\0');
  buffer = messages.pop() ?? '';
  for (const raw of messages) {
    const {id,result,error,method,params} = JSON.parse(raw);
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails);
    if (method === 'Network.requestWillBeSent' && /^https?:/.test(params.request.url)) network.push(params.request.url);
    pending.get(id)?.(result,error);
    pending.delete(id);
  }
});
function send<T = void>(method: string,params: object = {},sessionId?: string) {
  const id = ++counter;
  return new Promise<T>((ok,fail) => {
    const timer = setTimeout(() => fail(Error('Timeout '+method)), 5000);
    pending.set(id,(result,error) => {
      clearTimeout(timer);
      if (error) fail(Error(error.message));
      else ok(result as T);
    });
    commands.write(JSON.stringify({id,method,params,sessionId})+'\0');
  });
}
async function waitFor<T>(fn: () => T | Promise<T>) {
  for (let i=0;i<80;i++) {
    const value = await fn();
    if (value) return value;
    await sleep(80);
  }
  throw Error('Timed out waiting for ' + fn);
}
async function attach(targetId: string) {
  const {sessionId} = await send<{sessionId: string}>('Target.attachToTarget',{targetId,flatten:true});
  await send('Runtime.enable',{},sessionId);
  await send('Network.enable',{},sessionId);
  const evaluate = async (expression: string) => {
    const result = await send<Evaluation>('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? 'Evaluation failed');
    return result.result.value;
  };
  return {evaluate,sessionId};
}
const targets = async () => (await send<{targetInfos: Target[]}>('Target.getTargets')).targetInfos;
try {
  const sw = await waitFor(async () => (await targets()).find(t => t.type === 'service_worker' && t.url.endsWith('/background.js')));
  const {evaluate:bg} = await attach(sw.targetId);
  assert.equal(await bg('chrome.action.onClicked.hasListeners()'),true);
  assert.equal(await bg('chrome.contextMenus.onClicked.hasListeners()'),true);
  // Updating an existing item by ID fails if installation never registered it.
  await waitFor(() => bg('chrome.contextMenus.update("library",{enabled:true}).then(()=>true,()=>false)'));
  const url = new URL('library.html',sw.url).href;
  for (const path of ['/a','/b','/pinned']) await bg('chrome.tabs.create({url:"'+base+path+'",pinned:'+ (path==='/pinned') +'}).then(t=>t.id)');
  const {targetId} = await send<{targetId: string}>('Target.createTarget',{url});
  const {sessionId,evaluate:ui} = await attach(targetId);
  const click = (selector: string) => ui('document.querySelector("'+selector+'").click()');
  const count = () => ui('document.querySelectorAll(".tab").length');
  await waitFor(() => ui('!!document.querySelector("#save")?.onclick'));
  await waitFor(() => bg('chrome.tabs.query({}).then(ts=>ts.every(t=>t.status==="complete"))'));
  await sleep(300);
  const before = hits;
  await click('#save');
  await waitFor(async () => await count() === 2);
  await waitFor(() => bg('chrome.tabs.query({}).then(ts=>ts.filter(t=>t.url.startsWith("http")).length===1 && ts.some(t=>t.pinned))'));
  await click('.star');
  await waitFor(() => ui('document.querySelector(".star").ariaPressed==="true"'));
  await send('Page.reload',{},sessionId);
  await sleep(300);
  await waitFor(async () => await count() === 2);
  assert.equal(await ui('document.querySelector(".star").ariaPressed'),'true');
  assert.equal(await ui('document.querySelector(".favicon img").src.includes("/_favicon/")'),true);
  assert.ok(await ui('Array.from(document.querySelectorAll(".favicon img")).every(i=>i.naturalWidth>0)'));
  await click('.fold');
  await waitFor(async () => await count()===0);
  await ui('document.querySelector("#search").value="fixture"; document.querySelector("#search").oninput()');
  assert.equal(await count(),2);
  await ui('document.querySelector("#search").value=""; document.querySelector("#search").oninput()');
  assert.equal(await count(),0);
  await click('.fold');
  await waitFor(async () => await count()===2);
  await click('.more');
  assert.equal(await ui('document.querySelector("#groupMenu").matches(":popover-open")'),true);
  await ui('document.querySelector("#groupMenu").hidePopover()');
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
  await send('Target.activateTarget',{targetId});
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
  await click('#clear');
  assert.ok(await ui('document.querySelector("#confirmAction").open'));
  await click('#acceptAction');
  await waitFor(async () => await count()===0);
  assert.deepEqual(await bg('chrome.storage.local.get(null)'),{});
  console.log('PASS: JSON download and reimport, leave-open setting, confirmed full erasure.');
  {
    const {groups} = await import('./preview.ts');
    const viewport = (width: number,height: number) => send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false},sessionId);
    await viewport(1487,1058);
    await click('#transfer');
    await ui('document.querySelector("#paste").value='+JSON.stringify(JSON.stringify({format:'tabfold-1',groups})));
    await click('#load');
    await waitFor(async () => await count()===18);
    await send('Page.reload',{},sessionId);
    await sleep(400);
    const screenshot = async (suffix: string) => {
      if (!process.env.SCREENSHOT) return;
      await ui('document.fonts.ready.then(()=>true)');
      await sleep(200);
      const shot = await send<{data: string}>('Page.captureScreenshot',{},sessionId);
      writeFileSync(process.env.SCREENSHOT.replace('.png',suffix+'.png'),Buffer.from(shot.data,'base64'));
    };
    await screenshot('');
    await click('#settings');
    await ui('document.querySelector("#copy").focus()');
    for (const type of ['keyDown','keyUp']) {
      await send('Input.dispatchKeyEvent',{type,key:' ',code:'Space',windowsVirtualKeyCode:32},sessionId);
    }
    await waitFor(() => bg('chrome.storage.local.get("copy").then(d=>d.copy)'));
    assert.equal(await ui('document.querySelectorAll("#prefs [role=switch]:checked").length'),1);
    await screenshot('-settings');
    await click('#copy');
    await waitFor(() => bg('chrome.storage.local.get("copy").then(d=>!d.copy)'));
    await click('#prefs .close');
    assert.equal(await ui('getComputedStyle(document.querySelector(".domain")).textAlign'),'right');
    assert.equal(await ui('getComputedStyle(document.querySelector(".removeTab")).opacity'),'1');
    assert.ok(await ui('Array.from(document.querySelectorAll(".favicon img")).every(i=>i.naturalWidth>0)'));
    const search = async (text: string) => {
      await ui('document.querySelector("#search").select()');
      await send('Input.insertText',{text},sessionId);
    };
    const panelOpen = () => ui('document.querySelector("#datePanel").matches(":popover-open")');
    const groupNames = () => ui('Array.from(document.querySelectorAll(".group .name"), b=>b.textContent)');
    const jump = async (name: string) => {
      await ui(`{
        const select = document.querySelector("#jump");
        const option = Array.from(select.options).find(o=>o.textContent.trim().startsWith(${JSON.stringify(name)}));
        select.value = option.value;
        select.dispatchEvent(new Event("change"));
      }`);
      assert.equal(await panelOpen(),false);
    };
    const setRange = async (from: string,to: string) => {
      await ui('document.querySelector("#fromDate").value='+JSON.stringify(from));
      await ui('document.querySelector("#toDate").value='+JSON.stringify(to));
    };
    await click('#dates');
    assert.equal(await panelOpen(),true);
    await jump(String(await ui('document.querySelector("h2").firstChild.textContent')));
    assert.equal(await ui('document.activeElement === document.querySelector("h2")'),true);
    await click('#dates');
    await jump('Fonts & typography');
    assert.equal(await ui('document.activeElement.matches(".name") && document.activeElement.textContent'),'Fonts & typography');
    await ui('scrollTo(0,0)');
    await click('#dates');
    await setRange('2026-12-17','2026-12-15');
    await click('#applyDates');
    assert.equal(await panelOpen(),true);
    assert.ok(await ui('document.querySelector("#datePanel [role=alert]").textContent'));
    assert.equal(await count(),18);
    await click('#dates');
    await click('#dates');
    await setRange('2026-12-15','2026-12-17');
    await screenshot('-dates');
    await click('#applyDates');
    assert.equal(await panelOpen(),false);
    assert.equal(await count(),6);
    assert.deepEqual(await groupNames(),['Fonts & typography','Steam Deck mods']);
    assert.equal(await ui('document.querySelector("#results").textContent'),'20 tabs');
    await search('github CSS');
    assert.equal(await count(),1);
    assert.equal(await ui('document.querySelector(".link").textContent'),'Variable fonts in CSS — Examples and tools');
    await click('#stars');
    assert.equal(await count(),1);
    await click('#clearSearch');
    assert.deepEqual(await groupNames(),['Fonts & typography']);
    assert.equal(await count(),6);
    await click('#all');
    assert.deepEqual(await groupNames(),['Fonts & typography','Steam Deck mods']);
    await click('#resetDates');
    assert.equal(await count(),18);
    assert.equal(await ui('document.querySelector("#resetDates").hidden'),true);
    await search('sbgrd');
    assert.equal(await count(),1);
    await search('subgird');
    assert.equal(await count(),1);
    await search('title:"CSS Subgrid" AND url:"mozilla.org/4" AND before:2026/12/20');
    assert.equal(await count(),1);
    assert.equal(await ui('document.querySelector(".link").textContent'),'CSS Subgrid — MDN');
    await search('title:"CSS Subgrid" AND url:"mozilla.org/4" AND before:2026/12/19');
    assert.equal(await count(),0);
    await search('before:2026/02/31');
    assert.ok(await ui('document.querySelector("#searchError").textContent'));
    assert.equal(await count(),0);
    await search('subgrid');
    assert.equal(await ui('document.querySelector("#searchError").textContent'),'');
    assert.equal(await count(),1,'Only the matching tab should be visible');
    assert.equal(await ui('document.querySelector(".restore").textContent'),'Restore matches');
    assert.equal(await ui('document.querySelector(".count").textContent'),'1 of 8 tabs');
    await search('MDN  subgrid');
    assert.equal(await count(),1);
    await search('github.com CSS');
    assert.equal(await count(),1);
    await search('browser MDN');
    assert.equal(await count(),2);
    await search('tools 16');
    assert.equal(await count(),1);
    await search('garbage-phrase');
    assert.equal(await count(),0);
    await click('#clearSearch');
    assert.equal(await count(),18);
    await viewport(390,844);
    await screenshot('-narrow');
    assert.ok(await ui('document.querySelector(".domain").clientWidth>0'));
    assert.ok(await ui('document.querySelector(".removeTab").getBoundingClientRect().right<=innerWidth'));
    await ui('document.querySelector(".name").textContent="Long title ".repeat(30); document.querySelector(".link").textContent="More words ".repeat(40)');
    for (const w of [320,390,580,620,800,812,1024,1440]) {
      await viewport(w,820);
      assert.ok(await ui('document.documentElement.scrollWidth<=innerWidth'), 'Overflow at '+w);
    }
    await click('.name');
    await ui('document.querySelector("#groupName").value="Renamed group"');
    await click('#saveName');
    await waitFor(() => ui('document.querySelector(".name").textContent==="Renamed group"'));
    await ui('document.querySelector(".removeTab").focus()');
    await click('.removeTab');
    await click('#cancelAction');
    assert.ok(await ui('document.activeElement.matches(".removeTab")'));
    assert.equal(await count(),18);
    await click('.removeTab');
    assert.ok(await ui('document.querySelector("#confirmAction").open'));
    await click('#acceptAction');
    await waitFor(async () => await count()===17);
    assert.ok(await ui('document.activeElement === document.querySelector(".link")'));
    await click('.lock');
    await waitFor(() => ui('document.querySelector(".removeTab").disabled'));
    await click('.more');
    assert.ok(await ui('document.querySelector("#removeGroup").disabled'));
    await ui('document.querySelector("#groupMenu").hidePopover()');
    await click('#stars');
    assert.equal(await count(),13);
    await click('#all');
    await ui('chrome.storage.local.get("groups").then(({groups}) => { const g=groups[0]; g.tabs = Array.from({length:250},(_,i)=>({...g.tabs[0],id:String(i)})); return chrome.storage.local.set({groups:[g]}); })');
    await waitFor(async () => await count()===250);
    assert.ok(await ui('document.querySelector(".group").clientHeight>=250*28'));
    console.log('PASS: folding, search, date jumps, date range and reset, menu, alignment, remove, lock, star filter, 250 tabs, widths 320–1487.');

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
