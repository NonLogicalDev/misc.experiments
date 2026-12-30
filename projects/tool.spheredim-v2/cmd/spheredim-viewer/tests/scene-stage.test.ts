import { register as registerScene } from "../plugins/scene";
import { expect, test, onTestFinished } from "bun:test";
import { register as registerUSD } from "../plugins/usd";
import { bindStage, identity, type LayerSpec } from "../plugins/scene/layers";
import { SceneStage, worldMatrix, isVisible } from "../plugins/scene/stage";
import { composeScene, sceneCameras } from "../plugins/scene/compose";
registerScene();
const encode = (s: string) => new TextEncoder().encode(s);
const matrix = [0, -2, 0, 10, 2, 0, 0, -3, 0, 0, 2, 1, 0, 0, 0, 1];
const poses = encode(
  JSON.stringify({
    cameraPoses: [1, 2].map((x) => ({
      cameraToWorld: [1, 0, 0, x, 0, 1, 0, 2, 0, 0, 1, 3],
    })),
    tracks: [{ id: "return", poseIndices: [1, 0, 1] }],
  }),
);
function layer(id: string, format: string, transform = identity): LayerSpec {
  return {
    id,
    title: id,
    port: id,
    format,
    matrix: transform,
    cameraPort: "cams",
    visible: true,
  };
}

test("one aligned camera set serves several layers, with no geometry reads", async () => {
  const layers = bindStage(
    [
      layer("house", "mesh-ply"),
      layer("scan", "rad"),
      layer("garden", "points-ply", matrix),
    ],
    {
      house: "house-id",
      scan: "splat-id",
      garden: "cloud-id",
      cams: "capture",
    },
  );
  const reads: string[] = [];
  const stage = composeScene(layers, {
    read: async (id) => {
      reads.push(id);
      return poses;
    },
  });
  const [house, scan, garden] = stage.root.children;
  const [a, b] = await Promise.all([
    sceneCameras(stage, house),
    sceneCameras(stage, scan),
  ]);
  expect(a).toBe(b);
  expect(reads).toEqual(["capture"]);
  const [track] = stage.query("Track");
  expect(stage.related(track, "poses").map((p) => p.name)).toEqual([
    "Pose_1",
    "Pose_0",
    "Pose_1",
  ]);
  expect((await sceneCameras(stage, garden))?.positions[0]).toEqual([6, -1, 7]);
  const pose = stage.query("Camera", garden)[0];
  expect(worldMatrix(pose).filter((_, i) => i % 4 === 3)).toEqual([
    6, -1, 7, 1,
  ]);
  expect(stage.query("CameraSet")).toHaveLength(2);
  expect(reads).toEqual(["capture", "capture"]);
  const [splats] = stage.query("GaussianSplat");
  expect(splats.data.encoding).toBe("rad");
  await splats.data.read(new AbortController().signal);
  expect(reads.at(-1)).toBe("splat-id");
});

test("a point viewer and mesh viewer query different types from the same in-memory PLY", async () => {
  const bytes = encode(`ply
format ascii 1.0
element vertex 3
property float x
property float y
property float z
element face 1
property list uchar int vertex_indices
end_header
0 0 0
1 0 0
0 1 0
3 0 1 2
`);
  const layers = bindStage(
    [layer("mesh", "mesh-ply"), layer("cloud", "points-ply")],
    { mesh: "ply", cloud: "ply", cams: "cams" },
  );
  let reads = 0;
  const stage = composeScene(layers, {
    read: async (id) => {
      expect(id).toBe("ply");
      reads++;
      return bytes;
    },
  });
  const [mesh, cloud] = stage.root.children;
  const [geo] = stage.related(mesh, "geometry");
  await Promise.all([stage.load(geo), stage.load(geo)]);
  expect(reads).toBe(1);
  expect(
    stage.query("Mesh")[0].data.geometry.attributes.position.values.byteLength,
  ).toBe(36);
  expect(stage.query("Points")).toHaveLength(0);
  await stage.load(stage.related(cloud, "geometry")[0]);
  const [points] = stage.query("Points");
  expect(points.data.size).toEqual(3);
  cloud.visible = false;
  expect(isVisible(points)).toBe(false);
  expect(isVisible(geo)).toBe(true);
});

test("the USD adapter exposes nested mesh buffers and materials as scene data", async () => {
  onTestFinished(registerUSD());
  const usd = encode(`#usda 1.0
(
    defaultPrim = "Building"
    metersPerUnit = 1
    upAxis = "Z"
)
def Xform "Building"
{
    def Mesh "Wall"
    {
        int[] faceVertexCounts = [3]
        int[] faceVertexIndices = [0,1,2]
        point3f[] points = [(0,0,0), (2,0,0), (0,1,0)]
        uniform token subdivisionScheme = "none"
    }
}
`);
  const stage = composeScene(
    bindStage([layer("house", "usdz", matrix)], {
      house: "package",
      cams: "cam",
    }),
    { read: async () => usd },
  );
  await stage.load(stage.get("/World/house/Geometry")!);
  const [mesh] = stage.query("Mesh");
  expect(mesh.path).toContain("/Building/Wall");
  expect(worldMatrix(mesh)[3]).toBeCloseTo(10);
  expect(stage.related(mesh, "materials")[0].data.type).toBe("Material");
  expect(mesh.data.geometry.attributes.position.components).toBe(3);
});

test("failed payloads publish no partial paths and retry safely", async () => {
  let first = true;
  const child = { name: "Part", data: { type: "Xform" as const } };
  const stage = new SceneStage([
    {
      name: "Room",
      data: { type: "Xform" },
      load: async () => (first ? [child, child] : [child]),
    },
  ]);
  const room = stage.get("/World/Room")!;
  await expect(stage.load(room)).rejects.toThrow("duplicate");
  expect(room.children).toHaveLength(0);
  expect(stage.get("/World/Room/Part")).toBeUndefined();
  first = false;
  await stage.load(room);
  expect(room.children).toHaveLength(1);
});
