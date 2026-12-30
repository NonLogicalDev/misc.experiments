// The viewer can mount a local directory with --viewer thumbnails=PATH.
// Keep project data and original media out of the picker request.
export async function readThumbnails(signal?: AbortSignal): Promise<Record<string, string>> {
  const images: Record<string, string> = Object.create(null);
  const base = "/viewers/thumbnails/";
  const response = await fetch(base + "manifest.json", { signal, cache: "no-cache" });
  if (!response.ok) return images;
  const manifest = await response.json();
  for (const [id, file] of Object.entries(manifest ?? {})) {
    if (typeof file === "string" && /^[\w-][\w.-]*\.(?:jpe?g|webp|png)$/i.test(file)) {
      images[id] = base + file;
    }
  }
  return images;
}
