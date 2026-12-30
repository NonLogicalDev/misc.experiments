import * as THREE from "three";
import { coloredGeometry } from "../panels/ply";
import type { PrimSpec, PrimData, Geometry, Surface, Attribute } from "../../plugins/scene/stage";
export function plyHasFaces(bytes: ArrayBuffer): boolean {
  const header = new TextDecoder()
    .decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 65536)))
    .split("end_header", 1)[0];
  const match = header.match(/^element\s+face\s+(\d+)\s*$/m);
  return !!match && Number(match[1]) > 0;
}

export function releaseTree(root: THREE.Object3D) {
  const resources = new Set<
    THREE.BufferGeometry | THREE.Material | THREE.Texture
  >();
  root.traverse((obj) => {
    if (!(
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.Points ||
      obj instanceof THREE.Line
    ))
      return;
    resources.add(obj.geometry);
    for (const material of [obj.material].flat()) {
      resources.add(material);
      for (const v of Object.values(material))
        if (v instanceof THREE.Texture) resources.add(v);
    }
  });
  for (const resource of resources) resource.dispose();
}

// Geometry is shared by reference. Keep full shader settings as an optional
// acceleration for the original renderer, independent of the readable data.
export const nativeMaterials = new WeakMap<Surface, THREE.Material>();

export function geometryOf(g: THREE.BufferGeometry): Geometry {
  function attribute(
    a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  ): Attribute {
    const packed = "isInterleavedBufferAttribute" in a ? a.clone() : a;
    return {
      values: packed.array,
      components: packed.itemSize,
      normalized: packed.normalized,
    };
  }
  return {
    attributes: Object.fromEntries(
      Object.entries(g.attributes).map(([key, a]) => [key, attribute(a)]),
    ),
    indices: g.index ? attribute(g.index) : undefined,
    groups: g.groups,
  };
}

export function materialOf(m: THREE.Material): Surface {
  const material = m as THREE.MeshStandardMaterial;
  const map = material.map;
  if (map?.matrixAutoUpdate) map.updateMatrix();
  const surface: Surface = {
    color: material.color?.toArray() ?? [1, 1, 1],
    opacity: m.opacity,
    roughness: material.roughness,
    metalness: material.metalness,
    texture: map
      ? {
          image: map.image,
          colorSpace: map.colorSpace,
          transform: map.matrix.toArray(),
        }
      : undefined,
  };
  nativeMaterials.set(surface, m);
  return surface;
}

export async function importPLY(
  bytes: ArrayBuffer,
  mesh: boolean,
  size: number,
): Promise<PrimSpec[]> {
  const geometry = geometryOf(
    coloredGeometry(bytes) ??
      new (
        await import("three/examples/jsm/loaders/PLYLoader.js")
      ).PLYLoader().parse(bytes),
  );
  const data: PrimData =
    mesh && plyHasFaces(bytes)
      ? { type: "Mesh", geometry }
      : { type: "Points", geometry, size };
  return [{ name: data.type, data }];
}
