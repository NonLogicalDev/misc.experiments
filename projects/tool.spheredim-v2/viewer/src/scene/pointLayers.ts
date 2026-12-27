import { matchesType, types } from "../model/registry";
import type { Extension } from "../model/types";
import type { poseCollection } from "./poseCollection";

type Layer = {
  id: string;
  title?: string;
  sources?: Record<string, string>;
  worldFromLayer?: number[];
  visible?: boolean;
  representation?: Extension;
};
export type Cloud = {
  id: string;
  title: string;
  port: string;
  artifact: string;
  cameraId?: string;
  matrix: number[];
  visible: boolean;
  size: number;
  color: string;
};
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const colors = [
  "#5edccd",
  "#ffa765",
  "#b89aff",
  "#8ac5ff",
  "#f58baa",
  "#c0df70",
];
// A camera can be rotated, translated and uniformly scaled with its cloud.
// Reject shear, reflection and nonuniform scale instead of changing its field of view.
function similarity(m: number[]) {
  if (
    m.length !== 16 ||
    !m.every(Number.isFinite) ||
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

export function pointLayers(
  layers: Layer[],
  inputs: Record<string, string>,
): Cloud[] {
  const ids = new Set<string>();
  return layers.map((layer, index) => {
    const port = layer.sources?.points;
    const camera = layer.sources?.poses;
    const config = layer.representation?.typedConfig;
    if (!layer.id || ids.has(layer.id))
      throw Error("Point layers require unique IDs");
    ids.add(layer.id);
    if (!matchesType(config?.["@type"], types.points))
      throw Error("Expected a PointCloud layer");
    if (!port || !inputs[port] || (camera !== undefined && !inputs[camera]))
      throw Error("Missing point or pose binding for " + layer.id);
    const matrix = layer.worldFromLayer?.length
      ? layer.worldFromLayer
      : identity;
    similarity(matrix);
    return {
      id: layer.id,
      title: layer.title || layer.id,
      port,
      artifact: inputs[port],
      cameraId: camera ? inputs[camera] : undefined,
      matrix,
      color: colors[index % colors.length],
      size: config?.pointSizePx || 3,
      visible: layer.visible !== false,
    };
  });
}

export function placePoses(
  data: ReturnType<typeof poseCollection>,
  matrix?: number[],
) {
  if (!matrix) return data;
  const scale = similarity(matrix);
  const rows = [0, 4, 8].map((i) => matrix.slice(i, i + 4));
  const apply = (v: number[], point: boolean) =>
    rows.map(
      (r) =>
        (r[0] * v[0] + r[1] * v[1] + r[2] * v[2] + (point ? r[3] : 0)) /
        (point ? 1 : scale),
    );
  function place(p: number[][]) {
    const columns = [0, 1, 2, 3].map((i) =>
      apply(
        p.map((r) => r[i]),
        i === 3,
      ),
    );
    return [0, 1, 2].map((i) => columns.map((c) => c[i]));
  }
  return {
    ...data,
    positions: data.positions.map((v) => apply(v, true)),
    up: data.up && apply(data.up, false),
    frustumSize:
      data.frustumSize === undefined ? undefined : data.frustumSize * scale,
    cameraPoses: data.cameraPoses.map((p) => ({
      ...p,
      cameraToWorld: p.cameraToWorld && place(p.cameraToWorld),
      rigToWorld: p.rigToWorld && place(p.rigToWorld),
      lenses: p.lenses?.map(place),
    })),
  };
}
