import { test, expect } from "bun:test";
import {
  selectionRoute,
  routeSelection,
  tabKeys,
  tabRoute,
} from "../src/workspace/routes";
test("panel ids survive tab reorder and duplicate titles", () => {
  const model = { title: "Results", root: { panel: { id: "model" } } };
  expect(tabKeys([model, { title: "Graph" }, { title: "Graph" }])).toEqual([
    "model",
    "graph",
    "graph-2",
  ]);
  expect(tabKeys([{ title: "Graph" }, model])[1]).toBe("model");
});
test("preserve node viewer identity while clearing stale camera and source", () => {
  const node = {
    kind: "node" as const,
    id: "depth",
    graph: "first",
    revision: "2",
  };
  const old = selectionRoute(
    new URLSearchParams("tab=splats&camera=1&splat=a&panel=s&foo=x&up=Y&size=8&shape=circle"),
    node,
  );
  const next = tabRoute(old, "node-depth-0");
  expect(routeSelection(next)).toEqual(node);
  expect(next.toString()).toBe(
    "tab=node-depth-0&foo=x&node=depth&graph=first&revision=2",
  );
  expect(old.get("splat")).toBe("a");
  expect(
    routeSelection(selectionRoute(next, { kind: "checkpoint", id: "c" })),
  ).toEqual({ kind: "checkpoint", id: "c" });
});
