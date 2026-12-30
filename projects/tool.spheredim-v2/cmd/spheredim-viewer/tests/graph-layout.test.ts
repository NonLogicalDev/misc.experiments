import { expect, test } from "bun:test";
import { topology, arrange, bestFit, nodeWidth } from "../src/graph/layout";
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
import ELK from "elkjs/lib/elk.bundled.js";
const engine = new ELK();
test("only declared loader outputs become ports, including in a vertical layout", async () => {
  const shape = topology(graph, project);
  expect(shape.cards[0].outputs).toEqual(["declared"]);
  expect(shape.edges[0].source).toBe("declared");
  expect(shape.edges[0].target).toBe("input");
  const result = await arrange(engine, shape, "DOWN");
  const a = result.coords.get("load")!,
    b = result.coords.get("fit")!;
  expect(a.y).toBeLessThan(b.y);
  expect(result.paths[0]).toStartWith(
    "M" + (a.x + nodeWidth) + "," + (a.y + 62.5),
  );
  expect(result.paths[0]).toEndWith("H" + b.x);
});
test("disconnected cards do not overlap a chain", async () => {
  const input: Graph = {
    nodes: [...(graph.nodes || []), { id: "unconnected" }],
  };
  const result = await arrange(engine, topology(input, project), "RIGHT");
  const c = result.coords.get("unconnected")!;
  for (const n of graph.nodes!) {
    const b = result.coords.get(n.id)!;
    expect(
      c.y >= b.y + 79 || b.y >= c.y + 58 || Math.abs(c.x - b.x) >= nodeWidth,
    ).toBe(true);
  }
});
test("a long chain advances monotonically and reuses layouts across resizes", async () => {
  const nodes = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    outputs: { out: {} },
    dependencies: i
      ? { input: { upstream: { nodeId: String(i - 1), port: "out" } } }
      : undefined,
  }));
  const shape = topology({ nodes }, project);
  const right = await arrange(engine, shape, "RIGHT"),
    down = await arrange(engine, shape, "DOWN");
  for (let i = 1; i < nodes.length; i++) {
    expect(right.coords.get(String(i))!.x).toBeGreaterThan(
      right.coords.get(String(i - 1))!.x + nodeWidth,
    );
    expect(down.coords.get(String(i))!.y).toBeGreaterThan(
      down.coords.get(String(i - 1))!.y + 79,
    );
  }
  expect(bestFit([right, down], { width: 700, height: 980 })).toBe(down);
  expect(bestFit([right, down], { width: 1600, height: 700 })).toBe(right);
});
test("an archive used twice bypasses the correction step; both training inputs stay distinct", async () => {
  const source = (nodeId: string, port: string) => ({
    upstream: { nodeId, port },
  });
  const shape = topology(
    {
      nodes: [
        { id: "scan", outputs: { recording: {} } },
        {
          id: "adjust",
          dependencies: { program: {}, source: source("scan", "recording") },
          outputs: { corrections: {} },
        },
        {
          id: "fuse",
          dependencies: {
            corrections: source("adjust", "corrections"),
            program: {},
            source: source("scan", "recording"),
          },
          outputs: { colmap: {}, mesh: {}, metrics: {}, points: {}, poses: {} },
        },
        {
          id: "fit",
          dependencies: {
            data: source("fuse", "colmap"),
            program: {},
            seed: source("fuse", "points"),
          },
          outputs: { splat: {} },
        },
        { id: "page", dependencies: { splat: source("fit", "splat") } },
      ],
    },
    project,
  );
  const result = await arrange(engine, shape, "RIGHT");
  expect(result.paths).toHaveLength(6);
  for (const [i, e] of shape.edges.entries()) {
    const a = result.coords.get(e.from)!,
      b = result.coords.get(e.to)!;
    expect(b.x).toBeGreaterThan(a.x + nodeWidth);
    const row = shape.cards
      .find((c) => c.id === e.from)!
      .outputs.indexOf(e.source!);
    expect(result.paths[i]).toStartWith(
      "M" + (a.x + nodeWidth) + "," + (a.y + 62.5 + row * 21),
    );
    expect(result.paths[i]).toEndWith("H" + b.x);
  }
  expect(result.paths[2]).toContain(" V");
});
