import type {
  Args, DateRange, GroupMove, GroupRenameTarget, GroupTarget, MutationSource,
  Notice, Picked, Reply, ResourceSource, Result, Sources, TabMove, TabTarget
} from './app.contract.d.ts';
import {
  api, capture, change, localIcon, parseBackup, plainText, readLibrary, restore, tabGroupsEnabled, tabGroupsSet,
  type Group, type Library, type SavedTab
} from '../lib/core.ts';
import {byPeriod, inRange, timestamp} from '../lib/dates.ts';
import {searchTabs} from '../lib/search.ts';
import {groupMove, tabMove} from '../lib/reorder.ts';
import {dragObserve} from './drag.ts';
import {sites} from '../lib/sites.ts';

const chromeCache = api.runtime.getManifest().permissions?.includes('favicon');

const iconFallback = 'assets/icons/globe.png';

function iconFor(tab: SavedTab, domain: string) {
  if (localIcon(tab.icon) && /^data:image\/(png|webp|jpeg|gif);/i.test(tab.icon)) return tab.icon;
  const host = domain.replace(/^www\./,'');
  if (Object.hasOwn(sites,host)) return 'assets/icons/site-' + sites[host] + '.png';
  if (!chromeCache) return iconFallback;
  const url = new URL(api.runtime.getURL('_favicon/'));
  url.searchParams.set('pageUrl',tab.url);
  url.searchParams.set('size','32');
  return url.pathname + url.search;
}

function tabRow(tab: SavedTab) {
  const domain = new URL(tab.url).hostname;
  return {id:tab.id, title:tab.title, url:tab.url, domain, icon:iconFor(tab,domain), focusAfter:'search'};
}

function tabCount(size: number) {
  return size + (size === 1 ? ' tab' : ' tabs');
}

function groupRow(group: Group, matches: SavedTab[], searching: boolean) {
  const partial = matches.length < group.tabs.length;
  const label = (partial ? matches.length + ' of ' : '') + tabCount(group.tabs.length);
  const folded = !!group.folded && !searching;
  const showCount = !!group.name || !!group.browserGroup;
  return {
    id:group.id, name:group.name || (group.browserGroup ? 'Untitled group' : label), rawName:group.name,
    color:group.browserGroup?.color ?? '', count:showCount ? label : '',
    shortCount:showCount ? (partial ? matches.length + '/' : '') + group.tabs.length : '',
    date:timestamp.format(group.created), starred:group.starred, locked:group.locked, folded, partial,
    tabs:folded ? [] : matches.map(tabRow)
  };
}

function libraryProject(data: Library, respectGroups: boolean, query: string, stars: boolean, {startDay: from, endDay: to}: DateRange) {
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
  // Focus follows the visible order, including searches and collapsed groups.
  const rows = sections.flatMap(section => section.groups.flatMap(group => group.tabs));
  rows.forEach((row,index) => {
    const neighbor = rows[index+1] ?? rows[index-1];
    if (neighbor) row.focusAfter = 'link-' + neighbor.id;
  });
  return {iconFallback, respectGroups, sections, total:tabCount(total), error, copy:data.copy, keep:data.keep, empty:!matches.size, range};
}

