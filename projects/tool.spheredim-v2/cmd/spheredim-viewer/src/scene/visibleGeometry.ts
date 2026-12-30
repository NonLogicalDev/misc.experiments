import * as THREE from "three";
import { isVisible, worldMatrix, type Prim, type SceneStage } from "../../plugins/scene/stage";

// The camera can move faster than the network. Recompute the queue from the
// current frustum instead of draining work for views that have gone away.
export function visibleGeometry(
  stage: SceneStage,
  signal: AbortSignal,
  draw: (prim: Prim) => THREE.Object3D,
  changed: () => void,
  failed: (prim: Prim, error: unknown) => void,
) {
  type Item = { prim: Prim; parent: THREE.Object3D; box: THREE.Box3 };
  const waiting = new Set<Item>();
  const frustum = new THREE.Frustum();
  const projection = new THREE.Matrix4();
  const eye = new THREE.Vector3();
  const batchSize = 12;
  let busy = 0;
  function add(prim: Prim, parent: THREE.Object3D) {
    const bounds = prim.bounds!;
    const box = new THREE.Box3(
      new THREE.Vector3().fromArray(bounds),
      new THREE.Vector3().fromArray(bounds, 3),
    ).applyMatrix4(new THREE.Matrix4().fromArray(worldMatrix(prim)).transpose());
    if (stage.canLoad(prim)) waiting.add({prim, parent, box});
    return box;
  }
  function update(camera: THREE.Camera) {
    if (signal.aborted || !waiting.size || busy >= batchSize) return;
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(
      camera.projectionMatrix, camera.matrixWorldInverse,
    ));
    eye.setFromMatrixPosition(camera.matrixWorld);
    const wanted = Array.from(waiting).filter(({prim, box}) =>
      isVisible(prim) && frustum.intersectsBox(box));
    wanted.sort((a,b) => a.box.distanceToPoint(eye) - b.box.distanceToPoint(eye));
    for (const item of wanted.slice(0, batchSize - busy)) {
      waiting.delete(item);
      busy++;
      const {prim, parent} = item;
      stage.load(prim, signal).then(() => {
        if (signal.aborted) return;
        for (const child of prim.children)
          if (child.data.type === "Mesh" || child.data.type === "Points")
            parent.add(draw(child));
      }).catch((e) => {
        if (!signal.aborted) failed(prim, e);
      }).finally(() => {
        busy--;
        if (!signal.aborted) changed();
      });
    }
  }
  return { add, update };
}
