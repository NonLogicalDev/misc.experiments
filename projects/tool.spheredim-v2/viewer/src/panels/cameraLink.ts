/** Reopen a free view in any compatible reconstruction of the same capture. */
export function cameraFromURL(query: string) {
  const params = new URLSearchParams(query);
  const fields = params.get("camera")?.split(",");
  if (fields?.length !== 7 || fields.some((x) => !x.trim())) return;
  const values = fields.map(Number);
  const fov = values[6];
  if (!values.every(Number.isFinite) || fov < 15 || fov > 110) return;
  const position = values.slice(0, 3);
  const target = values.slice(3, 6);
  const direction = target.map((v, i) => v - position[i]);
  if (Math.hypot(...direction) < 1e-8) return;
  return {
    position,
    target,
    direction,
    fov,
    follow: false,
    up: params.get("up") === "Y" ? ("Y" as const) : ("Z" as const),
  };
}

export function cameraURL(href: string, camera: Record<string, unknown>) {
  const url = new URL(href);
  const { position, target, fov_degrees, up } = camera;
  if (
    Array.isArray(position) &&
    Array.isArray(target) &&
    typeof fov_degrees === "number"
  ) {
    url.searchParams.set(
      "camera",
      [...position, ...target, fov_degrees].join(","),
    );
    if (Array.isArray(up) && up[1] === 1) url.searchParams.set("up", "Y");
    else url.searchParams.delete("up");
  }
  return url.href;
}
