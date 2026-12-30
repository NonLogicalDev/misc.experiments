import { expect, test } from "bun:test";
import { sources, portableLayers } from "../plugins/usd/provenance";
import { bindStage, identity } from "../plugins/scene/layers";
import { writeStage, readStage } from "../plugins/usd/usdStage";
import { openTree } from "../plugins/usd/tree";
import { projectSource } from "../src/scene/assets";

test("a saved splat layout opens from two providers without a project or checkpoint", async () => {
  const catalog = sources({
    id: "example",
    checkpoints: [
      { id: "first", title: "Camera solve", outputs: { photos: "camera-file" } },
      { id: "second", title: "Page scene", outputs: { photos: "camera-file", scene: "model" } },
    ],
    artifacts: [
      { id: "model", locations: ["assets/local.rad", "resource:lab/data/preview.rad"] },
      { id: "camera-file", locations: ["resource:survey-a/capture one/poses.json"] },
    ],
  }, [
    { id: "a", graph_id: "solve", revision: "2", node_id: "cameras", checkpoint_id: "first",
      status: "complete", inputs: { frames: "source" }, outputs: { photos: "camera-file" } },
    { id: "b", graph_id: "publish", revision: "4", node_id: "page", checkpoint_id: "second",
      status: "complete", outputs: { scene: "model" } },
  ]);
  const layers = bindStage([{ id: "preview", title: "Scene", format: "rad", port: "cloud",
    cameraPort: "track", visible: true, matrix: identity }], { cloud: "model", track: "camera-file" });
  const text = writeStage(portableLayers(layers, catalog));
  expect(text).toContain('spheredim:resource = "resource:lab/data/preview.rad"');
  expect(text).toContain('spheredim:resource = "resource:survey-a/capture one/poses.json"');
  const layout = readStage(text);
  expect(() => readStage(text.replaceAll('spheredim:resource = "resource:', 'spheredim:resource = "'))).toThrow("resource: URI");
  const [cloud, track] = bindStage(layout, {});
  expect(projectSource.url!(cloud.artifact)).toBe("/api/resources/lab/data/preview.rad");
  expect(projectSource.url!(cloud.cameraId!)).toBe("/api/resources/survey-a/capture%20one/poses.json");
  expect(track.visible).toBeFalse();
  expect(track.metadata?.checkpointId).toBe("first");
  expect(track.metadata?.nodeId).toBe("cameras");
  expect(track.metadata?.outputPort).toBe("photos");
  expect(JSON.parse(track.metadata!.inputs)).toEqual({ frames: "source" });
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(text)) as typeof fetch;
    const tree = await openTree("/example", "scene.usda", new AbortController().signal);
    const attrs = tree.find(p => p.attributes?.["spheredim:format"] === "poses")?.attributes;
    expect(attrs?.["spheredim:metadata:inputs"]).toBe(track.metadata?.inputs);
    expect(attrs?.["xformOp:transform"]).toBe(JSON.stringify(identity));
  } finally { globalThis.fetch = original; }
});
