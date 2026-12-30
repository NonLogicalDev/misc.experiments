import { test, expect } from "bun:test";
import { checkpointLinks, historyLanes, orderedCheckpoints } from "../src/model/history";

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

test("compact history retains every direct relation without drawing a dense fan", () => {
  const sources = Array.from({ length: 96 }, (_, i) => ({ id: String(i) }));
  const rows = orderedCheckpoints([
    ...sources,
    { id: "merge", parentIds: [...sources.map((s) => s.id), "0", "missing"] },
    { id: "child", parentIds: ["merge"] },
  ], []);
  const layout = historyLanes(rows, 7);
  expect(layout.dense).toBe(true);
  expect(layout.entries.every((row) => !row.lines.length)).toBe(true);
  const links = checkpointLinks(layout.entries);
  expect(links.get("merge")?.parents).toEqual(sources.map((s) => s.id));
  expect(links.get("merge")?.children).toEqual(["child"]);
  expect(links.get("0")?.children).toEqual(["merge"]);
  expect(historyLanes(rows).entries[1].lines.length).toBe(97);
});
