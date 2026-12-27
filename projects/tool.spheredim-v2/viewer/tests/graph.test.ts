import { expect, test } from "bun:test";
import { layoutGraph } from "../src/graph/layout";
test("layout keeps ports and non-execution links distinct", () => {
  const { coords, edges } = layoutGraph(
    {
      nodes: [
        { id: "a", checkpointId: "c" },
        {
          id: "b",
          dependencies: {
            source: { upstream: { nodeId: "a", port: "artifact" } },
          },
        },
      ],
      links: [{ fromId: "a", toId: "b", relation: "compare" }],
    },
    { id: "p", checkpoints: [{ id: "c", outputs: { artifact: "data" } }] },
  );
  expect(coords.get("a")?.outputs).toEqual(["artifact"]);
  expect(coords.get("b")?.inputs).toEqual(["source"]);
  expect(edges.map((e) => e.label)).toEqual(["artifact → source", "compare"]);
});
