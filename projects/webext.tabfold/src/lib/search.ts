import type {Group, SavedTab} from './core.ts';

function normalize(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
}

const index = new WeakMap<SavedTab,string>();
function searchable(tab: SavedTab) {
  if (!index.has(tab)) {
    let text = tab.title + '\n' + tab.url;
    // Keep the literal address searchable even when a path is malformed.
    try { text += '\n' + decodeURIComponent(tab.url.replaceAll('+',' ')); }
    catch { /* Keep the raw URL. */ }
    index.set(tab,normalize(text));
  }
  return index.get(tab)!;
}

// Every term must match the group name or the same tab, in any order.
export function searchTabs(groups: Group[], query: string) {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const matches = new Map<Group,SavedTab[]>();
  for (const g of groups) {
    const name = normalize(g.name);
    const rest = terms.filter(term => !name.includes(term));
    const tabs = rest.length ? g.tabs.filter(t => rest.every(term => searchable(t).includes(term))) : g.tabs;
    if (tabs.length) matches.set(g,tabs);
  }
  return matches;
}
