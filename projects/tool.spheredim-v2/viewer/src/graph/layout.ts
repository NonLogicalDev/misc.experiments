import type { Graph, Node, Project } from "../model/types";
export const nodeWidth = 210;
export const headerHeight = 52;
export const rowHeight = 21;

export function layoutGraph(graph: Graph, project: Project) {
  const nodes = graph.nodes ?? [];
  const ports = new Map(
    nodes.map((n) => [
      n.id,
      {
        inputs: Object.keys(n.dependencies ?? {}),
        outputs: Object.keys({
          ...project.checkpoints?.find((c) => c.id === n.checkpointId)?.outputs,
          ...n.outputs,
        }),
      },
    ]),
  );
  const edges: {
    from: string;
    to: string;
    source?: string;
    target?: string;
    label: string;
  }[] = [];
  for (const node of nodes) {
    for (const [port, { upstream }] of Object.entries(
      node.dependencies ?? {},
    )) {
      if (upstream)
        edges.push({
          from: upstream.nodeId,
          to: node.id,
          source: upstream.port,
          target: port,
          label: upstream.port + " → " + port,
        });
    }
  }
  for (const l of graph.links || [])
    edges.push({ from: l.fromId, to: l.toId, label: l.relation || "" });
  const levels = new Map(nodes.map((n) => [n.id, 0]));
  for (let i = 0; i < nodes.length; i++) {
    let changed = false;
    for (const e of edges) {
      const from = levels.get(e.from),
        to = levels.get(e.to);
      if (
        from !== undefined &&
        to !== undefined &&
        to <= from &&
        from < nodes.length - 1
      ) {
        levels.set(e.to, from + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const columns = new Map<number, Node[]>();
  for (const n of nodes) {
    const level = levels.get(n.id) || 0;
    columns.set(level, [...(columns.get(level) || []), n]);
  }

  const coords = new Map<
    string,
    { x: number; y: number; inputs: string[]; outputs: string[] }
  >();
  let width = 0,
    height = 0;
  for (const [level, items] of columns) {
    let y = 32;
    const x = 24 + level * (nodeWidth + 70);
    for (const item of items) {
      const port = ports.get(item.id)!;
      coords.set(item.id, { x, y, ...port });
      y +=
        headerHeight +
        rowHeight * Math.max(port.inputs.length, port.outputs.length) +
        72;
    }
    height = Math.max(height, y);
    width = Math.max(width, x + nodeWidth + 24);
  }
  return { coords, edges, width, height };
}
