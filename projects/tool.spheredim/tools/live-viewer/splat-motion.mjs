export const MOTION_SETTLE_MS = 400;
export const MOTION_SPLATS = 300000;
export const SETTLED_SPLATS = 2000000;
export const MOTION_SORT_INTERVAL_MS = 50;

export function cameraMotionPolicy(settleMs = MOTION_SETTLE_MS) {
  let previous = null;
  let lastMove = -Infinity;
  return (position, quaternion, now) => {
    const current = [...position, ...quaternion];
    if (previous && current.some((value, i) => Math.abs(value - previous[i]) > 1e-7)) {
      lastMove = now;
    }
    previous = current;
    return { moving: now - lastMove < settleMs };
  };
}

// Use Spark's documented sort interval and page concurrency. Keep the pager
// and its resident pages intact. A settle wake restores the original settings.
export function applySplatMotion(spark, moving) {
  const budget = moving ? MOTION_SPLATS : SETTLED_SPLATS;
  const fetchers = moving ? 2 : 4;
  const sortInterval = moving ? MOTION_SORT_INTERVAL_MS : 0;
  let changed = false;
  if (spark.lodSplatCount !== budget) {
    spark.lodSplatCount = budget;
    changed = true;
  }
  if (spark.minSortIntervalMs !== sortInterval) {
    spark.minSortIntervalMs = sortInterval;
    changed = true;
  }
  if (spark.pager && spark.pager.numFetchers !== fetchers) {
    spark.pager.numFetchers = fetchers;
    changed = true;
  }
  if (changed) spark.setDirty();
}

// Demand rendering may stop immediately after an input event, even at 1× DPR.
// Wake once after motion so full detail and sort cadence are restored.
export function createMotionSettleWake(invalidate, schedule = setTimeout, cancel = clearTimeout) {
  let timer = null;
  return {
    update(moving) {
      if (!moving) return;
      if (timer !== null) cancel(timer);
      timer = schedule(() => {
        timer = null;
        invalidate();
      }, MOTION_SETTLE_MS + 10);
    },
    dispose() {
      if (timer !== null) {
        cancel(timer);
        timer = null;
      }
    },
  };
}
