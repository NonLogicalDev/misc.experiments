import { unavailableReason } from "../model/types";
import type { Artifact, Extension, Media } from "../model/types";

export type Preview =
  | { kind: "text" | "image" | "video" | "audio" | "ply" | "archive" }
  | { kind: "panel"; component: Extension };
type Factory = (port: string) => Preview;
const registry = new Map<string, Factory>();
const normalized = (type?: string) =>
  type?.split(";")[0].trim().toLowerCase() ?? "";

export function registerPreview(type: string, factory: Factory) {
  const key = normalized(type);
  const old = registry.get(key);
  registry.set(key, factory);
  return () => {
    if (registry.get(key) === factory) {
      if (old) registry.set(key, old);
      else registry.delete(key);
    }
  };
}

export const modelFormats: Record<string, string> = {
  "model/vnd.usdz+zip": "usdz",
  "model/vnd.usda": "usda",
  "model/vnd.spheredim.mesh+ply": "mesh-ply",
  "model/vnd.spheredim.points+ply": "points-ply",
  "model/vnd.spheredim.splat+ply": "gaussian-ply",
  "model/vnd.spheredim.splat+rad": "rad",
  "model/vnd.spheredim.splat+spz": "spz",
  "model/vnd.spheredim.splat": "splat",
  "application/vnd.spheredim.poses+json": "poses",
  "application/vnd.spheredim.track+json": "poses",
};
export function modelPreview(port: string, format: string): Preview {
  return {
    kind: "panel",
    component: {
      typedConfig: {
        "@type": "/spheredim.viewer.v1.ModelPanel",
        format,
        port,
        ...(format === "poses" ? { cameraPort: port } : {}),
      },
    },
  };
}
for (const [type, format] of Object.entries(modelFormats))
  registerPreview(type, (port) => modelPreview(port, format));
for (const kind of ["image", "video", "audio", "text"] as const)
  registerPreview(kind + "/*", () => ({ kind }));
registerPreview("application/json", () => ({ kind: "text" }));
registerPreview("application/zip", () => ({ kind: "archive" }));
registerPreview("model/ply", () => ({ kind: "ply" }));

export function previewFor(artifact: Artifact, port: string, hint?: Media) {
  if (unavailableReason(artifact)) return;
  const types = [
    artifact.contentType,
    hint?.contentType,
    artifact.mediaType,
    hint?.mediaType,
  ].map(normalized);
  for (const type of types) {
    const factory = registry.get(type);
    if (factory) return factory(port);
  }
  for (const type of types) {
    const factory = registry.get(type.split("/")[0] + "/*");
    if (factory) return factory(port);
    if (type.endsWith("+json")) return { kind: "text" } as Preview;
  }
  // Legacy projects used a generic binary type. Only inspect the header for ambiguous PLY.
  if (types.some((t) => t.endsWith("+zip")))
    return { kind: "archive" } as Preview;
  const ext = artifact.locations?.[0]?.split(".").pop()?.toLowerCase();
  if (ext === "usdz" || ext === "usda") return modelPreview(port, ext);
  if (ext === "rad" || ext === "spz" || ext === "splat")
    return modelPreview(port, ext);
  if (ext === "ply") return { kind: "ply" } as Preview;
  if (ext === "zip") return { kind: "archive" } as Preview;
  if (ext === "json") return { kind: "text" } as Preview;
}

export function plyFormat(header: string) {
  const fields = header.split("end_header", 1)[0];
  if (!/^ply\r?\n/.test(fields) || !header.includes("end_header"))
    throw Error("Invalid or incomplete PLY header");
  return ["f_dc_0", "opacity", "scale_0", "rot_0"].every((name) =>
    new RegExp("property\\s+\\w+\\s+" + name + "\\s").test(fields),
  )
    ? "gaussian-ply"
    : /^element\s+face\s+[1-9]\d*\s*$/m.test(fields)
      ? "mesh-ply"
      : "points-ply";
}

export function modelSourceKey(format?: string) {
  if (format === "usdz" || format === "usda") return "scene";
  return format === "points-ply"
    ? "points"
    : format === "mesh-ply"
      ? "mesh"
      : "splat";
}
