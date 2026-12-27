import { expect, test } from "bun:test";
import { chooseSceneCheckpoint } from "../src/model/sceneSelection";
const project = {
  id: "p",
  preferredCheckpointId: "original",
  checkpoints: [
    { id: "original" },
    { id: "last" },
    {
      id: "result",
      origins: [
        { graph: { id: "g", revision: "1" }, nodeId: "fit", attemptId: "a" },
      ],
    },
  ],
};
const selected = {
  kind: "node" as const,
  id: "fit",
  graph: "g",
  revision: "1",
};
test("scene retains last checkpoint for computations and prefers published attempt checkpoint", () => {
  expect(
    chooseSceneCheckpoint(project, selected, undefined, [], "", "last")?.id,
  ).toBe("last");
  const attempt = {
    id: "a",
    node_id: "fit",
    graph_id: "g",
    revision: "1",
    status: "complete",
  };
  expect(
    chooseSceneCheckpoint(project, selected, undefined, [attempt], "a", "last")
      ?.id,
  ).toBe("result");
  expect(
    chooseSceneCheckpoint(
      project,
      selected,
      undefined,
      [{ ...attempt, checkpoint_id: "original" }],
      "a",
      "last",
    )?.id,
  ).toBe("original");
  expect(
    chooseSceneCheckpoint(
      project,
      { kind: "checkpoint", id: "last" },
      undefined,
      [],
      "",
      "original",
    )?.id,
  ).toBe("last");
});

test("an unrun node viewer never receives a different node's last result", () => {
  expect(
    chooseSceneCheckpoint(
      project,
      selected,
      { id: "fit", viewers: [{ name: "Any viewer" }] },
      [],
      "",
      "last",
    ),
  ).toBeUndefined();
});
