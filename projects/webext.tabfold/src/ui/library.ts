import {byPeriod, inRange, period, timestamp} from '../lib/dates.ts';
import {searchTabs} from '../lib/search.ts';
import {sites} from '../lib/sites.ts';
import {api, type Group, type SavedTab, type Library, readLibrary, localIcon, change, capture, restore, parseBackup, plainText} from '../lib/core.ts';

function $<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) {
  const element = root.querySelector<T>(selector);
  if (!element) throw Error('Missing library element ' + selector);
  return element;
}

function template(selector: string) {
  const view = $<HTMLTemplateElement>(selector).content.firstElementChild;
  if (!(view instanceof HTMLElement)) throw Error('Missing library template ' + selector);
  return view.cloneNode(true) as HTMLElement;
}

type Action = () => unknown;
type GroupEdit = (group: Group, data: Library) => unknown;

const chromeCache = api.runtime.getManifest().permissions?.includes('favicon');
let groups: Group[] = [], stars = false;
let timer: ReturnType<typeof setTimeout>;
let drag: {groupId: string; tabId?: string} | null = null;

function notify(text: string) {
  clearTimeout(timer);
  $('#status').textContent = text;
  $('#status').hidden = false;
  timer = setTimeout(() => { $('#status').hidden = true; }, 5000);
}

function handle(fn: Action): () => Promise<void>;
function handle<E extends Event>(fn: (event: E) => unknown): (event: E) => Promise<void>;
function handle<E extends Event>(fn: (event: E) => unknown) {
  return async (e: E) => {
    try {
      const message = await fn(e);
      if (typeof message === 'string') notify(message);
    } catch (error) {
      const alert = document.querySelector('dialog[open] [role=alert]');
      const message = error instanceof Error ? error.message : String(error);
      if (alert) alert.textContent = message;
      else notify(message);
      await refresh().catch(() => {});
    }
  };
}

function ask(dialog: HTMLDialogElement, cancel: string, accept: string) {
  return new Promise<boolean>(resolve => {
    const finish = (accepted: boolean) => {
      dialog.close();
      resolve(accepted);
    };
    $(cancel).onclick = () => finish(false);
    $(accept).onclick = () => finish(true);
    dialog.oncancel = () => resolve(false);
    dialog.showModal();
  });
}

function confirmRemoval(title: string, details: string, action: string) {
  $('#actionTitle').textContent = title;
  $('#actionDetails').textContent = details;
  $('#acceptAction').textContent = action;
  return ask($<HTMLDialogElement>('#confirmAction'),'#cancelAction','#acceptAction');
}

function find(groups: Group[], id: string) {
  const g = groups.find(g => g.id === id);
  if (!g) throw Error('This group has changed. Try again.');
  return g;
}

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
  el.ondrop = handle((e: DragEvent) => {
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
    });
  });
}

function favicon(t: SavedTab, domain: string) {
  const icon = new Image(18,18);
  icon.alt = '';
  icon.loading = 'lazy';
  const host = domain.replace(/^www\./,'');
  const fallback = Object.hasOwn(sites,host) ? 'site-' + sites[host] + '.png' : 'globe.png';
  icon.onerror = () => {
    icon.onerror = null;
    icon.src = 'assets/icons/' + fallback;
  };
  if (localIcon(t.icon)) icon.src = t.icon;
  else if (chromeCache && fallback === 'globe.png') {
    const url = new URL(api.runtime.getURL('_favicon/'));
    url.searchParams.set('pageUrl',t.url);
    url.searchParams.set('size','32');
    icon.src = url.href;
  } else icon.src = 'assets/icons/' + fallback;
  return icon;
}

