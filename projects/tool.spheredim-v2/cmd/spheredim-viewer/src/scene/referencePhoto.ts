import { referenceUrl, resourceUrl } from "../client/api";
import { resourcePrefix, validateResourceURI } from "../client/resources";
import type { Artifact } from "../model/types";

// A standalone track can name a file or a member of an archive per pose.
// Only use the project reference endpoint for tracks without that binding.
export type ReferencePhoto = { resource: string; member?: string };

export function referencePhotoUrl(
  track: string,
  index: number,
  photo?: ReferencePhoto,
  artifacts: Artifact[] = [],
): string | undefined {
  if (photo !== undefined) {
    if (typeof photo?.resource !== "string") return;
    try {
      validateResourceURI(photo.resource);
      const path = photo.resource.slice(resourcePrefix.length);
      if (photo.member === undefined) return resourceUrl(path);
      if (typeof photo.member !== "string" || /[\\\x00-\x1f]/.test(photo.member) ||
          photo.member.split("/").some((part) => !part || part === "." || part === "..")) return;
      return resourceUrl(path + "/member", { name: photo.member });
    } catch {
      return;
    }
  }

  if (!track.startsWith(resourcePrefix)) return referenceUrl(track, index);
  const matches = artifacts.filter((item) => item.locations?.includes(track));
  if (matches.length === 1) return referenceUrl(matches[0].id, index);
}
