import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  identity,
  readStage,
  validateMatrix,
  writeStage,
  type StagePrim,
  stageInputs,
} from "../plugins/usd";

const garden: StagePrim = {
  id: "garden-points",
  title: 'Сад "Дача" #1',
  format: "points-ply",
  port: "garden.ply",
  cameraPort: "poses_1",
  size: 2.25,
  visible: false,
  matrix: [0, -2, 0, 1.25, 2, 0, 0, -3, 0, 0, 2, 8, 0, 0, 0, 1],
};
const sourceMetadata = {
  artifactId: "survey-1",
  sizeBytes: "123456789012345678",
  locations: JSON.stringify(["resource:survey/Сад & дом", "A's \"scan\" #1"]),
  upstream: JSON.stringify([{ inputs: { scene: "a=b", path: "C:\\data\\scan" } }]),
  description: "  First line\nSecond\tline [  ",
  empty: "",
};
const layers: StagePrim[] = [
  { ...garden, metadata: sourceMetadata },
  ...["usdz", "mesh-ply", "gaussian-ply", "splat", "spz", "rad", "poses"].map(
    (format, i) => ({
      id: [
        "garden_points",
        "garden.points",
        "garden__points",
        "garden_hpoints",
        "0",
        "rad",
        "rig",
      ][i],
      title: i === 0 ? "A [\nB\tC\\step" : garden.title,
      port: "shared-port",
      format,
      visible: true,
      matrix: identity,
    }),
  ),
];

test("stage round-trips all formats and distinguishes IDs despite punctuation and repeated labels", () => {
  const stage = writeStage(layers);
  expect(readStage(stage)).toEqual(layers);
  expect(writeStage(readStage(stage))).toBe(stage);
  expect(stage).toContain(
    "((0, 2, 0, 0), (-2, 0, 0, 0), (0, 0, 2, 0), (1.25, -3, 8, 1))",
  );
  expect(stage).toContain('token visibility = "invisible"');
  expect(validateMatrix(garden.matrix)).toBe(2);
  expect(readStage(writeStage([]))).toEqual([]);
});

