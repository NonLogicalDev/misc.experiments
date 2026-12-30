import * as THREE from "three";
import { USDAParser } from "three/addons/loaders/usd/USDAParser.js";

// Three preserves the transform of a UsdGeomPoints prim as an Object3D.
// Supply its vertices without flattening the prim's parent transformations.
export function attachPoints(root: THREE.Group, text: string) {
  const { specsByPath } = new USDAParser().parseData(text);
  for (const [path, spec] of Object.entries(specsByPath)) {
    if (spec.fields.typeName !== "Points") continue;
    let parent: THREE.Object3D = root;
    for (const name of path.slice(1).split("/")) {
      const child = parent.children.find((c) => c.name === name);
      if (!child) throw Error("Missing USD point transform at " + path);
      parent = child;
    }
    const values = (key: string) => {
      const data = specsByPath[path + "." + key]?.fields.default;
      if (data === undefined) return;
      if (!Array.isArray(data) || data.length % 3 || !data.every(Number.isFinite))
        throw Error("Invalid " + key + " at " + path);
      return data as number[];
    };
    const xyz = values("points");
    if (!xyz?.length) continue;
    const colors = values("primvars:displayColor");
    if (colors && colors.length !== 3 && colors.length !== xyz.length)
      throw Error("Expected constant or per-point displayColor at " + path);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(xyz, 3));
    if (colors) {
      // The scene graph stores point colors as attributes, including uniform colors.
      const rgb = new Float32Array(xyz.length);
      for (let i = 0; i < rgb.length; i += colors.length) rgb.set(colors, i);
      geometry.setAttribute("color", new THREE.BufferAttribute(rgb, 3));
    }
    const material = new THREE.PointsMaterial({
      size: 3,
      sizeAttenuation: false,
      vertexColors: geometry.hasAttribute("color"),
    });
    const points = new THREE.Points(geometry, material);
    points.name = "Points";
    parent.add(points);
    if (specsByPath[path + ".visibility"]?.fields.default === "invisible")
      parent.visible = false;
  }
}
