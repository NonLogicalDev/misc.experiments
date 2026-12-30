import { nodeType } from "../../src/model/registry";
import type { Extension, Node, Project } from "../../src/model/types";
import {
  modelFormats,
  registeredModelFormats,
  sceneFormats,
  modelPreview,
  registerPreview,
} from "../../src/panels/previewRegistry";
import { registerNodeViewers } from "../../src/workspace/nodeViewers";

function modelViewers(
  node: Node,
  project: Project | undefined,
  existing: readonly Extension[],
) {
  const cp =
    node.checkpointId && nodeType(node) !== "Loader"
      ? project?.checkpoints?.find((c) => c.id === node.checkpointId)
      : undefined;
  const ports = new Set([
    ...Object.keys(node.outputs ?? {}),
    ...Object.keys(cp?.outputs ?? {}),
  ]);
  const formats = new Map<string, string>();
  const available = registeredModelFormats();
  for (const port of ports) {
    const output = node.outputs?.[port];
    const id = output?.artifactId ?? cp?.outputs?.[port];
    const asset = id ? project?.artifacts?.find((a) => a.id === id) : undefined;
    const type =
      output?.contentType ??
      asset?.contentType ??
      output?.mediaType ??
      asset?.mediaType;
    const mime = type?.split(";")[0].trim().toLowerCase();
    if (mime && Object.hasOwn(available, mime))
      formats.set(port, available[mime]);
  }
  const cameraPort = [...formats].find(([, format]) => format === "poses")?.[0];
  const viewers: Extension[] = [];
  for (const [port, format] of formats) {
    if (format === "poses" || existing.some((v) => v.typedConfig?.port === port))
      continue;
    viewers.push({
      name:
        sceneFormats.has(format)
          ? format.toUpperCase()
          : format === "points-ply"
            ? "Points"
            : format === "mesh-ply"
              ? "Mesh"
              : "Splats",
      typedConfig: {
        "@type": "/spheredim.viewer.v1.ModelPanel",
        format,
        port,
        cameraPort,
      },
    });
  }
  return viewers;
}

export function registerModelPreviews() {
  const remove = [registerNodeViewers(modelViewers)];
  for (const [mime, format] of Object.entries(modelFormats))
    remove.push(registerPreview(mime, (port) => modelPreview(port, format)));
  for (const format of ["rad", "spz", "splat"])
    remove.push(
      registerPreview("." + format, (port) => modelPreview(port, format)),
    );
  for (const key of ["model/ply", ".ply"])
    remove.push(registerPreview(key, () => ({ kind: "ply" })));
  return () => remove.forEach((off) => off());
}
