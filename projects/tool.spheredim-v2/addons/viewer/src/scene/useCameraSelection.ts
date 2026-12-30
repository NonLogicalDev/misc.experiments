import { usePanelChannel } from "../workspace";
import { useMemo } from "react";
import { checkpointStage, composeCheckpoint } from "./assets";
import type { Checkpoint } from "../model/types";

export type CameraChoice = {
  artifact: string;
  layer: string;
  connected: boolean;
  index: number;
  follow: boolean;
};

export function cameraLayers(cp: Checkpoint, name?: string) {
  return checkpointStage(cp, name)
    .filter((p) => p.visible && p.format === "poses")
    .map((p) => ({
      artifact: p.artifact,
      layer: p.id,
      connected: p.connected,
      title: p.title,
    }));
}

export function useCameraSelection(cp: Checkpoint, name?: string) {
  const key = JSON.stringify(checkpointStage(cp, name));
  const { stage, layers } = useMemo(() => {
    const spec: ReturnType<typeof checkpointStage> = JSON.parse(key);
    const stage = composeCheckpoint(spec);
    const layers = spec
      .filter((l) => l.visible && l.cameraId)
      .map((l) => ({
        artifact: l.cameraId!,
        layer: l.id,
        connected: l.connected,
        title: l.title,
      }));
    return { stage, layers };
  }, [key]);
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
  return { layers, selection, send, stage };
}
