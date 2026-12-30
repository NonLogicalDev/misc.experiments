import { useEffect, useRef, useState, type RefObject } from "react";
import type { PointShape } from "@spheredim/point-cloud-renderer";
import type { CameraChoice } from "./useCameraSelection";
import { type SceneStage, worldMatrix } from "../../plugins/scene/stage";
import { identity } from "../../plugins/scene/layers";
import { sceneCameras } from "../../plugins/scene/compose";
import { readAsset } from "../client/api";
import { cameraBytes, type SceneAssets } from "./assets";
import { bindOrbitLook, bindTouchLook, zoomFov } from "./touchLook";

const emptyPly = new TextEncoder().encode(
  "ply\nformat ascii 1.0\nelement vertex 0\nproperty float x\nproperty float y\nproperty float z\nend_header\n",
);
const emptyPoses = new TextEncoder().encode('{"positions":[]}');

type Renderer = {
  dispose(): void;
  invalidate(): void;
  setPoints(size: number, shape: PointShape): void;
};

export function useRenderer(
  mount: RefObject<HTMLDivElement | null>,
  { points, pointSize }: SceneAssets,
  choice: CameraChoice,
  showTrack: boolean,
  stage?: SceneStage,
  { size, shape = "square" }: { size?: number; shape?: PointShape } = {},
) {
  const renderer = useRef<Renderer | null>(null);
  const [error, setError] = useState("");
  const [backend, setBackend] = useState("Loading…");
  const [fov, setFov] = useState(50);
  const trackRef = useRef(showTrack);
  const camera = useRef(choice);
  const posesId = choice.artifact;
  const appearance = useRef({ size: size ?? pointSize, shape });
  useEffect(() => {
    appearance.current = { size: size ?? pointSize, shape };
    renderer.current?.setPoints(appearance.current.size, shape);
  }, [size, pointSize, shape]);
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
    setFov(50);
    async function start(container: HTMLElement) {
      if (!points && !posesId)
        throw Error("No point cloud or camera positions in this checkpoint.");
      // The original WASM viewer accepts packed PLY and world positions.
      const cloud = stage
        ?.query("Payload")
        .find(
          (p) =>
            p.data.contents === "Geometry" &&
            p.data.artifact === points &&
            p.parent?.visible !== false,
        );
      const transform = cloud ? worldMatrix(cloud) : identity;
      const cameraRoot = stage?.get("/World/" + choice.layer);
      const [ply, poses] = await Promise.all([
        cloud
          ? cloud.data.read(signal)
          : points
            ? readAsset(points, signal)
            : emptyPly,
        cameraRoot && stage
          ? sceneCameras(stage, cameraRoot).then((table) =>
              new TextEncoder().encode(
                JSON.stringify({ positions: table?.positions ?? [] }),
              ),
            )
          : posesId
            ? cameraBytes(posesId)
            : emptyPoses,
      ]);
      if (signal.aborted) return;
      if (
        import.meta.env.MODE === "webgpu" &&
        "gpu" in navigator &&
        transform.every((n, i) => n === identity[i])
      ) {
        const canvas = document.createElement("canvas");
        try {
          const { loadGpu, setupGpu } = await import(
            "@spheredim/point-cloud-renderer/webgpu"
          );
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
            setFov,
            bindTouchLook,
            zoomFov,
          );
          renderer.current.setPoints(appearance.current.size, appearance.current.shape);
          setBackend("WebGPU");
          return;
        } catch (error) {
          canvas.remove();
          if (signal.aborted) return;
          console.warn("WebGPU unavailable, using WebGL", error);
        }
      }
      const { setupWebGL } = await import(
        "@spheredim/point-cloud-renderer/webgl"
      );
      if (signal.aborted) return;
      renderer.current = setupWebGL(
        container,
        ply,
        poses,
        pointSize,
        trackRef,
        camera,
        setFov,
        bindOrbitLook,
        transform,
      );
      renderer.current.setPoints(appearance.current.size, appearance.current.shape);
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
  }, [mount, points, pointSize, posesId, stage, choice.layer]);
  return { backend, error, fov };
}
