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

export type PointShape = "square" | "circle";

const circle: THREE.PointsMaterial["onBeforeCompile"] = (shader) => {
  shader.fragmentShader = shader.fragmentShader.replace(
    "#include <clipping_planes_fragment>",
    `#include <clipping_planes_fragment>
     vec2 offset = gl_PointCoord - vec2(0.5);
     if (dot(offset, offset) > 0.25) discard;`,
  );
};

export function setPointAppearance(
  material: THREE.PointsMaterial,
  size: number,
  shape: PointShape,
) {
  material.size = size;
  // Three keys its program cache by the compile hook. Size is a uniform.
  const compile = shape === "circle" ? circle : THREE.PointsMaterial.prototype.onBeforeCompile;
  if (material.onBeforeCompile !== compile) {
    material.onBeforeCompile = compile;
    material.needsUpdate = true;
  }
}

export function stylePoints(
  node: THREE.Object3D,
  size?: number,
  tint?: THREE.ColorRepresentation,
  shape: PointShape = "square",
) {
  node.traverse((child) => {
    if (!(child instanceof THREE.Points)) return;
    const mat = child.material as THREE.PointsMaterial;
    mat.userData.originalSize ??= mat.size;
    setPointAppearance(mat, size ?? mat.userData.originalSize, shape);
    const rgb = tint === undefined && child.geometry.hasAttribute("color");
    if (mat.vertexColors !== rgb) {
      mat.vertexColors = rgb;
      mat.needsUpdate = true;
    }
    mat.color.set(tint ?? (rgb ? "#ffffff" : "#a8c5cf"));
  });
}
