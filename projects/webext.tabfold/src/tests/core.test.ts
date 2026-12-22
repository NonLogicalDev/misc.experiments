import {join,relative} from 'node:path';
import {test} from 'bun:test';
import type {BrowserTab, Library} from '../lib/core.ts';
import {nameCapturedGroups} from '../lib/group-names.ts';
import {searchTabs} from '../lib/search.ts';
import {byPeriod, inRange, period} from '../lib/dates.ts';
import {activation} from '../build/exact-ui.ts';
import {unzipSync} from 'fflate';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
type Fixture = BrowserTab & {id: number; windowId: number; url: string};
type Menu = {id: string; title: string; contexts: string[]};
type OnClick = (info: {menuItemId: string}, tab: Fixture) => Promise<void>;
const permissionEvent = {addListener() {},removeListener() {}};
const mockApi = {
  permissions: {
    contains: async () => false,
    request: async () => false,
    remove: async () => true,
    onAdded:permissionEvent,onRemoved:permissionEvent
  },
  tabs: {
    async create(_props: {url: string; windowId: number}) {},
    async update(_id: number, _props: {active: boolean}) {},
    async get(_id: number): Promise<Fixture> { throw Error('No fixture'); }
  },
  storage: {local: {async set(_data: Partial<Library>) {}}}
};
Object.assign(globalThis,{chrome:mockApi});
// Bun has no Web Locks. These tests run serially. Browser tests use native locks.
Object.defineProperty(navigator,'locks',{value:{
  request: async (_name: string, work: () => unknown) => work()
}});
const {capture, eligible, group, parseBackup, plainText, readLibrary, restore} = await import('../lib/core.ts');
const tab = {url:'https://example.org/a?b=c#d', title:'A | B', id:1, windowId:1};
const second = {...tab, id:2, url:'https://example.org/2'};

function mock(tabs: Fixture[] = [tab,second]) {
  mockApi.permissions.contains = async () => false;
  const stored: Partial<Library> = {};
  const removed: number[] = [];
  Object.assign(mockApi.storage.local, {
    get: async (defaults: Partial<Library>) => structuredClone({...defaults, ...stored}),
    set: async (data: Partial<Library>) => { Object.assign(stored,structuredClone(data)); }
  });
  Object.assign(mockApi.tabs, {
    query: async ({windowId}: {windowId: number}) => tabs.filter(t => t.windowId === windowId),
    get: async (id: number) => tabs.find(t => t.id === id)!,
    remove: async (id: number) => {
      if (!stored.groups!.some(g => g.tabs.some(t => t.url === tabs.find(t => t.id === id)!.url))) throw Error('not committed');
      removed.push(id);
    }
  });
  return {removed,stored};
}
const show = async () => {};

test('storage or library failure leaves all tabs open', async () => {
  const {removed} = mock();
  mockApi.storage.local.set = async () => { throw Error('quota'); };
  await assert.rejects(capture(1,null, show), /quota/);
  await assert.rejects(capture(1,null, async () => { throw Error('library'); }), /library/);
  assert.deepEqual(removed,[]);
});
test('save first, then recheck navigation, pinning and window changes before closing', async () => {
  for (const change of [{url:'https://other.example/'},{pinned:true},{windowId:2},{pendingUrl:'https://new.example/'}]) {
    const {removed,stored} = mock();
    mockApi.tabs.get = async id => id === 1 ? {...tab,...change} : second;
    await capture(1,null,show);
    assert.deepEqual(removed,[2]);
    assert.equal(stored.groups![0].tabs[0].url,tab.url);
    assert.deepEqual(Object.keys(stored.groups![0].tabs[0]).sort(),['id','title','url']);
  }
});
test('sidebar save keeps the window open and leaves originals intact if a new tab fails', async () => {
  const opened: unknown[] = [];
  mockApi.tabs.create = async props => { opened.push(props); };
  const {stored,removed} = mock();
  stored.copy = true;
  await capture(1,null);
  stored.copy = false;
  await capture(1,1);
  assert.deepEqual(opened,[]);
  await capture(1,null);
  assert.deepEqual(opened,[{windowId:1}]);
  assert.deepEqual(removed,[1,1,2]);
  const failure = mock();
  mockApi.tabs.create = async () => { throw Error('window'); };
  await assert.rejects(capture(1,null),/window/);
  assert.deepEqual(failure.removed,[]);
  assert.equal(failure.stored.groups?.[0].tabs.length,2);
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
  assert.equal(stored.groups![0].tabs.length,1);
});
test('restores keep saved entries by default and preserve an explicit opt-out', async () => {
  const {stored} = mock();
  const data = await readLibrary();
  assert.equal(data.keep,true);
  assert.equal(data.copy,false);
  const saved = group([tab,second]);
  data.groups.push(saved);
  mockApi.tabs.create = async () => {};
  await restore(data,saved,1);
  assert.equal(saved.tabs.length,2);
  stored.keep = false;
  assert.equal((await readLibrary()).keep,false);
});

