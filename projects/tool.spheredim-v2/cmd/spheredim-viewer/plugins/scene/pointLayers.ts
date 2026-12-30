import {
  identity,
  validateMatrix,
  bindStage,
  type BoundLayer as Cloud,
} from "./layers";
export { bindStage, type BoundLayer as Cloud } from "./layers";
import { matchesType, types } from "../../src/model/registry";
import type { Extension } from "../../src/model/types";
import type { poseCollection } from "./poseCollection";

type Layer = {
  id: string;
  title?: string;
  sources?: Record<string, string>;
  worldFromLayer?: number[];
  visible?: boolean;
  representation?: Extension;
};
export function pointLayers(
  layers: Layer[],
  inputs: Record<string, string>,
): Cloud[] {
  return bindStage(
    layers.map((layer) => {
      const port = layer.sources?.points;
      const camera = layer.sources?.poses;
      const config = layer.representation?.typedConfig;
      if (!matchesType(config?.["@type"], types.points))
        throw Error("Expected a PointCloud layer");
      if (!port || !inputs[port] || (camera !== undefined && !inputs[camera]))
        throw Error("Missing point or pose binding for " + layer.id);
      const matrix = layer.worldFromLayer?.length
        ? layer.worldFromLayer
        : identity;
      return {
        id: layer.id,
        title: layer.title || layer.id,
        port,
        format: "points-ply",
        cameraPort: camera,
        matrix,
        size: config?.pointSizePx || 3,
        visible: layer.visible !== false,
      };
    }),
    inputs,
  );
}

export function placePoses(
  data: ReturnType<typeof poseCollection>,
  matrix?: number[],
) {
  if (!matrix) return data;
  const scale = validateMatrix(matrix);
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

export type CameraTable = ReturnType<typeof poseCollection>;
export type CameraSource = { layer?: Cloud; table: CameraTable };

// Keep the HUD, reference image and timeline indexed in the active source.
// Only the renderer needs a flat list of every visible camera.
export function overlayPoses(sources: CameraSource[], active?: Cloud) {
  const positions: number[][] = [];
  const cameraPoses: CameraTable["cameraPoses"] = [];
  const offsets = new Map<CameraSource, number>();
  for (const source of sources) {
    offsets.set(source, positions.length);
    source.table.positions.forEach((p, i) => {
      positions.push(p);
      cameraPoses.push(source.table.cameraPoses[i] ?? {});
    });
  }
  const current = sources.find((s) => s.layer === active);
  const offset = current && offsets.get(current);
  return {
    positions,
    cameraPoses,
    offset,
    frustumSize: current?.table.frustumSize,
    resolve(index: number) {
      for (const [source, start] of offsets) {
        if (index >= start && index < start + source.table.positions.length)
          return { source, index: index - start };
      }
    },
  };
}
