import type { Attempt, Checkpoint } from "./types";
import { recordedAttempts } from "./lineage";

export function orderedCheckpoints(
  checkpoints: Checkpoint[],
  attempts: Attempt[],
) {
  const byId = new Map(checkpoints.map((c, i) => [c.id, i]));
  const children = new Array(checkpoints.length).fill(0);
  const rows = checkpoints.map((checkpoint, i) => {
    const parents = [...new Set(checkpoint.parentIds ?? [])].filter((p) =>
      byId.has(p),
    );
    for (const p of parents) children[byId.get(p)!]++;
    const runs = recordedAttempts(checkpoint, attempts);
    const published = runs.find(
      (run) => run.outputs && Object.keys(run.outputs).length,
    )?.outputs;
    const outputs = Object.keys(published ?? checkpoint.outputs ?? {});
    const time = runs.reduce((latest, a) => {
      const stamp = Date.parse(a.updated_at ?? "");
      return Number.isFinite(stamp) ? Math.max(latest, stamp) : latest;
    }, -Infinity);
    return { checkpoint, number: i + 1, time, parents, outputs };
  });
  // Show descendants first, even when a worker's clock ran behind.
  const tips = rows.filter((_, i) => !children[i]);
  const sorted: typeof rows = [];
  while (tips.length) {
    tips.sort((a, b) => a.time - b.time || a.number - b.number);
    const row = tips.pop()!;
    sorted.push(row);
    for (const p of row.parents) {
      const i = byId.get(p)!;
      if (--children[i] === 0) tips.push(rows[i]);
    }
  }
  return sorted.concat(rows.filter((_, i) => children[i] > 0));
}

export function historyLanes(
  rows: ReturnType<typeof orderedCheckpoints>,
  maxLanes = Infinity,
) {
  const lanes: (string | undefined)[] = [];
  const allocate = (key: string) => {
    const empty = lanes.indexOf(undefined);
    const index = empty < 0 ? lanes.length : empty;
    lanes[index] = key;
    return index;
  };
  const entries = rows.map((row) => {
    const existing = lanes.indexOf(row.checkpoint.id);
    const lane = existing < 0 ? allocate(row.checkpoint.id) : existing;
    const lines: {
      from: number;
      to: number;
      color: number;
      start: number;
      end: number;
    }[] = [];
    if (lanes.length <= maxLanes) lanes.forEach((id, i) => {
      if (id && i !== lane)
        lines.push({ from: i, to: i, color: i, start: 0, end: 44 });
    });
    if (existing >= 0)
      lines.push({ from: lane, to: lane, color: lane, start: 0, end: 22 });
    lanes[lane] = undefined;
    row.parents.forEach((parent, i) => {
      let to = lanes.indexOf(parent);
      if (to < 0) {
        if (i === 0) {
          to = lane;
          lanes[lane] = parent;
        } else to = allocate(parent);
      }
      lines.push({ from: lane, to, color: to, start: 22, end: 44 });
    });
    return { ...row, lines, lane };
  });
  const dense = lanes.length > maxLanes;
  if (dense) for (const row of entries) row.lines.length = 0;
  return { entries, width: 12 * lanes.length + 10, dense };
}


export function checkpointLinks(rows: ReturnType<typeof orderedCheckpoints>) {
  const links = new Map(rows.map(({ checkpoint, number, parents }) => [
    checkpoint.id, { number, parents, children: [] as string[] },
  ]));
  for (const { checkpoint, parents } of rows)
    for (const parent of parents) links.get(parent)?.children.push(checkpoint.id);
  return links;
}
