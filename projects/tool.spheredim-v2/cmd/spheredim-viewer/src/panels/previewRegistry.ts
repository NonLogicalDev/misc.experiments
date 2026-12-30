import { unavailableReason } from "../model/types";
import type { Artifact, Attempt, Extension, Media, Project } from "../model/types";
import type { ComponentType, ReactNode } from "react";
import type { LayerSpec, BoundLayer } from "../../plugins/scene/layers";

export type Preview =
  | { kind: "text" | "image" | "video" | "audio" | "ply" }
  | { kind: "archive"; Browser?: ComponentType<{ artifact: Artifact }> }
  | { kind: "panel"; component: Extension };
type Factory = (port: string) => Preview;
const registry = new Map<string, Factory[]>();
const artifactViewers = new Map<string, Factory>();
const normalized = (type?: string) =>
  type?.split(";")[0].trim().toLowerCase() ?? "";

/** Register an exact, case-sensitive reverse DNS namespace and type name. */
export function registerArtifactViewer(type: string, factory: Factory) {
  const [namespace, name, ...extra] = type.split("/");
  const labels = namespace.split(".");
  if (
    extra.length ||
    namespace.length > 253 ||
    labels.length < 2 ||
    labels.some((s) => !/^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) ||
    !name ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
  ) throw Error("Invalid artifact type: " + type);
  if (artifactViewers.has(type))
    throw Error("Artifact viewer already registered for " + type);
  const entry: Factory = (port) => factory(port);
  artifactViewers.set(type, entry);
  return () => {
    if (artifactViewers.get(type) === entry) artifactViewers.delete(type);
  };
}

// Existing graphs carry the same identity in contentType. Never normalize it as MIME.
function artifactTypes(artifact?: Media, hint?: Media) {
  return [
    artifact?.artifactType,
    hint?.artifactType,
    artifact?.contentType,
    hint?.contentType,
  ];
}

const namespace = "io.github.nonlogicaldev.spheredim.v1/";
export const modelArtifactFormats: Record<string, string> = {
  [namespace + "CameraPoses"]: "poses",
  [namespace + "PointCloud"]: "points-ply",
  [namespace + "Mesh"]: "mesh-ply",
  [namespace + "GaussianSplat"]: "rad",
};
const sceneArtifactTypes = new Map([
  ["usda", namespace + "UsdStage"],
  ["usdz", namespace + "UsdPackage"],
]);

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
  attempts?: Attempt[];
  project: Project;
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
  LayerControls?: ComponentType<LayoutProps>;
  SaveLayout?: ComponentType<LayoutProps>;
  Open?: ComponentType<{ project: string; id: string }>;
};
const scenes = new Map<string, SceneFormat>();
export const sceneFormats: ReadonlyMap<string, SceneFormat> = scenes;
export function registerSceneFormat(format: string, adapter: SceneFormat) {
  const previous = scenes.get(format);
  const preview = (port: string) => modelPreview(port, format);
  const type = sceneArtifactTypes.get(format);
  const offType = type ? registerArtifactViewer(type, preview) : undefined;
  scenes.set(format, adapter);
  const offMime = registerPreview(adapter.mime, preview);
  const offFile = registerPreview("." + format, preview);
  return () => {
    offType?.();
    offFile();
    offMime();
    if (scenes.get(format) !== adapter) return;
    if (previous) scenes.set(format, previous);
    else scenes.delete(format);
  };
}

export function registeredModelFormats(): Record<string, string> {
  const formats = { ...modelFormats, ...modelArtifactFormats };
  for (const [format, adapter] of scenes) {
    formats[adapter.mime] = format;
    const type = sceneArtifactTypes.get(format);
    if (type) formats[type] = format;
  }
  return formats;
}

export function modelFormatFor(
  artifact?: Media,
  hint?: Media,
  formats = registeredModelFormats(),
) {
  for (const type of artifactTypes(artifact, hint)) {
    if (typeof type !== "string") continue;
    if (type.startsWith(namespace) && Object.hasOwn(formats, type))
      return formats[type];
    if (artifactViewers.has(type)) return;
  }
  for (const raw of [
    hint?.contentType,
    artifact?.contentType,
    hint?.mediaType,
    artifact?.mediaType,
  ]) {
    const mime = normalized(raw);
    if (Object.hasOwn(formats, mime)) return formats[mime];
  }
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
  for (const type of artifactTypes(artifact, hint)) {
    const factory = type && artifactViewers.get(type);
    if (factory) return factory(port);
  }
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
