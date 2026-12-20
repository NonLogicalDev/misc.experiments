import {
  api, capture, change, localIcon, parseBackup, plainText, readLibrary, restore,
  type Group, type Library, type SavedTab
} from '../lib/core.ts';
import {byPeriod, inRange, timestamp} from '../lib/dates.ts';
import {searchTabs} from '../lib/search.ts';
import {sites} from '../lib/sites.ts';

const chromeCache = api.runtime.getManifest().permissions?.includes('favicon');

function iconFor(tab: SavedTab, domain: string) {
  if (localIcon(tab.icon) && /^data:image\/(png|webp|jpeg|gif);/i.test(tab.icon)) return tab.icon;
  const host = domain.replace(/^www\./,'');
  if (Object.hasOwn(sites,host)) return 'assets/icons/site-' + sites[host] + '.png';
  if (!chromeCache) return 'assets/icons/globe.png';
  const url = new URL(api.runtime.getURL('_favicon/'));
  url.searchParams.set('pageUrl',tab.url);
  url.searchParams.set('size','32');
  return url.pathname + url.search;
}

function tabRow(tab: SavedTab) {
  const domain = new URL(tab.url).hostname;
  return {id:tab.id, title:tab.title, url:tab.url, domain, icon:iconFor(tab,domain)};
}

function tabCount(size: number) {
  return size + (size === 1 ? ' tab' : ' tabs');
}

function groupRow(group: Group, matches: SavedTab[], searching: boolean) {
  const partial = matches.length < group.tabs.length;
  const label = (partial ? matches.length + ' of ' : '') + tabCount(group.tabs.length);
  const folded = !!group.folded && !searching;
  return {
    id:group.id, name:group.name || label, rawName:group.name, count:group.name ? label : '',
    date:timestamp.format(group.created), starred:group.starred, locked:group.locked, folded, partial,
    tabs:folded ? [] : matches.map(tabRow)
  };
}

function project(data: Library, query: string, stars: boolean, from: string, to: string) {
  const candidates = data.groups.filter(g => (!stars || g.starred) && inRange(g.created,from,to));
  let matches: Map<Group,SavedTab[]>;
  let error = '';
  try {
    matches = searchTabs(candidates,query);
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause;
    matches = new Map();
    error = cause.message;
  }

  const searching = !!query;
  const periods = byPeriod(matches.keys(),new Date(),searching ? 'recent' : 'manual');
  let total = 0;
  const sections = periods.map(period => ({
    id:String(period.start), name:period.name, range:period.range,
    groups:period.groups.map(group => {
      const tabs = matches.get(group)!;
      total += tabs.length;
      return groupRow(group,tabs,searching);
    })
  }));
  const range = from && to ? from + ' – ' + to : from ? 'From ' + from : to ? 'Through ' + to : '';
  return {sections, total:tabCount(total), error, copy:data.copy, keep:data.keep, empty:!matches.size, range};
}

function observe(query: string, stars: boolean, from: string, to: string) {
  let revision = 0;
  let midnight: ReturnType<typeof setTimeout>;
  let dispose: () => void;
  return new ReadableStream<ReturnType<typeof project>>({
    start(controller) {
      const refresh = async () => {
        // Ignore reads superseded by a storage change or a retired Exact resource.
        const current = ++revision;
        try {
          const data = await readLibrary();
          if (current === revision) controller.enqueue(project(data,query.trim(),stars,from,to));
        } catch (error) {
          if (current !== revision) return;
          dispose();
          controller.error(error);
        }
      };
      const onChange = (_changes: unknown, area: string) => {
        if (area === 'local') void refresh();
      };
      const schedule = () => {
        const next = new Date();
        next.setHours(24,0,0,0);
        midnight = setTimeout(() => {
          void refresh();
          schedule();
        }, +next - Date.now() + 50);
      };
      dispose = () => {
        revision++;
        clearTimeout(midnight);
        api.storage.onChanged.removeListener(onChange);
      };
      api.storage.onChanged.addListener(onChange);
      schedule();
      void refresh();
    },
    cancel() { dispose(); }
  });
}

async function windowId() {
  const {id} = await api.windows.getCurrent();
  if (id == null) throw Error('No active window.');
  return id;
}

async function download(format: 'json' | 'txt') {
  const {groups} = await readLibrary();
  if (!groups.length) throw Error('The library is empty.');
  const text = format === 'json'
    ? JSON.stringify({format:'tabfold-1', groups}, (key,value) => key === 'icon' ? undefined : value, 2)
    : plainText(groups);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], {type:'text/plain'}));
  link.download = 'tabfold-' + new Date().toISOString().slice(0,10) + '.' + format;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

async function execute(op: string, groupId: string, tabId: string, value: string, query: string) {
  switch (op) {
    case 'save':
      return capture(await windowId(),null,() => {});
    case 'copy':
    case 'keep':
      if (value !== 'true' && value !== 'false') throw Error('Invalid setting.');
      await change(data => { data[op] = value === 'true'; });
      return '';
    case 'erase':
      await navigator.locks.request('tabfold',() => api.storage.local.clear());
      return 'Library erased.';
    case 'import': {
      const imported = parseBackup(value);
      await change(data => { data.groups = imported.concat(data.groups); });
      return 'Imported ' + imported.length + ' group(s).';
    }
    case 'json':
    case 'txt':
      await download(op);
      return '';
  }

  return change(async data => {
    const group = data.groups.find(g => g.id === groupId);
    if (!group) throw Error('This group has changed. Try again.');
    switch (op) {
      case 'star': group.starred = !group.starred; break;
      case 'lock': group.locked = !group.locked; break;
      case 'fold': group.folded = !group.folded; break;
      case 'rename': group.name = value.trim(); break;
      case 'open':
      case 'duplicate':
      case 'remove': {
        // Recheck the selection against the current library under the storage lock.
        const matches = searchTabs([group],query).get(group);
        if (!matches || (tabId && !matches.some(t => t.id === tabId))) {
          throw Error('The selection has changed. Try again.');
        }
        if (op !== 'remove') {
          const ids = new Set(tabId ? [tabId] : matches.map(t => t.id));
          return restore(data,group,await windowId(),ids,op === 'duplicate');
        }
        if (group.locked) throw Error('Unlock this group first.');
        if (!tabId && matches.length !== group.tabs.length) throw Error('Clear the search before deleting this group.');
        if (tabId) group.tabs = group.tabs.filter(t => t.id !== tabId);
        if (!tabId || !group.tabs.length) data.groups.splice(data.groups.indexOf(group),1);
        break;
      }
      default: throw Error('Unknown library action.');
    }
    return '';
  });
}

async function perform(op: string, groupId: string, tabId: string, value: string, query: string) {
  try {
    return {message:await execute(op,groupId,tabId,value,query),ok:true};
  } catch (error) {
    return {message:error instanceof Error ? error.message : String(error),ok:false};
  }
}

export function implementation() {
  return {observe,perform};
}
