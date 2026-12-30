const assert = require('node:assert/strict');
const { RANGE_STEPS, rangeMaximum, positionFor, valueFor, sliderBound, within } = require(process.argv[2]);

assert.equal(rangeMaximum([], 0), null);
assert.equal(rangeMaximum([NaN, -1], 0), null);
assert.equal(rangeMaximum([0, 0], 0), 0);
assert.equal(rangeMaximum([0, 1.5, 135], 100), 135);
assert.equal(rangeMaximum([0, 0.3], 100), 100);
assert.equal(positionFor(0, 0, true), 0);
assert.equal(sliderBound(0, 107.393, true, 'min'), '');
assert.equal(sliderBound(RANGE_STEPS, 107.393, true, 'max'), '');
assert.equal(sliderBound(0, 100, false, 'max'), '0');
for (const maximum of [107.393, 0.00001]) {
  const firstStep = sliderBound(1, maximum, true, 'min');
  assert.ok(Number(firstStep) > 0, 'ArrowRight from an unbounded minimum must leave zero');
  assert.equal(positionFor(Number(firstStep), maximum, true), 1, 'first step survives a controlled slider render');
}
for (const value of [0.066, 0.1, 1, 10, 107.392]) {
  const position = positionFor(value, 107.393, true);
  const restored = valueFor(position, 107.393, true);
  assert.ok(Math.abs(restored-value) <= Math.max(.001, value*.005), `log roundtrip ${value}: ${restored}`);
}
assert.ok(positionFor(.1, 107.393, true) > positionFor(.1, 107.393, false) * 10, 'short samples receive useful track space');
assert.equal(sliderBound(500, 150, false, 'max'), '75');
assert.equal(within(0, '', ''), true);
assert.equal(within(.066, '.066', '.066'), true, 'bounds are inclusive');
assert.equal(within(.067, '', '.066'), false);
assert.equal(within(135, '120', ''), true, 'volume bounds support values above 100 percent');
assert.equal(within(2, '3', '1'), false, 'inverted bounds do not silently broaden the selection');
console.log('Filter range tests passed');
