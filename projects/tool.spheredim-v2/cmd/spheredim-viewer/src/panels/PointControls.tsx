import { Circle, Grid3X3, RotateCcw, Square } from "lucide-react";
import type { PointShape } from "@spheredim/point-cloud-renderer";
import { navigate, useRoute } from "../workspace/routes";
import { Range } from "./CameraTimeline";
import "./point-controls.css";

export function pointStyle(route: URLSearchParams) {
  const size = Number(route.get("size"));
  const shape: PointShape = route.get("shape") === "circle" ? "circle" : "square";
  return {
    size: Number.isFinite(size) && size > 0 ? Math.max(1, Math.min(10, size)) : undefined,
    shape,
  };
}

export function PointControls({ defaultSize }: { defaultSize: number }) {
  const route = useRoute();
  const { size, shape } = pointStyle(route);
  const value = size ?? defaultSize;
  function change(key: "size" | "shape", value: string) {
    route.set(key, value);
    navigate(route, true);
  }
  return (
    <details className="point-controls">
      <summary><Grid3X3 size={14} /> Points</summary>
      <div>
        <label>
          Size
          <Range
            min={1}
            max={10}
            value={value}
            label="Point size"
            valueText={value + " px"}
            onChange={(n) => change("size", String(n))}
          />
          <output>{value} px</output>
        </label>
        <div role="group" aria-label="Point shape">
          <button type="button" aria-pressed={shape === "square"} onClick={() => change("shape", "square")}>
            <Square size={12} fill="currentColor" /> Square
          </button>
          <button type="button" aria-pressed={shape === "circle"} onClick={() => change("shape", "circle")}>
            <Circle size={12} fill="currentColor" /> Circle
          </button>
        </div>
        <button
          type="button"
          aria-label="Reset to defaults"
          title="Reset to defaults"
          disabled={size === undefined && shape === "square"}
          onClick={() => {
            route.delete("size");
            route.delete("shape");
            navigate(route, true);
          }}>
          <RotateCcw size={14} />
        </button>
      </div>
    </details>
  );
}