function card(g: Group, tabs: SavedTab[], searching: boolean) {
  const el = template('#groupTemplate');
  el.dataset.entry = g.id;
  const edit = (fn: GroupEdit) => change(data => fn(find(data.groups, g.id), data));
  const open = async (tabId?: string, keep?: boolean) => {
    const {id} = await api.windows.getCurrent();
    if (id == null) throw Error('No active window.');
    const ids = new Set(tabId ? [tabId] : tabs.map(t => t.id));
    return edit((current, data) => restore(data, current, id, ids, keep));
  };
  const remove = async (tabId?: string) => {
    const tab = g.tabs.find(t => t.id === tabId);
    const confirmed = tab
      ? await confirmRemoval('Remove saved tab?',tab.title || tab.url,'Remove')
      : await confirmRemoval('Delete entire group?',g.name ? g.name + ' · ' + count : count,'Delete group');
    if (!confirmed) return;
    return edit((current, data) => {
      if (current.locked) throw Error('Unlock this group first.');
      if (tabId) current.tabs = current.tabs.filter(t => t.id !== tabId);
      if (!tabId || !current.tabs.length) data.groups.splice(data.groups.indexOf(current), 1);
    });
  };
  const partial = tabs.length < g.tabs.length;
  const count = (partial ? tabs.length + ' of ' : '') + g.tabs.length + (g.tabs.length === 1 ? ' tab' : ' tabs');
  const entries = $('.entries',el);
  const fold = $<HTMLButtonElement>('.fold',el);
  const folded = !!g.folded && !searching;
  entries.hidden = folded;
  fold.setAttribute('aria-expanded', String(!folded));
  fold.setAttribute('aria-label',folded ? 'Expand group' : 'Collapse group');
  fold.disabled = searching;
  fold.onclick = handle(() => edit(c => { c.folded = !c.folded; }));
  const star = $<HTMLButtonElement>('.star',el);
  star.setAttribute('aria-pressed', String(g.starred));
  star.setAttribute('aria-label',g.starred ? 'Unstar group' : 'Star group');
  star.onclick = handle(() => edit(c => { c.starred = !c.starred; }));
  const name = $<HTMLButtonElement>('.name',el);
  name.textContent = g.name || count;
  name.title = 'Rename group';
  const rename = async () => {
    const input = $<HTMLInputElement>('#groupName');
    input.value = g.name;
    const accepted = ask($<HTMLDialogElement>('#editGroup'),'#cancelEdit','#saveName');
    input.select();
    if (await accepted) return edit(c => { c.name = input.value.trim(); });
  };
  name.onclick = handle(rename);
  $('.count',el).textContent = g.name ? count : '';
  $('.date',el).textContent = timestamp.format(g.created);
  const restoreButton = $<HTMLButtonElement>('.restore',el);
  if (partial) {
    restoreButton.textContent = 'Restore matches';
    restoreButton.setAttribute('aria-label','Restore matching tabs');
  }
  restoreButton.onclick = handle(() => open());
  const lock = $<HTMLButtonElement>('.lock',el);
  lock.setAttribute('aria-pressed',String(g.locked));
  if (g.locked) lock.setAttribute('aria-label','Unlock group');
  lock.onclick = handle(() => edit(c => { c.locked = !c.locked; }));
  const more = $<HTMLButtonElement>('.more',el);
  more.onclick = () => {
    const menu = $('#groupMenu');
    const action = (fn: Action) => handle(() => { menu.hidePopover(); return fn(); });
    $('#rename').onclick = action(rename);
    $('#duplicate').textContent = partial ? 'Open and keep matches' : 'Open and keep all';
    $('#duplicate').onclick = action(() => open(undefined,true));
    $<HTMLButtonElement>('#removeGroup').disabled = g.locked || partial;
    $<HTMLButtonElement>('#removeGroup').onclick = action(() => remove());
    menu.showPopover({source:more});
    const rect = more.getBoundingClientRect();
    menu.style.top = (rect.bottom + menu.offsetHeight > innerHeight ? rect.top - menu.offsetHeight : rect.bottom) + 'px';
    menu.style.right = (innerWidth - rect.right) + 'px';
  };
  for (const b of el.querySelectorAll<HTMLElement>('[aria-label]')) b.title ||= b.getAttribute('aria-label')!;
  if (!searching) movable(el, g.id);
  if (folded) return el;
  for (const t of tabs) {
    const row = template('#tabTemplate');
    row.dataset.entry = t.id;
    const domain = new URL(t.url).hostname;
    const title = $<HTMLButtonElement>('.link',row);
    title.textContent = t.title;
    title.title = t.url;
    title.onclick = handle((e: MouseEvent) => open(t.id, e.ctrlKey || e.metaKey));
    $('.favicon',row).append(favicon(t,domain));
    $('.domain',row).textContent = domain;
    $<HTMLButtonElement>('.openCopy',row).onclick = handle(() => open(t.id,true));
    const removeTab = $<HTMLButtonElement>('.removeTab',row);
    if (g.locked) {
      removeTab.disabled = true;
      removeTab.setAttribute('aria-label','Unlock group to remove this tab');
    }
    else removeTab.onclick = handle(() => remove(t.id));
    for (const b of row.querySelectorAll<HTMLElement>('[aria-label]')) b.title = b.getAttribute('aria-label')!;
    if (!searching) movable(row, g.id, t.id);
    entries.append(row);
  }
  return el;
}

const search = $<HTMLInputElement>('#search');
const panel = $('#datePanel');
const jump = $<HTMLSelectElement>('#jump');
let from = '', to = '';
let destinations: {label: string; target: HTMLElement}[] = [];

