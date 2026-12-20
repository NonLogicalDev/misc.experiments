import test from 'node:test';
import {unzipSync} from 'fflate';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
globalThis.chrome = {};
const {capture, eligible, group, parseBackup, plainText, restore} = await import('../extension/core.js');
const tab = {url:'https://example.org/a?b=c#d', title:'A | B', id:1, windowId:1};
const second = {...tab, id:2, url:'https://example.org/2'};

function mock(tabs = [tab,second], stored = {}) {
  const removed = [];
  chrome.storage = {local: {
    get: async defaults => structuredClone({...defaults, ...stored}),
    set: async data => Object.assign(stored,structuredClone(data))
  }};
  chrome.tabs = {
    query: async ({windowId}) => tabs.filter(t => t.windowId === windowId),
    get: async id => tabs.find(t => t.id === id),
    remove: async id => {
      if (!stored.groups[0].tabs.some(t => t.url === tabs.find(t => t.id === id).url)) throw Error('not committed');
      removed.push(id);
    }
  };
  return {removed,stored};
}
const show = async () => {};

test('storage or library failure leaves all tabs open', async () => {
  const {removed} = mock();
  chrome.storage.local.set = async () => { throw Error('quota'); };
  await assert.rejects(capture(1,null, show), /quota/);
  await assert.rejects(capture(1,null, async () => { throw Error('library'); }), /library/);
  assert.deepEqual(removed,[]);
});
test('save first, then recheck navigation, pinning and window changes before closing', async () => {
  for (const change of [{url:'https://other.example/'},{pinned:true},{windowId:2},{pendingUrl:'https://new.example/'}]) {
    const {removed,stored} = mock();
    chrome.tabs.get = async id => id === 1 ? {...tab,...change} : second;
    await capture(1,null,show);
    assert.deepEqual(removed,[2]);
    assert.equal(stored.groups[0].tabs[0].url,tab.url);
    assert.deepEqual(Object.keys(stored.groups[0].tabs[0]).sort(),['id','title','url']);
  }
});
test('skips sensitive or ineligible tabs', () => {
  for (const field of ['incognito','audible','hidden','pinned','pendingUrl','cookieStoreId']) {
    assert.equal(eligible({...tab,[field]:true}),false);
  }
  for (const url of ['about:blank','file:///home/user','javascript:void(0)','chrome://settings','data:,text','https://u:p@example.org/']) {
    assert.equal(eligible({url}),false);
    assert.throws(() => parseBackup(tab.url+'\n'+url));
  }
});
test('multi-selection, single-tab capture, and save without closing', async () => {
  const {removed,stored} = mock([{...tab,highlighted:true},{...second,highlighted:true},{...tab,id:3}]);
  await capture(1,null,show);
  assert.deepEqual(removed,[1,2]);
  stored.copy = true;
  await capture(1,3,show);
  assert.deepEqual(removed,[1,2]);
  assert.equal(stored.groups[0].tabs.length,1);
});
test('failed opens, locks, and keep setting preserve saved tabs', async () => {
  mock();
  const g = group([tab,second]);
  const data = {groups:[g],keep:true};
  chrome.tabs.create = async ({url}) => { if (url === tab.url) throw Error('failed'); };
  await restore(data,g,1);
  assert.equal(g.tabs.length,2);
  data.keep = false;
  g.locked = true;
  await restore(data,g,1);
  assert.equal(g.tabs.length,2);
  g.locked = false;
  await restore(data,g,1);
  assert.deepEqual(g.tabs.map(t => t.url),[tab.url]);
});
test('JSON preserves metadata and text preserves groups, including duplicate URLs', () => {
  const groups = [group([tab,tab],'Work'),group([second])];
  groups[0].locked = groups[0].starred = true;
  const [g] = parseBackup(JSON.stringify({format:'tabfold-1',groups}));
  assert.notEqual(g.id,groups[0].id);
  assert.equal(g.name,'Work');
  assert.ok(g.starred && g.locked);
  const text = plainText(groups);
  assert.equal(plainText(parseBackup(text.replaceAll('\n','\r\n'))),text);
  groups[1].tabs[0].url = 'javascript:void(0)';
  assert.throws(() => parseBackup(JSON.stringify({format:'tabfold-1',groups})));
});
test('privacy regression checks on both builds', () => {
  for (const browser of ['chrome','firefox']) {
    const read = file => readFileSync('dist/'+browser+'/'+file,'utf8');
    const manifest = JSON.parse(read('manifest.json'));
    assert.deepEqual(manifest.permissions,['storage','tabs','contextMenus']);
    assert.equal(manifest.incognito,'not_allowed');
    for (const key of ['host_permissions','content_scripts','externally_connectable','update_url','optional_permissions']) {
      assert.ok(!(key in manifest));
    }
    assert.match(manifest.content_security_policy.extension_pages,/connect-src 'none'/);
    for (const file of ['core.js','library.js','background.js','library.html','library.css']) {
      assert.doesNotMatch(read(file),/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource|innerHTML|eval)\b|storage\.sync|https?:\/\//i);
    }
  }
});

test('both ZIPs match the installed files and contain the compiled Exact views', () => {
  const expected = ['background.js','core.js','icon.png','library.css','library.html','library.js','manifest.json'];
  for (const browser of ['chrome','firefox']) {
    const archive = unzipSync(readFileSync('dist/tabfold-' + browser + '.zip'));
    const dir = 'dist/' + browser + '/';
    assert.deepEqual(Object.keys(archive).sort(),expected);
    assert.deepEqual(readdirSync(dir).sort(),expected);
    for (const file of expected) {
      assert.deepEqual(Buffer.from(archive[file]),readFileSync(dir + file));
    }
    const html = readFileSync(dir+'library.html','utf8');
    assert.match(html, /<template id="groupTemplate">/);
    assert.match(html, /<template id="tabTemplate">/);
    assert.doesNotMatch(html, /style=|<style|<!-- exact-ui -->/);
  }
});

test('Open Tabfold only opens or focuses the current window’s library', async () => {
  let installed, clicked, item;
  const url = 'chrome-extension://test/library.html';
  const tabs = [tab, second, {id:3, windowId:2, url}];
  const {removed,stored} = mock(tabs);
  chrome.runtime = {
    getURL: () => url,
    onInstalled: {addListener(fn) { installed = fn; }}
  };
  chrome.contextMenus = {
    removeAll: async () => {},
    create(menu) { item = menu; },
    onClicked: {addListener(fn) { clicked = fn; }}
  };
  chrome.action = {setBadgeText: async () => {}, onClicked: {addListener() {}}};
  chrome.commands = {onCommand: {addListener() {}}};
  chrome.tabs.create = async props => tabs.push({id:4,...props});
  const updates = [];
  chrome.tabs.update = async (...args) => updates.push(args);
  await import('../extension/background.js');
  await installed();
  assert.deepEqual(item, {id:'library',title:'Open Tabfold',contexts:['action']});
  await clicked({menuItemId:item.id},tab);
  assert.deepEqual(tabs[3],{id:4,windowId:1,url});
  await clicked({menuItemId:item.id},second);
  assert.equal(tabs.length,4);
  assert.deepEqual(updates,[[4,{active:true}]]);
  assert.deepEqual(removed,[]);
  assert.deepEqual(stored,{});
});
