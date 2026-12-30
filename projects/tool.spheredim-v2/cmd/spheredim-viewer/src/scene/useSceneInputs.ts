import { useEffect, useMemo, useRef, useState } from "react";
import { composeScene, sceneCameras } from "../../plugins/scene/compose";
import { projectSource } from "./assets";
import type { CameraSource } from "../../plugins/scene/pointLayers";
import type { BoundLayer } from "../../plugins/scene/layers";
import type { SceneStage } from "../../plugins/scene/stage";

type CameraResults = ReadonlyMap<BoundLayer, CameraSource | null>;

// Requests live as long as the scene. Hiding a layer during its first read
// must not abort a camera payload that another layer is already sharing.
export function cameraLoader(
  scene: SceneStage,
  signal: AbortSignal,
  publish: (results: CameraResults) => void,
) {
  const requested = new Set<BoundLayer>();
  const results = new Map<BoundLayer, CameraSource | null>();
  async function request(layer: BoundLayer) {
    if (requested.has(layer) || signal.aborted) return;
    requested.add(layer);
    let source: CameraSource | null = null;
    if (layer.cameraId) {
      try {
        const table = await sceneCameras(
          scene,
          scene.get("/World/" + layer.id)!,
          signal,
        );
        if (table) source = { layer, table };
      } catch (error) {
        if (!signal.aborted)
          console.warn("Camera positions unavailable", layer.id, error);
      }
    }
    if (signal.aborted) return;
    results.set(layer, source);
    publish(new Map(results));
  }
  return (
    layers: BoundLayer[],
    active: BoundLayer | undefined,
    hidden: Set<string>,
  ) => {
    // A saved view can follow the track of a layer whose geometry is hidden.
    const pending = active ? [request(active)] : [];
    for (const layer of layers)
      if (layer !== active && layer.cameraId && !hidden.has(layer.id))
        pending.push(request(layer));
    return Promise.all(pending);
  };
}

export function useSceneInputs(
  layers: BoundLayer[],
  tracks: string,
  ordered: string,
  active = layers[0],
  visibility = "[]",
) {
  const scene = useMemo(
    () =>
      composeScene(layers, projectSource, {
        tracks: JSON.parse(tracks),
        ordered: new Set<string>(JSON.parse(ordered)),
      }),
    [layers, tracks, ordered],
  );
  const load = useRef<ReturnType<typeof cameraLoader> | null>(null);
  const [current, setCurrent] = useState<{
    scene: SceneStage;
    results: CameraResults;
  }>();
  useEffect(() => {
    const abort = new AbortController();
    load.current = cameraLoader(scene, abort.signal, (results) =>
      setCurrent({ scene, results }),
    );
    return () => abort.abort();
  }, [scene]);
  useEffect(() => {
    void load.current?.(layers, active, new Set(JSON.parse(visibility)));
  }, [scene, layers, active, visibility]);

  // Only the selected track gates renderer startup. Additional tracks update
  // the overlay without changing the object in the renderer's dependency list.
  const results = current?.scene === scene ? current.results : undefined;
  const selected = results?.get(active);
  const loaded = useMemo(
    () =>
      selected === undefined
        ? undefined
        : { scene, cameras: selected ? [selected] : [] },
    [scene, selected],
  );
  const cameras = useMemo(() => {
    const sources: CameraSource[] = [];
    for (const layer of layers) {
      const source = results?.get(layer);
      if (source) sources.push(source);
    }
    return sources;
  }, [layers, results]);
  return { loaded, cameras };
}
