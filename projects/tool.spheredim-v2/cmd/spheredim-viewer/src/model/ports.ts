import type { Attempt, Node, Project, Resource } from "./types";
import { matchesType } from "./registry";
export const isViewer = (node?: Node) =>
  matchesType(node?.typedConfig?.["@type"], "spheredim.project.v1.ViewerNode");

/** Resolve recorded bindings before live upstream outputs, always within one graph revision. */
export function graphPorts(
  project: Project,
  resource: Resource,
  attempts: Attempt[],
) {
  const nodes: Node[] = resource.content.typedConfig?.nodes ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const saved = new Map(project.checkpoints?.map((cp) => [cp.id, cp.outputs]));
  const latest = new Map<string, Attempt>();
  for (const job of attempts)
    if (
      job.graph_id === resource.id &&
      job.revision === resource.revision &&
      !latest.has(job.node_id)
    )
      latest.set(job.node_id, job);
  function output(id: string, port: string, job = latest.get(id)) {
    const node = byId.get(id);
    if (!node) return;
    return (
      node.outputs?.[port]?.artifactId ??
      (node.checkpointId
        ? saved.get(node.checkpointId)?.[port]
        : job?.outputs?.[port])
    );
  }
  function input(id: string, port: string, job = latest.get(id)) {
    const dep = byId.get(id)?.dependencies?.[port];
    const edge = dep?.upstream;
    return (
      job?.inputs?.[port] ??
      dep?.artifactId ??
      (edge ? output(edge.nodeId, edge.port) : undefined)
    );
  }
  function bindings(node: Node, job?: Attempt) {
    const values: Record<string, string> = {};
    const missing: string[] = [];
    for (const port of Object.keys(node.dependencies ?? {})) {
      const id = input(node.id, port, job);
      if (id) values[port] = id;
      else missing.push(port);
    }
    return { values, missing };
  }
  return { input, output, bindings };
}
