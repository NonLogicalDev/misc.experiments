import { unavailableReason, type Artifact, type Project } from "../../src/model/types";
import { resourceUrl, unary } from "../../src/client/api";
import { resourceParts, resourcePrefix } from "../../src/client/resources";
import { fileService } from "./archive";

export type ResourceEntry = {
  path: string;
  name: string;
  directory: boolean;
  size?: number;
  contentType?: string;
  artifactType?: string;
  local?: Artifact;
};

type ResourceInfo = { directory?: boolean; bytes?: string; contentType?: string; artifactType?: string };
type Child = { name: string; directory?: boolean; contentType?: string };

// Paths in both FileService requests and responses are relative to the mount.
// A published root may itself contain slashes, without any parent directory.
export async function listResources(
  id: string, prefix: string | undefined, directory: string, signal: AbortSignal,
): Promise<ResourceEntry[]> {
  if (id.includes("/")) throw Error("Expected a provider name");
  const mount = id + "/" + (prefix ? prefix + "/" : "");
  const url = resourceUrl(mount + "rpc/" + fileService + (directory ? "/ListDirectory" : "/ListResources"));
  const entries: ResourceEntry[] = [];
  if (directory) {
    resourceParts(id + "/" + directory);
    const out = await unary<{ children?: Child[] }>(url, { path: directory }, signal);
    for (const { name, directory: folder, contentType } of out.children ?? []) {
      if (typeof name !== "string" || name.includes("/")) throw Error("Expected a single file name");
      const path = directory + "/" + name;
      resourceParts(id + "/" + path);
      entries.push({ path, name, directory: folder ?? false, contentType });
    }
  } else {
    const out = await unary<{ resources?: Record<string, ResourceInfo> }>(url, {}, signal);
    for (const [path, info] of Object.entries(out.resources ?? {})) {
      resourceParts(id + "/" + path);
      const size = Number(info.bytes);
      entries.push({
        path, name: path, directory: info.directory ?? false,
        size: Number.isSafeInteger(size) && size >= 0 ? size : undefined,
        contentType: info.contentType, artifactType: info.artifactType,
      });
    }
  }
  return entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
}

// An artifact can have a local copy, one or more provider locations, or both.
export function projectFiles(project: Project): ResourceEntry[] {
  const files: ResourceEntry[] = [];
  for (const artifact of project.artifacts ?? []) {
    if (unavailableReason(artifact)) continue;
    const path = artifact.locations?.find(loc => loc && !loc.startsWith(resourcePrefix));
    if (path) files.push({
      path, name: path, local: artifact, directory: false,
      size: artifact.sizeBytes == null ? undefined : Number(artifact.sizeBytes),
    });
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

export function projectFilter(project: Project, mount: string) {
  const root = resourcePrefix + mount + "/";
  const paths = new Set<string>();
  const parents = new Set<string>();
  for (const artifact of project.artifacts ?? []) {
    if (unavailableReason(artifact)) continue;
    for (const uri of artifact.locations ?? []) {
      if (!uri.startsWith(root)) continue;
      const path = uri.slice(root.length);
      paths.add(path);
      for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1))
        parents.add(path.slice(0, i));
    }
  }
  return ({ path, directory }: ResourceEntry) => {
    if (directory && parents.has(path)) return true;
    // Publishing a directory as the artifact includes the files below it.
    if (paths.has(path)) return true;
    for (let i = path.lastIndexOf("/"); i > 0; i = path.lastIndexOf("/", i - 1))
      if (paths.has(path.slice(0, i))) return true;
    return false;
  };
}
