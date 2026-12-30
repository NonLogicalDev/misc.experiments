const assert = require('node:assert/strict');
const { nearestMapTarget } = require(process.argv[2]);
const points = [
  { item: 'left', x: 10, y: 10, matched: false, radius: 3 },
  { item: 'right', x: 90, y: 10, matched: true, radius: 3 },
];
const hit = (x, y, targets = points) => nearestMapTarget(targets, x, y, 100, 100);
assert.equal(hit(0, 100), 'left', 'cells extend beyond the point radius');
assert.equal(hit(49, 10), 'left', 'nearest point wins even if filtered out');
assert.equal(hit(50, 10), 'right', 'matching point wins an exact tie');
assert.equal(hit(51, 10), 'right');
assert.equal(hit(-1, 10), undefined, 'pointer outside map has no target');
assert.equal(hit(0, 0, [{ item: 'clipped', x: -1, y: 0, matched: true, radius: 3 }]), 'clipped');
assert.equal(hit(0, 0, [{ item: 'offscreen', x: -4, y: 0, matched: true, radius: 3 }]), undefined);
assert.equal(hit(0, 0, [{ item: 'invalid', x: NaN, y: 0, matched: true, radius: 3 }]), undefined);
assert.equal(hit(10, 10, [{ item: 'first', x: 10, y: 10, matched: true, radius: 3 }, { item: 'last', x: 10, y: 10, matched: true, radius: 3 }]), 'last', 'topmost point wins a coincident tie');
assert.equal(hit(10, 10, [{ item: 'match', x: 10, y: 10, matched: true, radius: 3 }, { item: 'nonmatch', x: 10, y: 10, matched: false, radius: 3 }]), 'match', 'match wins a coincident tie');
assert.equal(hit(0, 0, []), undefined);
assert.equal(nearestMapTarget(points, 0, 0, 0, 100), undefined);
console.log('Map Voronoi targeting tests passed');
