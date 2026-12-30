import { ArchiveBrowser } from "./ArchiveBrowser";
import { registerPreview } from "../../src/panels/previewRegistry";

export function registerMediaPreviews() {
  const remove: (() => void)[] = [];
  for (const kind of ["image", "video", "audio", "text"] as const)
    remove.push(registerPreview(kind + "/*", () => ({ kind })));
  for (const key of ["application/json", "*+json", ".json"])
    remove.push(registerPreview(key, () => ({ kind: "text" })));
  for (const key of ["application/zip", "*+zip", ".zip"])
    remove.push(registerPreview(key, () => ({ kind: "archive", Browser: ArchiveBrowser })));
  return () => remove.forEach((off) => off());
}
