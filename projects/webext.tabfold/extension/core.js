export const api = globalThis.browser ?? globalThis.chrome;
const id = () => crypto.randomUUID();

export function webAddress(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\s\u0000-\u001f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && ['http:', 'https:'].includes(url.protocol);
  } catch {
    return false;
  }
}

export function eligible(tab) {
  return !tab.pinned && !tab.incognito && !tab.hidden && !tab.audible && !tab.pendingUrl &&
    (!tab.cookieStoreId || tab.cookieStoreId === 'firefox-default') && webAddress(tab.url);
}

export function group(tabs, name = '') {
  return {id: id(), name, created: Date.now(), starred: false, locked: false,
    tabs: tabs.map(({url, title}) => ({id: id(), url, title: title || url}))};
}

export function parseBackup(text) {
  const invalid = () => { throw Error('Invalid backup or unsupported URL. Nothing imported.'); };
  if (!text.trim()) invalid();
  if (/^\s*[\[{]/.test(text)) {
    const data = JSON.parse(text);
    if (data.format !== 'tabfold-1' || !Array.isArray(data.groups) || !data.groups.length) invalid();
    return data.groups.map(g => {
      if (!Array.isArray(g?.tabs) || !g.tabs.length || typeof g.name !== 'string' ||
          !Number.isFinite(new Date(g.created).getTime()) || typeof g.created !== 'number' ||
          g.tabs.some(t => !webAddress(t?.url) || typeof t.title !== 'string')) invalid();
      return {...group(g.tabs, g.name), created: g.created, starred: g.starred === true, locked: g.locked === true};
    });
  }
  return text.trim().split(/\r?\n(?:[ \t]*\r?\n)+/).map(block => group(block.split(/\r?\n/).map(line => {
    const [raw, ...title] = line.split(' | ');
    const url = raw.trim();
    if (!webAddress(url)) invalid();
    return {url, title: title.join(' | ').trim()};
  })));
}

export function plainText(groups) {
  return groups.map(g => g.tabs.map(t => t.url + ' | ' + t.title.replace(/[\r\n]+/g, ' ')).join('\n')).join('\n\n');
}

// Serialize changes across all library pages and the background worker.
function transaction(edit) {
  return navigator.locks.request('tabfold', async () => {
    const data = await api.storage.local.get({groups: [], keep: false, copy: false});
    return edit(data);
  });
}

export function change(edit) {
  return transaction(async data => {
    const result = await edit(data);
    await api.storage.local.set(data);
    return result;
  });
}

export async function capture(windowId, onlyId, showLibrary) {
  const all = await api.tabs.query({windowId});
  const selected = all.filter(t => t.highlighted);
  const candidates = onlyId != null ? all.filter(t => t.id === onlyId)
    : selected.length > 1 ? selected : all;
  const tabs = candidates.filter(eligible);
  // Ensure there's a safe tab left before closing the window's last web page.
  await showLibrary();
  if (!tabs.length) return 'No eligible tabs to save.';
  return transaction(async data => {
    data.groups.unshift(group(tabs));
    // Commit before closing anything, even if a later API call fails.
    await api.storage.local.set({groups: data.groups});
    if (data.copy) return 'Saved a copy. Tabs left open.';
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

export async function restore(data, g, windowId, tabId, keep = false) {
  const targets = tabId ? g.tabs.filter(t => t.id === tabId) : g.tabs;
  const opened = new Set();
  for (const t of targets) {
    if (!webAddress(t.url)) continue;
    try {
      await api.tabs.create({windowId, url: t.url, active: opened.size === 0});
      opened.add(t.id);
    } catch { /* Keep failed entries available for retry. */ }
  }
  if (!keep && !data.keep && !g.locked) {
    g.tabs = g.tabs.filter(t => !opened.has(t.id));
    if (!g.tabs.length) data.groups.splice(data.groups.indexOf(g), 1);
  }
  return opened.size === targets.length ? 'Opened saved tabs.' : 'Some tabs could not open. They are still saved.';
}
