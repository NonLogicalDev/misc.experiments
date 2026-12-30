import { Vector3 } from "three";
import { MIN_FOV, MAX_FOV } from "./touchLook";

export type CameraFrame = {
  position: number[];
  target: number[];
  up: number[];
  fov_degrees: number;
};
export type TrackSample = [ms: number, x: number, y: number, z: number,
  tx: number, ty: number, tz: number, fov: number];
export type CameraTrack = {
  schema: "spheredim-camera-track-v1";
  project: string;
  artifact: string;
  created: string;
  up: "Y" | "Z";
  aspect: number;
  frames: TrackSample[];
};

export const MAX_TIME = 120000;
export const INTERVAL = 50;

export function sampleFrame(time: number, camera: CameraFrame): TrackSample {
  const { position: p, target: t, fov_degrees: f } = camera;
  return [Math.round(time), ...[...p, ...t, f].map(n => Number(n.toFixed(6)))] as TrackSample;
}

// Retain the two endpoints of a stationary interval so a pause replays at its full length.
export function appendFrame(frames: TrackSample[], entry: TrackSample) {
  const last = frames.at(-1);
  const same = (other: TrackSample) => entry.every((v, i) => !i || v === other[i]);
  if (last && (entry[0] === last[0] ||
    (frames.length > 1 && same(last) && same(frames[frames.length - 2])))) {
    frames[frames.length - 1] = entry;
  } else frames.push(entry);
}

export function parseTrack(value: unknown, project: string): CameraTrack {
  const t = value as CameraTrack;
  if (!t || t.schema !== "spheredim-camera-track-v1" || t.project !== project ||
      typeof t.artifact !== "string" || !t.artifact || t.artifact.length > 512 ||
      !["Y", "Z"].includes(t.up) || !Number.isFinite(t.aspect) || t.aspect <= 0 ||
      typeof t.created !== "string" || !Number.isFinite(Date.parse(t.created)) ||
      !Array.isArray(t.frames) || t.frames.length < 2 ||
      t.frames.length > MAX_TIME / INTERVAL + 2)
    throw Error("Choose a camera track from this project.");
  let prev = -1;
  for (const f of t.frames) {
    if (!Array.isArray(f) || f.length !== 8 || !f.every(Number.isFinite) ||
        !Number.isInteger(f[0]) || f[0] <= prev || (prev < 0 && f[0] !== 0) ||
        f[0] > MAX_TIME || f[7] < MIN_FOV || f[7] > MAX_FOV ||
        f.slice(1, 7).some(n => Math.abs(n) > 1e9) ||
        Math.hypot(f[4]-f[1], f[5]-f[2], f[6]-f[3]) < 1e-8)
      throw Error("Invalid camera sample.");
    prev = f[0];
  }
  return t;
}

export function frameAt(track: CameraTrack, ms: number): CameraFrame {
  const { frames } = track;
  let lo = 0, hi = frames.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frames[mid][0] <= ms) lo = mid;
    else hi = mid;
  }
  const a = frames[lo], b = frames[hi];
  const t = Math.max(0, Math.min(1, (ms - a[0]) / (b[0] - a[0])));
  const eye = new Vector3().fromArray(a, 1).lerp(new Vector3().fromArray(b, 1), t);
  const target = new Vector3().fromArray(a, 4).lerp(new Vector3().fromArray(b, 4), t);
  if (target.distanceToSquared(eye) < 1e-14)
    target.copy(eye).add(new Vector3(a[4]-a[1], a[5]-a[2], a[6]-a[3]));
  return {
    position: eye.toArray(), target: target.toArray(),
    fov_degrees: a[7] + t * (b[7] - a[7]),
    up: track.up === "Z" ? [0, 0, 1] : [0, 1, 0],
  };
}

// Fragments stay in the browser. No upload or write to the reconstruction graph.
export async function trackFragment(track: CameraTrack) {
  const packed = new Blob([JSON.stringify(track)]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(packed).arrayBuffer());
  if (bytes.length > 24000) throw Error("This path is too long for a link. Save the JSON file instead.");
  return "#flight=" + btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/, "");
}

export async function readFragment(hash: string, project: string) {
  if (!hash.startsWith("#flight=") || hash.length > 32008) throw Error("Invalid track link.");
  const raw = atob(hash.slice(8).replaceAll("-","+").replaceAll("_","/"));
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  let text = "";
  const decoder = new TextDecoder();
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value, {stream:true});
    if (text.length > 512000) {
      await reader.cancel();
      throw Error("Track exceeds the size limit.");
    }
  }
  return parseTrack(JSON.parse(text + decoder.decode()), project);
}
