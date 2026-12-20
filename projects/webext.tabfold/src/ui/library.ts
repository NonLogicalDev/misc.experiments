import {api, change, type Group} from '../lib/core.ts';
import {byPeriod, period} from '../lib/dates.ts';

// The browser hosts keyboard focus, native file selection and HTML drag events.
// Exact owns the controls, actions, keyed list and view state.
const search = document.querySelector<HTMLInputElement>('#search')!;
const groups = document.querySelector<HTMLElement>('#groups')!;
const datePanel = document.querySelector<HTMLElement>('#datePanel')!;
const menu = document.querySelector<HTMLElement>('#groupMenu')!;
const jump = document.querySelector<HTMLSelectElement>('#jump')!;
const status = document.querySelector<HTMLElement>('#status')!;
search.title = 'Fuzzy search, newest first. Try title:"guide" AND url:"/docs" AND before:2026/02/23';

function resetFilters() {
  document.querySelector<HTMLElement>('#clearSearch')?.click();
  document.querySelector<HTMLElement>('#resetDates')?.click();
  document.querySelector<HTMLElement>('#all')?.click();
}
let timeout: ReturnType<typeof setTimeout>;
const nativeNotice = document.querySelector<HTMLElement>('#nativeNotice')!;
const notice = document.querySelector<HTMLElement>('#notice')!;
function showMessage(message: string) {
  nativeNotice.textContent = message;
  notice.hidden = !!message;
  clearTimeout(timeout);
  status.hidden = false;
  timeout = setTimeout(() => { status.hidden = true; },5000);
}
new MutationObserver(() => showMessage('')).observe(notice,{childList:true,subtree:true,characterData:true});

api.runtime.onMessage.addListener(({message}) => {
  if (message && !document.hidden) {
    resetFilters();
    showMessage(message);
  }
});

document.addEventListener('keydown',e => {
  if (e.isComposing) return;
  if (document.querySelector('dialog[open],:popover-open')) return;
  if (e.key === 'Escape' && document.activeElement === search && search.value) {
    e.preventDefault();
    document.querySelector<HTMLElement>('#clearSearch')?.click();
  }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && document.activeElement !== search) {
    e.preventDefault();
    search.focus();
  }
});

jump.addEventListener('change',() => {
  const heading = document.getElementById('period-'+jump.value);
  const target = heading || document.getElementById('group-'+jump.value);
  if (!target) return;
  datePanel.hidePopover();
  jump.value = 'choose';
  target.scrollIntoView({block:'start'});
  (target.querySelector<HTMLElement>('[data-testid=name]') || target).focus({preventScroll:true});
});

const file = document.querySelector<HTMLInputElement>('#file')!;
file.addEventListener('change',async () => {
  const item = file.files?.[0];
  if (!item) return;
  try {
    const field = document.querySelector<HTMLTextAreaElement>('#paste')!;
    field.value = await item.text();
    field.dispatchEvent(new Event('input',{bubbles:true}));
  } catch { showMessage('Cannot read the selected file.'); }
  file.value = '';
});

document.addEventListener('error',e => {
  const icon = e.target;
  if (icon instanceof HTMLImageElement && !icon.src.endsWith('/assets/icons/globe.png')) {
    icon.src = 'assets/icons/globe.png';
  }
},true);

let pendingFocus: number | undefined;
let menuButton: HTMLElement | undefined;
document.addEventListener('click',e => {
  const target = e.target;
  if (!(target instanceof Element)) return;
  const button = target.closest('button');
  if (button?.matches('[data-testid=link]') && (e.metaKey || e.ctrlKey)) {
    e.stopImmediatePropagation();
    e.preventDefault();
    button.parentElement!.querySelector<HTMLElement>('[data-testid=openCopy]')!.click();
  }
  if (button?.matches('[data-testid=more]')) menuButton = button;
  if (button?.matches('[data-testid=removeTab]')) {
    pendingFocus = Array.from(groups.querySelectorAll('button[data-testid=removeTab]')).indexOf(button);
  }
  if (button?.id === 'cancelAction') pendingFocus = undefined;
  if (['all','stars','applyDates','resetDates','clearDates'].includes(button?.id || '')) scrollTo(0,0);
  const row = target.closest('[data-testid=setting]');
  if (row && !(target instanceof HTMLInputElement)) row.querySelector('input')!.click();
},true);
search.addEventListener('input',() => {
  scrollTo(0,0);
  connectDrags();
});
menu.addEventListener('toggle',() => {
  if (!menu.matches(':popover-open') || !menuButton) return;
  const rect = menuButton.getBoundingClientRect();
  menu.style.top = (rect.bottom + menu.offsetHeight > innerHeight ? rect.top - menu.offsetHeight : rect.bottom) + 'px';
  menu.style.right = (innerWidth - rect.right) + 'px';
});

