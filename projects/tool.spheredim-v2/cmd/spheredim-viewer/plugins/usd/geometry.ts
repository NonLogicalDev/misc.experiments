import { attachPoints } from "./points";
import * as THREE from "three";
import type { PrimSpec } from "../scene/stage";
import { geometryOf, materialOf, releaseTree } from "../../src/scene/geometry";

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
  const prefix = new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(8, bytes.byteLength)));
  if (prefix.startsWith("#usda")) {
    const text = new TextDecoder().decode(bytes);
    if (/\bdef\s+Points\s+"/.test(text)) attachPoints(result, text);
  }
  // USDLoader normalizes the source's metersPerUnit and upAxis to metres, Y up.
  const root = new THREE.Group();
  root.rotation.x = Math.PI / 2;
  root.add(result);
  fixNormals(result);
  if (new THREE.Box3().setFromObject(root).isEmpty()) {
    releaseTree(root);
    throw Error("USDZ contains no renderable geometry");
  }
  return root;
}

export function fixNormals(result: THREE.Object3D) {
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
}

// USDLoader handles binary and ASCII packages. Translate its decoded hierarchy
// at the input boundary. No Object3D or renderer is required to query the result.
export async function importUSD(
  bytes: ArrayBuffer,
  path: string,
): Promise<PrimSpec[]> {
  return describeUSD(await readUSD(bytes), path);
}

export function describeUSD(
  root: THREE.Object3D, path: string,
  deferred?: WeakMap<THREE.Object3D, Pick<PrimSpec, "bounds" | "load">>,
): PrimSpec[] {
  const materials = new Map<THREE.Material, PrimSpec>();
  function convert(o: THREE.Object3D, name: string): PrimSpec {
    if (o.matrixAutoUpdate) o.updateMatrix();
    const names = new Set<string>();
    const spec: PrimSpec = {
      name,
      ...deferred?.get(o),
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
