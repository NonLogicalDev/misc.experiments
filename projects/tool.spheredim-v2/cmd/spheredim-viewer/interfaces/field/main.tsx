import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  cameraBytes,
  resolveCheckpoint,
  sceneAssets,
  useCameraSelection,
  useProjectSession,
  useRenderer,
  type Checkpoint,
} from "../../src";
import { useRoute } from "../../src/workspace/routes";
import { PointControls, pointStyle } from "../../src/panels/PointControls";
import "./field.css";

type Samples = {
  positions: number[][];
  cameraPoses?: { name?: string; timeSeconds?: number }[];
};

function Elevation({ samples }: { samples: Samples }) {
  const curve = useMemo(() => {
    const z = samples.positions.map((p) => p[2]);
    const min = z.reduce((a, b) => Math.min(a, b), Infinity);
    const max = z.reduce((a, b) => Math.max(a, b), -Infinity);
    return z
      .map((v, i) =>
        [i, max > min ? 36 - (32 * (v - min)) / (max - min) : 20].join(","),
      )
      .join(" ");
  }, [samples]);
  return (
    <svg
      viewBox={`0 0 ${Math.max(samples.positions.length - 1, 1)} 40`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polyline
        points={curve}
        stroke="currentColor"
        strokeWidth="1.5"
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function Review({ checkpoint }: { checkpoint: Checkpoint }) {
  const mount = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  const { selection, send } = useCameraSelection(checkpoint);
  const { index, connected, follow, artifact } = selection;
  const assets = sceneAssets(checkpoint);
  const { backend, error } = useRenderer(
    mount,
    assets,
    selection,
    visible,
    undefined,
    pointStyle(useRoute()),
  );
  const [samples, setSamples] = useState<Samples>();
  useEffect(() => {
    let active = true;
    if (artifact)
      cameraBytes(artifact)
        .then((bytes) => {
          if (active) setSamples(JSON.parse(new TextDecoder().decode(bytes)));
        })
        .catch(() => {
          if (active) setSamples(undefined);
        });
    return () => {
      active = false;
    };
  }, [artifact]);
  const count = samples?.positions.length ?? 0;
  const pose = samples?.cameraPoses?.[index];
  return (
    <>
      <div className="surface" ref={mount} />
      {error && <p role="alert">{error}</p>}
      {assets.points && <PointControls defaultSize={assets.pointSize} />}
      <div className="tools">
        <span>{backend}</span>
        <button aria-pressed={visible} onClick={() => setVisible(!visible)}>
          {connected ? "Path" : "Cameras"}
        </button>
        <button
          disabled={!count}
          aria-pressed={follow}
          onClick={() => send({ ...selection, follow: !follow })}
        >
          {connected ? "Follow" : "At camera"}
        </button>
      </div>
      {samples && count > 0 && (
        <footer>
          <div className="readout">
            <strong>{connected ? "Camera height" : "Photo stations"}</strong>
            <output>
              {pose?.timeSeconds != null
                ? pose.timeSeconds.toFixed(2) + " s"
                : pose?.name}{" "}
              <b>
                {index + 1} / {count}
              </b>
            </output>
          </div>
          {connected ? (
            <div className="profile">
              <Elevation samples={samples} />
              <input
                type="range"
                aria-label="Camera sample"
                value={index}
                min={0}
                max={count - 1}
                onChange={(e) => send({ ...selection, index: +e.target.value })}
              />
            </div>
          ) : (
            <div className="stations">
              {samples.positions.map((_, i) => (
                <button
                  key={i}
                  aria-pressed={index === i}
                  onClick={() => send({ ...selection, index: i })}
                >
                  {samples.cameraPoses?.[i]?.name ?? i + 1}
                </button>
              ))}
            </div>
          )}
        </footer>
      )}
    </>
  );
}

function Field() {
  const { project, error } = useProjectSession();
  const [id, setId] = useState(() =>
    new URLSearchParams(location.search).get("checkpoint"),
  );
  if (!project) return <p>{error || "Opening project…"}</p>;
  const cp = resolveCheckpoint(
    project,
    project.checkpoints?.find(
      (c) => c.id === (id ?? project.preferredCheckpointId),
    ) ?? project.checkpoints?.[0],
  );
  return (
    <>
      <header>
        <strong>◉ &nbsp; FIELD</strong>
        <select
          aria-label="Checkpoint"
          value={cp?.id}
          onChange={(e) => setId(e.target.value)}
        >
          {project.checkpoints?.map((c) => (
            <option value={c.id} key={c.id}>
              {c.title || c.id}
            </option>
          ))}
        </select>
      </header>
      {cp ? <Review key={cp.id} checkpoint={cp} /> : <p>No checkpoints</p>}
    </>
  );
}
createRoot(document.getElementById("field")!).render(<Field />);
