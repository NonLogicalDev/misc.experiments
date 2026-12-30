import { useEffect, useRef, useState } from "react";
import type { CameraSource } from "../../plugins/scene/pointLayers";
import {
  pitchBand,
  pitchTolerance,
  radarMarkers,
  radarPoses,
  rankPoses,
  type RadarHit,
  type RadarPose,
  type RadarView,
} from "../scene/poseRadar";
import { Reference } from "./Reference";
import "./pose-radar.css";

type Props = {
  sources: CameraSource[];
  cameraId?: string;
  read: () => RadarView | null;
  visit: (pose: RadarPose) => void;
};

function signedPitch(delta: number) {
  const rounded = Math.round(delta);
  return (rounded > 0 ? "+" : "") + rounded + "°";
}

function identify({ pose, angle, distance, pitchDelta }: RadarHit) {
  return `${pose.label} · ${pose.frame} · ${distance.toFixed(2)} m · ${Math.round(angle)}° · pitch ${signedPitch(pitchDelta)}`;
}

export function PoseRadar({ sources, cameraId, read, visit }: Props) {
  const [hits, setHits] = useState<RadarHit[]>([]);
  const [hovered, setHovered] = useState<number>();
  const [focused, setFocused] = useState<number>();
  const rows = useRef<HTMLOListElement>(null);
  const live = useRef(read);
  live.current = read;
  useEffect(() => {
    const list = sources.flatMap(({ table, layer }) =>
      radarPoses(table, layer),
    );
    let previous = "";
    function update() {
      const view = live.current();
      if (!view) return;
      const key = [
        list.length,
        ...view.position,
        ...view.target,
        ...view.up,
      ].join();
      if (key === previous) return;
      previous = key;
      setHits(rankPoses(list, view));
    }
    update();
    const timer = window.setInterval(update, 120);
    return () => window.clearInterval(timer);
  }, [sources]);

  const radius = Math.max(0.1, ...hits.map((hit) => Math.hypot(hit.x, hit.y)));
  const markers = radarMarkers(hits, radius);
  const preview = hovered ?? focused;
  const selected = preview != null && hits[preview] ? preview : 0;
  const candidate = preview != null ? hits[preview]?.pose : undefined;
  const source = candidate && sources.find((s) => s.layer === candidate.layer);
  const id = source?.layer ? source.layer.cameraId : cameraId;
  function interactions(hit: RadarHit, i: number, marker = false) {
    return {
      "aria-label": identify(hit),
      "data-active": selected === i,
      "data-pitch": pitchBand(hit.pitchDelta),
      onPointerEnter: (event: React.PointerEvent) => {
        if (event.pointerType === "touch") return;
        setHovered(i);
        if (marker)
          rows.current?.children[i]?.scrollIntoView({ block: "nearest" });
      },
      onPointerLeave: () => setHovered(undefined),
      onClick: () => visit(hit.pose),
    };
  }
  return (
    <section className="pose-radar" aria-label="Nearby camera poses">
      <div className="pose-radar-card">
        <header>
          <strong>Nearby poses</strong>
          <span>View ↑ · {radius.toFixed(2)} m map radius</span>
        </header>
        {!!hits.length && (
          <div className="pose-radar-content">
            <div className="pose-radar-map" aria-hidden="true">
              <svg viewBox="-80 -80 160 160">
                <circle r="66" fill="#0c1922" stroke="#435364" />
                <path
                  d="M0 0L-32 -57.7A66 66 0 0 1 32 -57.7Z"
                  fill="#4fc6c51c"
                />
                <path
                  d="M0 -66V66M-66 0H66"
                  stroke="#344653"
                  strokeDasharray="3 3"
                />
                <circle r="33" fill="none" stroke="#344653" />
                {markers.map(({ x, y, label }, i) => (
                  <g key={i} stroke={selected === i ? "#ffbd62" : "#a7bbd2"}>
                    <line
                      x1={x}
                      y1={y}
                      x2={label.x}
                      y2={label.y}
                      opacity=".6"
                    />
                    <circle cx={x} cy={y} r="1.6" fill="#101923" />
                  </g>
                ))}
                <path d="M0 -8L6 6L0 3L-6 6Z" fill="#5fe5cd" />
              </svg>
              {hits.map((hit, i) => (
                <button
                  type="button"
                  key={i}
                  tabIndex={-1}
                  {...interactions(hit, i, true)}
                  style={{
                    left: 50 + markers[i].label.x * 0.625 + "%",
                    top: 50 + markers[i].label.y * 0.625 + "%",
                    zIndex: selected === i ? 10 : 8 - i,
                  }}
                >
                  {hit.heading == null ? <i className="vertical" /> : (
                    <i style={{ transform: `rotate(${hit.heading}deg)` }} />
                  )}
                  <b>{i + 1}</b>
                </button>
              ))}
            </div>
            <ol ref={rows} aria-label="Poses ranked by distance and angle">
              {hits.map((hit, i) => (
                <li key={i}>
                  <button
                    type="button"
                    {...interactions(hit, i)}
                    onFocus={(event) => {
                      if (event.currentTarget.matches(":focus-visible"))
                        setFocused(i);
                    }}
                    onBlur={() => setFocused(undefined)}
                  >
                    <b>{i + 1}</b>
                    <span>
                      {hit.pose.label}
                      <small>{hit.pose.frame}</small>
                    </span>
                    <span>
                      {hit.distance.toFixed(2)} m
                      <small>{Math.round(hit.angle)}°</small>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
        )}
        {!hits.length && <p>No recorded camera directions</p>}
        {!!hits.length && (
          <footer title="Ranked by distance and angle · 1 m ≈ 45°">
            <span>Pitch</span>
            <span data-pitch="low">▼ Low</span>
            <span data-pitch="aligned">● Within ±{pitchTolerance}°</span>
            <span data-pitch="high">▲ High</span>
            <strong data-pitch={pitchBand(hits[selected].pitchDelta)}>
              #{selected + 1} · {signedPitch(hits[selected].pitchDelta)}
            </strong>
          </footer>
        )}
      </div>
      {candidate && source && (
        <div className="pose-photo" aria-label="Radar reference">
          <div className="pose-photo-caption">
            <b>{selected + 1}</b>
            <strong>{candidate.label}</strong>
            <span>{candidate.frame}</span>
          </div>
          {id ? (
            <Reference
              sourceOnly
              id={id}
              records={source.table}
              index={candidate.index}
            />
          ) : (
            <div className="reference-preview">Reference unavailable</div>
          )}
        </div>
      )}
    </section>
  );
}
