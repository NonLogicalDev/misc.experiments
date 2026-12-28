import * as THREE from "three";
import { coloredGeometry } from "../panels/ply";
import type { PrimSpec, PrimData, Geometry, Surface, Attribute } from "./stage";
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

export async function readUSD(bytes: ArrayBuffer) {
  const { USDLoader } = await import("three/examples/jsm/loaders/USDLoader.js");
  const manager = new THREE.LoadingManager();
  // Project packages must be self-contained. Never fetch scene-authored URLs.
  manager.setURLModifier((url) => {
    if (!url.startsWith("blob:")) throw Error("USDZ texture is not embedded");
    return url;
  });
  const result = await new Promise<THREE.Group>((resolve, reject) => {
    new USDLoader(manager).parse(bytes, "", resolve, reject);
  });
  // USDLoader normalizes the source's metersPerUnit and upAxis to metres, Y up.
  const root = new THREE.Group();
  root.rotation.x = Math.PI / 2;
  root.add(result);
  // Blender exports flat faces with one normal per face (USD "uniform").
  // Three r188 can expand those to zero vectors for material subsets or
  // NaN for a single material. Preserve valid authored normals.
  result.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const g = obj.geometry;
    const normals = g.getAttribute("normal");
    if (
      !g.index &&
      normals &&
      (!normals.array.every(Number.isFinite) || !normals.array.some(Boolean))
    )
      g.computeVertexNormals();
  });
  if (new THREE.Box3().setFromObject(root).isEmpty()) {
    releaseTree(root);
    throw Error("USDZ contains no renderable geometry");
  }
  return root;
}

// Geometry is shared by reference. Keep full shader settings as an optional
// acceleration for the original renderer, independent of the readable data.
export const nativeMaterials = new WeakMap<Surface, THREE.Material>();

function geometryOf(g: THREE.BufferGeometry): Geometry {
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

function materialOf(m: THREE.Material): Surface {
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

// USDLoader handles binary and ASCII packages. Translate its decoded hierarchy
// at the input boundary. No Object3D or renderer is required to query the result.
export async function importUSD(
  bytes: ArrayBuffer,
  path: string,
): Promise<PrimSpec[]> {
  const root = await readUSD(bytes);
  const materials = new Map<THREE.Material, PrimSpec>();
  function convert(o: THREE.Object3D, name: string): PrimSpec {
    if (o.matrixAutoUpdate) o.updateMatrix();
    const names = new Set<string>();
    const spec: PrimSpec = {
      name,
      title: o.name || name,
      matrix: Array.from(o.matrix.clone().transpose().toArray()),
      visible: o.visible,
      data: { type: "Xform" },
      children: o.children.map((c, i) => {
        const base = c.name.replace(/[^A-Za-z0-9_]/g, "_") || "Node_" + i;
        let key = base;
        for (let n = 2; names.has(key); n++) key = base + "_" + n;
        names.add(key);
        return convert(c, key);
      }),
    };
    if (o instanceof THREE.Mesh || o instanceof THREE.Points) {
      const geometry = geometryOf(o.geometry);
      spec.data =
        o instanceof THREE.Mesh
          ? { type: "Mesh", geometry }
          : { type: "Points", geometry, size: o.material.size ?? 3 };
      spec.relationships = {
        materials: [o.material].flat().map((m) => {
          let mat = materials.get(m);
          if (!mat) {
            mat = {
              name: "Material_" + materials.size,
              title: m.name || undefined,
              data: { type: "Material", surface: materialOf(m) },
            };
            materials.set(m, mat);
          }
          return path + "/Looks/" + mat.name;
        }),
      };
    } else if (o instanceof THREE.Camera) {
      spec.data = {
        type: "Camera",
        orthographic: o instanceof THREE.OrthographicCamera,
        fov: o instanceof THREE.PerspectiveCamera ? o.fov : undefined,
      };
    }
    return spec;
  }
  const model = convert(root, "Model");
  return [
    model,
    {
      name: "Looks",
      data: { type: "Xform" },
      children: [...materials.values()],
    },
  ];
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