function libraryObserve(query: string, stars: boolean, dates: DateRange) {
  let revision = 0;
  let midnight: ReturnType<typeof setTimeout>;
  let dispose: () => void;
  return new ReadableStream<ReturnType<typeof libraryProject>>({
    start(controller) {
      const refresh = async () => {
        // Ignore reads superseded by a storage change or a retired Exact resource.
        const current = ++revision;
        try {
          const [data,respectGroups] = await Promise.all([readLibrary(),tabGroupsEnabled()]);
          if (current === revision) controller.enqueue(libraryProject(data,respectGroups,query.trim(),stars,dates));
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
        api.permissions.onAdded.removeListener(refresh);
        api.permissions.onRemoved.removeListener(refresh);
      };
      api.storage.onChanged.addListener(onChange);
      api.permissions.onAdded.addListener(refresh);
      api.permissions.onRemoved.addListener(refresh);
      schedule();
      void refresh();
    },
    cancel() { dispose(); }
  });
}

function browserObserve() {
  let dispose: () => void;
  return new ReadableStream<Notice>({
    start(controller) {
      let sequence = 0;
      const receive = (event: {message?: string} | null) => {
        if (!document.hidden && typeof event?.message === 'string' && event.message) {
          controller.enqueue({sequence:++sequence,message:event.message});
        }
      };
      api.runtime.onMessage.addListener(receive);
      dispose = () => api.runtime.onMessage.removeListener(receive);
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

// Keep each command's arguments intact while sharing the Exact reply format.
function command<A extends unknown[]>(execute: (...args: A) => Promise<string | void>) {
  return async (...args: A): Promise<Reply> => {
    try {
      return {ok:true, message:await execute(...args) ?? ''};
    } catch (error) {
      return {ok:false, message:error instanceof Error ? error.message : String(error)};
    }
  };
}

function settingsSet(key: 'copy' | 'keep', value: boolean) {
  if (typeof value !== 'boolean') throw Error('Invalid setting.');
  return change(data => { data[key] = value; });
}

function groupUpdate(id: string, edit: (group: Group) => void) {
  return change(data => {
    const group = data.groups.find(g => g.id === id);
    if (!group) throw Error('This group has changed. Try again.');
    edit(group);
  });
}

// Check the current stored group under the lock before opening or removing anything.
function groupSelection(data: Library, {groupId,query}: GroupTarget) {
  const group = data.groups.find(g => g.id === groupId);
  if (!group) throw Error('This group has changed. Try again.');
  const matches = searchTabs([group],query).get(group);
  if (!matches) throw Error('The selection has changed. Try again.');
  return {group,matches};
}

function tabSelection(data: Library, target: TabTarget) {
  const {group,matches} = groupSelection(data,target);
  const tab = matches.find(t => t.id === target.tabId);
  if (!tab) throw Error('The selection has changed. Try again.');
  return {group,tab};
}

function groupOpen(target: GroupTarget, keep: boolean) {
  return change(async data => {
    const {group,matches} = groupSelection(data,target);
    return restore(data,group,await windowId(),new Set(matches.map(t => t.id)),keep);
  });
}

function tabOpen(target: TabTarget, keep: boolean) {
  return change(async data => {
    const {group,tab} = tabSelection(data,target);
    return restore(data,group,await windowId(),new Set([tab.id]),keep,'tab');
  });
}

function tabRemove(target: TabTarget) {
  return change(data => {
    const {group,tab} = tabSelection(data,target);
    if (group.locked) throw Error('Unlock this group first.');
    group.tabs = group.tabs.filter(t => t.id !== tab.id);
    if (!group.tabs.length) data.groups.splice(data.groups.indexOf(group),1);
  });
}

function groupRemove(target: GroupTarget) {
  return change(data => {
    const {group,matches} = groupSelection(data,target);
    if (group.locked) throw Error('Unlock this group first.');
    if (matches.length !== group.tabs.length) throw Error('Clear the search before deleting this group.');
    data.groups.splice(data.groups.indexOf(group),1);
  });
}

// Exact's generated Sources type describes one-shot replies. The library streams updates.
type AppSources = Pick<Sources,MutationSource> & {
  pickFiles(files: FileList): Picked[];
} & {
  [S in ResourceSource]: (...args: Args<S>) => ReadableStream<Result<S>>;
};

export function implementation() {
  // Exact gives the contract an opaque handle. Consume it once and keep the
  // browser File out of state and extension storage.
  let picked: {path: string, file: File} | undefined;
  return {
    browserObserve,
    dragObserve,
    pickFiles(files) {
      const file = files.item(0);
      if (!file) return [];
      const path = crypto.randomUUID();
      picked = {path,file};
      return [{path,name:file.name,type:file.type,size:file.size,width:null,height:null,duration:null}];
    },
    async fileRead(path: string) {
      if (!picked || path !== picked.path) return {path,text:'',error:'Choose the file again.'};
      const {file} = picked;
      picked = undefined;
      try {
        return {path,text:await file.text(),error:''};
      } catch {
        return {path,text:'',error:'Cannot read the selected file.'};
      }
    },
    groupDuplicate: command((target: GroupTarget) => groupOpen(target,true)),
    groupFoldToggle: command((id: string) => groupUpdate(id,g => { g.folded = !g.folded; })),
    groupLockToggle: command((id: string) => groupUpdate(id,g => { g.locked = !g.locked; })),
    groupMove: command(({groupId,beforeId}: GroupMove) => change(data => groupMove(data,groupId,beforeId))),
    groupRemove: command(groupRemove),
    groupRename: command(({groupId,name}: GroupRenameTarget) => groupUpdate(groupId,g => { g.name = name.trim(); })),
    groupRestore: command((target: GroupTarget) => groupOpen(target,false)),
    groupStarToggle: command((id: string) => groupUpdate(id,g => { g.starred = !g.starred; })),
    libraryDownloadJSON: command(() => download('json')),
    libraryDownloadText: command(() => download('txt')),
    libraryErase: command(async () => {
      await navigator.locks.request('tabfold',async () => {
        await tabGroupsSet(false);
        await api.storage.local.clear();
      });
      return 'Library erased.';
    }),
    libraryImport: command(async (text: string) => {
      const imported = parseBackup(text);
      await change(data => { data.groups = imported.concat(data.groups); });
      return 'Imported ' + imported.length + ' group(s).';
    }),
    libraryObserve,
    settingsCopySet: command((value: boolean) => settingsSet('copy',value)),
    settingsKeepSet: command((value: boolean) => settingsSet('keep',value)),
    settingsTabGroupsSet: command(tabGroupsSet),
    tabDuplicate: command((target: TabTarget) => tabOpen(target,true)),
    tabMove: command(({sourceId,targetId,tabId,beforeId}: TabMove) =>
      change(data => tabMove(data,sourceId,targetId,tabId,beforeId))),
    tabRemove: command(tabRemove),
    tabRestore: command((target: TabTarget) => tabOpen(target,false)),
    viewportJump: command(async (id: string) => {
      document.getElementById(id)?.scrollIntoView({block:'start'});
    }),
    viewportReset: command(async () => { window.scrollTo(0,0); }),
    windowSave: command(async () => capture(await windowId(),null))
  } satisfies AppSources;
}
