import { expect, test } from "bun:test";
import { traceResult, recordedAttempts } from "../src/model/lineage";
const output = {
  id: "result",
  origins: [
    { graph: { id: "g", revision: "2" }, nodeId: "fit", attemptId: "run" },
  ],
  outputs: { model: "new", inherited: "old" },
  parentIds: ["capture"],
};
const job = {
  id: "run",
  node_id: "fit",
  graph_id: "g",
  revision: "2",
  checkpoint_id: "result",
  inputs: { images: "a" },
  outputs: { model: "new" },
  status: "complete",
};
test("a saved result identifies its attempt, independent of retries and inherited ports", () => {
  const rows = traceResult(
    {
      id: "p",
      checkpoints: [output, { id: "capture", parentIds: ["result"] }],
    },
    output,
    [
      { ...job, id: "retry", checkpoint_id: "later" },
      { ...job, revision: "1" },
      job,
    ],
  );
  expect(rows.map((r) => r.checkpoint.id)).toEqual(["result", "capture"]);
  expect(rows[0].jobs).toEqual([job]);
  expect(rows[1].jobs).toEqual([]);
});
test("missing receipts stay missing", () => {
  expect(
    recordedAttempts(output, [
      { ...job, checkpoint_id: "elsewhere" },
      { ...job, id: "other" },
    ]),
  ).toEqual([]);
});
