import type { Attempt, Project } from "../model/types";
import { Layers } from "lucide-react";
import { sceneFormats } from "./previewRegistry";
import type { BoundLayer as Cloud } from "../../plugins/scene/layers";
import { Range } from "./CameraTimeline";
import type { LayerSettings as Settings } from "../scene/renderStage";
export function PointLayers({
  project,
  attempts,
  layers,
  settings,
  change,
}: {
  project: Project;
  attempts?: Attempt[];
  layers: Cloud[];
  settings: Settings;
  change: (next: Settings) => void;
}) {
  const size =
    settings.size ?? layers.find((l) => l.format === "points-ply")?.size ?? 3;
  return (
    <details className="cloud-layers">
      <summary>
        <Layers size={14} /> Layers · {layers.length - settings.hidden.length}/
        {layers.length}
      </summary>
      <div>
        {layers.map((l) => (
          <label key={l.id}>
            <input
              type="checkbox"
              checked={!settings.hidden.includes(l.id)}
              onChange={(e) =>
                change({
                  ...settings,
                  hidden: e.currentTarget.checked
                    ? settings.hidden.filter((id) => id !== l.id)
                    : [...settings.hidden, l.id],
                })
              }
            />
            <span style={{ background: l.color }} />
            {l.title}
          </label>
        ))}
        {layers.some((l) => l.format === "points-ply") && (
          <>
            <label className="scan-tint">
              <input
                type="checkbox"
                checked={settings.tint}
                onChange={(e) =>
                  change({ ...settings, tint: e.currentTarget.checked })
                }
              />
              Color by scan
            </label>
            <label>
              Size{" "}
              <Range
                min={1}
                max={10}
                value={size}
                label="Point size"
                valueText={size + " px"}
                onChange={(size) => change({ ...settings, size })}
              />
              {size} px
            </label>
          </>
        )}
        {Array.from(sceneFormats, ([format, { LayerControls }]) =>
          LayerControls ? (
            <LayerControls key={format} project={project} layers={layers} settings={settings} />
          ) : null,
        )}
        {Array.from(sceneFormats, ([format, { SaveLayout }]) =>
          SaveLayout ? (
            <SaveLayout key={format} attempts={attempts} project={project} layers={layers} settings={settings} />
          ) : null,
        )}
      </div>
    </details>
  );
}
