import { nodeType } from "../../src/model/registry";
import type { Extension, Node, Project } from "../../src/model/types";
import {
  modelFormats,
  modelArtifactFormats,
  modelFormatFor,
  registerArtifactViewer,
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
    const format = modelFormatFor(asset, output, available);
    if (format) formats.set(port, format);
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
  const remove: (() => void)[] = [];
  try {
    for (const [type, format] of Object.entries(modelArtifactFormats))
      remove.push(registerArtifactViewer(type, (port) => modelPreview(port, format)));
  } catch (error) {
    remove.forEach((off) => off());
    throw error;
  }
  remove.push(registerNodeViewers(modelViewers));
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
