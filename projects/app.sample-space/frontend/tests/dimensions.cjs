const assert = require('node:assert/strict');
const {seededMix} = require(process.argv[2]);
function sample(id, brightness, rms, duration, character) {
  return {id, brightness, rms, duration, zeroCrossingRate: brightness / 2, peak: rms * 2, character};
}
const a = sample('a', .1, .2, .3, { pitchHz: 110 });
const b = sample('b', .4, .6, .9, { pitchHz: 220 });
const c = sample('c', .8, .3, 1.2, { pitchHz: null });
const library = [a, b, c];
const first = seededMix(library, 'fixed seed', 'x');
const reordered = seededMix([c, a, b], 'fixed seed', 'x');
assert.deepEqual(first.parts, reordered.parts, 'seeded mixture is independent of input order');
assert.equal(first.evaluate(a), reordered.evaluate(a), 'same seed and library reproduce coordinates');
assert.notDeepEqual(first.parts, seededMix(library, 'other seed', 'x').parts, 'different seed changes mixture');
assert.notDeepEqual(first.parts, seededMix(library, 'fixed seed', 'y').parts, 'axes use independent mixtures');
assert.ok(!first.parts.some(p => p.key === 'pitchHz'), 'sparse pitch is not mixed');
for (const s of library) assert.ok(Number.isFinite(first.evaluate(s)), 'sparse pitch cannot hide points');
const missing = {...a, brightness: null};
if (first.parts.some(p => p.key === 'brightness')) assert.equal(first.evaluate(missing), null, 'missing chosen values are not imputed');
console.log('Seeded mixture tests passed');