function find(groups: Group[], id: string) {
  const group = groups.find(g => g.id === id);
  if (!group) throw Error('This group has changed. Try again.');
  return group;
}
let drag: {groupId: string; tabId?: string} | null = null;
function movable(el: HTMLElement, groupId: string, tabId?: string) {
  el.draggable = true;
  el.ondragstart = e => {
    e.stopPropagation();
    if (!e.dataTransfer) return;
    drag = {groupId, tabId};
    e.dataTransfer.setData('text/plain', 'Tabfold');
    e.dataTransfer.effectAllowed = 'move';
  };
  el.ondragend = () => { drag = null; };
  el.ondragover = e => {
    if (!drag || (tabId && !drag.tabId)) return;
    e.stopPropagation();
    e.preventDefault();
    el.classList.add('over');
  };
  el.ondragleave = () => el.classList.remove('over');
  el.ondrop = e => {
    if (!drag || (tabId && !drag.tabId)) return;
    e.stopPropagation();
    e.preventDefault();
    el.classList.remove('over');
    const from = drag;
    drag = null;
    return change(data => {
      const source = find(data.groups, from.groupId);
      const target = find(data.groups, groupId);
      if (!from.tabId) {
        if (source === target) return;
        if (period(source.created).name !== period(target.created).name) {
          throw Error('Groups can be reordered within their date section.');
        }
        const list = byPeriod(data.groups).find(s => s.groups.includes(source))!.groups;
        const newest = Math.max(...list.map(g => g.created));
        list.splice(list.indexOf(source),1);
        list.splice(list.indexOf(target),0,source);
        list.forEach((g,i) => { g.position = newest-i; });
        return;
      }
      if (source.locked || target.locked) throw Error('Unlock groups before moving tabs.');
      const item = source.tabs.find(t => t.id === from.tabId);
      if (!item || item.id === tabId) return;
      source.tabs.splice(source.tabs.indexOf(item), 1);
      const index = target.tabs.findIndex(t => t.id === tabId);
      target.tabs.splice(index < 0 ? target.tabs.length : index, 0, item);
      if (!source.tabs.length) data.groups.splice(data.groups.indexOf(source), 1);
    }).catch(error => { showMessage(error.message); });
  };
}

function connectDrags() {
  for (const node of groups.querySelectorAll<HTMLElement>('[data-testid=group], [data-testid=tab]')) {
    const group = node.closest<HTMLElement>('[data-testid=group]')!;
    if (!node.ondragstart) movable(node,group.id.slice(6),node === group ? undefined : node.id.slice(4));
    node.draggable = !search.value.trim();
  }
}
new MutationObserver(records => {
  connectDrags();
  if (pendingFocus === undefined || !records.some(r => Array.from(r.removedNodes).some(n => n instanceof HTMLElement && n.matches('[data-testid=group],[data-testid=tab],[data-testid=period]')))) return;
  const links = groups.querySelectorAll<HTMLElement>('[data-testid=link]');
  (links[Math.min(pendingFocus,links.length-1)] || search).focus({preventScroll:true});
  pendingFocus = undefined;
}).observe(groups,{subtree:true,childList:true});
connectDrags();

// Exact installs its control listeners synchronously in a classic script.
// This deferred module runs afterwards, so the browser cannot accept early
// keystrokes that the compiled view would be unable to replay.
document.body.inert = false;
