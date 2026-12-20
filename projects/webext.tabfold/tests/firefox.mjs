import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

const executable = process.env.FIREFOX || "firefox";
const directory = resolve("dist/firefox");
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
const base = 'http://127.0.0.1:'+server.address().port;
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
let ws;
try {
  const endpoint = await new Promise((resolve,reject) => {
    const timeout = setTimeout(() => reject(new Error('Firefox startup timeout')),10000);
    const read = data => {
      const match = data.toString().match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/);
      if (match) {clearTimeout(timeout); resolve(match[1]);}
    };
    child.stderr.on('data', read);
    child.stdout.on('data', read);
    child.on("error",e => {clearTimeout(timeout); reject(e);});
    child.on("exit",() => {clearTimeout(timeout); reject(new Error('Firefox exited early'));});
  });
  ws = new WebSocket(endpoint+'/session');
  await once(ws, 'open');
  let next = 0;
  const call = (method, params={}) => new Promise((resolve,reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error('BiDi timeout '+method)),10000);
    const receive = event => {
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
  const session = await call('session.new',{capabilities:{alwaysMatch:{}}});
  const requests = [];
  ws.addEventListener('message', event => {
    const {method, params} = JSON.parse(event.data);
    if (method === 'network.beforeRequestSent' && /^https?:/.test(params.request.url)) {
      requests.push(params);
    }
  });
  await call('session.subscribe', {events:['network.beforeRequestSent']});
  const tree = async () => (await call('browsingContext.getTree',{maxDepth:0})).contexts;
  const visit = (context,url) => call('browsingContext.navigate', {context,url,wait:'complete'});
  const newTab = async url => {
    const {context} = await call("browsingContext.create",{type:"tab"});
    await visit(context,url);
    return context;
  };
  const first = (await tree())[0].context;
  await visit(first,base+'/first');
  await newTab(base+'/second');
  const installed = await call("webExtension.install", {extensionData:{type:"path",path:directory}});
  assert.equal(installed.extension, id);
  const library = await newTab("moz-extension://"+uuid+"/library.html");
  const evaluate = async expression => {
    const value = await call('script.evaluate',{expression,target:{context:library},awaitPromise:true});
    if (value.type !== 'success') throw new Error(JSON.stringify(value));
    return value.result.value;
  };
  const click = selector => evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
  const wait = async predicate => {
    for(let i=0;i<60;i++) {
      if(await predicate()) return;
      await sleep(60);
    }
    throw new Error(await evaluate('document.body.innerText'));
  };
  const rows = n => wait(async () => await evaluate('document.querySelectorAll(".tab").length')===n);
  const state = async () => JSON.parse(await evaluate('browser.storage.local.get(null).then(d => JSON.stringify(d))'));
  const endpoints = async () => (await tree()).map(t => t.url).filter(url => url.startsWith(base));
  const urls = [base+'/first',base+'/second'];
  await wait(() => evaluate('!!document.querySelector(".empty")'));
  assert.equal(await evaluate("browser.commands.getAll().then(c => c.find(x => x.name==='library').shortcut)"),'Alt+Shift+1');
  await wait(() => evaluate('browser.contextMenus.update("library",{enabled:true}).then(()=>true,()=>false)'));
  await click('#save');
  await rows(2);
  await wait(async () => !(await endpoints()).length);
  const groups = (await state()).groups;
  assert.equal(groups.length,1);
  assert.deepEqual(groups[0].tabs.map(t => t.url),urls);
  assert.deepEqual(groups[0].tabs.map(t => t.title),['Fixture /first','Fixture /second']);
  await call('browsingContext.reload',{context:library, wait:'complete'});
  await rows(2);
  await click('.star');
  await wait(async () => (await state()).groups[0].starred);
  await click('[aria-label="Protect from removal"]');
  await wait(async () => (await state()).groups[0].locked);
  await click('.restore');
  await wait(async () => (await endpoints()).length===2);
  assert.deepEqual((await endpoints()).sort(), urls);
  assert.equal((await state()).groups[0].tabs.length,2);
  await click('[aria-label="Unlock group"]');
  await wait(async () => !(await state()).groups[0].locked);
  await click('.tab .link');
  await rows(1);
  await wait(async () => (await endpoints()).length===3);
  await click('.restore');
  await rows(0);
  await wait(async () => (await endpoints()).length===4);
  assert.equal((await state()).groups.length,0);
  await click('#transfer');
  await evaluate("document.querySelector('#paste').value='javascript:alert(1) | unsafe'");
  await click('#load');
  await wait(() => evaluate("!!document.querySelector('#manage [role=alert]').textContent"));
  assert.equal((await state()).groups.length,0);
  await evaluate("document.querySelector('#paste').value="+JSON.stringify(urls.join(' | test\n\n')+' | test2'));
  await click('#load');
  await rows(2);
  assert.equal((await state()).groups.length,2);
  assert.ok(requests.some(r => r.context === first && r.request.url === urls[0]), "Fixture traffic was not observed");
  assert.deepEqual(requests.filter(r => r.context === library).map(r => r.request.url), []);
  console.log('PASS: Firefox '+session.capabilities.browserVersion+
    ', temporary install, shortcut registered, save/close, reload, lock, restore, text import, no library HTTP(S) observed.');
  await call("session.end");
} finally {
  ws?.close();
  if (child.exitCode === null) child.kill();
  await closed;
  server.close();
  server.closeAllConnections();
  rmSync(profile, {recursive:true,force:true});
}
