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
    await api.runtime.sendMessage({message: 'Save failed. Check local storage and back up your library.'}).catch(() => {});
  }
}

api.action.onClicked.addListener(tab => run(tab, 'window'));
api.commands.onCommand.addListener(async command => {
  const [tab] = await api.tabs.query({active: true, lastFocusedWindow: true});
  return run(tab, command);
});
