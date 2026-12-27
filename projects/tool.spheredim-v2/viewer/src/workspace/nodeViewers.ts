import type { Node, Resource, Checkpoint } from "../model/types";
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

export function withNodeViewers(
  workspace: WorkspaceSpec,
  node?: Node,
): WorkspaceSpec {
  if (!node?.viewers?.length) return workspace;
  const tabs = node.viewers.map((component, index) => ({
    title: component.name || `Viewer ${index + 1}`,
    group: "node",
    root: { panel: { id: `node-${node.id}-${index}`, component } },
  }));
  return { ...workspace, windows: [...(workspace.windows ?? []), { tabs }] };
}
