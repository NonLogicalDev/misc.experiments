import { expect, test } from "bun:test";
import { graphDirection, layoutGraph, nodeWidth } from "../src/graph/layout";
import type { Graph, Project } from "../src/model/types";
const project: Project = {
  id: "p",
  checkpoints: [{ id: "saved", outputs: { declared: "a", inherited: "b" } }],
};
const graph: Graph = {
  nodes: [
    {
      id: "load",
      checkpointId: "saved",
      typedConfig: { "@type": "/spheredim.project.v1.LoaderNode" },
      outputs: { declared: {} },
    },
    {
      id: "fit",
      dependencies: {
        input: { upstream: { nodeId: "load", port: "declared" } },
      },
      outputs: { out: {} },
    },
    {
      id: "compare",
      dependencies: { input: { upstream: { nodeId: "fit", port: "out" } } },
    },
  ],
};
test("tall panels use vertical stages and ports only expose declared loader outputs", () => {
  expect(graphDirection(690, 1000)).toBe("vertical");
  expect(graphDirection(1200, 700)).toBe("horizontal");
  const result = layoutGraph(graph, project, "vertical");
  const a = result.coords.get("load")!,
    b = result.coords.get("fit")!,
    c = result.coords.get("compare")!;
  expect(a.outputs).toEqual(["declared"]);
  expect(result.edges[0].source).toBe("declared");
  expect(result.edges[0].target).toBe("input");
  expect(a.y).toBeLessThan(b.y);
  expect(b.y).toBeLessThan(c.y);
  expect(result.width).toBeGreaterThanOrEqual(nodeWidth);
});
test("horizontal stages advance right and disconnected nodes do not overlap", () => {
  const input: Graph = {
    nodes: [...(graph.nodes || []), { id: "unconnected" }],
  };
  const result = layoutGraph(input, project, "horizontal");
  expect(result.coords.get("fit")!.x).toBeGreaterThan(
    result.coords.get("load")!.x,
  );
  expect(result.coords.get("unconnected")!.y).toBeGreaterThan(
    result.coords.get("load")!.y,
  );
});

test("long runs wrap into readable rows that fit a tall graph panel", () => {
  const nodes = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    outputs: { out: {} },
    dependencies: i
      ? { input: { upstream: { nodeId: String(i - 1), port: "out" } } }
      : undefined,
  }));
  const { coords, width, height } = layoutGraph(
    { nodes },
    project,
    "vertical",
    { width: 700, height: 980 },
  );
  expect(coords.get("1")!.x).toBeGreaterThan(coords.get("0")!.x);
  expect(coords.get("9")!.y).toBeGreaterThan(coords.get("0")!.y);
  expect(width).toBeLessThan(700);
  expect(height).toBeLessThan(980);
});
