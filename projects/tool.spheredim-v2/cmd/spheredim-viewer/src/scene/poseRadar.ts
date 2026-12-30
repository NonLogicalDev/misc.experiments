import { recordedDirection } from "./orientation";
import type { Cloud, CameraTable } from "../../plugins/scene/pointLayers";

export type RadarView = {
  position: number[];
  target: number[];
  up: number[];
};
export type RadarPose = {
  index: number;
  lens: number;
  layer?: Cloud;
  trackId: string;
  trackStep?: number;
  label: string;
  frame: string;
  position: number[];
  direction: number[];
};

export function radarPoses(table: CameraTable, layer?: Cloud) {
  const tracks = new Map<number, { id: string; title: string; step: number }>();
  for (const path of table.paths)
    path.indices.forEach((i, step) => {
      if (!tracks.has(i))
        tracks.set(i, { id: path.id, title: path.title, step });
    });
  const poses: RadarPose[] = [];
  table.cameraPoses.forEach((sample, index) => {
    const track = tracks.get(index);
    const lenses = sample.cameraToWorld
      ? [sample.cameraToWorld]
      : sample.lenses;
    lenses?.forEach((matrix, lens) => {
      const direction = recordedDirection(sample, lens);
      if (!direction) return;
      const center = matrix.map((r) => r[3]);
      const position = center.every(Number.isFinite)
        ? center
        : table.positions[index];
      const model = sample.lensModels?.[lens];
      const label = [
        layer?.title ?? track?.title,
        lenses.length > 1 && (model?.title || model?.id || `Lens ${lens + 1}`),
      ]
        .filter(Boolean)
        .join(" · ");
      poses.push({
        index,
        lens,
        layer,
        position,
        direction,
        trackId: track?.id ?? "",
        trackStep: track?.step,
        label: label || sample.name || "Camera",
        frame:
          sample.sourceFrame != null
            ? `Frame ${sample.sourceFrame}`
            : `Pose ${index + 1}`,
      });
    });
  });
  return poses;
}

const dot = (a: number[], b: number[]) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: number[], b: number[]) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
function unit(v: number[]) {
  const length = Math.hypot(...v);
  return length > 1e-9 ? v.map((x) => x / length) : undefined;
}

export const pitchTolerance = 5;
export function pitchBand(degrees: number) {
  return Math.abs(degrees) <= pitchTolerance + 1e-9
    ? "aligned"
    : degrees > 0 ? "high" : "low";
}

export type RadarHit = {
  pose: RadarPose;
  distance: number;
  angle: number;
  score: number;
  x: number;
  y: number;
  heading?: number;
  pitchDelta: number;
};

export function rankPoses(poses: RadarPose[], view: RadarView, limit = 8) {
  const forward = unit(view.target.map((v, i) => v - view.position[i]));
  if (!forward || limit < 1) return [];
  const up = unit(view.up);
  if (!up) return [];
  const right = unit(cross(forward, up)) ?? [1, 0, 0];
  const ahead = cross(up, right);
  // Pitch is relative to the current view, independent of height and yaw.
  const elevation = (d: number[]) =>
    Math.asin(Math.max(-1, Math.min(1, dot(d, up)))) * 180 / Math.PI;
  const pitch = elevation(forward);
  const best: RadarHit[] = [];
  for (const pose of poses) {
    const dx = pose.position[0] - view.position[0];
    const dy = pose.position[1] - view.position[1];
    const dz = pose.position[2] - view.position[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    const cutoff = best[limit - 1]?.score ?? Infinity;
    if (d2 >= cutoff) continue;
    const angle =
      (Math.acos(Math.min(1, Math.max(-1, dot(forward, pose.direction)))) *
        180) /
      Math.PI;
    // A 45° mismatch carries the same squared cost as one metre of travel.
    const score = d2 + (angle / 45) ** 2;
    if (score >= cutoff) continue;
    const location = [dx, dy, dz];
    const east = dot(pose.direction, right);
    const north = dot(pose.direction, ahead);
    const hit = {
      pose,
      angle,
      score,
      distance: Math.sqrt(d2),
      x: dot(location, right),
      y: -dot(location, ahead),
      pitchDelta: elevation(pose.direction) - pitch,
      heading:
        Math.hypot(east, north) < 1e-5
          ? undefined
          : (Math.atan2(east, north) * 180) / Math.PI,
    };
    const at = best.findIndex((other) => score < other.score);
    best.splice(at < 0 ? best.length : at, 0, hit);
    if (best.length > limit) best.pop();
  }
  return best;
}

// Keep each camera's true map location. Displace only overlapping labels,
// joining them back to their anchors in the same 160-unit SVG coordinate space.
export function radarMarkers(hits: RadarHit[], radius: number) {
  const used = [{ x: 0, y: 0 }];
  return hits.map((hit) => {
    const x = (66 * hit.x) / radius,
      y = (66 * hit.y) / radius;
    let label = { x, y };
    outer: for (let r = 0; r <= 138; r += 4) {
      for (let i = 0; i < 32; i++) {
        const theta = (i * Math.PI) / 16;
        const point = {
          x: x + r * Math.cos(theta),
          y: y + r * Math.sin(theta),
        };
        if (Math.hypot(point.x, point.y) > 66) continue;
        if (used.every((p) => Math.hypot(p.x - point.x, p.y - point.y) >= 24)) {
          label = point;
          break outer;
        }
      }
    }
    used.push(label);
    return { x, y, label };
  });
}
