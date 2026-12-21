import {api, capture, type BrowserTab} from './lib/core.ts';

const library = api.runtime.getURL('library.html');

async function run(tab: chrome.tabs.Tab | undefined, mode: string) {
  if (!tab || tab.incognito) return;
  const windowId = tab.windowId;
  const show = async () => {
    const existing = (await api.tabs.query({windowId})).find((t: BrowserTab) => t.url === library && !t.hidden);
    if (existing?.id != null) await api.tabs.update(existing.id, {active: true});
    else await api.tabs.create({windowId, url: library});
  };
  try {
    await api.action.setBadgeText({text: ''});
    if (mode === 'library') return await show();
    if (mode === 'current' && tab.id == null) return;
    const message = await capture(windowId, mode === 'current' ? tab.id! : null, show);
    await api.runtime.sendMessage({message}).catch(() => {});
  } catch {
    await api.action.setBadgeText({text: '!'});
    const message = mode === 'library' ? 'Could not open Tabfold.' :
      'Save failed. Check local storage and back up your library.';
    await api.runtime.sendMessage({message}).catch(() => {});
  }
}

// Both APIs need the original user gesture. Open before awaiting any tab lookup.
function sidebarOpen(windowId: number) {
  const {sidebarAction} = api as typeof api & {sidebarAction?: {open(): Promise<void>}};
  if (sidebarAction) return sidebarAction.open();
  return api.sidePanel.open({windowId});
}

api.runtime.onInstalled.addListener(async () => {
  await api.contextMenus.removeAll();
  api.contextMenus.create({id: 'library', title: 'Open Tabfold', contexts: ['action']});
  if ('sidebarAction' in api || typeof api.sidePanel?.open === 'function') {
    api.contextMenus.create({id: 'sidebar', title: 'Open Tabfold in sidebar', contexts: ['action']});
  }
});

api.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'library') return run(tab, 'library');
  if (info.menuItemId === 'sidebar' && tab && !tab.incognito) {
    return sidebarOpen(tab.windowId).catch(() => api.action.setBadgeText({text:'!'}));
  }
});

api.action.onClicked.addListener(tab => run(tab, 'window'));
api.commands.onCommand.addListener(async command => {
  const [tab] = await api.tabs.query({active: true, lastFocusedWindow: true});
  return run(tab, command);
});
