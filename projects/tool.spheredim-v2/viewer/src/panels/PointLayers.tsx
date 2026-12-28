import { useState } from "react";
import { writeStage } from "../scene/usdStage";
import { Layers, Download } from "lucide-react";
import type { BoundLayer as Cloud } from "../scene/layers";
import { Range } from "./CameraTimeline";
import type { LayerSettings as Settings } from "../scene/renderStage";
export function PointLayers({
  layers,
  settings,
  change,
}: {
  layers: Cloud[];
  settings: Settings;
  change: (next: Settings) => void;
}) {
  const size =
    settings.size ?? layers.find((l) => l.format === "points-ply")?.size ?? 3;
  const [exportError, setExportError] = useState("");
  function downloadStage() {
    try {
      const data = writeStage(
        layers.map((layer) => ({
          ...layer,
          visible: !settings.hidden.includes(layer.id),
          size:
            layer.format === "points-ply"
              ? (settings.size ?? layer.size)
              : undefined,
        })),
      );
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([data], { type: "model/vnd.usda" }),
      );
      a.download = "scene.usda";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      setExportError("");
    } catch (error) {
      setExportError(String(error));
    }
  }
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
        <button
          type="button"
          className="save-stage"
          onClick={downloadStage}
          title="Save layout and port names. The assets stay in the project."
        >
          <Download size={13} /> Save layout (.usda)
        </button>
        {exportError && <div role="alert">{exportError}</div>}
      </div>
    </details>
  );
}
