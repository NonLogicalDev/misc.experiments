import { Box3, Color, Quaternion, Vector3, PerspectiveCamera, Scene, type WebGLRenderer } from "three";
import { PackedSplats, setPackedSplat, unpackSplat } from "@sparkjsdev/spark";
import { test, expect } from "bun:test";
import { poseBounds, fitDistance } from "../src/scene/overview";
import { SceneStage } from "../plugins/scene/stage";
import { gaussianPlyOverview, mountStage, pointOverview } from "../src/scene/renderStage";

test("Gaussian PLY overview frames the room while distant splats remain in the cloud", () => {
  const splats = new PackedSplats();
  const add = (x: number, y: number, z: number) =>
    splats.pushSplat(new Vector3(x, y, z), new Vector3(0.01, 0.01, 0.01), new Quaternion(), 1, new Color());
  try {
    add(-197, -177, -40);
    for (let i = 0; i < 1024; i++) add(i % 11 - 5, (i % 9) - 4, i % 4);
    add(585, 872, 205);
    const box = gaussianPlyOverview(splats);
    expect(box.getCenter(new Vector3()).toArray()).toEqual([0, 0, 1.5]);
    expect(box.getSize(new Vector3()).toArray()).toEqual([10, 8, 3]);
    expect(splats.getSplat(1025).center.toArray()).toEqual([585, 872, 205]);
  } finally {
    splats.dispose();
  }
});
test("a single center or invalid positions cannot set the overview scale", () => {
  expect(
    poseBounds(new Box3(), new Vector3(), [
      [1, 2, 3],
      [NaN, 2, 3],
      [1, 2, 3],
    ]),
  ).toBeUndefined();
});
test("the entire camera box fits with padding at both viewport orientations", () => {
  const box = poseBounds(new Box3(), new Vector3(), [
    [-40, -2, -5],
    [6, 22, 7],
  ])!;
  for (const aspect of [0.44, 1.7])
    for (const fov of [50, 92]) {
      const camera = new PerspectiveCamera(fov, aspect, 0.001, 10000);
      camera.up.set(0, 0, 1);
      const eye = new Vector3(0.7, -1.2, 0.8).normalize();
      const d = fitDistance(
        box.getSize(new Vector3()),
        eye,
        camera.up,
        fov,
        aspect,
      );
      const center = box.getCenter(new Vector3());
      camera.position.copy(center).addScaledVector(eye, d);
      camera.lookAt(center);
      camera.updateMatrixWorld();
      let max = 0;
      for (const x of [-40, 6])
        for (const y of [-2, 22])
          for (const z of [-5, 7]) {
            const p = new Vector3(x, y, z).project(camera);
            max = Math.max(max, Math.abs(p.x), Math.abs(p.y));
          }
      expect(max).toBeCloseTo(1 / 1.15, 5);
    }
});

test("Overview discards at most five percent of centers, even if all outliers are on one side", () => {
  const line = (count: number) => pointOverview(count, (i) => ({
    center: new Vector3(i < 94 ? i % 5 : 100 + i, 0, 0),
  }));
  expect(line(100).max.x).toBe(194);
  expect(line(19).max.x).toBe(4);
});

test("a streamed RAD root frames dense groups despite many isolated leaves", () => {
  const page = new Uint32Array(4 * 100);
  const encoding = { lodOpacity: true };
  for (let i = 0; i < 100; i++) {
    const group = i < 40;
    setPackedSplat(page, i, group ? i % 5 : 100 + i, 0, 0,
      1, 1, 1, 0, 0, 0, 1, group ? 1.25 : 1, 1, 1, 1, encoding);
  }
  const read = (i: number) => unpackSplat(page, i, encoding);
  const box = pointOverview(100, read, true);
  expect(box.min.x).toBe(0);
  expect(box.max.x).toBe(4);
  expect(read(99).center.x).toBe(199);
});

test("the stage frames transformed points, ignores invalid centers and leaves the buffer intact", async () => {
  const values = new Float32Array(101 * 3);
  for (let i = 0; i < 100; i++) values[3 * i] = i < 95 ? i % 5 : 900;
  values[300] = NaN;
  const stage = new SceneStage([{
    name: "survey",
    data: { type: "Xform" },
    matrix: [1,0,0,10, 0,1,0,2, 0,0,1,0, 0,0,0,1],
    children: [{
      name: "cloud",
      data: { type: "Points", size: 1, geometry: {
        attributes: { position: { components: 3, values } },
      } },
    }],
  }]);
  const mounted = mountStage(new Scene(), {} as WebGLRenderer, stage,
    new AbortController().signal, () => {}, () => {}, () => {});
  try {
    await mounted.sync({ hidden: [], tint: false });
    expect(mounted.bounds()?.min.toArray()).toEqual([10, 2, 0]);
    expect(mounted.bounds()?.max.toArray()).toEqual([14, 2, 0]);
    expect(values[297]).toBe(900);
    expect(values[300]).toBeNaN();
  } finally {
    mounted.dispose();
  }
});
