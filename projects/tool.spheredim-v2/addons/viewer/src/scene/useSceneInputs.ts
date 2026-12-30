import { useEffect, useMemo, useState } from "react";
import { composeScene, sceneCameras } from "../../plugins/scene/compose";
import { projectSource } from "./assets";
import type { CameraSource } from "../../plugins/scene/pointLayers";
import type { BoundLayer } from "../../plugins/scene/layers";

// Keep one stage for the mounted input set. Switching active tracks or
// visibility should not re-import the same geometry or duplicate camera sets.
export function useSceneInputs(
  layers: BoundLayer[],
  tracks: string,
  ordered: string,
) {
  const scene = useMemo(
    () =>
      composeScene(layers, projectSource, {
        tracks: JSON.parse(tracks),
        ordered: new Set<string>(JSON.parse(ordered)),
      }),
    [layers, tracks, ordered],
  );
  const [result, setResult] = useState<{
    scene: typeof scene;
    cameras: CameraSource[];
  }>();
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    Promise.all(
      layers
        .filter((l) => l.cameraId)
        .map(async (layer) => {
          try {
            const table = await sceneCameras(
              scene,
              scene.get("/World/" + layer.id)!,
              signal,
            );
            if (table) return { layer, table };
          } catch (e) {
            if (!signal.aborted)
              console.warn("Camera positions unavailable", layer.id, e);
          }
        }),
    ).then((rows) => {
      if (!signal.aborted)
        setResult({ scene, cameras: rows.filter((row) => row !== undefined) });
    });
    return () => abort.abort();
  }, [scene, layers]);
  return result?.scene === scene ? result : undefined;
}
