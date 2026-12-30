import { MIN_FOV, MAX_FOV } from "../scene/touchLook";
import { modelSourceKey } from "./previewRegistry";

/** Old links without a playhead open as free views. */
export function cameraFromURL(query: string) {
  const params = new URLSearchParams(query);
  const fields = params.get("camera")?.split(",");
  if (fields?.length !== 7 || fields.some((x) => !x.trim())) return;
  const values = fields.map(Number);
  const fov = values[6];
  if (!values.every(Number.isFinite) || fov < MIN_FOV || fov > MAX_FOV) return;
  const position = values.slice(0, 3);
  const target = values.slice(3, 6);
  const direction = target.map((v, i) => v - position[i]);
  if (Math.hypot(...direction) < 1e-8) return;
  const pose = params.get("pose");
  const index = pose && /^\d{1,9}$/.test(pose) ? Number(pose) : undefined;
  const lens = params.get("lens");
  return {
    position,
    target,
    direction,
    fov,
    index,
    trackId: params.get("track") ?? undefined,
    follow: index !== undefined && params.has("follow"),
    continuous: !params.has("follow") || params.get("follow") === "snap",
    lens: lens && /^\d{1,4}$/.test(lens) ? Number(lens) : undefined,
    up: params.get("up") === "Y" ? ("Y" as const) : ("Z" as const),
  };
}

type Source = {
  artifact: string;
  format: string;
  checkpoint?: string;
  layer?: string;
  selectable: boolean;
  index?: number;
  follow: boolean;
};

export function cameraURL(
  href: string,
  camera: Record<string, unknown>,
  source?: Source | Pick<Source, "index" | "follow">,
  compact = false,
) {
  const url = new URL(href);
  if (url.hash.startsWith("#flight=")) url.hash = "";
  const params = url.searchParams;
  if (source) {
    // The graph selection can be newer than the result on screen.
    if ("selectable" in source && source.selectable) {
      params.set(
        modelSourceKey(source.format),
        source.layer ?? source.artifact,
      );
      if (!source.layer && !params.has("node") && !params.has("asset")) {
        if (compact || !source.checkpoint) params.delete("checkpoint");
        else params.set("checkpoint", source.checkpoint);
      }
    }
    for (const key of ["pose", "track", "follow", "lens"]) params.delete(key);
    if (source.index !== undefined) {
      if (source.index || source.follow)
        params.set("pose", String(source.index));
      if (typeof camera.track_id === "string")
        params.set("track", camera.track_id);
      if (source.follow)
        params.set("follow", camera.follow_orientation ? "snap" : "1");
      if (typeof camera.lens === "number")
        params.set("lens", String(camera.lens));
    }
  }
  const { position, target, fov_degrees, up } = camera;
  if (
    Array.isArray(position) &&
    Array.isArray(target) &&
    typeof fov_degrees === "number"
  ) {
    const values = [...position, ...target, fov_degrees];
    const rounded = values.map((v) => Number(v.toFixed(6)));
    const collapsed = rounded.slice(0, 3).every((v, i) => v === rounded[i + 3]);
    params.set("camera", (compact && !collapsed ? rounded : values).join(","));
    if (Array.isArray(up) && up[1] === 1) url.searchParams.set("up", "Y");
    else url.searchParams.delete("up");
  }
  return compact ? url.href.replaceAll("%2C", ",") : url.href;
}

// Chrome can snapshot history before pagehide. Tab-local storage lets us
// capture even a gesture that is still in progress when reload starts.
export function initialCamera(
  href: string,
  key: string,
  storage: Pick<Storage, "getItem"> | undefined,
) {
  const url = new URL(href);
  try {
    const saved = JSON.parse(
      storage?.getItem("spheredim.view." + key) ?? "null",
    );
    if (saved?.href === href && typeof saved.query === "string") {
      const view = cameraFromURL(saved.query);
      if (view) return view;
    }
  } catch {
    /* Storage may be disabled. */
  }
  return cameraFromURL(url.search);
}

export function reloadCamera(key: string) {
  const [entry] = performance.getEntriesByType(
    "navigation",
  ) as PerformanceNavigationTiming[];
  if (entry?.type === "reload") {
    try {
      return initialCamera(location.href, key, sessionStorage);
    } catch {
      /* Private browsing can block access. */
    }
  }
  return cameraFromURL(location.search);
}

export function rememberCamera(
  key: string,
  camera: Record<string, unknown>,
  index: number,
  follow: boolean,
) {
  const href = location.href;
  const query = new URL(cameraURL(href, camera, { index, follow })).search;
  try {
    sessionStorage.setItem(
      "spheredim.view." + key,
      JSON.stringify({ href, query }),
    );
  } catch {
    /* The current view still works without storage. */
  }
}
