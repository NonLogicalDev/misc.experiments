import { resourceParts, resourcePrefix } from "./resources";
import type { Attempt, Project } from "../model/types";
export const projectBase =
  typeof location === "undefined"
    ? ""
    : (location.pathname.match(/^\/projects\/[\w.-]+(?=\/)/)?.[0] ?? "");
export type CatalogEntry = { id: string; title: string; url: string };
export async function readCatalog(signal?: AbortSignal) {
  const out = await projectRead<{ projects?: CatalogEntry[] }, CatalogEntry[]>(
    "ListProjects", {}, "/api/projects", signal, "",
  );
  const entries = Array.isArray(out) ? out : out.projects ?? [];
  if (!Array.isArray(entries) || entries.some((p) => typeof p?.id !== "string" ||
    !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}$/.test(p.id) ||
    (p.title != null && typeof p.title !== "string")))
    throw Error("Invalid project catalog");
  return entries;
}
export const referenceUrl = (id: string, index: number) =>
  projectBase + "/api/references/" + encodeURIComponent(id) + "/" + index;
// Connect unary calls use the ProtoJSON representation in the browser.
export async function unary<T>(url: string, input: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method: "POST", signal, cache: "no-store",
    headers: { "Content-Type": "application/json", "Connect-Protocol-Version": "1" },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new CallError(response.status, url);
  return response.json();
}

export class CallError extends Error {
  constructor(readonly status: number, url: string) { super(`${url}: ${status}`); }
}

// An older server may still serve the user's existing project links.
async function projectRead<T, Legacy = T>(
  method: string, input: object, legacyUrl: string, signal?: AbortSignal,
  base = projectBase, service = "ProjectService",
): Promise<T | Legacy> {
  try {
    return await unary<T>(`${base}/api/rpc/spheredim.rpc.v1.${service}/${method}`, input, signal);
  } catch (error) {
    if (!(error instanceof CallError) || ![404,405].includes(error.status)) throw error;
    const response = await fetch(legacyUrl, { signal, cache: "no-store" });
    if (!response.ok) throw new CallError(response.status, legacyUrl);
    return response.json();
  }
}

export async function readProject(signal?: AbortSignal) {
  const result = await projectRead<{ project: Project }, Project>(
    "GetProject", {}, projectBase + "/api/project", signal,
  );
  return "project" in result ? result.project : result;
}

type Receipt = {
  state: {
    origin?: { graph?: { id?: string; revision?: string }; nodeId?: string; attemptId?: string };
    status?: string; phase?: string; workerId?: string; observedAt?: string; startedAt?: string; sequence?: string;
    progress?: { done?: string; total?: string; unit?: string };
    outputs?: Attempt["outputs"];
  };
  inputs?: Attempt["inputs"]; error?: string; checkpointId?: string; exitCode?: number;
};

export async function readAttempts(signal?: AbortSignal): Promise<Attempt[]> {
  const result = await projectRead<{ attempts?: Receipt[] }, Attempt[]>(
    "ListAttempts", {}, projectBase + "/api/attempts", signal,
  );
  if (Array.isArray(result)) return result;
  return (result.attempts ?? []).flatMap(({ state, inputs, error, checkpointId, exitCode }) => {
    const origin = state.origin;
    if (!origin?.attemptId) return [];
    return [{
      id: origin.attemptId, node_id: origin.nodeId ?? "",
      graph_id: origin.graph?.id ?? "", revision: origin.graph?.revision ?? "",
      status: state.status ?? "", phase: state.phase, worker: state.workerId,
      // Older workers wrote one running receipt before starting the command.
      started_at: state.startedAt ?? (state.status === "running" && state.sequence === "1" ? state.observedAt : undefined),
      progress: state.progress, outputs: state.outputs, updated_at: state.observedAt,
      checkpoint_id: checkpointId, exit_code: exitCode, inputs, error,
    }];
  });
}

export type ArtifactImplementation = {
  name: string;
  prefix?: string;
  services?: string[];
  operations?: string[];
  defaultReader?: boolean;
};
export type ArtifactServer = {
  id: string;
  description?: string;
  endpoint?: string;
  renewedAt?: string;
  expiresAt?: string;
  implementations?: ArtifactImplementation[];
};

export async function readArtifactRegistry(signal?: AbortSignal): Promise<ArtifactServer[]> {
  const out = await projectRead<{ names?: string[]; servers?: ArtifactServer[] }, string[]>(
    "List", {}, "/api/artifact-servers", signal, "", "ArtifactRegistry",
  );
  if (!Array.isArray(out) && out.servers) return out.servers;
  return (Array.isArray(out) ? out : out.names ?? []).map((id) => ({ id }));
}

export async function readArtifactServers(signal?: AbortSignal) {
  return (await readArtifactRegistry(signal)).map((server) => server.id);
}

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

export type ArtifactLocation = { machine: string; path: string } | { resource: string };
export async function readArtifactLocation(
  id: string,
  signal?: AbortSignal,
): Promise<ArtifactLocation> {
  const location = await projectRead<ArtifactLocation>(
    "GetLocation", { id },
    `${projectBase}/api/locations/${encodeURIComponent(id)}`,
    signal,
  );
  if (location && "resource" in location && location.resource) {
    if (!location.resource.startsWith(resourcePrefix)) throw Error("Invalid resource location");
    resourceParts(location.resource.slice(resourcePrefix.length));
    return { resource: location.resource };
  }
  if (
    !location || !("machine" in location) ||
    typeof location.machine !== "string" ||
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
export async function readImpact(id: string, signal: AbortSignal): Promise<ArtifactImpact> {
  const result = await projectRead<Omit<ArtifactImpact, "bytes"> & { bytes?: string | number }>(
    "GetImpact", { id }, projectBase + "/api/impact/" + encodeURIComponent(id), signal,
  );
  return { ...result, bytes: Number(result.bytes ?? 0) };
}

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
