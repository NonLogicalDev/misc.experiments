import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  types,
  extensionRegistry,
  extensionKind,
  matchesType,
} from "../src/model/registry.ts";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";

test("walk project uses versioned graph and scene type URLs with resolvable sources", async () => {
  const project = JSON.parse(
    await readFile(
      new URL("../../../examples/walk/project.proto.json", import.meta.url),
      "utf8",
    ),
  );
  const graphs = project.resources.filter((r) =>
    matchesType(r.content.typedConfig?.["@type"], types.graph),
  );
  assert.ok(graphs.length);
  for (const graph of graphs) {
    const ids = new Set(graph.content.typedConfig.nodes.map((n) => n.id));
    for (const node of graph.content.typedConfig.nodes)
      for (const dep of Object.values(node.dependencies || {}))
        if (dep.upstream) assert.ok(ids.has(dep.upstream.nodeId));
  }
  assert.ok(
    project.checkpoints.some((checkpoint) =>
      (checkpoint.views || []).some((view) =>
        matchesType(view.typedConfig?.["@type"], types.scene),
      ),
    ),
  );
  for (const checkpoint of project.checkpoints)
    for (const view of checkpoint.views || [])
      if (matchesType(view.typedConfig?.["@type"], types.scene))
        for (const layer of view.typedConfig.layers || [])
          for (const port of Object.values(layer.sources || {}))
            assert.ok(checkpoint.outputs[port]);
});
test("PLY loader reads ASCII point positions and colors", () => {
  const data =
    "ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n0 1 2 255 0 0\n3 4 5 0 255 0\n";
  const geom = new PLYLoader().parse(new TextEncoder().encode(data).buffer);
  assert.equal(geom.getAttribute("position").count, 2);
  assert.equal(geom.getAttribute("color").count, 2);
  assert.equal(geom.getAttribute("position").getZ(1), 5);
});

test("extension registry dispatches versioned scene, layers and execution types", () => {
  const expected = {
    scene: "spheredim.viewer.v1.Scene",
    path: "spheredim.viewer.v1.CameraTrack",
    points: "spheredim.viewer.v1.PointCloud",
    command: "spheredim.compute.v1.Command",
    native: "spheredim.compute.v1.Native",
  };
  for (const [key, name] of Object.entries(expected)) {
    assert.equal(types[key], name);
    for (const prefix of ["", "/", "/", "https://example.test/types/"])
      assert.ok(extensionKind(`${prefix}${name}`));
    assert.equal(extensionKind(`/${name.replace(".v1.", ".v2.")}`), undefined);
    assert.ok(extensionRegistry.has(types[key]));
  }
});

test("matching preserves names and versions and rejects invalid type URLs", () => {
  for (const prefix of ["", "/", "/", "other/prefix/"])
    assert.ok(matchesType(prefix + types.scene, types.scene));
  for (const value of [
    undefined,
    null,
    "",
    "/",
    "spheredim.viewer.v2.Scene",
    "spheredim.viewer.v1.SceneExtra",
  ])
    assert.equal(matchesType(value, types.scene), false);
});
