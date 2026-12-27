import { usePanelChannel } from "../workspace";
import { canonicalType, types } from "../model/registry";
import type { Checkpoint } from "../model/types";

export type CameraChoice = {
  artifact: string;
  layer: string;
  connected: boolean;
  index: number;
  follow: boolean;
};

export function cameraLayers(cp: Checkpoint, name?: string) {
  const scene = cp.views?.find(
    (view) =>
      (!name || view.name === name) &&
      canonicalType(view.typedConfig?.["@type"]) === types.scene,
  );
  return (scene?.typedConfig?.layers ?? []).flatMap((layer: any) => {
    const type = canonicalType(layer.representation?.typedConfig?.["@type"]);
    const artifact = cp.outputs?.[layer.sources?.poses];
    if (
      !artifact ||
      layer.visible === false ||
      (type !== types.path && type !== types.poses)
    )
      return [];
    const connected = type === types.path;
    return [
      {
        artifact,
        layer: layer.id,
        connected,
        title: layer.title || (connected ? "Camera track" : "Photos"),
      },
    ];
  }) as (Pick<CameraChoice, "layer" | "artifact" | "connected"> & {
    title: string;
  })[];
}

export function useCameraSelection(cp: Checkpoint, name?: string) {
  const layers = cameraLayers(cp, name);
  const [value, send] = usePanelChannel<CameraChoice>("camera");
  const layer =
    layers.find(
      (l) => l.artifact === value?.artifact && l.layer === value.layer,
    ) ?? layers[0];
  const active =
    value &&
    layer &&
    value.artifact === layer.artifact &&
    value.layer === layer.layer;
  const selection: CameraChoice = {
    artifact: layer?.artifact ?? "",
    layer: layer?.layer ?? "",
    connected: layer?.connected ?? false,
    index: active ? value.index : 0,
    follow: active ? value.follow : false,
  };
  return { layers, selection, send };
}
