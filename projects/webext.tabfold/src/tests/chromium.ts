import {checkTabGroups} from './tab-groups.ts';
// Run against an unpacked build, using a new disposable profile and loopback fixtures.
import {Readable, Writable} from 'node:stream';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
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

// Chrome's optional permission dialog is browser UI, outside the DevTools page.
// Run the entire fixture on a private X server. Never send keys to a host display.
if (!process.argv.includes('--virtual-display')) {
  const {WAYLAND_DISPLAY, DISPLAY, XAUTHORITY, ...env} = process.env;
  const child = spawnSync('xvfb-run',['-a','-s','-screen 0 1280x960x24 -nolisten tcp',
    process.execPath,import.meta.path,'--virtual-display'],{env,stdio:'inherit'});
  if (child.error) throw child.error;
  process.exit(child.status ?? 1);
}
assert.match(process.env.DISPLAY ?? '',/^:\d+$/);
assert.match(process.env.XAUTHORITY ?? '',/\/xvfb-run\.[^/]+\/Xauthority/);

const dir = process.env.CHROME_UNPACKED || resolve(process.env.OUT_DIR || 'dist','chrome');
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
const child = spawn('chromium', ['--ozone-platform=x11','--disable-gpu','--disable-background-networking','--no-first-run',
  '--disable-default-apps','--no-default-browser-check','--remote-debugging-pipe',
  '--user-data-dir='+profile, '--disable-extensions-except='+dir, '--load-extension='+dir, 'about:blank'],
  {stdio:['ignore','ignore','inherit','pipe','pipe']});
