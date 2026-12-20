import {api, change, capture, restore, parseBackup, plainText} from './core.js';

const $ = s => document.querySelector(s);
let groups = [], stars = false, timer, drag;

function notify(text) {
  clearTimeout(timer);
  $('#status').textContent = text;
  $('#status').hidden = false;
  timer = setTimeout(() => { $('#status').hidden = true; }, 5000);
}

function handle(fn) {
  return async e => {
    try {
      const message = await fn(e);
      if (typeof message === 'string') notify(message);
    } catch (error) {
      const alert = $('dialog[open] [role=alert]');
      if (alert) alert.textContent = error.message;
      else notify(error.message);
      await refresh().catch(() => {});
    }
  };
}

function node(tag, text, cls) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

function button(text, title, fn, cls) {
  const b = node('button', text, cls);
  b.title = title;
  b.setAttribute('aria-label', title);
  b.onclick = handle(fn);
  return b;
}

function find(groups, id) {
  const g = groups.find(g => g.id === id);
  if (!g) throw Error('This group has changed. Try again.');
  return g;
}

function movable(el, groupId, tabId) {
  el.draggable = true;
  el.ondragstart = e => {
    e.stopPropagation();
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
  el.ondrop = handle(e => {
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
        data.groups.splice(data.groups.indexOf(source), 1);
        source.starred = target.starred;
        data.groups.splice(data.groups.indexOf(target), 0, source);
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

function card(g) {
  const el = $('#groupTemplate').content.firstElementChild.cloneNode(true);
  const edit = fn => change(data => fn(find(data.groups, g.id), data));
  const open = async (tabId, keep) => {
    const {id} = await api.windows.getCurrent();
    return edit((current, data) => restore(data, current, id, tabId, keep));
  };
  const remove = tabId => {
    if (!confirm(tabId ? 'Delete this saved tab?' : 'Delete this entire group?')) return;
    return edit((current, data) => {
      if (current.locked) throw Error('Unlock this group first.');
      if (tabId) current.tabs = current.tabs.filter(t => t.id !== tabId);
      if (!tabId || !current.tabs.length) data.groups.splice(data.groups.indexOf(current), 1);
    });
  };
  const count = g.tabs.length + (g.tabs.length === 1 ? ' tab' : ' tabs');
  const star = el.querySelector('.star');
  star.textContent = g.starred ? '★' : '☆';
  star.title = g.starred ? 'Unstar group' : 'Star group';
  star.setAttribute('aria-label', star.title);
  star.onclick = handle(() => edit(c => { c.starred = !c.starred; }));
  const name = el.querySelector('.name');
  name.textContent = g.name || count;
  name.title = 'Rename group';
  name.onclick = handle(() => {
    const value = prompt('Group name', g.name);
    if (value !== null) return edit(c => { c.name = value.trim(); });
  });
  el.querySelector('.date').textContent = (g.name ? count + '  ·  ' : '') +
    new Date(g.created).toLocaleString(undefined,
      {month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit'});
  el.querySelector('.restore').onclick = handle(() => open());
  const lock = el.querySelector('.lock');
  if (g.locked) {
    lock.textContent = 'Unlock';
    lock.setAttribute('aria-label','Unlock group');
  }
  lock.onclick = handle(() => edit(c => { c.locked = !c.locked; }));
  const removeGroup = el.querySelector('.removeGroup');
  if (g.locked) removeGroup.remove();
  else removeGroup.onclick = handle(() => remove());
  movable(el, g.id);
  for (const t of g.tabs) {
    const row = $('#tabTemplate').content.firstElementChild.cloneNode(true);
    const domain = new URL(t.url).hostname;
    const title = row.querySelector('.link');
    title.textContent = t.title;
    title.title = t.url;
    title.onclick = handle(e => open(t.id, e.ctrlKey || e.metaKey));
    row.querySelector('.initial').textContent = domain.replace(/^www\./,'')[0].toUpperCase();
    row.querySelector('.domain').textContent = domain;
    const removeTab = row.querySelector('.removeTab');
    if (g.locked) removeTab.remove();
    else removeTab.onclick = handle(() => remove(t.id));
    movable(row, g.id, t.id);
    el.append(row);
  }
  return el;
}

function render() {
  const query = $('#search').value.trim().toLowerCase();
  const total = list => list.reduce((n,g) => n + g.tabs.length, 0);
  $('#total').textContent = total(groups);
  $('#starCount').textContent = total(groups.filter(g => g.starred));
  const visible = groups.filter(g => (!stars || g.starred) && (!query || g.name.toLowerCase().includes(query) ||
    g.tabs.some(t => (t.title + ' ' + t.url).toLowerCase().includes(query))))
    .sort((a,b) => Number(b.starred) - Number(a.starred));
  $('#count').textContent = visible.length + (visible.length === 1 ? ' group' : ' groups');
  $('#groups').replaceChildren(...visible.map(card));
  if (!visible.length) {
    const box = node('section', '', 'empty');
    if (query || stars) box.append(node('h3', query ? 'No groups found' : 'No starred groups'),
      node('p', query ? 'Try a different title, URL or group name.' : 'Click the star next to a group to keep it at the top.'));
    else box.append(node('h3','Gather your tabs in one place'),
      node('p','Click the Tabfold icon to save and close web tabs in this window. Save unfinished work first.'),
      button('Import saved tabs', 'Import saved tabs', () => $('#transfer').click()));
    $('#groups').append(box);
  }
}

async function refresh() {
  const data = await api.storage.local.get({groups: [], keep: false, copy: false});
  groups = data.groups;
  $('#keep').checked = data.keep;
  $('#copy').checked = data.copy;
  $('#save').textContent = data.copy ? 'Copy window' : 'Save & close tabs';
  render();
}

function showAll() {
  $('#search').value = '';
  $('#all').click();
}

$('#save').onclick = handle(async () => {
  const {id} = await api.windows.getCurrent();
  return capture(id, null, showAll);
});
for (const name of ['all','stars']) $('#' + name).onclick = () => {
  stars = name === 'stars';
  $('h1').textContent = stars ? 'Starred tabs' : 'Saved tabs';
  $('#stars').setAttribute('aria-pressed', stars);
  $('#all').setAttribute('aria-pressed', !stars);
  render();
};
$('#search').spellcheck = false;
$('#search').autocomplete = 'off';
$('#search').type = 'search';
$('#search').oninput = render;
document.onkeydown = e => {
  if (e.key === '/' && !$('dialog[open]') && document.activeElement !== $('#search')) {
    e.preventDefault();
    $('#search').focus();
  }
};
$('#transfer').onclick = () => $('#manage').showModal();
$('#settings').onclick = () => $('#prefs').showModal();
for (const d of document.querySelectorAll('dialog')) {
  d.querySelector('.close').onclick = () => d.close();
  d.onclose = () => {
    d.querySelector('[role=alert]').textContent = '';
    $('#paste').value = $('#file').value = '';
  };
}
for (const key of ['copy','keep']) $('#' + key).onchange = handle(e => {
  const value = e.target.checked;
  return change(data => { data[key] = value; });
});
$('#clear').onclick = handle(async () => {
  if (!confirm('Erase all saved tabs, including locked groups, and reset settings? This cannot be undone.')) return;
  await navigator.locks.request('tabfold', () => api.storage.local.clear());
  $('#prefs').close();
  showAll();
  return 'Library erased.';
});
$('#file').onchange = handle(async e => {
  const file = e.target.files[0];
  if (file) $('#paste').value = await file.text();
});
$('#load').onclick = handle(async () => {
  const imported = parseBackup($('#paste').value);
  await change(data => { data.groups = imported.concat(data.groups); });
  $('#manage').close();
  showAll();
  return 'Imported ' + imported.length + ' group(s).';
});
for (const ext of ['json','txt']) $('#' + ext).onclick = handle(async () => {
  const {groups} = await api.storage.local.get({groups: []});
  if (!groups.length) throw Error('The library is empty.');
  const text = ext === 'json' ? JSON.stringify({format:'tabfold-1', groups}, null, 2) : plainText(groups);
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
