import type { Graph, Media, Project } from "../model/types";
export function typeLabel(info?: Media) {
  const types = Array.from(
    new Set([info?.contentType, info?.mediaType].filter(Boolean)),
  );
  if (info?.memberMediaTypes?.length)
    types.push("Members · " + info.memberMediaTypes.join(", "));
  return types.join(" · ");
}
// File encodings can be shared by unrelated types. Prefer declared content
// semantics; private extensions also get stable colors without a registry.
const colors: Record<string, string> = {
  video: "#76c5f8",
  image: "#ec9fc4",
  audio: "#d794ff",
  model: "#74daca",
  text: "#a1bfdf",
  "application/json": "#eac379",
  "application/octet-stream": "#9fabba",
  "application/vnd.spheredim.calibration+json": "#f3b476",
  "application/vnd.spheredim.poses+json": "#a996ff",
  "application/vnd.spheredim.track+json": "#a996ff",
  "application/vnd.spheredim.matches+json": "#eccb67",
  "application/vnd.spheredim.selection+json": "#ed91b7",
  "application/vnd.spheredim.observations+json": "#98d97f",
  "application/vnd.spheredim.manifest+json": "#7dccff",
  "application/vnd.spheredim.colmap+zip": "#ecaa80",
  "model/vnd.spheredim.points+ply": "#5ad5cb",
  "model/vnd.spheredim.mesh+ply": "#89bfff",
  "model/vnd.spheredim.splat+ply": "#fb93ab",
  "model/vnd.spheredim.splat+rad": "#fb93ab",
};
export function mediaColor(info?: Media) {
  const type = (info?.contentType || info?.mediaType || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!type) return "#94a7bd";
  if (colors[type]) return colors[type];
  const major = type.split("/")[0];
  if (colors[major] && !type.includes("vnd.")) return colors[major];
  let hash = 0;
  for (const ch of type) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return "hsl(" + (hash % 360) + " 68% 71%)";
}
export function graphMedia(graph: Graph, project: Project) {
  const artifacts = new Map(project.artifacts?.map((a) => [a.id, a]));
  const checkpoints = new Map(
    project.checkpoints?.map((c) => [c.id, c.outputs]),
  );
  const nodes = new Map(graph.nodes?.map((n) => [n.id, n]));
  const output = (id: string, port: string) => {
    const n = nodes.get(id),
      declared = n?.outputs?.[port];
    const asset =
      declared?.artifactId ||
      (n?.checkpointId && checkpoints.get(n.checkpointId)?.[port]);
    return { ...(asset ? artifacts.get(asset) : {}), ...declared };
  };
  function input(id: string, port: string) {
    const d = nodes.get(id)?.dependencies?.[port];
    const upstream = d?.upstream;
    return {
      ...(upstream
        ? output(upstream.nodeId, upstream.port)
        : d?.artifactId
          ? artifacts.get(d.artifactId)
          : {}),
      ...d,
    };
  }
  return { output, input };
}
