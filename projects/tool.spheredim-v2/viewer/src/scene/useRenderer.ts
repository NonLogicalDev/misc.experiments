import { useEffect, useRef, useState, type RefObject } from "react";
import type { CameraChoice } from "./useCameraSelection";
import { readAsset } from "../client/api";
import { cameraBytes, type SceneAssets } from "./assets";
import { loadGpu, setupGpu } from "./webgpu";

const emptyPly = new TextEncoder().encode(
  "ply\nformat ascii 1.0\nelement vertex 0\nproperty float x\nproperty float y\nproperty float z\nend_header\n",
);
const emptyPoses = new TextEncoder().encode('{"positions":[]}');

type Renderer = { dispose(): void; invalidate(): void };

export function useRenderer(
  mount: RefObject<HTMLDivElement | null>,
  { points, pointSize }: SceneAssets,
  choice: CameraChoice,
  showTrack: boolean,
) {
  const renderer = useRef<Renderer | null>(null);
  const [error, setError] = useState("");
  const [backend, setBackend] = useState("Loading…");
  const trackRef = useRef(showTrack);
  const camera = useRef(choice);
  const posesId = choice.artifact;
  useEffect(() => {
    camera.current = choice;
    trackRef.current = showTrack;
    renderer.current?.invalidate();
  }, [choice.index, choice.follow, choice.connected, posesId, showTrack]);

  // Recreate the surface only when its inputs change. Scrubbing just redraws.
  useEffect(() => {
    const el = mount.current;
    if (!el) return;
    const abort = new AbortController();
    const { signal } = abort;
    setError("");
    setBackend("Loading…");
    async function start(container: HTMLElement) {
      if (!points && !posesId)
        throw Error("No point cloud or camera positions in this checkpoint.");
      const [ply, poses] = await Promise.all([
        points ? readAsset(points, signal) : emptyPly,
        posesId ? cameraBytes(posesId) : emptyPoses,
      ]);
      if (signal.aborted) return;
      if ("gpu" in navigator) {
        const canvas = document.createElement("canvas");
        try {
          const module = await loadGpu();
          if (signal.aborted) return;
          container.appendChild(canvas);
          const viewer = await module.createViewer(canvas, ply, poses);
          if (signal.aborted) {
            viewer.free();
            canvas.remove();
            return;
          }
          renderer.current = setupGpu(
            container,
            canvas,
            viewer,
            trackRef,
            camera,
          );
          setBackend("WebGPU");
          return;
        } catch (error) {
          canvas.remove();
          if (signal.aborted) return;
          console.warn("WebGPU unavailable, using WebGL", error);
        }
      }
      const { setupWebGL } = await import("./webgl");
      if (signal.aborted) return;
      renderer.current = setupWebGL(
        container,
        ply,
        poses,
        pointSize,
        trackRef,
        camera,
      );
      setBackend("WebGL");
    }
    start(el).catch((error) => {
      if (!signal.aborted) {
        setError(String(error));
        setBackend("Unavailable");
      }
    });
    return () => {
      abort.abort();
      renderer.current?.dispose();
      renderer.current = null;
    };
  }, [mount, points, pointSize, posesId]);
  return { backend, error };
}
