import type { CSSProperties } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import type { Path, PoseSample } from "../scene/poseCollection";

type RangeProps = {
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  valueText: string;
  onChange: (value: number) => void;
};

export function Range({
  label,
  min,
  max,
  step = 1,
  value,
  valueText,
  onChange,
}: RangeProps) {
  const fill = max > min ? (value - min) / (max - min) : 0;
  return (
    <input
      className="camera-range"
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={min === max}
      aria-label={label}
      aria-valuetext={valueText}
      style={{ "--fill": fill * 100 + "%" } as CSSProperties}
      onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
    />
  );
}

type SourceProps = {
  paths: Path[];
  path?: Path;
  changePath: (id: string) => void;
};

export function CameraSource({ paths, path, changePath }: SourceProps) {
  if (!paths.length) return null;
  return (
    <div className="camera-source">
      <select
        aria-label="Camera source"
        title={path?.title ?? "All poses"}
        value={path?.id ?? ""}
        onChange={(e) => changePath(e.target.value)}
      >
        {paths.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
        <option value="">All poses</option>
      </select>
      <ChevronDown size={12} aria-hidden="true" />
    </div>
  );
}

type Props = {
  path?: Path;
  count: number;
  index: number;
  step: number;
  samples: PoseSample[];
  choose: (index: number, follow: boolean, step?: number) => void;
};

export function CameraTimeline({
  path,
  count,
  index,
  step,
  samples,
  choose,
}: Props) {
  const total = path?.indices.length ?? count;
  const current = path ? step : index;
  const seconds = samples[index]?.timeSeconds;
  const go = (i: number) => {
    if (i < 0 || i >= total) return;
    if (path) choose(path.indices[i], true, i);
    else choose(i, true);
  };
  return (
    <div className="model-timeline" role="group" aria-label="Camera navigation">
      <div className="camera-stepper">
        <button
          aria-label="Previous pose"
          title="Previous pose"
          disabled={current <= 0}
          onClick={() => go(current - 1)}
        >
          <ChevronLeft size={15} />
        </button>
        <output className="pose-readout">
          <span style={{ minWidth: String(total).length + "ch" }}>
            {current + 1}
          </span>
          <span className="pose-total"> / {total}</span>
          {seconds != null && (
            <span className="pose-time">{seconds.toFixed(2)} s</span>
          )}
        </output>
        <button
          aria-label="Next pose"
          title="Next pose"
          disabled={current >= total - 1}
          onClick={() => go(current + 1)}
        >
          <ChevronRight size={15} />
        </button>
      </div>
      <div className="camera-seek">
        {path ? (
          <Range
            label="Camera position"
            min={0}
            max={total - 1}
            value={current}
            valueText={`${current + 1} of ${total}`}
            onChange={go}
          />
        ) : (
          <select
            className="model-pose"
            aria-label="Camera pose"
            value={index}
            onChange={(e) => go(Number(e.target.value))}
          >
            {Array.from({ length: count }, (_, i) => (
              <option key={i} value={i}>
                {samples[i]?.name || samples[i]?.id || "Pose " + (i + 1)}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
