import { resourceParts, resourcePrefix } from "./resources";
import type { Attempt, Project } from "../model/types";
export const projectBase =
  typeof location === "undefined"
    ? ""
    : (location.pathname.match(/^\/projects\/[\w.-]+(?=\/)/)?.[0] ?? "");
export type CatalogEntry = { id: string; title: string; url: string };
export async function readCatalog(signal?: AbortSignal) {
  const entries = await getJson<CatalogEntry[]>("/api/projects", signal);
  if (!Array.isArray(entries) || entries.some((p) => typeof p?.id !== "string" ||
    !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}$/.test(p.id) ||
    (p.title != null && typeof p.title !== "string")))
    throw Error("Invalid project catalog");
  return entries;
}
export const referenceUrl = (id: string, index: number) =>
  projectBase + "/api/references/" + encodeURIComponent(id) + "/" + index;
const getJson = async <T>(url: string, signal?: AbortSignal): Promise<T> => {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw Error(`${url}: ${response.status}`);
  return response.json();
};

export const readProject = (signal?: AbortSignal) =>
  getJson<Project>(projectBase + "/api/project", signal);
export const readAttempts = (signal?: AbortSignal) =>
  getJson<Attempt[]>(projectBase + "/api/attempts", signal);
export const readArtifactServers = (signal?: AbortSignal) =>
  getJson<string[]>("/api/artifact-servers", signal);

// Resource URLs stay stable when the viewer switches projects.
export function resourceUrl(path: string, query?: URLSearchParams | Record<string, string>) {
  const endpoint = "/api/resources/" + resourceParts(path).map(encodeURIComponent).join("/");
  const params = new URLSearchParams(query);
  return params.size ? endpoint + "?" + params : endpoint;
}
export const assetUrl = (id: string) =>
  projectBase + "/api/assets/" + encodeURIComponent(id);
export const logUrl = (id: string) =>
  projectBase + "/api/logs/" + encodeURIComponent(id);

export async function readAsset(id: string, signal?: AbortSignal) {
  const response = await fetch(assetUrl(id), {
    signal,
  });
  if (!response.ok) throw Error(`Asset ${id}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

export type ArtifactLocation = { machine: string; path: string };
export async function readArtifactLocation(
  id: string,
  signal?: AbortSignal,
): Promise<ArtifactLocation> {
  const location = await getJson<ArtifactLocation>(
    `${projectBase}/api/locations/${encodeURIComponent(id)}`,
    signal,
  );
  if (
    typeof location?.machine !== "string" ||
    !location.machine.trim() ||
    typeof location.path !== "string" ||
    !location.path.trim()
  )
    throw new Error("Invalid artifact location");
  return location;
}

export type ArtifactImpact = {
  bytes: number;
  blockers?: string[];
  checkpoints?: string[];
  tabs?: string[];
  graphs?: string[];
  attempts?: string[];
  missing?: string[];
};
export const readImpact = (id: string, signal: AbortSignal) =>
  getJson<ArtifactImpact>(
    projectBase + "/api/impact/" + encodeURIComponent(id),
    signal,
  );

// Discover a provider's viewer type without transferring the artifact body.
export async function inspectResource(path: string, signal?: AbortSignal) {
  const response = await fetch(resourceUrl(path), { method: "HEAD", signal, cache: "no-store" });
  if (!response.ok) throw Error("Resource metadata · HTTP " + response.status);
  return {
    id: resourcePrefix + path,
    locations: [path],
    artifactType: response.headers.get("X-SphereDim-Artifact-Type") ?? undefined,
    mediaType: response.headers.get("Content-Type") ?? undefined,
    sizeBytes: response.headers.get("Content-Length") ?? undefined,
  };
}
