import type { Attempt, Project } from "../model/types";
const getJson = async <T>(url: string, signal?: AbortSignal): Promise<T> => {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw Error(`${url}: ${response.status}`);
  return response.json();
};

export const readProject = (signal?: AbortSignal) =>
  getJson<Project>("/api/project", signal);
export const readAttempts = (signal?: AbortSignal) =>
  getJson<Attempt[]>("/api/attempts", signal);
export const assetUrl = (id: string) => "/api/assets/" + encodeURIComponent(id);
export const logUrl = (id: string) => "/api/logs/" + encodeURIComponent(id);

export async function readAsset(id: string, signal?: AbortSignal) {
  const response = await fetch(assetUrl(id), {
    signal,
  });
  if (!response.ok) throw Error(`Asset ${id}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
