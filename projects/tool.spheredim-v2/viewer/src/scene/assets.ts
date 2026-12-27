import { readAsset } from "../client/api";
import type { Checkpoint } from "../model/types";
import { matchesType, types } from "../model/registry";

export type SceneAssets = {
  points?: string;
  poses?: string;
  pointSize: number;
};
export function sceneAssets(checkpoint: Checkpoint): SceneAssets {
  const config = checkpoint.views?.find((v) =>
    matchesType(v.typedConfig?.["@type"], types.scene),
  )?.typedConfig;
  const layers: Array<any> = (config?.layers || []).filter(
    (layer: any) => layer.visible !== false,
  );
  const points = layers.find((l) =>
    matchesType(l.representation?.typedConfig?.["@type"], types.points),
  );
  const path = layers.find(
    (l) =>
      matchesType(l.representation?.typedConfig?.["@type"], types.path) ||
      matchesType(l.representation?.typedConfig?.["@type"], types.poses),
  );
  const pointPort =
    points?.sources?.points ||
    points?.sources?.pointCloud ||
    points?.sources?.cloud;
  return {
    points: pointPort ? checkpoint.outputs?.[pointPort] : undefined,
    poses: path?.sources?.poses
      ? checkpoint.outputs?.[path.sources.poses]
      : undefined,
    pointSize: Number(points?.representation?.typedConfig?.pointSizePx) || 3,
  };
}

// The project picker navigates to a new document. Only share the two most recent camera tables.
// Point clouds are large and stay owned by the active renderer.
const cameras = new Map<string, Promise<Uint8Array>>();
export function cameraBytes(id: string) {
  const existing = cameras.get(id);
  if (existing) return existing;
  if (cameras.size >= 2) cameras.delete(cameras.keys().next().value!);
  const request = readAsset(id).catch((error) => {
    if (cameras.get(id) === request) cameras.delete(id);
    throw error;
  });
  cameras.set(id, request);
  return request;
}
