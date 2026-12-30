import { expect, onTestFinished, test } from "bun:test";
import * as THREE from "three";
import { bindStage, composeScene, identity, register as scene, sceneCameras, worldMatrix } from "../plugins/scene";
import { documentLayers, readStage, register as usd, writeStage } from "../plugins/usd";
import { mountStage } from "../src/scene/renderStage";

const geometry = `#usda 1.0
(
    metersPerUnit = 1
    upAxis = "Z"
)
def Xform "Room"
{
    def Mesh "Floor"
    {
        int[] faceVertexCounts = [3]
        int[] faceVertexIndices = [0,1,2]
        point3f[] points = [(0,0,0), (2,0,0), (0,1,0)]
        uniform token subdivisionScheme = "none"
    }
    def Points "Scan"
    {
        double3 xformOp:translate = (2, 0, 1)
        uniform token[] xformOpOrder = ["xformOp:translate"]
        point3f[] points = [(1,2,3), (4,5,6)]
        color3f[] primvars:displayColor = [(1,0,0), (0,1,0)]
    }
}
`;

test("a USD mesh and Points share a stage with a streamed Gaussian layer, poses and track", async () => {
  scene();
  onTestFinished(usd());
  const model = documentLayers(geometry, "room", "cameras");
  const layout = writeStage([
    ...model,
    { id: "capture", title: "Capture", format: "rad", port: "scan", cameraPort: "cameras", matrix: identity, visible: false },
  ]);
  const layers = bindStage(readStage(layout), { room: "r", scan: "s", cameras: "c" });
  const cameras = {
    cameraPoses: [0,1].map((x) => ({cameraToWorld: [1,0,0,x,0,1,0,2,0,0,1,3]})),
    tracks: [{id: "walk", poseIndices: [1,0]}],
  };
  const reads: string[] = [];
  const graph = composeScene(layers, {
    read: async (id) => {
      reads.push(id);
      return new TextEncoder().encode(id === "r" ? geometry : JSON.stringify(cameras));
    },
    url: (id) => "/assets/" + id,
  });
  const a = await sceneCameras(graph, graph.get("/World/scene")!);
  const b = await sceneCameras(graph, graph.get("/World/capture")!);
  expect(a).toBe(b);
  expect(graph.query("Camera")).toHaveLength(2);
  const track = graph.query("Track")[0];
  expect(graph.related(track, "poses").map((p) => p.name)).toEqual(["Pose_1", "Pose_0"]);
  expect(graph.query("GaussianSplat")[0].data.url).toBe("/assets/s");
  const host = new THREE.Scene();
  const renderer = { shadowMap: {}, capabilities: { maxTextureSize: 512 } } as THREE.WebGLRenderer;
  const status: string[] = [];
  const mounted = mountStage(host, renderer, graph, new AbortController().signal,
    () => {}, () => {}, (message) => status.push(message));
  onTestFinished(() => mounted.dispose());
  await mounted.sync({hidden: ["capture"], tint: false});
  expect(status.at(-1)).toBe("");
  expect(graph.query("Mesh")).toHaveLength(1);
  const points = graph.query("Points")[0];
  expect(worldMatrix(points)[3]).toBeCloseTo(2);
  expect(points.data.geometry.attributes.position.values.byteLength).toBe(24);
  const material = (host.getObjectByProperty("isPoints", true) as THREE.Points).material as THREE.PointsMaterial;
  expect(material.vertexColors).toBe(true);
  expect(host.getObjectByProperty("isMesh", true)).toBeDefined();
  expect(reads).toEqual(["c","r"]);
});

test("a constant USD displayColor survives conversion to point attributes", async () => {
  const { readUSD } = await import("../plugins/usd/geometry");
  const singleColor = geometry.replace("[(1,0,0), (0,1,0)]", "[(0,0.5,1)]");
  const root = await readUSD(new TextEncoder().encode(singleColor).buffer);
  const scan = root.getObjectByProperty("isPoints", true) as THREE.Points;
  expect(Array.from(scan.geometry.getAttribute("color").array)).toEqual([0, 0.5, 1, 0, 0.5, 1]);
});
