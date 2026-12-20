import type {Library} from './core.ts';
import {byPeriod} from './dates.ts';

function find<T extends {id: string}>(items: T[], id: string, kind: 'group' | 'tab') {
  const item = items.find(item => item.id === id);
  if (!item) throw Error('This ' + kind + ' has changed. Try again.');
  return item;
}

// Resolve both rows before mutating either list. A missing anchor is a stale
// drop target. Only an explicit null requests insertion at the end.
function move<T>(source: T[], target: T[], item: T, before: T | null) {
  if (item === before) return;
  source.splice(source.indexOf(item),1);
  target.splice(before === null ? target.length : target.indexOf(before),0,item);
}

export function groupMove(data: Library, groupId: string, beforeId: string | null) {
  const group = find(data.groups,groupId,'group');
  const before = beforeId === null ? null : find(data.groups,beforeId,'group');
  if (group === before) return;
  const list = byPeriod(data.groups).find(section => section.groups.includes(group))!.groups;
  if (before && !list.includes(before)) {
    throw Error('Groups can be reordered within their date section.');
  }

  // Change only manual positions. Search still ranks by the original save time.
  move(list,list,group,before);
  const newest = list.reduce((time,g) => Math.max(time,g.created),group.created);
  list.forEach((g,i) => { g.position = newest-i; });
}

export function tabMove(data: Library, sourceId: string, targetId: string, tabId: string, beforeId: string | null) {
  const source = find(data.groups,sourceId,'group');
  const target = find(data.groups,targetId,'group');
  if (source.locked || target.locked) throw Error('Unlock groups before moving tabs.');
  const tab = find(source.tabs,tabId,'tab');
  const before = beforeId === null ? null : find(target.tabs,beforeId,'tab');
  move(source.tabs,target.tabs,tab,before);
  if (!source.tabs.length) data.groups.splice(data.groups.indexOf(source),1);
}
