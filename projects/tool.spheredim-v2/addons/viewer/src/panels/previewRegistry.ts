import { unavailableReason } from "../model/types";
import type { Artifact, Extension, Media, Project } from "../model/types";
import type { ComponentType, ReactNode } from "react";
import type { LayerSpec, BoundLayer } from "../../plugins/scene/layers";

export type Preview =
  | { kind: "text" | "image" | "video" | "audio" | "ply" | "archive" }
  | { kind: "panel"; component: Extension };
type Factory = (port: string) => Preview;
const registry = new Map<string, Factory[]>();
const normalized = (type?: string) =>
  type?.split(";")[0].trim().toLowerCase() ?? "";

/** Match an exact MIME type, a family (image/*), a suffix (*+json), or a file extension (.rad). */
export function registerPreview(type: string, factory: Factory) {
  const key = normalized(type);
  const entries = registry.get(key) ?? [];
  const entry: Factory = (port) => factory(port);
  entries.push(entry);
  registry.set(key, entries);
  return () => {
    const index = entries.indexOf(entry);
    if (index < 0) return;
    entries.splice(index, 1);
    if (!entries.length) registry.delete(key);
  };
}

export const modelFormats: Record<string, string> = {
  "model/vnd.spheredim.mesh+ply": "mesh-ply",
  "model/vnd.spheredim.points+ply": "points-ply",
  "model/vnd.spheredim.splat+ply": "gaussian-ply",
  "model/vnd.spheredim.splat+rad": "rad",
  "model/vnd.spheredim.splat+spz": "spz",
  "model/vnd.spheredim.splat": "splat",
  "application/vnd.spheredim.poses+json": "poses",
  "application/vnd.spheredim.track+json": "poses",
};

// Package readers supply geometry. A layout document binds other artifacts
// to named layers and can contribute a control to export the current layout.
export type LayoutProps = {
  layers: BoundLayer[];
  settings: { hidden: string[]; size?: number };
};
type SceneFormat = {
  mime: string;
  sourceName: string;
  Document?: ComponentType<{
    id: string;
    port: string;
    cameraPort?: string;
    children: (layers: LayerSpec[]) => ReactNode;
  }>;
  inputs?: (project: Project, id: string) => Record<string, string> | undefined;
  SaveLayout?: ComponentType<LayoutProps>;
  Open?: ComponentType<{ project: string; id: string }>;
};
const scenes = new Map<string, SceneFormat>();
export const sceneFormats: ReadonlyMap<string, SceneFormat> = scenes;
export function registerSceneFormat(format: string, adapter: SceneFormat) {
  const previous = scenes.get(format);
  scenes.set(format, adapter);
  const preview = (port: string) => modelPreview(port, format);
  const offMime = registerPreview(adapter.mime, preview);
  const offFile = registerPreview("." + format, preview);
  return () => {
    offFile();
    offMime();
    if (scenes.get(format) !== adapter) return;
    if (previous) scenes.set(format, previous);
    else scenes.delete(format);
  };
}

export function registeredModelFormats(): Record<string, string> {
  if (!scenes.size) return modelFormats;
  const formats = { ...modelFormats };
  for (const [format, adapter] of scenes) formats[adapter.mime] = format;
  return formats;
}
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

export function previewFor(artifact: Artifact, port: string, hint?: Media) {
  if (unavailableReason(artifact)) return;
  const types = [
    artifact.contentType,
    hint?.contentType,
    artifact.mediaType,
    hint?.mediaType,
  ]
    .map(normalized)
    .filter(Boolean);
  for (const type of types) {
    const factory = registry.get(type)?.at(-1);
    if (factory) return factory(port);
  }
  for (const type of types) {
    const factory = registry.get(type.split("/")[0] + "/*")?.at(-1);
    if (factory) return factory(port);
    const suffix = type.lastIndexOf("+");
    if (suffix < 0) continue;
    const fallback = registry.get("*" + type.slice(suffix))?.at(-1);
    if (fallback) return fallback(port);
  }
  // Some legacy projects only recorded a generic binary type.
  const ext = artifact.locations?.[0]?.match(/\.[^./]+$/)?.[0];
  if (ext) return registry.get(ext.toLowerCase())?.at(-1)?.(port);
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
  if (format && scenes.has(format)) return "scene";
  return format === "points-ply"
    ? "points"
    : format === "mesh-ply"
      ? "mesh"
      : "splat";
}
