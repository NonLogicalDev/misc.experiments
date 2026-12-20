import {test} from 'bun:test';
import assert from 'node:assert/strict';
import type {Group, Library} from '../lib/core.ts';
import {byPeriod} from '../lib/dates.ts';
import {groupMove, tabMove} from '../lib/reorder.ts';

function library(): Library {
  const noon = +new Date(2020,3,6,12);
  function group(id: string, created: number, ids: string[]): Group {
    return {
      id, created, name:id, starred:false, locked:false,
      tabs:ids.map(id => ({id,title:id,url:'https://example.org/'+id}))
    };
  }
  return {copy:false,keep:false,groups:[
    group('A',noon,['a','b','c']),
    group('B',noon-10,['d','e']),
    group('C',noon-20,['f']),
    group('D',+new Date(2019,0,1),['g'])
  ]};
}

function ids(rows: {id: string}[]) {
  return rows.map(row => row.id).join('');
}

test('group moves respect current manual order and leave saved dates and other sections alone', () => {
  const data = library();
  const dates = data.groups.map(g => g.created);
  data.groups[0].locked = true;
  groupMove(data,'C','A');
  assert.equal(ids(byPeriod(data.groups)[0].groups),'CAB');
  groupMove(data,'C','B');
  assert.equal(ids(byPeriod(data.groups)[0].groups),'ACB');
  groupMove(data,'A',null);
  assert.equal(ids(byPeriod(data.groups)[0].groups),'CBA');
  assert.equal(ids(byPeriod(data.groups,new Date(),'recent')[0].groups),'ABC');
  assert.equal(data.groups[3].position,undefined);
  assert.deepEqual(data.groups.map(g => g.created),dates);
});

test('missing groups and moves between date sections fail without changing the library', () => {
  const data = library();
  assert.throws(() => groupMove(data,'missing',null),/group has changed/);
  assert.throws(() => groupMove(data,'A','missing'),/group has changed/);
  assert.throws(() => groupMove(data,'A','D'),/date section/);
  assert.deepEqual(data,library());
});

test('dropping a group or tab on itself is a no-op', () => {
  const data = library();
  groupMove(data,'A','A');
  tabMove(data,'A','A','a','a');
  assert.deepEqual(data,library());
});

test('tabs move in either direction or to the end of the same group', () => {
  const data = library();
  const {tabs} = data.groups[0];
  tabMove(data,'A','A','a','c');
  assert.equal(ids(tabs),'bac');
  tabMove(data,'A','A','c','b');
  assert.equal(ids(tabs),'cba');
  tabMove(data,'A','A','b',null);
  assert.equal(ids(tabs),'cab');
});

test('moving between groups preserves the tab and removes only an emptied source', () => {
  const data = library();
  const [a,b,c,d] = data.groups;
  const tab = a.tabs[0];
  tab.icon = 'data:image/png;base64,AAAA';
  b.folded = true;
  tabMove(data,'A','B','a','e');
  assert.equal(ids(a.tabs),'bc');
  assert.equal(ids(b.tabs),'dae');
  assert.equal(b.tabs[1],tab);
  assert.ok(b.folded);
  tabMove(data,'C','D',c.tabs[0].id,null);
  assert.equal(ids(d.tabs),'gf');
  assert.equal(ids(data.groups),'ABD');
});

test('stale identifiers never remove the source or silently append the tab', () => {
  const data = library();
  assert.throws(() => tabMove(data,'missing','B','a',null),/group has changed/);
  assert.throws(() => tabMove(data,'A','missing','a',null),/group has changed/);
  assert.throws(() => tabMove(data,'A','B','d',null),/tab has changed/);
  assert.throws(() => tabMove(data,'A','B','a','b'),/tab has changed/);
  assert.throws(() => tabMove(data,'A','A','a',''),/tab has changed/);
  assert.deepEqual(data,library());
});

test('a locked source or destination prevents moving tabs', () => {
  const data = library();
  data.groups[0].locked = true;
  const before = structuredClone(data);
  assert.throws(() => tabMove(data,'A','B','a',null),/Unlock/);
  assert.throws(() => tabMove(data,'B','A','d','b'),/Unlock/);
  assert.throws(() => tabMove(data,'A','A','c','b'),/Unlock/);
  assert.deepEqual(data,before);
});
