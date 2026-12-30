import { expect, test } from "bun:test";
import { topology } from "../src/graph/layout";
test("layout keeps ports and non-execution links distinct", () => {
  const { cards, edges } = topology(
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
  expect(cards[0].outputs).toEqual(["artifact"]);
  expect(cards[1].inputs).toEqual(["source"]);
  expect(edges.map((e) => e.label)).toEqual(["artifact → source", "compare"]);
});
