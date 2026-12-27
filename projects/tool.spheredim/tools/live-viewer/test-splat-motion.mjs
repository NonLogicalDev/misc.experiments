import assert from 'node:assert/strict';
import {
  cameraMotionPolicy,
  applySplatMotion,
  createMotionSettleWake,
  MOTION_SPLATS,
  SETTLED_SPLATS,
  MOTION_SETTLE_MS,
  MOTION_SORT_INTERVAL_MS,
} from './splat-motion.mjs';

const position = [0, 0, 0], quaternion = [0, 0, 0, 1], turn = [0, 0.1, 0, 0.995];
const motion = cameraMotionPolicy();
assert.equal(motion(position, quaternion, 0).moving, false);
assert.equal(motion(position, turn, 10).moving, true);
assert.equal(motion([1, 0, 0], turn, 20).moving, true, 'track jumps count as movement');
assert.equal(motion([1, 0, 0], turn, 20 + MOTION_SETTLE_MS).moving, false);

let dirty = 0;
const pager = { numFetchers: 4 };
const spark = {
  lodSplatCount: SETTLED_SPLATS,
  minSortIntervalMs: 0,
  pager,
  autoUpdate: true,
  enableDriveLod: true,
  setDirty() { dirty++; },
};
applySplatMotion(spark, true);
assert.equal(spark.lodSplatCount, 300000);
assert.equal(spark.lodSplatCount, MOTION_SPLATS);
assert.equal(spark.minSortIntervalMs, MOTION_SORT_INTERVAL_MS);
assert.equal(pager.numFetchers, 2);
assert.equal(spark.autoUpdate, true, 'manual movement remains reactive');
assert.equal(spark.enableDriveLod, true);
const afterChange = dirty;
applySplatMotion(spark, true);
assert.equal(dirty, afterChange, 'unchanged settings do not invalidate repeatedly');
applySplatMotion(spark, false);
assert.equal(spark.lodSplatCount, SETTLED_SPLATS);
assert.equal(spark.minSortIntervalMs, 0);
assert.equal(pager.numFetchers, 4);
assert.equal(spark.pager, pager, 'resident pager is retained');
spark.pager = null;
applySplatMotion(spark, true);
assert.equal(spark.autoUpdate, true, 'initial loading never freezes');
console.log('motion budget, sort cadence and settled restoration passed');

let sequence = 0, wakes = 0;
const timers = new Map(), cancelled = [];
const wake = createMotionSettleWake(
  () => wakes++,
  (fn, delay) => { const id = ++sequence; timers.set(id, { fn, delay }); return id; },
  id => { cancelled.push(id); timers.delete(id); },
);
wake.update(true);
assert.equal(timers.get(1).delay, MOTION_SETTLE_MS + 10, '1× displays still schedule a settle frame');
wake.update(true);
assert.deepEqual(cancelled, [1]);
assert.equal(timers.size, 1, 'continuous movement has only one wake pending');
const latest = timers.get(2);
timers.delete(2);
latest.fn();
assert.equal(wakes, 1);
wake.update(true);
wake.dispose();
assert.equal(timers.size, 0, 'unmount cancels the wake');
console.log('motion wake restores demand rendering even at 1× DPR');
