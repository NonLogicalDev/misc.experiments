import { resourceParts, resourcePrefix } from "../../src/client/resources";

export type LayerSpec = {
  id: string;
  title: string;
  format: string;
  port: string;
  resource?: string;
  source?: string;
  cameraPort?: string;
  matrix: number[];
  visible: boolean;
  size?: number;
};

export const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// Keep cameras and geometry in one right-handed frame. A similarity transform
// can change the scene's scale without distorting camera rays.
export function validateMatrix(m: number[]): number {
  if (
    !Array.isArray(m) ||
    m.length !== 16 ||
    !Array.from(m).every(Number.isFinite) ||
    m[12] !== 0 ||
    m[13] !== 0 ||
    m[14] !== 0 ||
    m[15] !== 1
  )
    throw Error("Expected a row-major affine 4×4 transform");
  const s = Math.hypot(m[0], m[1], m[2]);
  const [a, b, c, , d, e, f, , g, h, i] = m.map((x) => x / s);
  const det = a * (e * i - h * f) - b * (d * i - f * g) + c * (d * h - e * g);
  if (
    !(s > 0) ||
    !Number.isFinite(det) ||
    [
      Math.hypot(d, e, f) - 1,
      Math.hypot(g, h, i) - 1,
      a * d + b * e + c * f,
      a * g + b * h + c * i,
      d * g + e * h + f * i,
      det - 1,
    ].some((v) => Math.abs(v) > 1e-5)
  )
    throw Error("Expected rotation, translation and positive uniform scale");
  return s;
}

export type BoundLayer = LayerSpec & {
  artifact: string;
  cameraId?: string;
  size: number;
  color: string;
};
const colors = [
  "#5edccd",
  "#ffa765",
  "#b89aff",
  "#8ac5ff",
  "#f58baa",
  "#c0df70",
];
export function bindStage(
  prims: LayerSpec[],
  inputs: Record<string, string>,
): BoundLayer[] {
  const ids = new Set<string>();
  // A port can be shared by several layers, including camera references
  // that precede the poses layer. An explicit input pins it for replay.
  const resources = new Map<string, string>();
  for (const { port, resource } of prims) {
    if (resource === undefined) continue;
    resourceParts(resource);
    if (resources.has(port) && resources.get(port) !== resource)
      throw Error("Conflicting resources for scene input " + port);
    resources.set(port, resource);
  }
  const resolve = (port: string) => {
    if (Object.hasOwn(inputs, port) && inputs[port]) return inputs[port];
    if (!Object.hasOwn(inputs, port) && resources.has(port))
      return resourcePrefix + resources.get(port);
    throw Error("Missing scene input " + port);
  };
  return prims.map((p, index) => {
    if (!p.id || ids.has(p.id)) throw Error("Scene layers require unique IDs");
    ids.add(p.id);
    validateMatrix(p.matrix);
    const cameraPort =
      p.cameraPort ?? (p.format === "poses" ? p.port : undefined);
    return {
      ...p,
      artifact: resolve(p.port),
      cameraId: cameraPort ? resolve(cameraPort) : undefined,
      size: p.size ?? 3,
      color: colors[index % colors.length],
    };
  });
}
