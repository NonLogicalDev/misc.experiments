import { bridgePaths } from "./bridges";
import type { Graph, Node, Project } from "../model/types";
import { canonicalType } from "../model/registry";
export const nodeWidth = 210;
export const headerHeight = 52;
export const rowHeight = 21;

export type GraphDirection = "horizontal" | "vertical";
export function graphDirection(width: number, height: number): GraphDirection {
  return width < 900 && height > width * 0.9 ? "vertical" : "horizontal";
}

export function layoutGraph(
  graph: Graph,
  project: Project,
  direction: GraphDirection = "horizontal",
  bounds?: { width: number; height: number },
) {
  const nodes = graph.nodes ?? [];
  const ports = new Map(
    nodes.map((n) => [
      n.id,
      {
        inputs: Object.keys(n.dependencies ?? {}),
        outputs: Object.keys({
          ...(canonicalType(n.typedConfig?.["@type"]) ===
          "spheredim.project.v1.LoaderNode"
            ? {}
            : project.checkpoints?.find((c) => c.id === n.checkpointId)
                ?.outputs),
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
  const stageEntries = [...columns.entries()].sort(([a], [b]) => a - b);
  const itemHeight = (item: Node) => {
    const port = ports.get(item.id)!;
    return (
      headerHeight +
      rowHeight * Math.max(port.inputs.length, port.outputs.length) +
      (item.viewers?.length ? 30 : 6)
    );
  };
  const padding = 22;
  let width = 0,
    height = 0;
  // Fold long dependency chains into rows when a straight layout
  // would make the text too small. Never split a short, readable chain.
  if (
    bounds &&
    bounds.width > 0 &&
    bounds.height > 0 &&
    stageEntries.length >= 5
  ) {
    const ordered = stageEntries.flatMap(([, items]) => items);
    const columnWidth = nodeWidth + 78;
    const rowSize = Math.max(...ordered.map(itemHeight)) + 54;
    let best = 0,
      columns = 1;
    for (let c = 1; c <= ordered.length; c++) {
      const fit = Math.min(
        bounds.width / (c * columnWidth),
        bounds.height / (Math.ceil(ordered.length / c) * rowSize),
      );
      if (fit > best) {
        best = fit;
        columns = c;
      }
    }
    for (let i = 0; i < ordered.length; i++) {
      const node = ordered[i];
      coords.set(node.id, {
        x: 39 + (i % columns) * columnWidth,
        y: 27 + Math.floor(i / columns) * rowSize,
        ...ports.get(node.id)!,
      });
    }
    return {
      coords,
      edges,
      width: columns * columnWidth,
      height: Math.ceil(ordered.length / columns) * rowSize,
      rowSize,
    };
  }
  if (direction === "vertical") {
    const widest = Math.max(
      1,
      ...stageEntries.map(([, items]) => items.length),
    );
    width = padding * 2 + widest * nodeWidth + (widest - 1) * 70;
    let y = padding;
    for (const [, items] of stageEntries) {
      const stageWidth = items.length * nodeWidth + (items.length - 1) * 70;
      const x = (width - stageWidth) / 2;
      for (const [index, item] of items.entries())
        coords.set(item.id, {
          x: x + index * (nodeWidth + 70),
          y,
          ...ports.get(item.id)!,
        });
      y += Math.max(...items.map(itemHeight)) + 58;
    }
    height = Math.max(100, y - 58 + padding);
  } else {
    let right = padding;
    for (const [level, items] of stageEntries) {
      let y = padding;
      const x = padding + level * (nodeWidth + 70);
      for (const item of items) {
        coords.set(item.id, { x, y, ...ports.get(item.id)! });
        y += itemHeight(item) + 40;
      }
      height = Math.max(height, y - 40 + padding);
      right = Math.max(right, x + nodeWidth + padding);
    }
    width = Math.max(100, right);
  }
  return { coords, edges, width, height };
}

/** Route long edges through the spaces between rows and columns. */
export function routeEdge(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  sourceRow: number,
  targetRow: number,
  lane: number,
  rowSize?: number,
) {
  const start = `M${x1},${y1}`;
  if (!rowSize || (sourceRow === targetRow && x2 > x1 && x2 - x1 < nodeWidth)) {
    const bend = Math.max(32, Math.abs(x2 - x1) / 2);
    return start + ` C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`;
  }
  const offset = Math.min(30, Math.max(0, lane * 5));
  const right = x1 + 14 + offset,
    left = x2 - 14 - offset;
  const track = sourceRow + rowSize - 16 - offset;
  const d = left > right ? 1 : -1;
  const end = y2 > track ? 1 : -1;
  const r = Math.min(
    7,
    Math.abs(left - right) / 2,
    Math.abs(track - y1) / 2,
    Math.abs(y2 - track) / 2,
  );
  return (
    start +
    ` H${right - r} q${r},0 ${r},${r} V${track - r} q0,${r} ${d * r},${r} H${left - d * r} q${d * r},0 ${d * r},${end * r} V${y2 - end * r} q0,${end * r} ${r},${end * r} H${x2}`
  );
}

export type RoutedEdge = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  sourceRow: number;
  targetRow: number;
  lane: number;
  edge?: { from: string; to: string };
};
/** Route connections in draw order, adding bridges to later crossing connections. */
export function routeEdges(edges: RoutedEdge[], rowSize?: number): string[] {
  // Distinct ports leaving the same card receive separate lanes. Equal origins
  // retain a shared trunk, while lane spacing stays inside the routing gutter.
  const groups = new Map<string, number[]>();
  for (const edge of edges) {
    const key = edge.edge?.from ?? `${edge.x1}:${edge.sourceRow}`;
    const values = groups.get(key) || [];
    if (!values.includes(edge.y1)) values.push(edge.y1);
    groups.set(key, values);
  }
  for (const values of groups.values()) values.sort((a, b) => a - b);
  const paths = edges.map((edge) => {
    const key = edge.edge?.from ?? `${edge.x1}:${edge.sourceRow}`;
    const values = groups.get(key)!;
    const spacing =
      values.length > 1 ? Math.min(5, 30 / (values.length - 1)) : 5;
    const lane = (values.indexOf(edge.y1) * spacing) / 5;
    return routeEdge(
      edge.x1,
      edge.y1,
      edge.x2,
      edge.y2,
      edge.sourceRow,
      edge.targetRow,
      lane,
      rowSize,
    );
  });
  return bridgePaths(
    paths,
    edges.map((edge) => ({ source: edge.edge?.from, target: edge.edge?.to })),
  );
}
