import { artifactPanelId } from "./routes";
import { nodeType } from "../model/registry";
import { isViewer } from "../model/ports";
import { graphMedia } from "../graph/media";
import type { PanelSpec } from "./context";
import { modelFormats } from "../panels/previewRegistry";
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

// Explicit viewers keep their order. Offer standard viewers for remaining model ports.
export function viewersFor(node: Node, project?: Project) {
  const viewers = [...(node.viewers ?? [])];
  const cp =
    node.checkpointId && nodeType(node) !== "Loader"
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
  const formats = modelFormats;
  for (const port of ports) {
    const format = formats[type(port) ?? ""];
    if (
      !format ||
      format === "poses" ||
      viewers.some((v) => v.typedConfig?.port === port)
    )
      continue;
    viewers.push({
      name:
        format === "usdz" || format === "usda"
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
      if (!bindings) return base;
      panel = { ...panel, inputs: bindings.values, missing: bindings.missing };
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