// Preserve keyboard focus across storage refreshes. If an entry disappeared,
// move to a neighboring title so the next keypress cannot repeat a deletion.
function replaceGroups(content: DocumentFragment) {
  const list = $('#groups');
  const active = document.activeElement;
  const entry = active?.closest<HTMLElement>('[data-entry]');
  if (!entry || !list.contains(entry) || !(active instanceof HTMLButtonElement)) {
    list.replaceChildren(content);
    return;
  }

  const isTab = entry.classList.contains('tab');
  const selector = isTab ? '.tab' : '.group';
  const index = Array.from(list.querySelectorAll(selector)).indexOf(entry);
  list.replaceChildren(content);
  const entries = Array.from(list.querySelectorAll<HTMLElement>(selector));
  const same = entries.find(el => el.dataset.entry === entry.dataset.entry);
  const previous = same?.querySelector<HTMLButtonElement>('.' + active.classList[0] + ':enabled');
  const neighbor = entries[index] ?? entries.at(-1);
  const title = neighbor?.querySelector<HTMLElement>(isTab ? '.link' : '.name');
  (previous ?? title ?? search).focus({preventScroll:true});
}

function render() {
  const query = search.value.trim();
  const candidates = groups.filter(g => (!stars || g.starred) && inRange(g.created,from,to));
  let matches: Map<Group,SavedTab[]>;
  let error = '';
  try {
    matches = searchTabs(candidates,query);
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause;
    error = cause.message;
    matches = new Map();
  }
  $('#searchError').textContent = error;
  search.setAttribute('aria-invalid',String(!!error));
  const range = from && to ? from + ' – ' + to : from ? 'From ' + from : to ? 'Through ' + to : '';
  $('#filters').hidden = !query && !range;
  $<HTMLButtonElement>('#clearSearch').hidden = !query;
  $('#resetDates').hidden = !range;
  $('#resetDates').textContent = range;
  $<HTMLButtonElement>('#dates').classList.toggle('active',!!range);
  $('#groupMenu').hidePopover();
  const content = document.createDocumentFragment();
  destinations = [];
  let total = 0;
  for (const section of byPeriod(matches.keys(),new Date(),query ? 'recent' : 'manual')) {
    const heading = template('#periodTemplate');
    $('.periodName',heading).textContent = section.name;
    $('.range',heading).textContent = section.range;
    heading.tabIndex = -1;
    content.append(heading);
    destinations.push({label:section.name, target:heading});
    for (const g of section.groups) {
      const tabs = matches.get(g)!;
      total += tabs.length;
      const group = card(g,tabs,!!query);
      content.append(group);
      const label = (g.name || $('.name',group).textContent) + ' · ' + timestamp.format(g.created);
      destinations.push({label:'　' + label, target:group});
    }
  }
  $('#results').textContent = total + (total === 1 ? ' tab' : ' tabs');
  if (!matches.size && !error) {
    const box = template('#emptyTemplate');
    const filtering = !!(query || range);
    $('.welcome',box).hidden = filtering || stars;
    $('.noMatches',box).hidden = !filtering;
    $('.noStars',box).hidden = filtering || !stars;
    $('.clearFilters',box).hidden = !filtering && !stars;
    $('.clearFilters',box).onclick = showAll;
    $('.importSaved',box).onclick = () => $('#transfer').click();
    content.append(box);
  }
  replaceGroups(content);
  if (panel.matches(':popover-open')) updateJump();
}

function updateJump() {
  jump.disabled = !destinations.length;
  jump.replaceChildren(new Option(jump.disabled ? 'No matching groups' : 'Choose a section or group…',''));
  for (const [i,{label}] of destinations.entries()) jump.add(new Option(label,String(i)));
}

$<HTMLButtonElement>('#dates').popoverTargetElement = panel;
panel.onbeforetoggle = e => {
  if (e.newState !== 'open') return;
  updateJump();
  $<HTMLInputElement>('#fromDate').value = from;
  $<HTMLInputElement>('#toDate').value = to;
  $('#datePanel [role=alert]').textContent = '';
};
jump.onchange = () => {
  if (!jump.value) return;
  const {target} = destinations[Number(jump.value)];
  panel.hidePopover();
  target.scrollIntoView({block:'start'});
  (target.querySelector<HTMLElement>('.name') || target).focus({preventScroll:true});
};

function setDates(start: string, end: string) {
  from = start;
  to = end;
  panel.hidePopover();
  render();
  scrollTo(0,0);
  $<HTMLButtonElement>('#dates').focus();
}
$('#applyDates').onclick = () => {
  const start = $<HTMLInputElement>('#fromDate'), end = $<HTMLInputElement>('#toDate');
  const alert = $('#datePanel [role=alert]');
  if (!start.validity.valid || !end.validity.valid) {
    alert.textContent = 'Enter a complete date or leave the field blank.';
  } else if (start.value && end.value && start.valueAsNumber > end.valueAsNumber) {
    alert.textContent = 'The end date must be on or after the start date.';
  } else setDates(start.value,end.value);
};
$('#clearDates').onclick = $('#resetDates').onclick = () => setDates('','');
$('#resetDates').title = 'Clear dates';
$('#results').setAttribute('role','status');
$<HTMLButtonElement>('#clearSearch').onclick = () => {
  search.value = '';
  search.focus();
  updateSearch();
};

