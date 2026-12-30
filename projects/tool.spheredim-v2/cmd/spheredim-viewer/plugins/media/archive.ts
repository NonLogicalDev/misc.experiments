import { readArtifactRegistry, resourceUrl, unary } from "../../src/client/api";
import { resourceParts, resourcePrefix } from "../../src/client/resources";

export const fileService = "spheredim.files.v1.FileService";
type Member = { name: string; bytes?: string; href?: string };
export type ArchiveEntry = { name: string; size: number; url?: string };

export async function inspectArchive(uri: string, signal: AbortSignal) {
  const resource = uri.slice(resourcePrefix.length);
  const [id, ...parts] = resourceParts(resource);
  const registry = await readArtifactRegistry(signal);
  const server = registry.find(s => s.id === id);
  if (!server) throw Error("Artifact server not registered: " + id);
  const key = parts.join("/");
  const mount = server.implementations?.filter(impl =>
    impl.services?.includes(fileService) && (!impl.prefix || key.startsWith(impl.prefix + "/")),
  ).sort((a, b) => (b.prefix?.length ?? 0) - (a.prefix?.length ?? 0))[0];
  if (!mount) return;
  const prefix = mount.prefix ? mount.prefix + "/" : "";
  const endpoint = resourceUrl(id + "/" + prefix + "rpc/" + fileService + "/Inspect");
  const out = await unary<{ members?: Member[] }>(endpoint, { path: key.slice(prefix.length) }, signal);
  // Build a same-resource URL. Never navigate to an arbitrary href from an archive.
  return (out.members ?? []).map(({ name, bytes, href }): ArchiveEntry => ({
    name, size: Number(bytes),
    url: href ? resourceUrl(resource + "/member", { name }) : undefined,
  })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function readMemberText(entry: ArchiveEntry, signal: AbortSignal) {
  const limit = 65536;
  if (!entry.url) throw Error("Member unavailable");
  if (!entry.size) return "Empty file";
  const response = await fetch(entry.url, { signal, headers: { Range: "bytes=0-" + (limit - 1) } });
  if (response.status !== 206) {
    await response.body?.cancel();
    throw Error("Partial read failed (HTTP " + response.status + ")");
  }
  const text = await response.text();
  if (entry.size > limit) return text + "\n… preview truncated";
  if (/\.json$/i.test(entry.name)) {
    try { return JSON.stringify(JSON.parse(text), null, 2); } catch {}
  }
  return text;
}
