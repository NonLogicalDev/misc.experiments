import { expect, test, onTestFinished } from "bun:test";
import { registerModelPreviews } from "../plugins/models/previews";
import { poseCollection } from "../plugins/scene/poseCollection";
import { placePoses, pointLayers } from "../plugins/scene/pointLayers";
import { plyFormat, previewFor } from "../src/panels/previewRegistry";
import { tabRoute } from "../src/workspace/routes";
const matrix = [0, -2, 0, 10, 2, 0, 0, -3, 0, 0, 2, 1, 0, 0, 0, 1];
const layer = {
  id: "x",
  representation: {
    typedConfig: { "@type": "/spheredim.viewer.v1.PointCloud" },
  },
  sources: { points: "scan", poses: "path" },
  worldFromLayer: matrix,
};
test("clouds bind only declared sources and keep their own coordinate frames", () => {
  const layers = pointLayers(
    [
      layer,
      {
        ...layer,
        id: "y",
        worldFromLayer: [],
        sources: { points: "second", poses: "other" },
      },
    ],
    { scan: "one", path: "a", other: "b", second: "two" },
  );
  expect(layers.map((l) => [l.artifact, l.cameraId])).toEqual([
    ["one", "a"],
    ["two", "b"],
  ]);
  const raw = poseCollection({
    up: [0, 0, 1],
    cameraPoses: [{ cameraToWorld: [1, 0, 0, 1, 0, 1, 0, 2, 0, 0, 1, 3] }],
  });
  expect(
    placePoses(raw, layers[0].matrix).cameraPoses[0].cameraToWorld,
  ).toEqual([
    [0, -1, 0, 6],
    [1, 0, 0, -1],
    [0, 0, 1, 7],
  ]);
  expect(placePoses(raw, layers[1].matrix).positions).toEqual([[1, 2, 3]]);
  expect(raw.positions).toEqual([[1, 2, 3]]);
  expect(() => pointLayers([layer], { scan: "one" })).toThrow("Missing");
  expect(() => pointLayers([layer, layer], { scan: "one", path: "a" })).toThrow(
    "unique",
  );
  expect(() => placePoses(raw, [1, ...matrix.slice(1)])).toThrow(
    "uniform scale",
  );
  expect(() => placePoses(raw, matrix.slice(0, 12))).toThrow("4×4");
});
test("scale affects rig baselines without scaling optical axes", () => {
  const raw = poseCollection({
    rigs: [
      {
        id: "r",
        cameras: [
          { id: "left", cameraToRig: [1, 0, 0, 0.5, 0, 1, 0, 0, 0, 0, 1, 0] },
        ],
      },
    ],
    cameraPoses: [
      { rigId: "r", rigToWorld: [1, 0, 0, 1, 0, 1, 0, 2, 0, 0, 1, 3] },
    ],
  });
  const posed = placePoses(raw, matrix);
  expect(posed.positions).toEqual([[6, -1, 7]]);
  expect(posed.cameraPoses[0].lenses![0][1]).toEqual([1, 0, 0, 0]);
});
test("point previews have a separate family and route", () => {
  onTestFinished(registerModelPreviews());
  expect(plyFormat("ply\nelement face 0\nend_header")).toBe("points-ply");
  expect(plyFormat("ply\nelement face 2\nend_header")).toBe("mesh-ply");
  expect(
    previewFor(
      { id: "x", contentType: "model/vnd.spheredim.points+ply" },
      "points",
    ),
  ).toMatchObject({ component: { typedConfig: { format: "points-ply" } } });
  expect(
    tabRoute(
      new URLSearchParams("points=a&hidden=b&size=2&tint=1"),
      "graph",
    ).toString(),
  ).toBe("tab=graph");
});
