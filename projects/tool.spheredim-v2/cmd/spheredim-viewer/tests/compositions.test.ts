import { expect, test } from "bun:test";
import { bindStage } from "../plugins/scene/layers";
import { readStage } from "../plugins/usd/usdStage";
import { resolveCheckpoint } from "../src/model/checkpoints";
import { graphPorts } from "../src/model/ports";
import { chooseSceneCheckpoint } from "../src/model/sceneSelection";
import type { Checkpoint, Project, Resource } from "../src/model/types";
import { checkpointFor } from "../src/workspace/context";
import { checkpointNode, nodeViewerId, previewWorkspace } from "../src/workspace/nodeViewers";
import { compositionRoute, routeSelection, selectionRoute, tabRoute } from "../src/workspace/routes";

const viewer = {
  id: "review",
  typedConfig: { "@type": "/spheredim.project.v1.ViewerNode" },
  dependencies: {
    scene: { artifactId: "shared-layout" },
    preview: { upstream: { nodeId: "fit", port: "rad" } },
    poses: { artifactId: "latest-poses" },
  },
  viewers: [{
    name: "Scene",
    typedConfig: { "@type": "/spheredim.viewer.v1.ModelPanel", format: "usda", port: "scene" },
  }],
};
const graph: Resource = {
  id: "survey", revision: "1",
  content: { typedConfig: { nodes: [{ id: "fit" }, viewer] } },
};
const newer: Resource = {
  id: "survey", revision: "2",
  content: { typedConfig: { nodes: [{ ...viewer, viewers: [] }] } },
};
const parent = { id: "p", outputs: { raw: "unrelated", poses: "parent-poses" } };
const saved: Checkpoint = {
  id: "first", composed: true, parentIds: [parent.id],
  origins: [{ graph: { id: "survey", revision: "1" }, nodeId: "review" }],
  outputs: { scene: "shared-layout", preview: "saved-rad", poses: "saved-poses" },
};
const second = { ...saved, id: "second", outputs: { ...saved.outputs, preview: "second-rad" } };
const project: Project = { id: "walk", checkpoints: [parent, saved, second], resources: [newer, graph] };
const attempts = [{
  id: "later", node_id: "fit", graph_id: "survey", revision: "1", status: "complete",
  outputs: { rad: "latest-rad" },
}];
const live = graphPorts(project, graph, attempts).bindings(viewer);

test("history and direct links replay each composed scene with its own stored aliases", async () => {
  const stage = readStage(await Bun.file(
    new URL("../../../addons/adapters/ios-3d-scanner/page.usda", import.meta.url),
  ).text());
  for (const cp of [saved, second]) {
    const owner = checkpointNode(project.resources!, cp)!;
    const history = tabRoute(selectionRoute(
      new URLSearchParams("graph=survey&revision=2&node=review&stage=stale&camera=old"),
      { kind: "checkpoint", id: cp.id },
    ), nodeViewerId(owner.id, 0));
    const direct = new URLSearchParams({ checkpoint: cp.id, tab: "node-review-0" });
    expect(history.toString()).toEqual(direct.toString());
    for (const bindings of [undefined, live]) {
      const workspace = previewWorkspace({}, direct, project, owner, undefined, bindings);
      const panel = workspace.windows![0].tabs![0].root!.panel!;
      const selected = routeSelection(direct)!;
      const resolved = checkpointFor(panel, {
        project, attempts, selection: selected,
        selectedCheckpoint: chooseSceneCheckpoint(project, selected, undefined, [], "", parent.id),
        checkpointList: null, inspector: null, renderGraph: () => null,
      })!;
      expect(resolved.id).toBe(cp.id);
      expect(resolved.outputs).toEqual(cp.outputs);
      const [layer] = bindStage(stage, resolved.outputs!);
      expect(layer.artifact).toBe(cp.outputs!.preview);
      expect(layer.cameraId).toBe("saved-poses");
    }
  }
});

test("composition stops single-parent inheritance even when read through descendants", () => {
  expect(resolveCheckpoint(project, saved)?.outputs).toEqual(saved.outputs);
  expect(resolveCheckpoint(project, { id: "child", parentIds: [saved.id] })?.outputs).toEqual(saved.outputs);
  const missing = { ...saved, outputs: { scene: "shared-layout", preview: "saved-rad" } };
  expect(resolveCheckpoint(project, missing)?.outputs).not.toHaveProperty("poses");
  const panel = previewWorkspace({}, new URLSearchParams("checkpoint=first&tab=node-review-0"),
    { ...project, checkpoints: [parent, missing] }, viewer, graph, live).windows![0].tabs![0].root!.panel!;
  expect(panel.missing).toEqual(["poses"]);
});

test("stale graph and resource parameters cannot override a saved composition", () => {
  const route = new URLSearchParams(
    "checkpoint=first&tab=node-review-0&graph=survey&revision=2&node=review&stage=other/layout.usda&camera=keep",
  );
  const clean = compositionRoute(route, project);
  expect(clean.toString()).toBe("checkpoint=first&tab=node-review-0&camera=keep");
  expect(compositionRoute(clean, project)).toBe(clean);
  expect(checkpointNode([newer], saved)).toBeUndefined();
  const node = selectionRoute(clean, { kind: "node", id: "review", graph: "survey", revision: "1" });
  expect(compositionRoute(node, project)).toBe(node);
  const panel = previewWorkspace({}, node, project, viewer, graph, live).windows![0].tabs![0].root!.panel!;
  expect(panel.inputs?.preview).toBe("latest-rad");
  expect(panel.inputs?.poses).toBe("latest-poses");
});
