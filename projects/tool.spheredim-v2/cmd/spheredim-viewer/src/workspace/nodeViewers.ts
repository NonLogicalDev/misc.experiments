import { artifactPanelId } from "./routes";
import { isViewer } from "../model/ports";
import { graphMedia } from "../graph/media";
import type { PanelSpec, WorkspaceSpec } from "./context";
import type {
  Node,
  Project,
  Resource,
  Checkpoint,
  Extension,
} from "../model/types";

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
        (!checkpoint.composed && node.checkpointId === checkpoint.id) ||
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

// Compact camera links omit the selected checkpoint. Recover its viewer from
// the exact artifact and originating node instead of opening the first graph.
export function linkedCheckpoint(project: Project | null, route: URLSearchParams) {
  const tab = route.get("tab");
  if (!tab?.startsWith("node-")) return;
  const id = route.get("splat") ?? route.get("mesh") ?? route.get("points") ?? route.get("scene");
  if (!id) return;
  const candidates = project?.checkpoints?.filter((cp) =>
    Object.values(cp.outputs ?? {}).includes(id) &&
    cp.origins?.some((o) => o.nodeId && tab.startsWith("node-" + o.nodeId + "-"))
  );
  if (candidates?.length === 1) return { kind: "checkpoint" as const, id: candidates[0].id };
}

export function nodeViewerId(id: string, index: number) {
  return `node-${id}-${index}`;
}

type NodeViewerProvider = (
  node: Node,
  project: Project | undefined,
  existing: readonly Extension[],
) => Extension[];
const providers = new Set<NodeViewerProvider>();

export function registerNodeViewers(provider: NodeViewerProvider) {
  const entry: NodeViewerProvider = (...args) => provider(...args);
  providers.add(entry);
  return () => {
    providers.delete(entry);
  };
}

// Saved node links address viewers by index. Keep declared viewers first.
export function viewersFor(node: Node, project?: Project) {
  const viewers = [...(node.viewers ?? [])];
  for (const provide of providers)
    viewers.push(...provide(node, project, viewers));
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

export function previewWorkspace(
  base: WorkspaceSpec,
  route: URLSearchParams,
  project: Project,
  owner?: Node,
  graph?: Resource,
  bindings?: { values: Record<string, string>; missing: string[] },
  checkpoint?: Checkpoint,
): WorkspaceSpec {
  const key = route.get("tab");
  if (!key) return base;
  let panel: PanelSpec, title: string;
  if (key === "preview") {
    const port = route.get("port") || "artifact",
      id = route.get("asset");
    if (!id) return base;
    const side = route.get("side");
    const hint =
      graph && owner && (side === "input" || side === "output")
        ? graphMedia(graph.content.typedConfig ?? {}, project)[side](
            owner.id,
            port,
          )
        : undefined;
    panel = {
      // Keep channel state separate from permanent viewers and other artifacts.
      id: artifactPanelId(id),
      inputs: { [port]: id },
      hint,
      component: {
        typedConfig: { "@type": "/spheredim.viewer.v1.ArtifactPanel", port },
      },
    };
    title = port;
  } else {
    if (!owner || !key.startsWith("node-")) return base;
    const tab = withNodeViewers({}, owner, project).windows?.[0].tabs?.find(
      (t) => t.root?.panel?.id === key,
    );
    if (!tab?.root?.panel) return base;
    panel = tab.root.panel;
    if (isViewer(owner)) {
      const id = route.get("checkpoint");
      const snapshot = id
        ? project.checkpoints?.find((cp) => cp.id === id)
        : checkpoint;
      if (snapshot?.composed) {
        // Replaying a saved composition never consults newer upstream jobs.
        const inputs = snapshot.outputs ?? {};
        const missing = Object.keys(owner.dependencies ?? {}).filter(
          (port) => !Object.hasOwn(inputs, port) || !inputs[port],
        );
        panel = { ...panel, checkpointId: snapshot.id, inputs, missing };
      } else {
        if (!bindings) return base;
        panel = { ...panel, inputs: bindings.values, missing: bindings.missing };
      }
    }
    title = tab.title || owner.title || owner.id;
  }
  return {
    ...base,
    windows: [
      ...(base.windows ?? []),
      { tabs: [{ title, group: "temporary", root: { panel } }] },
    ],
  };
}
