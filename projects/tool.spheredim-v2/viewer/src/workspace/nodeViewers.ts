import type { Node, Project, Resource, Checkpoint } from "../model/types";
import type { WorkspaceSpec } from "./context";

// A checkpoint may be referenced by several graphs. Only follow an unambiguous
// reference or an explicit origin. A selected node always takes precedence.
export function checkpointNode(
  graphs: Resource[],
  checkpoint?: Checkpoint,
): Node | undefined {
  if (!checkpoint) return;
  const matches: Node[] = [];
  for (const graph of graphs) {
    const nodes: Node[] = graph.content.typedConfig?.nodes ?? [];
    for (const node of nodes) {
      const linked =
        node.checkpointId === checkpoint.id ||
        checkpoint.origins?.some(
          (origin) =>
            origin.graph?.id === graph.id &&
            origin.graph.revision === graph.revision &&
            origin.nodeId === node.id,
        );
      if (linked) matches.push(node);
    }
  }
  const original = matches.filter((n) =>
    checkpoint.origins?.some((o) => o.nodeId === n.id && !n.checkpointId),
  );
  if (original.length === 1) return original[0];
  return matches.length === 1 ? matches[0] : undefined;
}

export function nodeViewerId(id: string, index: number) {
  return `node-${id}-${index}`;
}

// Explicit viewers keep their order. Offer standard viewers for remaining model ports.
export function viewersFor(node: Node, project?: Project) {
  const viewers = [...(node.viewers ?? [])];
  const cp = node.checkpointId
    ? project?.checkpoints?.find((c) => c.id === node.checkpointId)
    : undefined;
  const ports = new Set([
    ...Object.keys(node.outputs ?? {}),
    ...Object.keys(cp?.outputs ?? {}),
  ]);
  const type = (port: string) => {
    const output = node.outputs?.[port];
    const id = output?.artifactId ?? cp?.outputs?.[port];
    const asset = id ? project?.artifacts?.find((a) => a.id === id) : undefined;
    return (
      output?.contentType ??
      asset?.contentType ??
      output?.mediaType ??
      asset?.mediaType
    );
  };
  const cameraPort = [...ports].find((p) =>
    [
      "application/vnd.spheredim.poses+json",
      "application/vnd.spheredim.track+json",
    ].includes(type(p) ?? ""),
  );
  const formats: Record<string, string> = {
    "model/vnd.spheredim.mesh+ply": "mesh-ply",
    "model/vnd.spheredim.splat+ply": "gaussian-ply",
    "model/vnd.spheredim.splat+rad": "rad",
    "model/vnd.spheredim.splat+spz": "spz",
    "model/vnd.spheredim.splat": "splat",
  };
  for (const port of ports) {
    const format = formats[type(port) ?? ""];
    if (!format || viewers.some((v) => v.typedConfig?.port === port)) continue;
    viewers.push({
      name: format === "mesh-ply" ? "Mesh" : "Splats",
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

export function withNodeViewers(
  workspace: WorkspaceSpec,
  node?: Node,
  project?: Project,
): WorkspaceSpec {
  if (!node) return workspace;
  const viewers = viewersFor(node, project);
  if (!viewers.length) return workspace;
  const tabs = viewers.map((component, index) => ({
    title: component.name || `Viewer ${index + 1}`,
    group: "node",
    root: { panel: { id: nodeViewerId(node.id, index), component } },
  }));
  return { ...workspace, windows: [...(workspace.windows ?? []), { tabs }] };
}
