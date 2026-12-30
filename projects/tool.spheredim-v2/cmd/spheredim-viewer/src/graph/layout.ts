import { viewersFor } from "../workspace/nodeViewers";
import type { ELK, ElkNode, ElkPoint } from "elkjs/lib/elk-api";
import { bridgePaths } from "./bridges";
import type { Graph, Project } from "../model/types";
import { canonicalType } from "../model/registry";

export const nodeWidth = 210;
export const headerHeight = 52;
export const rowHeight = 21;

type Edge = {
  from: string;
  to: string;
  source?: string;
  target?: string;
  label: string;
};

type Card = {
  id: string;
  height: number;
  inputs: string[];
  outputs: string[];
};

export type Topology = { cards: Card[]; edges: Edge[] };
export type Layout = {
  width: number;
  height: number;
  coords: Map<string, ElkPoint>;
  paths: string[];
};

// Record only what affects geometry. Progress, selection and artifact updates
// must not trigger another layout or move the user's view.
export function topology(graph: Graph, project: Project): Topology {
  const checkpoints = new Map(
    project.checkpoints?.map((c) => [c.id, c.outputs]),
  );
  const edges: Edge[] = [];
  const cards = (graph.nodes ?? []).map((node) => {
    const inputs = Object.keys(node.dependencies ?? {});
    const loader =
      canonicalType(node.typedConfig?.["@type"]) ===
      "spheredim.project.v1.LoaderNode";
    const outputs = Object.keys({
      ...(!loader && node.checkpointId
        ? checkpoints.get(node.checkpointId)
        : {}),
      ...node.outputs,
    });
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
    const height =
      headerHeight +
      rowHeight * Math.max(inputs.length, outputs.length) +
      (viewersFor(node, project).length ? 30 : 6);
    return { id: node.id, height, inputs, outputs };
  });
  for (const l of graph.links ?? [])
    edges.push({ from: l.fromId, to: l.toId, label: l.relation || "" });
  const ids = new Set(cards.map((n) => n.id));
  return {
    cards,
    edges: edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
  };
}

function portY(index: number) {
  return index < 0
    ? headerHeight / 2
    : headerHeight + (index + 0.5) * rowHeight;
}

function diagram(
  { cards, edges }: Topology,
  direction: "RIGHT" | "DOWN",
): ElkNode {
  // Use local numeric identifiers so project names never collide with ELK IDs.
  const byId = new Map(cards.map((n, i) => [n.id, i]));
  const children = cards.map((card, i) => ({
    id: "n" + i,
    width: nodeWidth,
    height: card.height,
    layoutOptions: { "elk.portConstraints": "FIXED_POS" },
    ports: [] as NonNullable<ElkNode["ports"]>,
  }));
  // Only wired ports affect routing. Reuse their IDs for fan-out.
  function port(id: string, side: "WEST" | "EAST", name?: string) {
    const i = byId.get(id)!;
    const input = side === "WEST";
    const row = (input ? cards[i].inputs : cards[i].outputs).indexOf(
      name ?? "",
    );
    const key = (input ? "i" : "o") + i + "." + row;
    // Unnamed relations attach to the header.
    if (!children[i].ports.some((p) => p.id === key))
      children[i].ports.push({
        id: key,
        x: input ? 0 : nodeWidth,
        y: portY(row),
        width: 0,
        height: 0,
        layoutOptions: { "elk.port.side": side },
      });
    return key;
  }
  return {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.spacing.nodeNode": "36",
      "elk.spacing.edgeNode": "18",
      "elk.spacing.edgeEdge": "14",
      "elk.layered.spacing.nodeNodeBetweenLayers": "46",
      "elk.layered.spacing.edgeNodeBetweenLayers": "18",
      "elk.layered.spacing.edgeEdgeBetweenLayers": "14",
      // In a tall panel keep the columns compact despite side-facing ports.
      "elk.layered.nodePlacement.strategy":
        direction === "DOWN" ? "SIMPLE" : "BRANDES_KOEPF",
    },
    children,
    edges: edges.map((edge, i) => ({
      id: String(i),
      sources: [port(edge.from, "EAST", edge.source)],
      targets: [port(edge.to, "WEST", edge.target)],
    })),
  };
}

// Round only actual turns. Keep the straight parts as H/V so crossing
// detection can distinguish a bridge from a corner or a shared trunk.
export function roundedPath(points: ElkPoint[]) {
  let path = "M" + points[0].x + "," + points[0].y;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      c = points[i + 1];
    const horizontal = Math.abs(b.y - a.y) < 1e-6;
    const radius = c
      ? Math.min(
          6,
          Math.hypot(b.x - a.x, b.y - a.y) / 2,
          Math.hypot(c.x - b.x, c.y - b.y) / 2,
        )
      : 0;
    const dx = horizontal ? Math.sign(b.x - a.x) * radius : 0;
    const dy = horizontal ? 0 : Math.sign(b.y - a.y) * radius;
    path += horizontal ? " H" + (b.x - dx) : " V" + (b.y - dy);
    if (radius) {
      const endX = dx + Math.sign(c.x - b.x) * radius;
      const endY = dy + Math.sign(c.y - b.y) * radius;
      path += " q" + dx + "," + dy + " " + endX + "," + endY;
    }
  }
  return path;
}

export async function arrange(
  engine: ELK,
  shape: Topology,
  direction: "RIGHT" | "DOWN",
): Promise<Layout> {
  const result = await engine.layout(diagram(shape, direction));
  const coords = new Map<string, ElkPoint>();
  for (const { id, x, y } of result.children ?? []) {
    coords.set(shape.cards[Number(id.slice(1))].id, { x: x!, y: y! });
  }
  const paths = shape.edges.map(() => "");
  for (const edge of result.edges ?? []) {
    const section = edge.sections?.[0];
    if (section)
      paths[Number(edge.id)] = roundedPath([
        section.startPoint,
        ...(section.bendPoints ?? []),
        section.endPoint,
      ]);
  }
  return {
    coords,
    width: result.width || 1,
    height: result.height || 1,
    paths: bridgePaths(
      paths,
      shape.edges.map((e) => ({ source: e.from, target: e.to })),
    ),
  };
}

export function bestFit(
  [right, down]: [Layout, Layout],
  size: { width: number; height: number },
) {
  const scale = (layout: Layout) =>
    Math.min(size.width / layout.width, size.height / layout.height);
  // Keep left-to-right flow when both candidates are similarly readable.
  return scale(down) > scale(right) * 1.12 ? down : right;
}