async function refresh() {
  const data = await readLibrary();
  groups = data.groups;
  $<HTMLInputElement>('#keep').checked = data.keep;
  $<HTMLInputElement>('#copy').checked = data.copy;
  $('#save').textContent = data.copy ? 'Copy window' : 'Save & close tabs';
  $('#save').title = $('#save').textContent;
  render();
}

function showAll() {
  from = to = search.value = '';
  $('#all').click();
}

$('#save').onclick = handle(async () => {
  const {id} = await api.windows.getCurrent();
  if (id == null) throw Error('No active window.');
  return capture(id, null, showAll);
});
for (const name of ['all','stars']) $('#' + name).onclick = () => {
  stars = name === 'stars';
  scrollTo(0,0);
  $('#stars').setAttribute('aria-pressed', String(stars));
  $('#all').setAttribute('aria-pressed', String(!stars));
  render();
};
search.title = 'Fuzzy search, newest first. Try title:"guide" AND url:"/docs" AND before:2026/02/23';
search.setAttribute('aria-errormessage','searchError');
search.spellcheck = false;
search.autocomplete = 'off';
search.type = 'search';
function updateSearch() { render(); scrollTo(0,0); }
search.oninput = updateSearch;
for (const id of ['dates','transfer','settings']) {
  const b = $('#' + id);
  b.title = b.getAttribute('aria-label')!;
}
function updateAtMidnight() {
  const next = new Date();
  next.setHours(24,0,0,0);
  setTimeout(() => { render(); updateAtMidnight(); },+next-Date.now()+50);
}
updateAtMidnight();
document.onkeydown = e => {
  if (e.isComposing || document.querySelector('dialog[open], :popover-open')) return;
  if (e.key === 'Escape' && document.activeElement === search && search.value) {
    e.preventDefault();
    $<HTMLButtonElement>('#clearSearch').click();
  }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && document.activeElement !== search) {
    e.preventDefault();
    search.focus();
  }
};
$('#transfer').onclick = () => $<HTMLDialogElement>('#manage').showModal();
$('#settings').onclick = () => $<HTMLDialogElement>('#prefs').showModal();
$('#groupName').onkeydown = e => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    $('#saveName').click();
  }
};
for (const d of document.querySelectorAll<HTMLDialogElement>('#manage,#prefs')) {
  $<HTMLButtonElement>('.close',d).onclick = () => d.close();
  d.onclose = () => {
    $('[role=alert]',d).textContent = '';
    $<HTMLTextAreaElement>('#paste').value = $<HTMLInputElement>('#file').value = '';
  };
}
for (const key of ['copy','keep'] as const) $('#' + key).onchange = handle(() => {
  const value = $<HTMLInputElement>('#' + key).checked;
  return change(data => { data[key] = value; });
});
$('#clear').onclick = handle(async () => {
  if (!await confirmRemoval('Erase library and reset settings?',
    'All saved tabs, including locked groups, will be deleted. This cannot be undone.', 'Erase library')) return;
  await navigator.locks.request('tabfold', () => api.storage.local.clear());
  $<HTMLDialogElement>('#prefs').close();
  showAll();
  return 'Library erased.';
});
$<HTMLInputElement>('#file').onchange = handle(async () => {
  const file = $<HTMLInputElement>('#file').files?.[0];
  if (file) $<HTMLTextAreaElement>('#paste').value = await file.text();
});
$('#load').onclick = handle(async () => {
  const imported = parseBackup($<HTMLTextAreaElement>('#paste').value);
  await change(data => { data.groups = imported.concat(data.groups); });
  $<HTMLDialogElement>('#manage').close();
  showAll();
  return 'Imported ' + imported.length + ' group(s).';
});
for (const ext of ['json','txt']) $('#' + ext).onclick = handle(async () => {
  const {groups} = await readLibrary();
  if (!groups.length) throw Error('The library is empty.');
  const text = ext === 'json' ? JSON.stringify({format:'tabfold-1', groups}, (key,value) => key === 'icon' ? undefined : value, 2) : plainText(groups);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type:'text/plain'}));
  a.download = 'tabfold-' + new Date().toISOString().slice(0,10) + '.' + ext;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
});
api.storage.onChanged.addListener((_, area) => { if (area === 'local') handle(refresh)(); });
api.runtime.onMessage.addListener(({message}) => {
  if (message && !document.hidden) {
    showAll();
    notify(message);
  }
});
handle(refresh)();