test('failed opens, locks, and keep setting preserve saved tabs', async () => {
  mock();
  const g = group([tab,second]);
  const data = {groups:[g],keep:true};
  mockApi.tabs.create = async ({url}) => { if (url === tab.url) throw Error('failed'); };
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
const dist = process.env.OUT_DIR || 'dist';

test('privacy regression checks on both builds', () => {
  for (const browser of ['chrome','firefox']) {
    const read = (file: string) => readFileSync(dist+'/'+browser+'/'+file,'utf8');
    const manifest = JSON.parse(read('manifest.json'));
    const expected = ['storage','tabs','contextMenus'];
    if (browser === 'chrome') {
      expected.push('favicon','sidePanel');
      assert.deepEqual(manifest.side_panel,{default_path:'library.html'});
      assert.ok(!manifest.sidebar_action);
    } else {
      assert.equal(manifest.sidebar_action.default_panel,'library.html');
      assert.equal(manifest.sidebar_action.open_at_install,false);
      assert.ok(!manifest.side_panel);
    }
    assert.deepEqual(manifest.permissions,expected);
    assert.deepEqual(manifest.optional_permissions,['tabGroups']);
    assert.equal(manifest.incognito,'not_allowed');
    for (const key of ['host_permissions','content_scripts','externally_connectable','update_url']) {
      assert.ok(!(key in manifest));
    }
    const policy = manifest.content_security_policy.extension_pages;
    assert.equal(policy,JSON.parse(readFileSync('src/manifest.json','utf8')).content_security_policy.extension_pages);
    for (const directive of ["default-src 'none'","connect-src 'none'","script-src 'self'","style-src 'self'","img-src 'self' data:","form-action 'none'"]) {
      assert.ok(policy.split('; ').includes(directive));
    }
    for (const file of ['background.js','library.html','library.css','exact-shortcuts.js','exact-modules.mjs','exact-app-modules/index.mjs']) {
      assert.doesNotMatch(read(file),/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource|innerHTML|eval)\b|storage\.sync|https?:\/\//i);
    }
  }
});

test('both ZIPs match the installed files and contain the compiled Exact views', () => {
  const expected = ['background.js','library.css','library.html','manifest.json',
    'exact-1.js','exact-shortcuts.js','exact-app-modules/index.mjs','exact-modules.mjs',
    'assets/fonts/inter.woff2','assets/licenses.txt',
    ...readdirSync('assets/icons').filter(name => name.endsWith('.png')).map(name => 'assets/icons/'+name)].sort();
  for (const browser of ['chrome','firefox']) {
    const archive = unzipSync(readFileSync(dist+'/tabfold-' + browser + '.zip'));
    const dir = dist+'/' + browser + '/';
    assert.deepEqual(Object.keys(archive),expected);
    assert.deepEqual(readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e => e.isFile())
      .map(e => relative(dir,join(e.parentPath,e.name))).sort(),expected);
    for (const file of expected) {
      assert.deepEqual(Buffer.from(archive[file]),readFileSync(dir + file));
    }
    const html = readFileSync(dir+'library.html','utf8');
    assert.deepEqual([...html.matchAll(/<script[^>]*src="([^"]+)"[^>]*><\/script>/g)].map(m=>m[1]),['./exact-shortcuts.js','./exact-1.js']);
    assert.equal(html.match(/<script/g)?.length,2);
    assert.match(html,/<div [^>]*inert=""[^>]*id="library"/);
    assert.doesNotMatch(readFileSync(dir+'exact-app-modules/index.mjs','utf8'),/MutationObserver|dispatchEvent|data-testid/);
    assert.doesNotMatch(html, /<template|\son\w+=|javascript:/i);
    const runtime = readFileSync(dir+'exact-1.js','utf8');
    assert.ok(runtime.includes('const sources=[],resources=['));
    assert.doesNotMatch(runtime,/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource|innerHTML|eval|Function|cssText|style)\b|storage\.sync/);
    for (const name of ['manage','prefs','editGroup','confirmAction']) {
      assert.match(html,new RegExp('<dialog [^>]*id="' + name + '"'));
    }
    for (const match of readFileSync(dir+'library.css','utf8').matchAll(/url\(['"]?\.\/([^'")]+)/g)) {
      assert.ok(archive[match[1]],'Missing packaged asset ' + match[1]);
    }
    assert.doesNotMatch(html, /style=|<style|<!-- exact-ui -->/);
  }
});

test('Open Tabfold only opens or focuses the current window’s library', async () => {
  let installed!: () => Promise<void>, clicked!: OnClick;
  const items: Menu[] = [];
  const panels: unknown[] = [];
  const url = 'chrome-extension://test/library.html';
  const tabs = [tab, second, {id:3, windowId:2, url}];
  const {removed,stored} = mock(tabs);
  Object.assign(mockApi,{
    runtime: {
      getURL: () => url,
      onInstalled: {addListener(fn: typeof installed) { installed = fn; }}
    },
    sidePanel: {open: async (opts: unknown) => { panels.push(opts); }},
    contextMenus: {
      removeAll: async () => {},
      create(menu: Menu) { items.push(menu); },
      onClicked: {addListener(fn: OnClick) { clicked = fn; }}
    },
    action: {setBadgeText: async () => {}, onClicked: {addListener() {}}},
    commands: {onCommand: {addListener() {}}}
  });
  mockApi.tabs.create = async props => { tabs.push({id:4,...props}); };
  const updates: unknown[] = [];
  mockApi.tabs.update = async (...args) => { updates.push(args); };
  await import('../background.ts');
  await installed();
  const [item,sidebar] = items;
  assert.deepEqual(sidebar,{id:'sidebar',title:'Open Tabfold in sidebar',contexts:['action']});
  await clicked({menuItemId:sidebar.id},tab);
  Object.assign(mockApi,{sidebarAction:{open:async () => { panels.push('Firefox'); }}});
  await clicked({menuItemId:sidebar.id},second);
  await clicked({menuItemId:sidebar.id},{...tab,incognito:true});
  assert.deepEqual(panels,[{windowId:1},'Firefox']);
  assert.equal(tabs.length,3);
  assert.deepEqual(updates,[]);
  assert.deepEqual(item, {id:'library',title:'Open Tabfold',contexts:['action']});
  await clicked({menuItemId:item.id},tab);
  assert.deepEqual(tabs[3],{id:4,windowId:1,url});
  await clicked({menuItemId:item.id},second);
  assert.equal(tabs.length,4);
  assert.deepEqual(updates,[[4,{active:true}]]);
  assert.deepEqual(removed,[]);
  assert.deepEqual(stored,{});
});

test('date bands do not overlap at week, month and year boundaries', () => {
  const now = new Date(2027,0,2,21);
  const data = [new Date(2026,11,27),new Date(2026,11,28),new Date(2027,0,2),new Date(2027,0,1)]
    .map(created => ({created:+created}));
  const sections = byPeriod(data,now);
  assert.deepEqual(sections.map(s => s.name),['Today','This week','December 2026']);
  assert.deepEqual(sections.flatMap(s => s.groups),[data[2],data[3],data[1],data[0]]);
  assert.equal(period(+new Date(2026,11,13), new Date(2026,11,19)).name,'December');
  assert.equal(period(+new Date(2026,11,13), new Date(2026,11,14)).name,'December');
  assert.equal(period(+new Date(2026,11,14), new Date(2026,11,19)).name,'This week');
});

test('only browser-provided small raster data may persist as an icon', async () => {
  const icon = 'data:image/png;base64,AAAA';
  const {stored} = mock([{...tab,favIconUrl:icon},{...second,favIconUrl:'https://example.org/pixel'}]);
  await capture(1,null,show);
  assert.equal(stored.groups![0].tabs[0].icon,icon);
  assert.equal(stored.groups![0].tabs[1].icon,undefined);
  const [restored] = parseBackup(JSON.stringify({format:'tabfold-1',groups:stored.groups}));
  assert.ok(restored.tabs.every(t => !t.icon));
});

test('search combines group, title and decoded URL terms on the same row', () => {
  const g = group([{title:'Café notes',url:'https://example.org/two%20words?x=vanilla+bean'},
    {title:'Recipes',url:'https://other.example/%XX'}],'Work');
  assert.deepEqual(searchTabs([g],'WORK').get(g),g.tabs);
  for (const query of ['  WoRK   cafe ', 'two words example.org','bean vanilla','two%20words','notes example']) {
    assert.deepEqual(searchTabs([g],query).get(g),[g.tabs[0]]);
  }
  assert.deepEqual(searchTabs([g],'other %XX').get(g),[g.tabs[1]]);
  assert.equal(searchTabs([g],'café recipes').size,0);
});
test('calendar filters include local midnight and the entire end date, with either bound optional', () => {
  const day = '2026-03-08';
  const start = +new Date(2026,2,8);
  const next = +new Date(2026,2,9);
  assert.ok(inRange(start,day,day) && inRange(next-1,day,day));
  assert.ok(!inRange(start-1,day,'') && !inRange(next,'',day));
  assert.ok(inRange(next,day,'') && inRange(start-1,'',day));
});
test('restoring matches leaves hidden tabs saved and unopened', async () => {
  mock();
  const g = group([tab,second]);
  const opened: string[] = [];
  mockApi.tabs.create = async ({url}) => { opened.push(url); };
  await restore({groups:[g],keep:false},g,1,new Set([g.tabs[1].id]));
  assert.deepEqual(opened,[second.url]);
  assert.deepEqual(g.tabs.map(t => t.url),[tab.url]);
});

test('fuzzy matches prefer literal hits, tolerate missing letters and typos, and keep storage order intact', () => {
  const g = group([
    {title:'Githbu issues',url:'https://example.org/1'},
    {title:'GitHub releases',url:'https://example.org/2'},
    {title:'Other page',url:'https://example.org/3'}
  ]);
  const original = [...g.tabs];
  assert.deepEqual(searchTabs([g],'github').get(g),[original[1],original[0]]);
  assert.deepEqual(searchTabs([g],'gthb').get(g),[original[0],original[1]]);
  assert.deepEqual(searchTabs([g],'releazes').get(g),[original[1]]);
  assert.deepEqual(searchTabs([g],'"GitHub"').get(g),[original[1]]);
  assert.deepEqual(searchTabs([g],'').get(g),original);
  assert.deepEqual(g.tabs,original);
});
test('title, URL and exclusive before filters apply to one tab, including quoted spaces', () => {
  const g = group([
    {title:'Page title',url:'https://example.org/anypartofurl?key=1'},
    {title:'Another page',url:'https://example.org/title/anypartofurl'},
    {title:'Page title',url:'https://example.org/missing'}
  ],'Page title');
  const query = 'title:"title" AND url:"/anypartofurl" AND before:2026/02/23';
  g.created = +new Date(2026,1,22,23,59,59,999);
  assert.deepEqual(searchTabs([g],query).get(g),[g.tabs[0]]);
  assert.deepEqual(searchTabs([g],'title:"PAGE TITLE" url:"?key=1"').get(g),[g.tabs[0]]);
  assert.equal(searchTabs([g],'title:"titlE" AND url:"/title/"').size,0);
  assert.equal(searchTabs([g],'title:"titlE" AND url:"/anyprt"').size,0);
  g.created += 1;
  assert.equal(searchTabs([g],query).size,0);
  assert.equal(searchTabs([g],'before:2026-02-23').size,0);
  assert.equal(searchTabs([g],'before:2026/02/24').size,1);
});
test('invalid filters never silently expand the selection', () => {
  const g = group([tab]);
  for (const query of ['title:"incomplete','title:""','before:2026/02/29','before:tomorrow','word AND','url:']) {
    assert.throws(() => searchTabs([g],query),SyntaxError,query);
  }
});
test('search prefers recently saved groups without changing manual order', () => {
  const now = new Date(2026,1,20,18);
  const old = {...group([tab]),created:+now-10000,position:2};
  const recent = {...group([tab]),created:+now-2000,position:1};
  const matches = searchTabs([old,recent],'example');
  assert.deepEqual(byPeriod(matches.keys(),now,'recent')[0].groups,[recent,old]);
  assert.deepEqual(byPeriod(matches.keys(),now)[0].groups,[old,recent]);
});

test('Exact packaging refuses unexpected sources, scripts and inline styles', () => {
  const local = 'const sources=[];';
  assert.throws(() => activation('const sources=[{}];'),/HTTP sources/);
  assert.throws(() => activation(local+'import(path)'),/module import/);
  assert.throws(() => activation(local+'import("https://example.invalid/")'),/module import/);
  assert.throws(() => activation(local+'fetch(url)'),/network API/);
  assert.throws(() => activation(local+'eval(text)'),/executable/);
  assert.throws(() => activation(local+'const row={attrs:{style:variable}}'),/Dynamic Exact styles/);
  assert.doesNotMatch(activation(local+'fetch(request.url,options)'),/fetch/);
});

test('Exact follows local changes, rejects hidden or locked removals and releases the subscription', async () => {
  const {stored} = mock();
  const original = group([tab,second]);
  stored.groups = [original];
  type Listener = (changes: unknown, area: string) => void;
  const listeners = new Set<Listener>();
  Object.assign(mockApi,{runtime:{getManifest:()=>({permissions:[]})}});
  Object.assign(mockApi.storage,{onChanged:{
    addListener: (fn: Listener) => listeners.add(fn),
    removeListener: (fn: Listener) => listeners.delete(fn)
  }});
  const {implementation} = await import('../ui/app.ts');
  const {libraryObserve,groupRemove,tabRemove} = implementation();
  const query = 'url:"/2"';
  const reader = libraryObserve(query,false,{startDay:'',endDay:''}).getReader();
  try {
    const first = (await reader.read()).value!.sections[0].groups[0];
    assert.equal(first.partial,true);
    assert.deepEqual(first.tabs.map(t=>t.url),[second.url]);
    assert.equal(listeners.size,1);
    const groupId = original.id;
    assert.equal((await groupRemove({groupId,query})).ok,false);
    assert.equal((await tabRemove({groupId,tabId:original.tabs[0].id,query})).ok,false);
    assert.equal((await tabRemove({groupId,tabId:'',query:''})).ok,false);
    original.locked = true;
    for (const listener of listeners) listener({},'local');
    assert.ok((await reader.read()).value!.sections[0].groups[0].locked);
    assert.equal((await tabRemove({groupId,tabId:original.tabs[1].id,query})).ok,false);
    assert.equal(stored.groups[0].tabs.length,2);
  } finally {
    await reader.cancel();
  }
  assert.equal(listeners.size,0);
});

test('Exact file handles are local to one instance and consumed on read', async () => {
  const {stored} = mock();
  Object.assign(mockApi,{runtime:{getManifest:()=>({permissions:[]})}});
  const {implementation} = await import('../ui/app.ts');
  const app = implementation();
  const pick = (file: File) => app.pickFiles({item: () => file} as unknown as FileList)[0].path;
  const file = new File(['private backup'],'tabs.txt');
  const first = pick(file);
  const current = pick(file);
  assert.notEqual(first,current);
  assert.ok((await app.fileRead(first)).error);
  assert.ok((await implementation().fileRead(current)).error);
  assert.equal((await app.fileRead(current)).text,'private backup');
  assert.ok((await app.fileRead(current)).error);
  file.text = async () => { throw Error('unavailable'); };
  const broken = pick(file);
  assert.equal((await app.fileRead(broken)).error,'Cannot read the selected file.');
  assert.equal((await app.fileRead(broken)).error,'Choose the file again.');
  assert.deepEqual(stored,{});
});

test('Exact settings carry booleans and reject string values without changing storage', async () => {
  const {stored} = mock();
  Object.assign(mockApi,{runtime:{getManifest:()=>({permissions:[]})}});
  const {implementation} = await import('../ui/app.ts');
  const {settingsCopySet,settingsKeepSet} = implementation();
  assert.ok((await settingsCopySet(true)).ok);
  assert.ok((await settingsKeepSet(true)).ok);
  assert.ok((await settingsCopySet(false)).ok);
  assert.equal(stored.copy,false);
  assert.equal(stored.keep,true);
  // @ts-expect-error The former string protocol must fail both checks.
  assert.equal((await settingsKeepSet('false')).ok,false);
  assert.equal(stored.keep,true);
});

test('Exact copy and restore commands act only on their typed targets', async () => {
  const {stored} = mock();
  const original = group([tab,second]);
  stored.groups = [original];
  stored.keep = false;
  const opened: string[] = [];
  mockApi.tabs.create = async ({url}) => { opened.push(url); };
  Object.assign(mockApi,{runtime:{getManifest:()=>({permissions:[]})},windows:{getCurrent:async () => ({id:1})}});
  const {implementation} = await import('../ui/app.ts');
  const {groupDuplicate,tabDuplicate,groupRestore,tabRestore} = implementation();
  const target = {groupId:original.id,query:'url:"/2"'};
  assert.ok((await groupDuplicate(target)).ok);
  assert.ok((await tabDuplicate({...target,tabId:original.tabs[1].id})).ok);
  assert.equal(stored.groups[0].tabs.length,2);
  // @ts-expect-error A missing tab ID must never turn a tab restore into a group restore.
  assert.equal((await tabRestore(target)).ok,false);
  assert.ok((await groupRestore(target)).ok);
  assert.deepEqual(opened,[second.url,second.url,second.url]);
  assert.deepEqual(stored.groups[0].tabs.map(t=>t.url),[tab.url]);
});

test('new stacks get stable, searchable names without changing existing or imported stacks', async () => {
  const {stored} = mock();
  stored.copy = true;
  stored.groups = [group([tab],''),group([second],'My notes')];
  await capture(1,null);
  const name = stored.groups[0].name;
  assert.match(name,/^([A-Z])[a-z]+ \1[a-z]+$/);
  await capture(1,tab.id);
  const {groups} = await readLibrary();
  assert.notEqual(groups[0].name,name);
  assert.deepEqual(groups.slice(1).map(g=>g.name),[name,'','My notes']);
  assert.equal(searchTabs(groups,'"'+name+'"').get(groups[1])?.length,2);
  const backup = JSON.stringify({format:'tabfold-1',groups});
  assert.deepEqual(parseBackup(backup).map(g=>g.name),groups.map(g=>g.name));
  assert.equal(parseBackup(tab.url)[0].name,'');
});

test('name allocation reserves manual names and exhausts distinct pairs before numbering', () => {
  const saved = Array.from({length:1000},()=>({name:''}));
  saved.push({name:'Quiet Quail'});
  nameCapturedGroups(saved,[{name:'  BRISK badger '}]);
  const names = saved.map(g=>g.name.toLowerCase());
  assert.equal(new Set(names).size,names.length);
  assert.ok(!names.includes('brisk badger'));
  assert.equal(saved.at(-1)!.name,'Quiet Quail');
  const numbered = names.findIndex(name=>name.endsWith(' 2'));
  assert.ok(numbered>500);
  assert.ok(names.slice(numbered,-1).every(name=>name.endsWith(' 2')));
});

test('one save names untitled browser groups and ungrouped tabs separately', async () => {
  const {stored} = mock([{...tab,groupId:1},second,{...tab,id:3,groupId:2}]);
  mockApi.permissions.contains = async () => true;
  Object.assign(mockApi,{tabGroups:{get:async (id: number)=>({
    id,windowId:1,title:id===1?'  ':undefined,color:'green',collapsed:false
  })}});
  await capture(1,null,show);
  const names = stored.groups!.map(g=>g.name);
  assert.equal(new Set(names).size,3);
  for (const name of names) assert.match(name,/^([A-Z])[a-z]+ \1[a-z]+$/);
});

test('grouped capture keeps separate same-name groups and never widens a selection', async () => {
  const pages = [tab,{...second,groupId:0},{...tab,id:3,groupId:9},{...second,id:4,groupId:-1}];
  const {stored,removed} = mock(pages);
  mockApi.permissions.contains = async () => true;
  Object.assign(mockApi,{tabGroups:{get:async (id: number)=>({
    id,windowId:1,title:'Project',color:id===0?'green':'blue',collapsed:id===0
  })}});
  await capture(1,null,show);
  const groups = stored.groups!;
  assert.ok(groups[0].name);
  assert.equal(groups[0].tabs.length,2);
  assert.equal(groups[0].browserGroup,undefined);
  assert.deepEqual(groups.slice(1).map(g=>[g.name,g.tabs.length,g.browserGroup]),[
    ['Project',1,{color:'green',collapsed:true}],['Project',1,{color:'blue',collapsed:false}]
  ]);
  assert.equal(new Set(groups.map(g=>g.created)).size,1);
  assert.deepEqual(removed,[1,2,3,4]);
  await capture(1,3,show);
  assert.equal(stored.groups!.length,4);
  assert.equal(stored.groups![0].tabs.length,1);
  assert.equal(stored.groups![0].browserGroup?.color,'blue');
  mockApi.permissions.contains = async () => false;
  await capture(1,null,show);
  assert.equal(stored.groups![0].tabs.length,4);
  assert.equal(stored.groups![0].browserGroup,undefined);
});

test('metadata failures do not close any tabs and group changes prevent closing a moved tab', async () => {
  const pages = [{...tab,groupId:1},second];
  const {stored,removed} = mock(pages);
  mockApi.permissions.contains = async () => true;
  Object.assign(mockApi,{tabGroups:{get:async () => { throw Error('group unavailable'); }}});
  await assert.rejects(capture(1,null,show),/group unavailable/);
  assert.deepEqual(removed,[]);
  assert.deepEqual(stored,{});
  Object.assign(mockApi,{tabGroups:{get:async () => ({windowId:1,color:'blue',collapsed:false})}});
  mockApi.tabs.get = async id => id===tab.id ? {...tab,groupId:2} : second;
  await capture(1,null,show);
  assert.deepEqual(removed,[2]);
  assert.deepEqual(stored.groups![0].browserGroup,{color:'blue',collapsed:false});
});

test('native group backups preserve only supported color and collapse metadata', () => {
  const entry = group([tab],'Local');
  const backup = (browserGroup: unknown) => JSON.stringify({format:'tabfold-1',groups:[{...entry,browserGroup}]});
  const meta = {color:'purple',collapsed:true};
  const [parsed] = parseBackup(backup({...meta,id:4,shared:true}));
  assert.deepEqual(parsed.browserGroup,meta);
  assert.equal(parseBackup(backup(undefined))[0].browserGroup,undefined);
  assert.throws(()=>parseBackup(backup({...meta,color:'unknown'})),/Invalid backup/);
  assert.throws(()=>parseBackup(backup({...meta,collapsed:'false'})),/Invalid backup/);
});

test('group restore uses only newly opened matching IDs and retains the group if setup fails', async () => {
  const {stored} = mock();
  mockApi.permissions.contains = async () => true;
  const original = group([tab,second],'Renamed');
  original.browserGroup = {color:'blue',collapsed:true};
  stored.groups = [original];
  stored.keep = false;
  const calls: unknown[] = [];
  Object.assign(mockApi.tabs,{
    create:async () => ({id:91}),
    group:async (options: unknown) => { calls.push(options); return 82; }
  });
  Object.assign(mockApi,{
    tabGroups:{update:async (...args: unknown[]) => { calls.push(args); }},
    runtime:{getManifest:()=>({permissions:[]})},windows:{getCurrent:async () => ({id:1})}
  });
  const {implementation} = await import('../ui/app.ts');
  const app = implementation();
  const target = {groupId:original.id,query:'url:"/2"'};
  await app.tabDuplicate({...target,tabId:original.tabs[1].id});
  assert.deepEqual(calls,[]);
  await app.groupDuplicate(target);
  assert.deepEqual(calls,[{tabIds:[91],createProperties:{windowId:1}},[82,{title:'Renamed',color:'blue',collapsed:true}]]);
  Object.assign(mockApi.tabs,{group:async () => { throw Error('cannot group'); }});
  assert.match((await app.groupRestore(target)).message,/Saved entries were kept/);
  assert.equal(stored.groups[0].tabs.length,2);
  mockApi.permissions.contains = async () => false;
  await app.groupRestore(target);
  assert.equal(stored.groups[0].tabs.length,1);
});
