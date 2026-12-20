import {api, capture} from './core.js';

const library = api.runtime.getURL('library.html');

async function run(tab, mode) {
  if (!tab || tab.incognito) return;
  const windowId = tab.windowId;
  const show = async () => {
    const existing = (await api.tabs.query({windowId})).find(t => t.url === library && !t.hidden);
    if (existing) await api.tabs.update(existing.id, {active: true});
    else await api.tabs.create({windowId, url: library});
  };
  try {
    await api.action.setBadgeText({text: ''});
    if (mode === 'library') return await show();
    const message = await capture(windowId, mode === 'current' ? tab.id : null, show);
    await api.runtime.sendMessage({message}).catch(() => {});
  } catch {
    await api.action.setBadgeText({text: '!'});
    const message = mode === 'library' ? 'Could not open Tabfold.' :
      'Save failed. Check local storage and back up your library.';
    await api.runtime.sendMessage({message}).catch(() => {});
  }
}

api.runtime.onInstalled.addListener(async () => {
  await api.contextMenus.removeAll();
  api.contextMenus.create({id: 'library', title: 'Open Tabfold', contexts: ['action']});
});

api.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'library') return run(tab, 'library');
});

api.action.onClicked.addListener(tab => run(tab, 'window'));
api.commands.onCommand.addListener(async command => {
  const [tab] = await api.tabs.query({active: true, lastFocusedWindow: true});
  return run(tab, command);
});
