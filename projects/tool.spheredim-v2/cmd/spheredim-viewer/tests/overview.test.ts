import { Box3, Color, Quaternion, Vector3, PerspectiveCamera } from "three";
import { PackedSplats } from "@sparkjsdev/spark";
import { test, expect } from "bun:test";
import { poseBounds, fitDistance } from "../src/scene/overview";
import { gaussianPlyOverview } from "../src/scene/renderStage";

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
