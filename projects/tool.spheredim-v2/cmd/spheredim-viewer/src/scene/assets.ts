import { resourcePrefix } from "../client/resources";
import { assetUrl, readAsset, resourceUrl } from "../client/api";
import type { Checkpoint } from "../model/types";
import { bindStage, identity, type LayerSpec as StagePrim } from "../../plugins/scene/layers";
import { composeScene, type SceneSource } from "../../plugins/scene/compose";
import type { SceneStage } from "../../plugins/scene/stage";
import { matchesType, types } from "../model/registry";

export type SceneAssets = {
  points?: string;
  poses?: string;
  pointSize: number;
};
// Adapt the original SceneView to the same named primitives as ModelPanel.
// Its WebGPU backend consumes one point set and one selected camera at a time.
export function checkpointStage(checkpoint: Checkpoint, name?: string) {
  const config = checkpoint.views?.find(
    (v) =>
      (!name || v.name === name) &&
      matchesType(v.typedConfig?.["@type"], types.scene),
  )?.typedConfig;
  const inputs = checkpoint.outputs ?? {};
  const paths = new Set<string>();
  const prims: StagePrim[] = [];
  for (const layer of config?.layers ?? []) {
    const rep = layer.representation?.typedConfig;
    const type = rep?.["@type"];
    const connected = matchesType(type, types.path);
    const points = matchesType(type, types.points);
    if (!points && !connected && !matchesType(type, types.poses)) continue;
    const source = layer.sources;
    const port = points
      ? source?.points || source?.pointCloud || source?.cloud
      : source?.poses;
    if (!port || !Object.hasOwn(inputs, port) || !inputs[port]) continue;
    const id = layer.id || "layer_" + prims.length;
    if (connected) paths.add(id);
    prims.push({
      id,
      title:
        layer.title ||
        (points ? "Points" : connected ? "Camera track" : "Photos"),
      format: points ? "points-ply" : "poses",
      port,
      visible: layer.visible !== false,
      matrix: layer.worldFromLayer?.length ? layer.worldFromLayer : identity,
      ...(points ? { size: Number(rep.pointSizePx) || 3 } : {}),
    });
  }
  return bindStage(prims, inputs).map((p) => ({
    ...p,
    connected: paths.has(p.id),
  }));
}

export function sceneAssets(checkpoint: Checkpoint): SceneAssets {
  const visible = checkpointStage(checkpoint).filter((p) => p.visible);
  const points = visible.find((p) => p.format === "points-ply");
  return {
    points: points?.artifact,
    poses: visible.find((p) => p.format === "poses")?.artifact,
    pointSize: points?.size ?? 3,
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

export const sceneUrl = (id: string) => id.startsWith(resourcePrefix)
  ? resourceUrl(id.slice(resourcePrefix.length)) : assetUrl(id);

async function readSource(id: string, signal: AbortSignal) {
  if (!id.startsWith(resourcePrefix)) return readAsset(id, signal);
  const response = await fetch(sceneUrl(id), { signal, redirect: "error", mode: "same-origin" });
  if (!response.ok) throw Error(`${id}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

export const projectSource: SceneSource = {
  url: sceneUrl,
  read: readSource,
  cameras: (id, signal) => id.startsWith(resourcePrefix) ? readSource(id, signal) : cameraBytes(id),
};
export function checkpointScene(checkpoint: Checkpoint, name?: string) {
  return composeCheckpoint(checkpointStage(checkpoint, name));
}
export function composeCheckpoint(
  layers: ReturnType<typeof checkpointStage>,
): SceneStage {
  return composeScene(layers, projectSource, {
    ordered: new Set(layers.filter((l) => l.connected).map((l) => l.artifact)),
  });
}
