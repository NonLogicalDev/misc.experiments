import { expect, test } from "bun:test";
import * as THREE from "three";
import { identity } from "../plugins/scene/layers";
import { SceneStage, type PrimSpec } from "../plugins/scene/stage";
import { visibleGeometry } from "../src/scene/visibleGeometry";

test("request only visible bounds in world coordinates and reuse loaded meshes", async () => {
  const reads: string[] = [];
  const errors: unknown[] = [];
  function mesh(name: string, depth: number, visible = true): PrimSpec {
    const matrix = identity.slice();
    matrix[11] = depth;
    return {
      name, matrix, visible, data: { type: "Xform" },
      bounds: [-1,-1,-1,1,1,1],
      load: async (_, path) => {
        reads.push(path);
        return [{ name: "Model", data: { type: "Mesh", geometry: { attributes: {} } } }];
      },
    };
  }
  const stage = new SceneStage([mesh("behind", 6), mesh("ahead", -5), mesh("hidden", -3, false)]);
  const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 100);
  const abort = new AbortController();
  const group = new THREE.Group();
  const queue = visibleGeometry(stage, abort.signal, () => new THREE.Group(),
    () => {}, (_, e) => errors.push(e));
  for (const p of stage.root.children) queue.add(p, group);
  async function frame() {
    queue.update(camera);
    await new Promise((r) => setTimeout(r, 0));
  }
  await frame();
  expect(reads).toEqual(["/World/ahead"]);
  camera.rotation.y = Math.PI;
  await frame();
  expect(reads).toEqual(["/World/ahead", "/World/behind"]);
  stage.get("/World/hidden")!.visible = true;
  camera.rotation.y = 0;
  await frame();
  await frame();
  expect(reads).toEqual(["/World/ahead", "/World/behind", "/World/hidden"]);
  expect(group.children).toHaveLength(3);
  expect(errors).toEqual([]);
  abort.abort();
});
