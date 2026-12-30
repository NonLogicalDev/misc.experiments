import * as THREE from "three";

export type CameraChoice = {
  index: number;
  connected: boolean;
  follow: boolean;
};

export type Current<T> = { readonly current: T };

export function pointCloud(
  geometry: THREE.BufferGeometry,
  size: number,
  fallback = 0x9eb8c4,
  toneMapped = false,
) {
  const vertexColors = geometry.hasAttribute("color");
  return new THREE.Points(
    geometry,
    new THREE.PointsMaterial({
      toneMapped,
      vertexColors,
      color: vertexColors ? 0xffffff : fallback,
      size,
      sizeAttenuation: false,
    }),
  );
}

export function stylePoints(
  node: THREE.Object3D,
  size?: number,
  tint?: THREE.ColorRepresentation,
) {
  node.traverse((child) => {
    if (!(child instanceof THREE.Points)) return;
    const mat = child.material as THREE.PointsMaterial;
    mat.userData.originalSize ??= mat.size;
    mat.size = size ?? mat.userData.originalSize;
    const rgb = tint === undefined && child.geometry.hasAttribute("color");
    if (mat.vertexColors !== rgb) {
      mat.vertexColors = rgb;
      mat.needsUpdate = true;
    }
    mat.color.set(tint ?? (rgb ? "#ffffff" : "#a8c5cf"));
  });
}
