import {checkTabGroups} from './tab-groups.ts';
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

type Context = {context: string, url: string};
type Request = {context: string | null, request: {url: string}};
type Storage = {keep?: boolean, copy?: boolean, groups: {name: string, starred: boolean, locked: boolean, tabs: {url: string, title: string}[]}[]};

const executable = process.env.FIREFOX || "firefox";
const extensionPath = resolve(process.env.OUT_DIR || "dist","tabfold-firefox.zip");
const id = "tabfold@local.invalid";
const uuid = "0b4830f6-8bee-43bc-8953-8efe36b2408a";
const prefs = {
  "extensions.webextensions.uuids": JSON.stringify({[id]: uuid}),
  "network.proxy.type": 1,
  "network.proxy.socks": "127.0.0.1",
  "network.proxy.socks_port": 1,
  "network.proxy.socks_remote_dns": true,
  "network.proxy.no_proxies_on": "127.0.0.1",
  "network.dns.disablePrefetch": true,
  "network.prefetch-next": false,
  "app.update.auto": false,
  "datareporting.policy.dataSubmissionEnabled": false,
  "browser.startup.homepage_override.mstone": "ignore",
  "browser.startup.homepage": "about:blank",
  "browser.newtabpage.enabled": false,
  "browser.shell.checkDefaultBrowser": false,
  "browser.aboutwelcome.enabled": false,
  "browser.startup.firstrunSkipsHomepage": true,
  "extensions.update.enabled": false,
};
const server = createServer((req,res) => {
  res.writeHead(200, {'Content-Type':'text/html'});
  res.end('<title>Fixture '+req.url+'</title>Local fixture');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = 'http://127.0.0.1:'+address.port;
const profile = mkdtempSync(resolve(tmpdir(), "ff-tabfold-"));
writeFileSync(resolve(profile, "user.js"), Object.entries(prefs)
  .map(([key,value]) => 'user_pref(' + JSON.stringify(key) + ', ' + JSON.stringify(value) + ');').join('\n'));

// Firefox requires WebDriver system access to test moz-extension pages. Only the
// child gets this setting. Never point the test at a regular browser profile.
const child = spawn(executable, ['--headless', '--no-remote', '--profile', profile,
  '--remote-debugging-port', '0', 'about:blank'], {
  cwd:profile,
  env:{...process.env, HOME:profile, XDG_CACHE_HOME:profile, XDG_CONFIG_HOME:profile,
    MOZ_REMOTE_ALLOW_SYSTEM_ACCESS:'1', MOZ_CRASHREPORTER_DISABLE:'1'}
});
const closed = new Promise(done => child.on('close',done));
let socket: WebSocket | undefined;
try {
  const endpoint = await new Promise<string>((resolve,reject) => {
    const timeout = setTimeout(() => reject(new Error('Firefox startup timeout')),10000);
    const read = (data: Buffer) => {
      const match = data.toString().match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/);
      if (match) {clearTimeout(timeout); resolve(match[1]);}
    };
    child.stderr.on('data', read);
    child.stdout.on('data', read);
    child.on("error",e => {clearTimeout(timeout); reject(e);});
    child.on("exit",() => {clearTimeout(timeout); reject(new Error('Firefox exited early'));});
  });
  const ws = socket = new WebSocket(endpoint+'/session');
  await once(ws, 'open');
  let next = 0;
  const call = <T = void>(method: string, params: object = {}) => new Promise<T>((resolve,reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error('BiDi timeout '+method)),10000);
    const receive = (event: MessageEvent<string>) => {
      const data = JSON.parse(event.data);
      if (data.id !== id) return;
      clearTimeout(timer);
      ws.removeEventListener('message', receive);
      if (data.error) reject(new Error(method+' failed '+data.message));
      else resolve(data.result);
    };
    ws.addEventListener('message', receive);
    ws.send(JSON.stringify({id,method,params}));
  });
  const session = await call<{capabilities: {browserVersion: string}}>('session.new',{capabilities:{alwaysMatch:{}}});
  const requests: Request[] = [];
  ws.addEventListener('message', event => {
    const {method, params} = JSON.parse(event.data);
    if (method === 'network.beforeRequestSent' && /^https?:/.test(params.request.url)) {
      requests.push(params);
    }
  });
  await call('session.subscribe', {events:['network.beforeRequestSent']});
  const tree = async () => (await call<{contexts: Context[]}>('browsingContext.getTree',{maxDepth:0})).contexts;
  const visit = (context: string,url: string) => call('browsingContext.navigate', {context,url,wait:'complete'});
  const newTab = async (url: string) => {
    const {context} = await call<{context: string}>("browsingContext.create",{type:"tab"});
    await visit(context,url);
    return context;
  };
  const first = (await tree())[0].context;
  await visit(first,base+'/first');
  await newTab(base+'/second');
  const installed = await call<{extension: string}>("webExtension.install", {extensionData:{type:"path",path:extensionPath}});
  assert.equal(installed.extension, id);
  await call('script.addPreloadScript',{functionDeclaration:`() => {
    globalThis.cspViolations = [];
    document.addEventListener("securitypolicyviolation", event => {
      cspViolations.push([event.effectiveDirective,event.blockedURI,event.sourceFile,event.lineNumber]);
    });
  }`});
  const library = await newTab("moz-extension://"+uuid+"/library.html");
  const evaluate = async <T = unknown>(expression: string) => {
    const value = await call<{type: string, result: {value: T}}>('script.evaluate',{expression,target:{context:library},awaitPromise:true});
    if (value.type !== 'success') throw new Error(JSON.stringify(value));
    return value.result.value;
  };
  // Firefox may skip BiDi preloads on extension origins. Register after navigation too.
  const monitor = () => evaluate(`if (!globalThis.cspViolations) {
    globalThis.cspViolations = [];
    document.addEventListener("securitypolicyviolation",event =>
      cspViolations.push([event.effectiveDirective,event.blockedURI,event.sourceFile,event.lineNumber]));
  }`);
  await monitor();
  const checkPolicy = async () => assert.equal(await evaluate('JSON.stringify(globalThis.cspViolations)'),'[]');
  const input = (selector: string,value: string) => evaluate(`{
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event("input",{bubbles:true}));
    field.dispatchEvent(new Event("change",{bubbles:true}));
  }`);
  const click = (selector: string) => evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
  const wait = async (predicate: () => Promise<unknown>) => {
    for(let i=0;i<60;i++) {
      if(await predicate()) return;
      await sleep(60);
    }
    throw new Error(await evaluate<string>('document.body.innerText'));
  };
  const rows = (n: number) => wait(async () => await evaluate('document.querySelectorAll("[data-testid=tab]").length')===n);
  const state = async (): Promise<Storage> => JSON.parse(await evaluate<string>('browser.storage.local.get(null).then(d => JSON.stringify(d))'));
  const endpoints = async () => (await tree()).map(t => t.url).filter(url => url.startsWith(base));
  const urls = [base+'/first',base+'/second'];
  await wait(() => evaluate('!!document.querySelector("[data-testid=empty]")'));
  assert.equal(await evaluate("browser.commands.getAll().then(c => c.find(x => x.name==='library').shortcut)"),'Alt+Shift+1');
  await wait(() => evaluate('browser.contextMenus.update("library",{enabled:true}).then(()=>true,()=>false)'));
  await click('#save');
  await rows(2);
  await wait(async () => !(await endpoints()).length);
  const groups = (await state()).groups;
  assert.equal(groups.length,1);
  const savedName = groups[0].name;
  assert.match(savedName,/^([A-Z])[a-z]+ \1[a-z]+$/);
  assert.deepEqual(groups[0].tabs.map(t => t.url),urls);
  assert.deepEqual(groups[0].tabs.map(t => t.title),['Fixture /first','Fixture /second']);
  await checkPolicy();
  await call('browsingContext.reload',{context:library, wait:'complete'});
  await monitor();
  await rows(2);
  await wait(() => evaluate('document.querySelectorAll("[data-testid=favicon] img").length === 2 && Array.from(document.querySelectorAll("[data-testid=favicon] img")).every(i=>i.naturalWidth>0)'));
  const key = (value: string) => call('input.performActions',{context:library,actions:[{
    type:'key',id:'keyboard',actions:[{type:'keyDown',value},{type:'keyUp',value}]
  }]});
  await wait(() => evaluate('browser.contextMenus.update("sidebar",{enabled:true}).then(()=>true,()=>false)'));
  assert.equal(await evaluate('browser.sidebarAction.isOpen({})'),false);
  await evaluate('window.addEventListener("keydown",()=>browser.sidebarAction.open(),{once:true})');
  await key('v');
  await wait(() => evaluate('browser.sidebarAction.isOpen({})'));
  await wait(() => evaluate('browser.extension.getViews({type:"sidebar"}).some(w=>w.document.querySelectorAll("[data-testid=tab]").length===2)'));
  assert.ok(await evaluate('browser.extension.getViews({type:"sidebar"}).every(w=>w.document.documentElement.scrollWidth<=w.innerWidth)'));
  assert.ok(await evaluate(`browser.extension.getViews({type:"sidebar"}).some(w=>{
    const rect=s=>w.document.querySelector(s).getBoundingClientRect();
    const title=rect('[data-testid=link]'), domain=rect('[data-testid=domain]');
    return title.left===domain.left && title.bottom<=domain.top && rect('#save').bottom===w.innerHeight;
  })`));
  await evaluate('window.addEventListener("keydown",()=>browser.sidebarAction.close(),{once:true})');
  await key('v');
  await wait(async () => !(await evaluate('browser.sidebarAction.isOpen({})')));
  console.log('PASS: native Firefox sidebar displays the saved library.');
  await evaluate('document.querySelector("#all").focus()');
  await key('/');
  await wait(() => evaluate('document.activeElement.id==="search"'));
  assert.equal(await evaluate('document.querySelector("[data-testid=name]").textContent'),savedName);
  await input('#search','"missing stack"');
  await rows(0);
  await input('#search','"'+savedName+'"');
  await rows(2);
  await input('#search','fixture first');
  await rows(1);
  await key('\uE00C'); // WebDriver Escape
  await rows(2);
  assert.equal(await evaluate('document.querySelector("#search").value'),'');

  const verifyKept = async () => {
    await wait(() => evaluate('document.querySelector("#notice").textContent==="Opened saved tabs."'));
    await wait(async () => (await endpoints()).includes(urls[0]));
    assert.deepEqual(await endpoints(),[urls[0]]);
    assert.deepEqual((await state()).groups[0].tabs.map(t => t.url),urls);
    const copy = (await tree()).find(t => t.url===urls[0]);
    assert.ok(copy);
    await call('browsingContext.close',{context:copy.context});
    await wait(() => evaluate('!document.hidden'));
    await rows(2);
  };
  await click('[data-testid=link]');
  await verifyKept();
  await click('#settings');
  assert.equal(await evaluate('document.querySelector("#keep").ariaChecked'),'true');
  await click('#keep');
  await wait(async () => (await state()).keep===false);
  await wait(() => evaluate('!document.querySelector("#copy").disabled'));
  for (const checked of [true,false]) {
    await click('#copyLabel');
    await wait(async () => (await state()).copy===checked);
    await wait(() => evaluate(`document.querySelector("#copy").ariaChecked==="${checked}" && !document.querySelector("#copy").disabled`));
  }
  await click('#prefs [data-testid=close]');
  const point = JSON.parse(await evaluate<string>(`{
    const rect = document.querySelector("[data-testid=link]").getBoundingClientRect();
    JSON.stringify({x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)});
  }`));
  const control = '\uE009';
  await call('input.performActions',{context:library,actions:[
    {type:'key',id:'keyboard',actions:[
      {type:'keyDown',value:control},{type:'pause'},{type:'pause'},{type:'keyUp',value:control}
    ]},
    {type:'pointer',id:'mouse',actions:[
      {type:'pointerMove',...point},{type:'pointerDown',button:0},{type:'pointerUp',button:0}
    ]}
  ]});
  await verifyKept();
  await input('#search','fixture second');
  await rows(1);
  assert.equal(await evaluate('document.querySelector("[data-testid=link]").textContent'),'Fixture /second');
  assert.equal((await state()).groups[0].tabs.length,2);
  await input('#search','title:"fixture" AND url:"/first" AND before:2099/01/01');
  await wait(() => evaluate('document.querySelector("[data-testid=link]")?.textContent==="Fixture /first"'));
  await rows(1);
  await input('#search','scnd');
  await wait(() => evaluate('document.querySelector("[data-testid=link]")?.textContent==="Fixture /second"'));
  await rows(1);
  await click('#clearSearch');
  await rows(2);
  await click('#dates');
  assert.ok(await evaluate('document.querySelector("#datePanel").matches(":popover-open")'));
  assert.equal(await evaluate('document.querySelectorAll("#jump option:not([hidden]):enabled").length'),3);
  await input('#fromDate','2026-12-31');
  await input('#toDate','2026-01-01');
  await click('#applyDates');
  await wait(() => evaluate('!!document.querySelector("#datePanel [role=alert]").textContent'));
  await click('#dates');
  await wait(() => evaluate('document.querySelector("#fromDate").value===""'));
  await click('#dates');
  assert.equal(await evaluate('document.querySelector("#datePanel [role=alert]").textContent'),'');
  await input('#toDate','2000-01-01');
  await click('#applyDates');
  await rows(0);
  await click('#resetDates');
  await rows(2);
  await click('[data-testid=more]');
  assert.ok(await evaluate(`{
    const menu = document.querySelector("#groupMenu").getBoundingClientRect();
    const opener = document.querySelector("[data-testid=more]").getBoundingClientRect();
    Math.abs(menu.right-opener.right)<2 && Math.abs(menu.top-opener.bottom)<2
  }`),'Group menu should anchor to its opener');
  await click('#removeGroup');
  assert.equal(await evaluate('document.querySelector("#actionDetails").textContent'),savedName);
  await click('#cancelAction');
  await click('[data-testid=name]');
  await input('#groupName','Temporary name');
  await evaluate('document.querySelector("#editGroup").close()');
  await wait(() => evaluate('document.querySelector("#groupName").value===""'));
  await click('[data-testid=more]');
  await click('#rename');
  assert.equal(await evaluate('document.querySelector("#groupName").value'),savedName);
  await input('#groupName','Firefox fixtures');
  await click('#saveName');
  await wait(() => evaluate('document.querySelector("[data-testid=name]").textContent==="Firefox fixtures"'));
  await click('[data-testid=fold]');
  await rows(0);
  await click('[data-testid=fold]');
  await rows(2);
  await evaluate('globalThis.originalTab = document.querySelector("[data-testid=tab]"); true');
  await click('[data-testid=star]');
  await wait(async () => (await state()).groups[0].starred);
  await wait(() => evaluate('document.querySelector("[data-testid=star]")?.ariaPressed==="true"'));
  assert.ok(await evaluate('originalTab === document.querySelector("[data-testid=tab]")'),'Starring a group should retain its tab node');
  await click('[aria-label="Protect from removal"]');
  await wait(async () => (await state()).groups[0].locked);
  await wait(() => evaluate('document.querySelector("[data-testid=removeTab]")?.disabled'));
  assert.equal(await evaluate('getComputedStyle(document.querySelector("[data-testid=domain]")).textAlign'),'right');
  await click('[data-testid=restore]');
  await wait(async () => (await endpoints()).length===2);
  assert.deepEqual((await endpoints()).sort(), urls);
  assert.equal((await state()).groups[0].tabs.length,2);
  await click('[aria-label="Unlock group"]');
  await wait(async () => !(await state()).groups[0].locked);
  await wait(() => evaluate('document.querySelector("[data-testid=removeTab]")?.disabled === false'));
  await click('[data-testid=tab] [data-testid=link]');
  await rows(1);
  await wait(async () => (await endpoints()).length===3);
  await click('[data-testid=restore]');
  await rows(0);
  await wait(async () => (await endpoints()).length===4);
  assert.equal((await state()).groups.length,0);
  await click('#settings');
  await click('#json');
  await wait(() => evaluate('document.querySelector("#notice").textContent==="The library is empty."'));
  assert.equal(await evaluate('document.querySelector("#prefs [role=alert]").textContent'),'');
  await click('#prefs [data-testid=close]');
  await click('#transfer');
  await input('#paste','javascript:alert(1) | unsafe');
  await click('#load');
  await wait(() => evaluate("!!document.querySelector('#manage [role=alert]').textContent"));
  assert.equal((await state()).groups.length,0);
  await click('#manage [data-testid=close]');
  await wait(() => evaluate('document.querySelector("#paste").value===""'));
  await click('#transfer');
  assert.equal(await evaluate('document.querySelector("#manage [role=alert]").textContent'),'');
  await input('#paste',urls.join(' | test\n\n')+' | test2');
  await click('#load');
  await rows(2);
  assert.equal((await state()).groups.length,2);
  await checkPolicy();
  await checkTabGroups(base,evaluate,()=>key('\uE007'));
  assert.ok(requests.some(r => r.context === first && r.request.url === urls[0]), "Fixture traffic was not observed");
  assert.deepEqual(requests.filter(r => r.context === library).map(r => r.request.url), []);
  console.log('PASS: Firefox '+session.capabilities.browserVersion+
    ', CSP, keyed rows, temporary install, shortcut registered, save/close, reload, keyboard search, settings labels, Ctrl-click, date filter and reset, lock, restore, text import, no library HTTP(S) observed.');
  await call("session.end");
} finally {
  socket?.close();
  if (child.exitCode === null) child.kill();
  await closed;
  server.close();
  server.closeAllConnections();
  rmSync(profile, {recursive:true,force:true});
}