const usdcat = Bun.which("usdcat");
const usdPython = process.env.OPENUSD_PYTHON;
test.skipIf(!usdcat && !usdPython)(
  "OpenUSD can compose the stage and canonical USDA reads back unchanged",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "spheredim-stage-"));
    try {
      const file = join(dir, "test.usda");
      writeFileSync(file, writeStage(layers));
      const result = Bun.spawnSync(usdcat ? [usdcat, "--flatten", file] : [
        usdPython!, "-B", "-c",
        "from pxr import Usd; import sys; print(Usd.Stage.Open(sys.argv[1]).Flatten().ExportToString())",
        file,
      ]);
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(0);
      expect(readStage(result.stdout.toString())).toEqual(layers);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("only safe input port names and unique IDs are accepted", () => {
  for (const name of [
    "",
    "a/b",
    "a b",
    "../foo",
    "https://example.org",
    "a@b",
    "__proto__",
    'a"b',
  ]) {
    for (const key of ["id", "port", "cameraPort"])
      expect(() => writeStage([{ ...garden, [key]: name }])).toThrow(/port/);
    expect(() =>
      readStage(
        writeStage([garden]).replace('"garden.ply"', JSON.stringify(name)),
      ),
    ).toThrow(/port/);
  }
  expect(() => writeStage([garden, garden])).toThrow(/Duplicate/);
  const two = writeStage(layers.slice(0, 2));
  expect(() =>
    readStage(two.replace('"garden_points"', '"garden-points"')),
  ).toThrow(/Duplicate/);
  expect(() =>
    readStage(two.replace('"Layer_garden__points"', '"Layer_garden_hpoints"')),
  ).toThrow(/Duplicate/);
});

test("rejects shear, reflections, perspective and degenerate transforms", () => {
  for (const [i, value] of [
    [0, 0],
    [0, -1],
    [1, 0.5],
    [5, 3],
    [15, 2],
    [12, 1],
    [3, NaN],
    [7, Infinity],
  ]) {
    const matrix = identity.slice();
    matrix[i] = value;
    expect(() => validateMatrix(matrix)).toThrow();
  }
  expect(() => validateMatrix(identity.slice(1))).toThrow();
});

test("the static manifest does not silently ignore extra USD semantics", () => {
  const stage = writeStage([garden]);
  for (const [original, replacement] of [
    ['"Z"', '"Y"'],
    ["metersPerUnit = 1", "metersPerUnit = 0.01"],
    ['"points-ply"', '"obj"'],
    ['"invisible"', '"hidden"'],
    ["2.25", "-2"],
    ['def Xform "Layer_', 'def Mesh "Layer_'],
    ['"xformOp:transform"', '"xformOp:rotateX"'],
    ["(0, 2, 0, 0)", "(1, 2, 0, 0)"],
    [
      "token visibility",
      "double3 xformOp:translate = (1,2,3)\n        token visibility",
    ],
    [
      "token visibility",
      'token visibility = "inherited"\n        token visibility',
    ],
    [
      "token visibility",
      "prepend references = @other.usda@\n        token visibility",
    ],
    ["token visibility", 'over "extra"\n        token visibility'],
    ["token visibility", 'def Xform "child"\n{\n}\n        token visibility'],
  ]) {
    expect(() => readStage(stage.replace(original, replacement))).toThrow();
  }
  expect(() => readStage(stage.trimEnd().slice(0, -1))).toThrow();
});

import { bindStage } from "../plugins/scene/pointLayers";
import { readUSD } from "../plugins/usd/geometry";
import { Box3, Mesh } from "three";

test("source metadata stays descriptive and cannot redirect a bound layer", () => {
  const metadata = { ...sourceMetadata, resource: "other/file", source: "@https://example.invalid/cloud.ply@" };
  const text = writeStage([{ ...garden, metadata }]);
  expect(text).toContain('custom string spheredim:metadata:artifactId = "survey-1"');
  const [layer] = readStage(text);
  expect(layer.metadata).toEqual(metadata);
  expect(() => bindStage([layer], { poses_1: "track" })).toThrow("Missing scene input");
  const [bound] = bindStage([layer], { "garden.ply": "actual", poses_1: "track" });
  expect(bound.artifact).toBe("actual");
  expect(bound.metadata).toEqual(metadata);
});

test("only named custom string attributes can store per-layer metadata", () => {
  const declaration = 'custom string spheredim:metadata:artifactId = "scan"';
  const stage = writeStage([{ ...garden, metadata: { artifactId: "scan" } }]);
  for (const key of ["", "1", "a.b", "a:b", "a/b", "a b", "a-b", "__proto__", "constructor", "prototype"]) {
    expect(() => writeStage([{ ...garden, metadata: { [key]: "scan" } }])).toThrow();
    expect(() => readStage(stage.replace("metadata:artifactId", "metadata:" + key))).toThrow();
  }
  for (const value of [1, null, {}, ["a"], "\x00"])
    expect(() => writeStage([{ ...garden, metadata: { artifactId: value as string } }])).toThrow();
  for (const replacement of [
    declaration + "\n        " + declaration,
    declaration.replace("string", "asset"),
    declaration.replace('"scan"', "@other.usda@"),
    declaration.replace("metadata:", "metadataExtra:"),
  ]) expect(() => readStage(stage.replace(declaration, replacement))).toThrow();
});

test("binds layer data and poses from the same workspace without guessing between revisions", () => {
  const panel = (points: string) => ({
    content: {
      typedConfig: {
        "@type": "/spheredim.viewer.v1.Workspace",
        windows: [
          {
            tabs: [
              {
                root: {
                  panel: {
                    inputs: {
                      stage: "layout",
                      "garden.ply": points,
                      poses_1: "cameras",
                    },
                    component: {
                      typedConfig: {
                        "@type": "/spheredim.viewer.v1.ModelPanel",
                        port: "stage",
                        format: "usda",
                      },
                    },
                  },
                },
              },
            ],
          },
        ],
      },
    },
  });
  const resources = [panel("scan"), panel("scan")];
  const inputs = stageInputs({ resources, id: "demo" } as any, "layout")!;
  const [layer] = bindStage(readStage(writeStage([garden])), inputs);
  expect(layer.artifact).toBe("scan");
  expect(layer.cameraId).toBe("cameras");
  expect(layer.matrix).toEqual(garden.matrix);
  expect(() => bindStage([garden], {})).toThrow("Missing scene input");
  expect(() => bindStage([garden], Object.create(inputs))).toThrow(
    "Missing scene input",
  );
  resources.push(panel("other"));
  expect(
    stageInputs({ resources, id: "demo" } as any, "layout"),
  ).toBeUndefined();
});

test("Blender uniform face normals render with correct orientation and metre scale", async () => {
  const data = new TextEncoder().encode(`#usda 1.0
(
    defaultPrim = "Triangle"
    metersPerUnit = 1
    upAxis = "Z"
)
def Mesh "Triangle"
{
    int[] faceVertexCounts = [3]
    int[] faceVertexIndices = [0, 1, 2]
    point3f[] points = [(0,0,0), (2,0,0), (0,1,0)]
    normal3f[] normals = [(0,0,1)] (
        interpolation = "uniform"
    )
    uniform token subdivisionScheme = "none"
}
`);
  const scene = await readUSD(data.buffer);
  const box = new Box3().setFromObject(scene, true);
  expect(box.max.x).toBeCloseTo(2);
  expect(box.max.y).toBeCloseTo(1);
  expect(box.max.z).toBeCloseTo(0);
  let count = 0;
  scene.traverse((o) => {
    if (o instanceof Mesh) {
      const n = o.geometry.getAttribute("normal");
      for (let i = 0; i < n.count; i++) expect(n.getZ(i)).toBeCloseTo(1);
      count += n.count;
    }
  });
  expect(count).toBe(3);
});

test("a pipeline can supply a layer without importing its bytes into the graph", async () => {
  const { bindStage } = await import("../plugins/scene/layers");
  const { projectSource } = await import("../src/scene/assets");
  const layer = { ...garden, resource: "resource:survey/one tile/cloud.ply" };
  const layout = readStage(writeStage([layer]));
  const [live] = bindStage(layout, { poses_1: "track" });
  expect(live.cameraId).toBe("track");
  expect(projectSource.url!(live.artifact)).toBe("/api/resources/survey/one%20tile/cloud.ply");
  const [reopened] = bindStage(layout, { poses_1: "track", "garden.ply": "saved" });
  expect(projectSource.url!(reopened.artifact)).toBe("/api/resources/survey/one%20tile/cloud.ply");
  for (const resource of ["http://other/data", "/data", "a/", "a/../data", "a/%2f", "a/a?b", "a/\\x"])
    expect(() => writeStage([{ ...garden, resource }])).toThrow();
});

test("point cloud and pose ports share one server across a saved USD layout", async () => {
  const { bindStage } = await import("../plugins/scene/layers");
  const { projectSource } = await import("../src/scene/assets");
  const cloud = { ...garden, resource: "resource:survey/points.ply" };
  const track = { ...garden, id: "track", format: "poses", port: "poses_1",
    cameraPort: undefined, resource: "resource:survey/poses.json" };
  const layout = readStage(writeStage([cloud, track]));
  const [points, poses] = bindStage(layout, {});
  expect(projectSource.url!(points.artifact)).toBe("/api/resources/survey/points.ply");
  expect(projectSource.url!(points.cameraId!)).toBe("/api/resources/survey/poses.json");
  expect(poses.artifact).toBe(points.cameraId!);
  expect(bindStage(layout, { poses_1: "frozen" })[0].cameraId).toBe("resource:survey/poses.json");
  expect(() => bindStage([...layout, { ...track, id: "other", resource: "resource:survey/other.json" }], {}))
    .toThrow("Conflicting resources");
});

test("artifact operations keep query parameters separate from the server and path", async () => {
  const { resourceUrl } = await import("../src/client/api");
  const url = resourceUrl("survey/model.usdz/member", { name: "maps/A & B.png" });
  expect(url).toBe("/api/resources/survey/model.usdz/member?name=maps%2FA+%26+B.png");
  expect(() => resourceUrl("survey/../other")).toThrow();
});

test("adapter stages resolve relative assets under their artifact server", async () => {
  const { documentLayers } = await import("../plugins/usd");
  for (const file of ["ios-3d-scanner/fuse", "ios-3d-scanner/page", "insta-360/page"]) {
    const text = await Bun.file(join(import.meta.dir, "../../../addons/adapters", file + ".usda")).text();
    const prims = readStage(text);
    expect(readStage(writeStage(prims))).toEqual(prims);
    const layers = bindStage(documentLayers(text, "scene", undefined, "survey/run/scene.usda"), {});
    for (const layer of layers) {
      expect(layer.source).toBeTruthy();
      expect(layer.artifact).toBe("resource:survey/run/" + layer.source);
    }
  }
  for (const source of ["../secret", "/root", "https://other", "a@b", "%2e%2e/file", "d\\file"])
    expect(() => writeStage([{ ...garden, source }])).toThrow();
});

test("the native hierarchy keeps prim paths and rejects another package", async () => {
  const { packageHierarchy } = await import("../plugins/usd/Hierarchy");
  const stage = `#usda 1.0
def Mesh "Door" (
    prepend payload = @../house.usdz@</Door>
)
{
    float3[] extent = [(0, 0, 0), (1, 2, 3)]
}
`;
  const path = "survey/set/house.usdz/stage.usda";
  const hierarchy = packageHierarchy(stage, path);
  expect(hierarchy.resource).toBe("survey/set/house.usdz");
  expect(hierarchy.prims).toEqual([{ path: "/Door", type: "Mesh", extent: [0, 0, 0, 1, 2, 3] }]);
  expect(() => packageHierarchy(stage.replace("../house", "other"), path)).toThrow();
});

test("a graph stage opens the producing checkpoint's layer and inherited cameras without a pinned tab", () => {
  const project = {
    id: "example",
    checkpoints: [
      { id: "survey", outputs: { poses_1: "cameras" } },
      { id: "model", parentIds: ["survey"], outputs: { scene: "layout", "garden.ply": "scan" } },
      { id: "other", outputs: { scene: "other-layout", "garden.ply": "unrelated" } },
    ],
  };
  const [layer] = bindStage([garden], stageInputs(project, "layout")!);
  expect(layer.artifact).toBe("scan");
  expect(layer.cameraId).toBe("cameras");
  const alternate = { id: "alternate", outputs: { scene: "layout", "garden.ply": "different" } };
  expect(stageInputs({ ...project, checkpoints: [...project.checkpoints, alternate] }, "layout")).toBeUndefined();
});
