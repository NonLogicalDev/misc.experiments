import type { ArchivePage, ArchiveRecord, TagRecord } from "./types";

export async function listArchives(): Promise<ArchiveRecord[]> {
  const response = await fetch("/api/archives");
  return readJson(response);
}

export async function getArchive(id: string): Promise<ArchiveRecord> {
  const response = await fetch(`/api/archives/${id}`);
  return readJson(response);
}

export async function listArchivePages(id: string): Promise<ArchivePage[]> {
  const response = await fetch(`/api/archives/${id}/pages`);
  return readJson(response);
}

export async function updateArchiveTags(
  id: string,
  payload: { tag_ids: string[]; tag_names?: string[] }
): Promise<ArchiveRecord> {
  const response = await fetch(`/api/archives/${id}/tags`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  return readJson(response);
}

export async function listTags(): Promise<TagRecord[]> {
  const response = await fetch("/api/tags");
  return readJson(response);
}

export async function createTag(name: string): Promise<TagRecord> {
  const response = await fetch("/api/tags", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name })
  });
  return readJson(response);
}

export async function deleteTag(id: string): Promise<void> {
  const response = await fetch(`/api/tags/${id}`, {
    method: "DELETE"
  });
  if (!response.ok) {
    await readJson(response);
  }
}

export async function uploadArchive(file: File): Promise<ArchiveRecord> {
  const body = new FormData();
  body.append("file", file);

  const response = await fetch("/api/archives", {
    method: "POST",
    body
  });
  return readJson(response);
}

export async function deleteArchive(id: string): Promise<void> {
  const response = await fetch(`/api/archives/${id}`, {
    method: "DELETE"
  });
  if (!response.ok) {
    await readJson(response);
  }
}

async function readJson<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? `Request failed with ${response.status}`);
  }
  return payload as T;
}
