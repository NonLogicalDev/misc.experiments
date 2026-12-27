import { expect, test } from "bun:test";
import { bridgePaths } from "../src/graph/bridges";
import { routeEdge, routeEdges, type RoutedEdge } from "../src/graph/layout";

test("later edge jumps a true crossing without changing the underlying edge", () => {
  const paths = ["M0,50 H100", "M50,0 V100"];
  const result = bridgePaths(paths);
  expect(result[0]).toBe(paths[0]);
  expect(result[1]).toContain("Q");
  expect(result[1]).toContain("V46 Q");
  expect(result[1]).toEndWith("V100");
});
test("shared endpoints, overlapping lines and nearby endpoints do not receive bridges", () => {
  const cases = [
    ["M0,0 H100", "M0,0 V100"],
    ["M0,0 H100", "M20,0 H80"],
    ["M0,5 H100", "M50,0 V100"],
  ];
  for (const paths of cases) expect(bridgePaths(paths)).toEqual(paths);
});
test("routes returned in input order retain unchanged routes when they do not cross", () => {
  const edges: RoutedEdge[] = [
    { x1: 0, y1: 10, x2: 120, y2: 10, sourceRow: 0, targetRow: 0, lane: 0 },
    { x1: 0, y1: 90, x2: 120, y2: 90, sourceRow: 0, targetRow: 0, lane: 1 },
  ];
  expect(routeEdges(edges)).toEqual(
    edges.map((e) =>
      routeEdge(e.x1, e.y1, e.x2, e.y2, e.sourceRow, e.targetRow, e.lane),
    ),
  );
});
test("folded orthogonal routes receive bridges when a vertical and horizontal track cross", () => {
  const edges: RoutedEdge[] = [
    {
      x1: 100,
      y1: 100,
      x2: 450,
      y2: 260,
      sourceRow: 50,
      targetRow: 210,
      lane: 0,
    },
    {
      x1: 240,
      y1: 70,
      x2: 70,
      y2: 300,
      sourceRow: 20,
      targetRow: 250,
      lane: 1,
    },
  ];
  const routed = routeEdges(edges, 180);
  expect(routed).toHaveLength(2);
  expect(routed[0]).toBe(routeEdge(100, 100, 450, 260, 50, 210, 0, 180));
  expect(routed[1]).toContain(" Q");
});

test("skips same-node forks, crowded bundles, curves and corners", () => {
  const crossing = ["M0,50 H100", "M50,0 V100"];
  expect(
    bridgePaths(crossing, [
      { source: "same", target: "one" },
      { source: "same", target: "two" },
    ]),
  ).toEqual(crossing);
  const bundled = [...crossing, "M55,0 V100"];
  expect(bridgePaths(bundled)).toEqual(bundled);
  const corner = ["M0,50 H55 V100", "M50,0 V100"];
  expect(bridgePaths(corner)).toEqual(corner);
  const curved = ["M0,50 H100", "M50,0 C50,30 50,70 50,100"];
  expect(bridgePaths(curved)).toEqual(curved);
});
test("distinct source ports get separate folded lanes and exact endpoints", () => {
  const edges = [
    {
      x1: 100,
      y1: 100,
      x2: 450,
      y2: 260,
      sourceRow: 50,
      targetRow: 210,
      lane: 0,
      edge: { from: "source", to: "one" },
    },
    {
      x1: 100,
      y1: 121,
      x2: 450,
      y2: 281,
      sourceRow: 50,
      targetRow: 210,
      lane: 1,
      edge: { from: "source", to: "two" },
    },
  ];
  const paths = routeEdges(edges, 180);
  expect(paths[0]).toContain("H107");
  expect(paths[1]).toContain("H112");
  expect(paths[0]).toStartWith("M100,100");
  expect(paths[0]).toEndWith("H450");
  expect(paths[1]).toStartWith("M100,121");
  expect(paths[1]).toEndWith("H450");
});
