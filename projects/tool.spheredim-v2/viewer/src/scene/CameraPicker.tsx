import { poseCollection } from "./poseCollection";
import { useEffect, useState } from "react";
import type { Checkpoint } from "../model/types";
import { useCameraSelection } from "./useCameraSelection";
import { cameraBytes } from "./assets";
import "./camera.css";

type Controls = ReturnType<typeof useCameraSelection>;
export function CameraPicker({
  checkpoint,
  config,
}: {
  checkpoint: Checkpoint;
  config?: Record<string, any>;
}) {
  const controls = useCameraSelection(checkpoint, config?.viewName);
  return <CameraControls {...controls} />;
}

export function CameraControls({ layers, selection, send }: Controls) {
  const { index, artifact, follow, connected } = selection;
  const [data, setData] = useState<{ id: string; labels: string[] }>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!artifact) return;
    const abort = new AbortController();
    setError("");
    cameraBytes(artifact)
      .then((bytes) =>
        poseCollection(JSON.parse(new TextDecoder().decode(bytes))),
      )
      .then(({ positions, cameraPoses }) => {
        const labels = positions.map((_: unknown, i: number) => {
          const camera = cameraPoses?.[i];
          if (connected && Number.isFinite(camera?.timeSeconds))
            return camera.timeSeconds!.toFixed(2) + " s";
          return (
            camera?.name ||
            camera?.id ||
            (connected ? "Frame " : "Camera ") + (i + 1)
          );
        });
        if (!abort.signal.aborted) setData({ id: artifact, labels });
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(String(e));
      });
    return () => abort.abort();
  }, [artifact, connected]);
  if (!layers.length) return null;
  const labels = data?.id === artifact ? data.labels : [];
  const count = labels.length;
  const choose = (i: number) => send({ ...selection, index: i });
  return (
    <div className="camera-strip">
      {layers.length > 1 ? (
        <select
          aria-label="Camera source"
          value={selection.layer}
          onChange={(e) => {
            const next = layers.find((l) => l.layer === e.target.value)!;
            send({ ...next, index: 0, follow: false });
          }}
        >
          {layers.map((l) => (
            <option key={l.layer} value={l.layer}>
              {l.title}
            </option>
          ))}
        </select>
      ) : (
        <strong>{layers[0].title}</strong>
      )}
      {count ? (
        <>
          <button
            aria-label="Previous camera"
            disabled={!index}
            onClick={() => choose(index - 1)}
          >
            ‹
          </button>
          {connected ? (
            <input
              type="range"
              aria-label="Camera track"
              min={0}
              max={count - 1}
              value={index}
              onChange={(e) => choose(+e.target.value)}
            />
          ) : (
            <select
              className="photo-picker"
              aria-label="Camera pose"
              value={index}
              onChange={(e) => choose(+e.target.value)}
            >
              {labels.map((label, i) => (
                <option key={i} value={i}>
                  {label}
                </option>
              ))}
            </select>
          )}
          <button
            aria-label="Next camera"
            disabled={index >= count - 1}
            onClick={() => choose(index + 1)}
          >
            ›
          </button>
          <output>
            {index + 1} / {count}
            {connected && labels[index]?.endsWith(" s")
              ? " · " + labels[index]
              : ""}
          </output>
          <button
            aria-pressed={follow}
            onClick={() => send({ ...selection, follow: !follow })}
          >
            {follow
              ? "Free roam"
              : connected
                ? "Follow track"
                : "View from camera"}
          </button>
        </>
      ) : (
        <span>
          {error ||
            (data?.id === artifact
              ? "No camera positions"
              : "Loading cameras…")}
        </span>
      )}
    </div>
  );
}
