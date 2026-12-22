import {nameCapturedGroups} from './group-names.ts';

export const api = globalThis.browser ?? globalThis.chrome;

export interface SavedTab {
  id: string;
  title: string;
  url: string;
  icon?: string;
}

type BrowserGroup = Pick<chrome.tabGroups.TabGroup,'color'|'collapsed'>;
const groupColors = new Set<BrowserGroup['color']>(['grey','blue','red','yellow','green','pink','purple','cyan','orange']);

const groupAccess: chrome.permissions.Permissions = {permissions:['tabGroups']};
export const tabGroupsEnabled = () => api.permissions.contains(groupAccess);

export async function tabGroupsSet(enabled: boolean) {
  if (typeof enabled !== 'boolean') throw Error('Invalid setting.');
  if (enabled) {
    if (!await api.permissions.request(groupAccess)) throw Error('Tab group access was declined.');
  } else if (await tabGroupsEnabled()) {
    if (!await api.permissions.remove(groupAccess)) throw Error('Could not remove tab group access.');
  }
}

export interface Group {
  id: string;
  name: string;
  created: number;
  starred: boolean;
  locked: boolean;
  folded?: boolean;
  position?: number;
  browserGroup?: BrowserGroup;
  tabs: SavedTab[];
}

export interface Library {
  groups: Group[];
  copy: boolean;
  keep: boolean;
}

export type BrowserTab = Partial<chrome.tabs.Tab> & {hidden?: boolean; cookieStoreId?: string};
type Page = {url: string; title?: string};
type Edit<T> = (data: Library) => T | Promise<T>;

export async function readLibrary(): Promise<Library> {
  return await api.storage.local.get({groups: [], keep: true, copy: false}) as Library;
}

const id = () => crypto.randomUUID();

export function webAddress(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\s\u0000-\u001f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && ['http:', 'https:'].includes(url.protocol);
  } catch {
    return false;
  }
}

export function eligible(tab: BrowserTab): tab is BrowserTab & Page & {id: number} {
  return typeof tab.id === 'number' && !tab.pinned && !tab.incognito && !tab.hidden && !tab.audible && !tab.pendingUrl &&
    (!tab.cookieStoreId || tab.cookieStoreId === 'firefox-default') && webAddress(tab.url);
}

// Only accept small raster data provided directly by the browser. Never load a
// remote favicon URL, or use an imported backup to supply image bytes.
export function localIcon(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 16384 &&
    /^data:image\/(?:png|webp|x-icon|vnd\.microsoft\.icon|jpeg|gif);base64,[a-z0-9+/]+=*$/i.test(value);
}

export function group(tabs: Page[], name = ''): Group {
  return {id: id(), name, created: Date.now(), starred: false, locked: false,
    tabs: tabs.map(({url, title}) => ({id: id(), url, title: title || url}))};
}

