import type { ArchivePage, ArchiveRecord, CollectionRecord, TagRecord } from "./types";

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

export async function updateArchiveMetadata(
  id: string,
  payload: { title?: string; summary: string; tag_ids: string[]; tag_names: string[]; collection_ids: string[]; collection_names: string[] }
): Promise<ArchiveRecord> {
  const response = await fetch(`/api/archives/${encodeURIComponent(id)}/metadata`, {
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

export async function listCollections(): Promise<CollectionRecord[]> {
  const response = await fetch("/api/collections");
  return readJson(response);
}

export async function createCollection(name: string): Promise<CollectionRecord> {
  const response = await fetch("/api/collections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name })
  });
  return readJson(response);
}

export async function renameCollection(id: string, name: string): Promise<CollectionRecord> {
  const response = await fetch(`/api/collections/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name })
  });
  return readJson(response);
}

export async function deleteCollection(id: string): Promise<void> {
  const response = await fetch(`/api/collections/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!response.ok) {
    await readJson(response);
  }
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

export function uploadArchive(file: File, onProgress: (percent: number | null) => void): Promise<ArchiveRecord> {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    body.append("file", file);
    const request = new XMLHttpRequest();
    request.open("POST", "/api/archives");
    request.responseType = "json";
    request.upload.onprogress = (event) => {
      onProgress(event.lengthComputable ? Math.min(100, Math.round(event.loaded * 100 / event.total)) : null);
    };
    request.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    request.onabort = () => reject(new Error("Upload was cancelled."));
    request.onload = () => {
      if (request.status >= 200 && request.status < 300 && request.response) {
        resolve(request.response as ArchiveRecord);
      } else {
        reject(new Error(request.response?.error ?? `Request failed with ${request.status}`));
      }
    };
    request.send(body);
  });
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
