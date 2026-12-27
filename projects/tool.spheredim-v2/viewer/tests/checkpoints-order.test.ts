import { test, expect } from "bun:test";
import { historyLanes, orderedCheckpoints } from "../src/model/history";

test("sort by the producing attempt, leave undated captures last and keep the same numbers", () => {
  const checkpoints = [
    { id: "import" },
    { id: "after" },
    { id: "before" },
    { id: "no-clock" },
  ];
  const attempts = ["after", "before", "no-clock"].map((checkpoint_id, i) => ({
    checkpoint_id,
    id: String(i),
    node_id: "run",
    graph_id: "g",
    revision: "1",
    status: "complete",
    updated_at: [
      "2026-01-02T00:01:00Z",
      "2026-01-02T02:00:00+03:00",
      "invalid",
    ][i],
  }));
  expect(
    orderedCheckpoints(checkpoints, attempts).map((x) => x.number),
  ).toEqual([2, 3, 4, 1]);
  expect(orderedCheckpoints(checkpoints, []).map((x) => x.number)).toEqual([
    4, 3, 2, 1,
  ]);
});

test("branches join the same parent even with missing timestamps", () => {
  const rows = orderedCheckpoints(
    [
      { id: "left", parentIds: ["base"] },
      { id: "right", parentIds: ["base"] },
      { id: "base" },
      { id: "both", parentIds: ["left", "right"] },
    ],
    [],
  );
  const { entries } = historyLanes(rows);
  expect(entries.map((r) => r.checkpoint.id)).toEqual([
    "both",
    "right",
    "left",
    "base",
  ]);
  expect(entries[0].lines.map((l) => l.to)).toEqual([0, 1]);
  expect(entries[1].lane).toBe(1);
  expect(entries[2].lines.some((l) => l.from === 0 && l.to === 1)).toBe(true);
});