let pickers = 0;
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
    if (method === 'Page.fileChooserOpened') pickers++;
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
  const evaluate = async (expression: string,userGesture = false) => {
    const result = await send<Evaluation>('Runtime.evaluate',{expression,userGesture,awaitPromise:true,returnByValue:true},sessionId);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? 'Evaluation failed');
    return result.result.value;
  };
  return {evaluate,sessionId};
}
const targets = async () => (await send<{targetInfos: Target[]}>('Target.getTargets')).targetInfos;
try {
  const sw = await waitFor(async () => (await targets()).find(t => t.type === 'service_worker' && t.url.endsWith('/background.js')));
  const {evaluate:bg} = await attach(sw.targetId);
  await waitFor(() => bg('chrome.action?.onClicked.hasListeners()'));
  assert.equal(await bg('chrome.contextMenus.onClicked.hasListeners()'),true);
  // Updating an existing item by ID fails if installation never registered it.
  await waitFor(() => bg('chrome.contextMenus.update("library",{enabled:true}).then(()=>true,()=>false)'));
  await waitFor(() => bg('chrome.contextMenus.update("sidebar",{enabled:true}).then(()=>true,()=>false)'));
  const url = new URL('library.html',sw.url).href;
  for (const path of ['/a','/b','/pinned']) await bg('chrome.tabs.create({url:"'+base+path+'",pinned:'+ (path==='/pinned') +'}).then(t=>t.id)');
  const {targetId} = await send<{targetId: string}>('Target.createTarget',{url:'about:blank'});
  const {sessionId,evaluate:ui} = await attach(targetId);
  await send('Page.enable',{},sessionId);
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    globalThis.cspViolations = [];
    document.addEventListener('securitypolicyviolation', event => {
      cspViolations.push([event.effectiveDirective,event.blockedURI,event.sourceFile,event.lineNumber]);
    });
  `},sessionId);
  const checkPolicy = async () => assert.deepEqual(await ui('globalThis.cspViolations'),[]);
  await send('Page.navigate',{url},sessionId);
  const input = (selector: string,value: string) => ui(`{
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event("input",{bubbles:true}));
    field.dispatchEvent(new Event("change",{bubbles:true}));
  }`);
  const click = (selector: string) => ui('document.querySelector("'+selector+'").click()');
  const key = async (key: string,code: string,windowsVirtualKeyCode: number) => {
    for (const type of ['keyDown','keyUp']) {
      await send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode},sessionId);
    }
  };
  type Point = {x:number, y:number};
  const center = (selector: string,index = 0) => ui(`{
    const rect = document.querySelectorAll(${JSON.stringify(selector)})[${index}].getBoundingClientRect();
    ({x:rect.x + rect.width/2, y:rect.y + rect.height/2});
  }`) as Promise<Point>;
  const mouse = (type: string,point: Point,modifiers = 0) => send('Input.dispatchMouseEvent',{
    type,...point,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:type==='mouseMoved'?0:1,modifiers
  },sessionId);
  const count = () => ui('document.querySelectorAll("[data-testid=tab]").length');
  const rows = async (n: number) => {
    try {
      await waitFor(async () => await count() === n);
    } catch (cause) {
      await checkPolicy();
      assert.deepEqual(errors,[]);
      throw new Error(`Expected ${n} tabs, saw ${await count()}. ${await ui('document.body.innerText.slice(0,800)')}`,{cause});
    }
  };
  const icons = () => waitFor(() => ui(`Array.from(document.querySelectorAll("[data-testid=tab]"))
    .every(row => {
      const image = row.querySelector("[data-testid=favicon] img");
      return image?.naturalWidth > 0 && image.width === 18 && image.height === 18;
    })`));
  const ready = () => waitFor(() => ui('!!document.querySelector("[data-testid=empty]")'));
  await ready();
  await waitFor(() => ui('!document.querySelector("#library").inert'));
  await waitFor(() => bg('chrome.tabs.query({}).then(ts=>ts.every(t=>t.status==="complete"))'));
  await sleep(300);
  const before = hits;
  await click('#save');
  await rows(2);
  const savedName = String(await bg('chrome.storage.local.get("groups").then(d=>d.groups[0].name)'));
  assert.match(savedName,/^([A-Z])[a-z]+ \1[a-z]+$/);
  await waitFor(() => bg('chrome.tabs.query({}).then(ts=>ts.filter(t=>t.url.startsWith("http")).length===1 && ts.some(t=>t.pinned))'));
  await ui('globalThis.originalTab = document.querySelector("[data-testid=tab]"); true');
  await click('[data-testid=star]');
  await waitFor(() => ui('document.querySelector("[data-testid=star]").ariaPressed==="true"'));
  assert.ok(await ui('originalTab === document.querySelector("[data-testid=tab]")'),'Starring a group should retain its tab node');
  await checkPolicy();
  await send('Page.reload',{},sessionId);
  await sleep(300);
  await rows(2);
  assert.equal(await ui('document.querySelector("[data-testid=star]").ariaPressed'),'true');
  assert.equal(await ui('document.querySelector("[data-testid=favicon] img").src.includes("/_favicon/")'),true);
  await icons();
  await click('[data-testid=fold]');
  await rows(0);
  assert.equal(await ui('document.querySelector("[data-testid=name]").textContent'),savedName);
  await input('#search','"'+savedName+'"');
  await rows(2);
  await input('#search','');
  await rows(0);
  await click('[data-testid=fold]');
  await rows(2);
  await click('[data-testid=more]');
  assert.equal(await ui('document.querySelector("#groupMenu").matches(":popover-open")'),true);
  assert.ok(await ui(`{
    const menu = document.querySelector("#groupMenu").getBoundingClientRect();
    const opener = document.querySelector("[data-testid=more]").getBoundingClientRect();
    Math.abs(menu.right-opener.right)<2 && Math.abs(menu.top-opener.bottom)<2
  }`),'Group menu should anchor to its opener');
  await ui('document.querySelector("#groupMenu").hidePopover()');
  assert.equal(hits,before);
  assert.deepEqual(network,[]);
  await ui('document.querySelector("#all").focus()');
  await key('/','Slash',191);
  await waitFor(() => ui('document.activeElement.id==="search"'));
  await send('Input.insertText',{text:'url:"/a"'},sessionId);
  await rows(1);
  await key('Escape','Escape',27);
  await rows(2);
  assert.equal(await ui('document.querySelector("#search").value'),'');

  // A background capture notification must reveal the newly saved group even with every filter active.
  await click('#stars');
  await input('#search','url:"/a"');
  await rows(1);
  await click('#dates');
  await input('#toDate','2000-01-01');
  await click('#applyDates');
  await rows(0);
  assert.ok(await ui('document.querySelector("#stars").ariaPressed==="true" && !!document.querySelector("#resetDates")'));
  await bg('chrome.runtime.sendMessage({message:"Saved fixture tabs."})');
  await rows(2);
  assert.ok(await ui('document.querySelector("#all").ariaPressed==="true" && !document.querySelector("#resetDates") && !document.querySelector("#search").value'));
  assert.ok(await ui('document.querySelector("#status").innerText.includes("Saved fixture tabs.")'));

  // Identical capture messages must still reset a new search.
  await input('#search','url:"/a"');
  await rows(1);
  assert.equal(await ui('getComputedStyle(document.querySelector("[data-testid=grip]")).visibility'),'hidden');
  await bg('chrome.runtime.sendMessage({message:"Saved fixture tabs."})');
  await rows(2);

  // Drag the second tab above the first using the browser's native drag and drop.
  assert.equal(await ui('getComputedStyle(document.querySelector("[data-testid=grip]")).visibility'),'visible');
  const drag = async (from: Point,to: Point) => {
    await mouse('mousePressed',from);
    for (let step=1;step<=6;step++) {
      await mouse('mouseMoved',{x:from.x+(to.x-from.x)*step/6,y:from.y+(to.y-from.y)*step/6});
    }
    // Send one move within the destination so Chromium delivers dragover after dragenter.
    await mouse('mouseMoved',{x:to.x+1,y:to.y});
    await mouse('mouseReleased',to);
  };
  await drag(await center('[data-testid=grip]',1),await center('[data-testid=grip]'));
  await waitFor(() => ui('document.querySelector("[data-testid=link]").textContent==="Local fixture b"'));
  const reordered = await bg('chrome.storage.local.get("groups").then(d=>d.groups[0].tabs.map(t=>t.url))');
  assert.deepEqual(reordered,[base+'/b',base+'/a']);

  // Default click retains the entry. Ctrl-click still retains it after opting out.
  const openAndKeep = async (modifiers: number) => {
    const link = await center('[data-testid=link]');
    await mouse('mousePressed',link,modifiers);
    await mouse('mouseReleased',link,modifiers);
    const copy = await waitFor(async () => (await targets()).find(t => t.type==='page' && t.url===base+'/b'));
    await waitFor(() => ui('document.querySelector("#notice").textContent==="Opened saved tabs."'));
    assert.deepEqual(await bg('chrome.storage.local.get("groups").then(d=>d.groups[0].tabs.map(t=>t.url))'),reordered);
    assert.equal((await targets()).filter(t => t.type==='page' && t.url.startsWith(base)).length,2);
    await send('Target.closeTarget',{targetId:copy.targetId});
    await send('Target.activateTarget',{targetId});
    await rows(2);
  };
  await openAndKeep(0);
  await click('#settings');
  assert.equal(await ui('document.querySelector("#keep").ariaChecked'),'true');
  await click('#keep');
  await waitFor(() => bg('chrome.storage.local.get("keep").then(d=>d.keep===false)'));
  await click('#prefs [data-testid=close]');
  await openAndKeep(2);
  console.log('PASS: search shortcuts, background filter reset, native drag reorder and Ctrl-click.');
  await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:profile});
  await click('#transfer');
  await click('#json');
  const file = await waitFor(() => readdirSync(profile).find(n => n.endsWith('.json') && n.startsWith('tabfold-')));
  const backup = readFileSync(join(profile,file),'utf8');
  assert.deepEqual(JSON.parse(backup).groups,await bg('chrome.storage.local.get("groups").then(d=>d.groups)'));
  await click('#manage [data-testid=close]');
  await click('[data-testid=restore]');
  await rows(0);
  await waitFor(() => bg('chrome.tabs.query({}).then(ts=>ts.filter(t=>t.url.startsWith("http")).length===3)'));
  await send('Target.activateTarget',{targetId});
  await click('#transfer');
  await input('#paste','https://example.invalid/ | <b>literal</b>');
  await click('#load');
  await rows(1);
  assert.equal(await ui('document.querySelector("[data-testid=link]").textContent'),'<b>literal</b>');
  assert.deepEqual(network,[]);
  await click('#transfer');
  const {root} = await send<{root:{nodeId:number}}>('DOM.getDocument',{},sessionId);
  const {nodeId} = await send<{nodeId:number}>('DOM.querySelector',{nodeId:root.nodeId,selector:'#file'},sessionId);
  await send('DOM.setFileInputFiles',{nodeId,files:[join(profile,file)]},sessionId);
  await waitFor(async () => await ui('document.querySelector("#paste").value') === backup);
  // Exact clears the previous selection before opening the chooser again.
  await send('Page.setInterceptFileChooserDialog',{enabled:true},sessionId);
  const picker = await center('#fileChoose');
  await mouse('mousePressed',picker);
  await mouse('mouseReleased',picker);
  await waitFor(() => pickers===1);
  await waitFor(() => ui('document.querySelector("#file").value===""'));
  await input('#paste','Replace me');
  await send('DOM.setFileInputFiles',{nodeId,files:[join(profile,file)]},sessionId);
  await waitFor(async () => await ui('document.querySelector("#paste").value') === backup);
  await send('Page.setInterceptFileChooserDialog',{enabled:false},sessionId);
  await waitFor(() => ui('!document.querySelector("#load").disabled'));
  await click('#load');
  await rows(3);
  // Move the later group first, then drop its last tab onto the other header.
  const headers = '[data-testid=head]';
  const first = await ui('document.querySelector("[data-testid=group]").id');
  await drag(await center(headers,1),await center(headers));
  await waitFor(async () => await ui('document.querySelector("[data-testid=group]").id') !== first);
  const single = await ui('document.querySelector("[data-testid=group]").querySelectorAll("[data-testid=tab]").length===1') ? 0 : 1;
  await drag(await center('[data-testid=grip]',single===0 ? 0 : 2),await center(headers,1-single));
  await waitFor(() => ui('document.querySelectorAll("[data-testid=group]").length===1'));
  await rows(3);
  assert.equal(await ui('Array.from(document.querySelectorAll("[data-testid=link]")).at(-1).textContent'),'<b>literal</b>');
  await click('#settings');
  await click('#copy');
  await waitFor(() => bg('chrome.storage.local.get("copy").then(d=>d.copy)'));
  await click('#prefs [data-testid=close]');
  await click('#save');
  await rows(5);
  assert.ok(await bg('chrome.tabs.query({}).then(ts=>ts.filter(t=>t.url.startsWith("http")).length===3)'));
  await click('#settings');
  await waitFor(() => ui('!document.querySelector("#keep").disabled'));
  await click('#keepLabel');
  await waitFor(() => bg('chrome.storage.local.get("keep").then(d=>d.keep===true)'));
  await click('#clear');
  assert.equal(await ui('document.querySelector("#acceptAction").textContent'),'Erase library');
  assert.ok(await ui('document.querySelector("#confirmAction").open'));
  await click('#acceptAction');
  await rows(0);
  assert.deepEqual(await bg('chrome.storage.local.get(null)'),{});
  // A failed library command must not set the error in the settings dialog.
  await click('#settings');
  await click('#json');
  await waitFor(() => ui('document.querySelector("#notice").textContent==="The library is empty."'));
  assert.equal(await ui('document.querySelector("#prefs [role=alert]").textContent'),'');
  await click('#prefs [data-testid=close]');
  await click('#transfer');
  await input('#paste','invalid import');
  await click('#load');
  await waitFor(() => ui('!!document.querySelector("#manage [role=alert]").textContent'));
  await ui('document.querySelector("#manage").close()');
  await waitFor(() => ui('!document.querySelector("#paste").value'));
  await click('#transfer');
  assert.equal(await ui('document.querySelector("#manage [role=alert]").textContent'),'');
  await click('#manage [data-testid=close]');
  console.log('PASS: JSON download and reimport, leave-open setting, confirmed full erasure.');
  {
    const {groups} = await import('./preview.ts');
    const viewport = (width: number,height: number) => send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false},sessionId);
    await viewport(1487,1058);
    await click('#transfer');
    await input('#paste',JSON.stringify({format:'tabfold-1',groups}));
    await click('#load');
    await rows(18);
    await checkPolicy();
    await send('Page.reload',{},sessionId);
    await sleep(400);
    await rows(18);
    const screenshot = async (suffix: string, panel?: string) => {
      if (!process.env.SCREENSHOT) return;
      await ui('document.fonts.ready.then(()=>true)');
      await sleep(200);
      const clip = panel ? await ui(`{
        const rect = document.querySelector(${JSON.stringify(panel)}).getBoundingClientRect();
        ({x:rect.left,y:rect.top,width:rect.width,height:rect.height,scale:1});
      }`) : suffix==='-search' ? {x:0,y:0,width:1487,height:212,scale:1} : undefined;
      const shot = await send<{data: string}>('Page.captureScreenshot',{clip},sessionId);
      writeFileSync(process.env.SCREENSHOT.replace('.png',suffix+'.png'),Buffer.from(shot.data,'base64'));
    };
    await mouse('mouseMoved',{x:1,y:1});
    await screenshot('');
    const sample = await ui('chrome.storage.local.get("groups")');
    for (const width of [820,1024,1487,1920,2560]) {
      await viewport(width,940);
      assert.ok(await ui(`{
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const bar = rect('#bar'), grip = rect('[data-testid=grip]'), title = rect('[data-testid=link]');
        const groupTitle = document.querySelector('[data-testid=name]');
        const start = groupTitle.getBoundingClientRect().left + parseFloat(getComputedStyle(groupTitle).paddingLeft);
        bar.width <= 1200 && Math.abs(2*bar.x + bar.width - document.documentElement.clientWidth) < 2 &&
          Math.abs(start-title.x)<2 && Math.abs(title.left-rect('[data-testid=head]').left-64)<1 &&
          title.left-grip.right <= 32 && grip.width >= 24 &&
          rect('[data-testid=tab]').height===28 && rect('[data-testid=domain]').width<=270
      }`),'List alignment and density at '+width);
    }
    await viewport(1487,1058);
    await click('#settings');
    assert.ok(await ui('document.querySelector("#keep").ariaChecked==="true" && document.querySelector("#copy").ariaChecked==="false"'));
    await screenshot('-settings','#prefs');
    await ui('document.querySelector("#copy").focus()');
    await key(' ','Space',32);
    await waitFor(() => bg('chrome.storage.local.get("copy").then(d=>d.copy)'));
    await waitFor(() => ui('document.querySelectorAll("#prefs [role=switch][aria-checked=true]").length===2'));
    await click('#copy');
    await waitFor(() => bg('chrome.storage.local.get("copy").then(d=>!d.copy)'));
    await click('#prefs [data-testid=close]');
    assert.equal(await ui('getComputedStyle(document.querySelector("[data-testid=domain]")).textAlign'),'right');
    assert.equal(await ui('getComputedStyle(document.querySelector("[data-testid=removeTab]")).opacity'),'1');
    await icons();
    const search = async (text: string) => {
      await ui('document.querySelector("#search").select()');
      await send('Input.insertText',{text},sessionId);
    };
    const panelOpen = () => ui('document.querySelector("#datePanel").matches(":popover-open")');
    const groupNames = () => ui('Array.from(document.querySelectorAll("[data-testid=group] [data-testid=name]"), b=>b.textContent)');
    const jump = async (name: string) => {
      await ui(`{
        const select = document.querySelector("#jump");
        const option = Array.from(select.options).find(o=>o.textContent.trim().startsWith(${JSON.stringify(name)}));
        select.value = option.value;
        select.dispatchEvent(new Event("change",{bubbles:true}));
      }`);
      assert.equal(await panelOpen(),false);
    };
    const setRange = async (from: string,to: string) => {
      await input('#fromDate',from);
      await input('#toDate',to);
    };
    await click('#dates');
    assert.equal(await panelOpen(),true);
    await jump(String(await ui('document.querySelector("[data-testid=periodName]").textContent')));
    assert.equal(await ui('document.activeElement === document.querySelector("h2")'),true);
    await click('#dates');
    await jump('Fonts & typography');
    assert.equal(await ui('document.activeElement.matches("[data-testid=name]") && document.activeElement.textContent'),'Fonts & typography');
    await ui('scrollTo(0,0)');
    await click('#dates');
    await setRange('2026-12-17','2026-12-15');
    await click('#applyDates');
    assert.equal(await panelOpen(),true);
    await waitFor(() => ui('document.querySelector("#datePanel [role=alert]")?.textContent'));
    await rows(18);
    await click('#dates');
    assert.equal(await panelOpen(),false);
    await click('#dates');
    assert.equal(await ui('document.querySelector("#datePanel [role=alert]").textContent'),'');
    assert.equal(await ui('document.querySelector("#fromDate").value'),'');
    await setRange('2026-12-15','2026-12-17');
    assert.equal(await ui('document.querySelector("#jump").selectedOptions[0].textContent'),'Choose a section or group…');
    assert.ok(await ui('Math.abs(document.querySelector("#datePanel").getBoundingClientRect().right-document.querySelector("#save").getBoundingClientRect().right)<2'));
    await screenshot('-dates','#datePanel');
    await click('#applyDates');
    assert.equal(await panelOpen(),false);
    await rows(6);
    assert.deepEqual(await groupNames(),['Fonts & typography','Steam Deck mods']);
    assert.equal(await ui('document.querySelector("#results").textContent'),'20 tabs');
    await click('#dates');
    await setRange('2026-01-01','2026-02-01');
    await rows(6);
    await ui('document.querySelector("#datePanel").hidePopover()');
    await waitFor(() => ui('document.querySelector("#fromDate").value==="2026-12-15"'));
    await click('#dates');
    assert.equal(await ui('document.querySelector("#toDate").value'),'2026-12-17');
    await click('#dates');
    await search('github CSS');
    await rows(1);
    assert.equal(await ui('document.querySelector("[data-testid=link]").textContent'),'Variable fonts in CSS — Examples and tools');
    await click('#stars');
    await waitFor(() => ui('document.querySelector("#stars").ariaPressed==="true"'));
    await rows(1);
    await click('#clearSearch');
    await rows(6);
    assert.deepEqual(await groupNames(),['Fonts & typography']);
    await click('#all');
    await waitFor(() => ui('document.querySelectorAll("[data-testid=group]").length===2'));
    assert.deepEqual(await groupNames(),['Fonts & typography','Steam Deck mods']);
    await click('#resetDates');
    await rows(18);
    assert.equal(await ui('document.querySelector("#resetDates") === null'),true);
    // Start each query from the full list so a previous match cannot satisfy the next assertion.
    const example = 'title:"CSS" url:"/4" before:2026/12/20';
    for (const query of ['sbgrd','subgird',example,'title:"CSS Subgrid" AND url:"mozilla.org/4" AND before:2026/12/20']) {
      await search(query);
      await rows(1);
      assert.equal(await ui('document.querySelector("[data-testid=link]").textContent'),'CSS Subgrid — MDN');
      if (query === example) await screenshot('-search');
      await click('#clearSearch');
      await rows(18);
    }
    await search('title:"CSS Subgrid" AND url:"mozilla.org/4" AND before:2026/12/19');
    await rows(0);
    await search('before:2026/02/31');
    await waitFor(() => ui('document.querySelector("#searchError")?.textContent'));
    await rows(0);
    await search('subgrid');
    await rows(1);
    assert.equal(await ui('document.querySelector("#searchError")?.textContent ?? ""'),'');
    assert.equal(await count(),1,'Only the matching tab should be visible');
    assert.equal(await ui('document.querySelector("[data-testid=restore]").textContent'),'Restore matches');
    assert.equal(await ui('document.querySelector("[data-testid=count]").textContent'),'1 of 8 tabs');
    await click('[data-testid=more]');
    assert.ok(await ui('document.querySelector("#removeGroup").disabled'));
    await ui('document.querySelector("#groupMenu").hidePopover()');
    await click('#clearSearch');
    await rows(18);
    assert.equal(await ui('document.activeElement === document.querySelector("#search")'),true);
    await search('MDN  subgrid');
    await rows(1);
    await search('github.com CSS');
    await rows(1);
    await waitFor(() => ui('document.querySelector("[data-testid=link]")?.textContent==="Variable fonts in CSS — Examples and tools"'));
    await search('browser MDN');
    await rows(2);
    await search('tools 16');
    await rows(1);
    await search('garbage-phrase');
    await rows(0);
    await click('#clearSearch');
    await rows(18);
    // Chromium rounds the viewport to CSS pixels but returns fractional DOM rectangles.
    // Allow a subpixel difference where fixed and flex boxes meet viewport edges.
    const heading = `[...document.querySelector('[data-testid=head]').children]
      .filter(el=>el.offsetWidth).map(el=>[el.dataset.testid,el.offsetLeft,el.offsetWidth,el.offsetHeight])`;
    for (const width of [220,240,280,320,360,390,580]) {
      await viewport(width,610);
      await screenshot('-'+width);
      assert.ok(await ui(`{
        const rect = s=>document.querySelector(s).getBoundingClientRect();
        const name = document.querySelector('[data-testid=name] > div') || document.querySelector('[data-testid=name]');
        const title = rect('[data-testid=link]'), domain = rect('[data-testid=domain]');
        const bar = rect('#save');
        document.documentElement.scrollWidth<=innerWidth && name.scrollWidth<=name.clientWidth &&
          rect('header').height<80 && Math.abs(bar.bottom-innerHeight)<1 && Math.abs(bar.right-rect('#saveMore').left)<1 &&
          title.left===domain.left && title.bottom<=domain.top &&
          Math.abs(rect('[data-testid=favicon]').left-rect('[data-testid=tab]').left-3)<1 &&
          getComputedStyle(document.querySelector('[data-testid=domain]')).textAlign==='left' &&
          rect('[data-testid=removeTab]').right<=document.documentElement.clientWidth &&
          ['fold','star','name','restore','more'].every(key=>{
            const control=rect('[data-testid='+key+']');
            return control.width>0 && control.top+1>=rect('[data-testid=head]').top &&
              control.right<=rect('[data-testid=head]').right+1;
          })
      }`),'Narrow sidebar at '+width);
    }
    await viewport(280,700);
    const expanded = await ui(heading);
    await click('[data-testid=fold]');
    await rows(10);
    assert.deepEqual(await ui(heading),expanded);
    await click('[data-testid=fold]');
    await rows(18);
    await viewport(220,440);
    for (const locked of [true,false]) {
      await click('[data-testid=more]');
      assert.ok(await ui(`{
        const button=document.querySelector('#groupLock').getBoundingClientRect();
        button.width>0 && button.left>=0 && button.right<=innerWidth && button.bottom<=innerHeight
      }`));
      await click('#groupLock');
      await waitFor(() => ui('document.querySelector("[data-testid=removeTab]").disabled==='+locked));
    }
    for (const [action,panel] of [['#savePreferences','#prefs'],['#saveManage','#manage'],['#dates','#datePanel']]) {
      if (action!=='#dates') await click('#saveMore');
      await click(action);
      assert.ok(await ui(`{
        const el=document.querySelector('${panel}');
        el.clientWidth>0 && el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth
      }`),'Narrow '+panel);
      if (action==='#dates') await click(action);
      else await click(panel+' [data-testid=close]');
    }
    await ui('window.scrollTo(0,document.documentElement.scrollHeight)');
    assert.ok(await ui('document.querySelector("main").getBoundingClientRect().bottom<=document.querySelector("#save").getBoundingClientRect().top'));
    await ui('window.scrollTo(0,0)');
    if (process.env.SCREENSHOT) {
      await viewport(280,700);
      await ui(`chrome.storage.local.get('groups').then(({groups})=>{
        groups[0].created=Date.now();
        for (const group of groups.slice(1)) group.folded=true;
        return chrome.storage.local.set({groups:groups.slice(0,6)});
      })`);
      await rows(8);
      await ui('document.querySelector("#search").focus()');
      await screenshot('-compact');
      await ui('chrome.storage.local.set('+JSON.stringify(sample)+')');
      await rows(18);
    }
    await viewport(390,844);
    await screenshot('-narrow');
    // A failed image must not switch unrelated rows to the globe.
    const secondIcon = await ui('document.querySelectorAll("[data-testid=favicon] img")[1].src');
    await ui('document.querySelector("[data-testid=favicon] img").src="data:image/png;base64,AA=="');
    await waitFor(() => ui('document.querySelector("[data-testid=favicon] img").src.endsWith("/globe.png")'));
    assert.equal(await ui('document.querySelectorAll("[data-testid=favicon] img")[1].src'),secondIcon);
    assert.ok(await ui('document.querySelector("[data-testid=domain]").clientWidth>0'));
    assert.ok(await ui('document.querySelector("[data-testid=removeTab]").getBoundingClientRect().right<=innerWidth'));
    await bg('chrome.storage.local.get("groups").then(({groups})=>{groups[0].name="Long title ".repeat(30); groups[0].tabs[0].title="More words ".repeat(40); return chrome.storage.local.set({groups});})');
    await waitFor(() => ui('document.querySelector("[data-testid=name]").textContent.startsWith("Long title")'));
    for (const w of [220,240,280,320,390,580,620,800,812,1024,1440]) {
      await viewport(w,820);
      assert.ok(await ui('document.documentElement.scrollWidth<=innerWidth'), 'Overflow at '+w);
    }
    await click('[data-testid=name]');
    await input('#groupName','Discard this draft');
    await click('#cancelEdit');
    await waitFor(() => ui('document.querySelector("#groupName").value===""'));
    await click('[data-testid=more]');
    await click('#rename');
    assert.equal(await ui('document.querySelector("#groupName").value'),'Long title '.repeat(30));
    await input('#groupName','Renamed group');
    await ui('document.querySelector("#groupName").focus()');
    for (const type of ['keyDown','keyUp']) {
      await send('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',text:type==='keyDown'?'\r':'',windowsVirtualKeyCode:13},sessionId);
    }
    await waitFor(() => ui('document.querySelector("[data-testid=name]").textContent==="Renamed group"'));
    await ui('document.querySelector("[data-testid=removeTab]").focus()');
    await click('[data-testid=removeTab]');
    assert.equal(await ui('document.querySelector("#actionDetails").textContent'),'More words '.repeat(40));
    await click('#cancelAction');
    assert.ok(await ui('document.activeElement.matches("[data-testid=removeTab]")'));
    await rows(18);
    await click('[data-testid=removeTab]');
    assert.ok(await ui('document.querySelector("#confirmAction").open'));
    assert.equal(await ui('document.querySelector("#acceptAction").textContent'),'Remove');
    await click('#acceptAction');
    await rows(17);
    assert.ok(await ui('document.activeElement === document.querySelector("[data-testid=link]")'));
    await click('[data-testid=lock]');
    await waitFor(() => ui('document.querySelector("[data-testid=removeTab]").disabled'));
    await click('[data-testid=more]');
    assert.ok(await ui('document.querySelector("#removeGroup").disabled'));
    await ui('document.querySelector("#groupMenu").hidePopover()');
    await click('#stars');
    await rows(13);
    await click('#all');
    await rows(17);
    await click('[data-testid=lock]');
    await waitFor(() => ui('!document.querySelector("[data-testid=removeTab]").disabled'));
    await click('[data-testid=more]');
    await click('#removeGroup');
    assert.equal(await ui('document.querySelector("#actionDetails").textContent'),'Renamed group');
    assert.equal(await ui('document.querySelector("#acceptAction").textContent'),'Delete group');
    await click('#acceptAction');
    await rows(10);
    assert.equal(await ui('document.querySelectorAll("[data-testid=group]").length'),6);
    await ui('chrome.storage.local.get("groups").then(({groups}) => { const g=groups.find(g=>!g.folded); g.tabs = Array.from({length:250},(_,i)=>({...g.tabs[0],id:String(i)})); return chrome.storage.local.set({groups:[g]}); })');
    await rows(250);
    assert.ok(await ui('document.querySelector("[data-testid=group]").clientHeight>=250*28'));
    console.log('PASS: folding, search, date jumps, date range and reset, menu, alignment, remove, lock, star filter, 250 tabs, widths 220–2560.');

    await ui('chrome.storage.local.set('+JSON.stringify(sample)+')');
  }
  await rows(18);
  const panelContexts = () => bg('chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]}).then(c=>c.length)');
  assert.equal(await panelContexts(),0);
  const windowId = await ui('chrome.windows.getCurrent().then(w=>w.id)');
  await ui('chrome.sidePanel.open({windowId:'+windowId+'})',true);
  await waitFor(async () => await panelContexts()===1);
  const panel = await waitFor(async () => (await targets()).find(t=>t.url===url && t.targetId!==targetId));
  const {evaluate:side,sessionId:panelSession} = await attach(panel.targetId);
  await waitFor(() => side('document.querySelectorAll("[data-testid=tab]").length===18'));
  assert.ok(await side('document.documentElement.scrollWidth<=innerWidth'));
  if (process.env.SCREENSHOT) {
    await side('document.fonts.ready.then(()=>true)');
    await waitFor(() => side('Array.from(document.images).every(i=>i.complete)'));
    const shot = await send<{data:string}>('Page.captureScreenshot',{},panelSession);
    writeFileSync(process.env.SCREENSHOT.replace('.png','-sidebar.png'),Buffer.from(shot.data,'base64'));
  }
  await click('[data-testid=fold]');
  await waitFor(() => side('document.querySelectorAll("[data-testid=tab]").length===10'));
  console.log('PASS: native Chrome side panel shares live groups with the library.');
  await send('Target.activateTarget',{targetId});
  await checkTabGroups(base,ui,async enabling => {
    const point = await center('#respectGroups');
    await mouse('mousePressed',point);
    await mouse('mouseReleased',point);
    if (enabling) {
      await waitFor(() => ui('!document.hasFocus() && document.querySelector("#respectGroups").disabled'));
      // Wait for the prompt's click protection, then move from Deny to Allow.
      await sleep(900);
      execFileSync('xdotool',['key','Tab','Return']);
    }
  });
  assert.deepEqual(network,[]);
  await checkPolicy();
  assert.deepEqual(errors,[]);
  console.log('PASS: Chromium CSP, keyed rows, worker registration, save/close, pinned exclusion, star, reload, no extension HTTP(S) observed, group restore, text import.');
} finally {
  const exited = once(child,'exit');
  if (child.exitCode === null) {
    await send('Browser.close').catch(() => child.kill());
    await exited;
  }
  server.close();
  rmSync(profile,{recursive:true,force:true});
}
