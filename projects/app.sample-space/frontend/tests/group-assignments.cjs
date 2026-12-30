const assert = require('node:assert/strict');
const { applyGroupOverrides, remapGroupOverrides } = require(process.argv[2]);
const groups = [['kick', 'kick-example'], ['snare']];
const result = { centers: [], assignments: [
  { sampleId: 'kick', centerId: 'kick', similarity: 1 },
  { sampleId: 'kick-example', centerId: 'kick', similarity: 1 },
  { sampleId: 'snare', centerId: 'snare', similarity: 1 },
  { sampleId: 'a', centerId: 'kick', similarity: .9 },
  { sampleId: 'b', centerId: 'snare', similarity: .8 },
], unassigned: [{sampleId: 'c', reason:'below similarity threshold'}] };
const ids = ['kick','kick-example','snare','a','b','c'];
const groupOf = (r, id) => r.assignments.find(item => item.sampleId === id)?.centerId;
const automatic = applyGroupOverrides(result, groups, {}, ids);
assert.equal(groupOf(automatic, 'a'), 'kick');
const edited = applyGroupOverrides(result, groups, { a: 'snare', b: null, c: 'kick', kick: 'snare', gone: 'snare' }, ids);
assert.equal(groupOf(edited, 'a'), 'snare', 'manual move wins over similarity');
assert.equal(groupOf(edited, 'c'), 'kick', 'an unassigned sound can be added');
assert.equal(groupOf(edited, 'b'), undefined, 'a removed sound stays unassigned');
assert.ok(edited.unassigned.some(item => item.sampleId === 'b' && item.reason === 'manually unassigned'));
assert.equal(groupOf(edited, 'kick'), 'kick', 'an example remains in its own group');
assert.equal(groupOf(edited, 'gone'), undefined, 'missing library entries are ignored');
assert.equal(result.assignments.find(item => item.sampleId === 'a').centerId, 'kick', 'automatic results remain intact');
assert.equal(groupOf(applyGroupOverrides(result, groups, {a: 'deleted'}, ids), 'a'), 'kick', 'stale groups do not hide sounds');
assert.deepEqual(remapGroupOverrides({a: 'kick', b: null, c:'snare'}, 'kick', 'kick-example'), {a:'kick-example', b:null, c:'snare'});
assert.deepEqual(remapGroupOverrides({a: 'kick', b: null, c:'snare'}, 'kick'), {b:null, c:'snare'});
assert.equal(applyGroupOverrides(null, groups, {}, ids), null);
console.log('Group assignment tests passed');
