export const api = globalThis.browser ?? globalThis.chrome;

export interface SavedTab {
  id: string;
  title: string;
  url: string;
  icon?: string;
}

export interface Group {
  id: string;
  name: string;
  created: number;
  starred: boolean;
  locked: boolean;
  folded?: boolean;
  position?: number;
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

export async function capture(windowId: number, onlyId: number | null, showLibrary?: () => void | Promise<void>) {
  const all: BrowserTab[] = await api.tabs.query({windowId});
  const selected = all.filter(t => t.highlighted);
  const candidates = onlyId != null ? all.filter(t => t.id === onlyId)
    : selected.length > 1 ? selected : all;
  const tabs = candidates.filter(eligible);
  await showLibrary?.();
  if (!tabs.length) return 'No eligible tabs to save.';
  return transaction(async data => {
    const saved = group(tabs);
    for (const [i,tab] of tabs.entries()) {
      if (localIcon(tab.favIconUrl)) saved.tabs[i].icon = tab.favIconUrl;
    }
    data.groups.unshift(saved);
    // Commit before closing anything, even if a later API call fails.
    await api.storage.local.set({groups: data.groups});
    if (data.copy) return 'Saved a copy. Tabs left open.';
    // The sidebar is not a tab. Keep its window alive when saving every page.
    if (!showLibrary && tabs.length === all.length) await api.tabs.create({windowId});
    let skipped = 0;
    for (const original of tabs) {
      try {
        const current = await api.tabs.get(original.id);
        if (current.windowId !== windowId || current.url !== original.url || !eligible(current)) {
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

export async function restore(data: Pick<Library,'groups'|'keep'>, g: Group, windowId: number, tabIds?: Set<string>, forceKeep = false) {
  const targets = tabIds ? g.tabs.filter(t => tabIds.has(t.id)) : g.tabs;
  const opened = new Set();
  for (const t of targets) {
    if (!webAddress(t.url)) continue;
    try {
      await api.tabs.create({windowId, url: t.url, active: opened.size === 0});
      opened.add(t.id);
    } catch { /* Keep failed entries available for retry. */ }
  }
  if (!forceKeep && !data.keep && !g.locked) {
    g.tabs = g.tabs.filter(t => !opened.has(t.id));
    if (!g.tabs.length) data.groups.splice(data.groups.indexOf(g), 1);
  }
  return opened.size === targets.length ? 'Opened saved tabs.' : 'Some tabs could not open. They are still saved.';
}