export function parseBackup(text: string): Group[] {
  const invalid = () => { throw Error('Invalid backup or unsupported URL. Nothing imported.'); };
  if (!text.trim()) invalid();
  if (/^\s*[\[{]/.test(text)) {
    const data = JSON.parse(text) as {format: unknown; groups: Group[]};
    if (data.format !== 'tabfold-1' || !Array.isArray(data.groups) || !data.groups.length) invalid();
    return data.groups.map(g => {
      if (!Array.isArray(g?.tabs) || !g.tabs.length || typeof g.name !== 'string' ||
          !Number.isFinite(new Date(g.created).getTime()) || typeof g.created !== 'number' ||
          g.tabs.some(t => !webAddress(t?.url) || typeof t.title !== 'string')) invalid();
      const entry: Group = {...group(g.tabs, g.name), created: g.created, starred: g.starred === true, locked: g.locked === true};
      if (g.browserGroup !== undefined) {
        const meta = g.browserGroup;
        if (!meta || !groupColors.has(meta.color) || typeof meta.collapsed !== 'boolean') invalid();
        entry.browserGroup = {color:meta.color,collapsed:meta.collapsed};
      }
      if (g.folded === true) entry.folded = true;
      if (Number.isFinite(g.position)) entry.position = g.position;
      return entry;
    });
  }
  return text.trim().split(/\r?\n(?:[ \t]*\r?\n)+/).map(block => group(block.split(/\r?\n/).map(line => {
    const [raw, ...title] = line.split(' | ');
    const url = raw.trim();
    if (!webAddress(url)) invalid();
    return {url, title: title.join(' | ').trim()};
  })));
}

export function plainText(groups: Group[]) {
  return groups.map(g => g.tabs.map(t => t.url + ' | ' + t.title.replace(/[\r\n]+/g, ' ')).join('\n')).join('\n\n');
}

// Serialize changes across all library pages and the background worker.
function transaction<T>(edit: Edit<T>) {
  return navigator.locks.request('tabfold', async () => {
    const data = await readLibrary();
    return edit(data);
  });
}

export function change<T>(edit: Edit<T>) {
  return transaction(async data => {
    const result = await edit(data);
    await api.storage.local.set(data);
    return result;
  });
}

type EligibleTab = BrowserTab & Page & {id: number};

async function captureGroups(tabs: EligibleTab[], windowId: number, respectGroups: boolean) {
  const buckets = new Map<number,EligibleTab[]>();
  for (const tab of tabs) {
    const key = respectGroups ? tab.groupId ?? -1 : -1;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(tab);
    else buckets.set(key,[tab]);
  }

  // A single timestamp lets stable sorting retain the window's group order.
  const created = Date.now();
  return Promise.all(Array.from(buckets,async ([key,members]) => {
    const saved = group(members);
    saved.created = created;
    if (key !== -1) {
      const native = await api.tabGroups.get(key);
      if (native.windowId !== windowId) throw Error('A group changed windows. Try saving again.');
      saved.name = native.title ?? '';
      saved.browserGroup = {color:native.color,collapsed:native.collapsed};
    }
    for (const [i,tab] of members.entries()) {
      if (localIcon(tab.favIconUrl)) saved.tabs[i].icon = tab.favIconUrl;
    }
    return saved;
  }));
}

export async function capture(windowId: number, onlyId: number | null, showLibrary?: () => void | Promise<void>) {
  const all: BrowserTab[] = await api.tabs.query({windowId});
  const selected = all.filter(t => t.highlighted);
  const candidates = onlyId != null ? all.filter(t => t.id === onlyId)
    : selected.length > 1 ? selected : all;
  const tabs = candidates.filter(eligible);
  await showLibrary?.();
  if (!tabs.length) return 'No eligible tabs to save.';
  return transaction(async data => {
    const respectGroups = await tabGroupsEnabled();
    const saved = await captureGroups(tabs,windowId,respectGroups);
    nameCapturedGroups(saved,data.groups);
    data.groups.unshift(...saved);
    // Commit before closing anything, even if a later API call fails.
    await api.storage.local.set({groups: data.groups});
    if (data.copy) return 'Saved a copy. Tabs left open.';
    // The sidebar is not a tab. Keep its window alive when saving every page.
    if (!showLibrary && tabs.length === all.length) await api.tabs.create({windowId});
    let skipped = 0;
    for (const original of tabs) {
      try {
        const current = await api.tabs.get(original.id);
        if (current.windowId !== windowId || current.url !== original.url || !eligible(current) ||
            (respectGroups && current.groupId !== original.groupId)) {
          skipped++;
          continue;
        }
        await api.tabs.remove(original.id);
      } catch {
        skipped++;
      }
    }
    return skipped ? 'Saved. Some tabs changed or could not be closed.' : 'Saved to this browser.';
  });
}

export async function restore(data: Pick<Library,'groups'|'keep'>, g: Group, windowId: number, tabIds?: Set<string>, forceKeep = false, scope: 'group' | 'tab' = 'group') {
  const targets = tabIds ? g.tabs.filter(t => tabIds.has(t.id)) : g.tabs;
  const native = scope === 'group' && g.browserGroup && await tabGroupsEnabled() ? g.browserGroup : undefined;
  const opened = new Set<string>();
  const created: number[] = [];
  for (const t of targets) {
    if (!webAddress(t.url)) continue;
    try {
      const tab = await api.tabs.create({windowId, url: t.url, active: opened.size === 0});
      if (native && tab?.id !== undefined) created.push(tab.id);
      opened.add(t.id);
    } catch { /* Keep failed entries available for retry. */ }
  }
  if (native && opened.size) {
    try {
      if (created.length !== opened.size) throw Error('Missing tab ID.');
      const [first,...rest] = created;
      const groupId = await api.tabs.group({tabIds:[first,...rest],createProperties:{windowId}});
      await api.tabGroups.update(groupId,{title:g.name,color:native.color,collapsed:native.collapsed});
    } catch {
      return 'Could not restore the browser group. Saved entries were kept.';
    }
  }
  if (!forceKeep && !data.keep && !g.locked) {
    g.tabs = g.tabs.filter(t => !opened.has(t.id));
    if (!g.tabs.length) data.groups.splice(data.groups.indexOf(g), 1);
  }
  return opened.size === targets.length ? 'Opened saved tabs.' : 'Some tabs could not open. They are still saved.';
}
