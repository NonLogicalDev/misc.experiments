import { PreviewLink } from "../workspace/PreviewLink";
import { graphPorts, isViewer } from "../model/ports";
import { nodeViewerId, viewersFor } from "../workspace/nodeViewers";
import {
  navigate,
  selectionRoute,
  tabRoute,
  useRoute,
} from "../workspace/routes";
import { graphMedia, mediaColor, typeLabel } from "./media";
import { graphActivity, graphKey } from "./attempts";
import { recordedAttempts, traceResult } from "../model/lineage";
import type { Checkpoint } from "../model/types";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowUpRight, Maximize2, Minus, Plus } from "lucide-react";
import type {
  Graph,
  Project,
  Attempt,
  Resource,
  Selection,
} from "../model/types";
import { canonicalType, nodeType } from "../model/registry";
import {
  topology,
  bestFit,
  type Layout,
  nodeWidth,
  headerHeight,
  rowHeight,
} from "./layout";

export function GraphView({
  result,
  resource,
  project,
  attempts,
  selected,
  onSelect,
}: {
  resource: Resource;
  project: Project;
  result?: Checkpoint;
  attempts: Attempt[];
  selected: Selection | null;
  onSelect: (s: Selection) => void;
}) {
  const route = useRoute();
  const entry = useRef(selected);
  const graph = resource.content.typedConfig as Graph;
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const dragging = useRef<{ id: number; x: number; y: number; pending: boolean } | null>(null);
  const manuallyChanged = useRef(false);
  const shape = useMemo(() => topology(graph, project), [graph, project]);
  const { cards, edges } = shape;
  const geometry = useMemo(() => JSON.stringify(shape), [shape]);
  const [ready, setReady] = useState<{
    geometry: string;
    layouts?: [Layout, Layout];
  }>();
  useEffect(() => {
    let active = true;
    import("./engine")
      .then((engine) => engine.layouts(shape))
      .then((layouts) => {
        if (active) setReady({ geometry, layouts });
      })
      .catch((error) => {
        console.error("Graph layout failed", error);
        if (active) setReady({ geometry });
      });
    return () => {
      active = false;
    };
  }, [geometry]);
  const current = ready?.geometry === geometry;
  const layout =
    current && ready.layouts ? bestFit(ready.layouts, size) : undefined;
  const width = layout?.width ?? Math.max(1, cards.length * (nodeWidth + 42));
  const height = layout?.height ?? Math.max(1, ...cards.map((n) => n.height));
  const [hoverNode, setHoverNode] = useState<string>();
  const [hoverWire, setHoverWire] = useState<number>();
  const bindings = useMemo(
    () => graphPorts(project, resource, attempts),
    [project, resource, attempts],
  );
  const media = useMemo(() => graphMedia(graph, project), [graph, project]);
  const wires = useMemo(
    () =>
      edges.map((edge, i) => {
        const info = edge.source
          ? media.output(edge.from, edge.source)
          : undefined;
        return {
          edge,
          color: mediaColor(info),
          title: [edge.label, typeLabel(info)].filter(Boolean).join(" · "),
          d: layout?.paths[i],
        };
      }),
    [edges, media, layout],
  );
  const hovered = hoverWire === undefined ? undefined : wires[hoverWire];
  const neighbors = hoverNode
    ? new Set([
        hoverNode,
        ...edges
          .filter((e) => e.from === hoverNode || e.to === hoverNode)
          .flatMap((e) => [e.from, e.to]),
      ])
    : hovered
      ? new Set([hovered.edge.from, hovered.edge.to])
      : undefined;
  const fit = useCallback(
    (overview = false) => {
      if (!size.width || !size.height) return;
      // The initial view keeps labels readable. Explicit Fit always shows every node.
      const scale = Math.max(
        overview ? 0.05 : 0.85,
        Math.min(1.25, (size.width - 24) / width, (size.height - 24) / height),
      );
      const node = entry.current;
      const point = !overview && node?.kind === "node" &&
        node.graph === resource.id && node.revision === resource.revision
        ? layout?.coords.get(node.id) : undefined;
      // A deep link can target a card far beyond the initial viewport.
      const offset = (viewport: number, span: number, center?: number) => {
        const space = viewport - span * scale;
        if (center === undefined || space >= 16) return Math.max(8, space / 2);
        return Math.min(8, Math.max(space - 8, viewport / 2 - center * scale));
      };
      setView({
        scale,
        x: offset(size.width, width, point && point.x + nodeWidth / 2),
        y: offset(size.height, height, point && point.y + headerHeight / 2),
      });
      manuallyChanged.current = false;
    },
    [size.width, size.height, width, height, layout, resource.id, resource.revision],
  );
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setSize({ width: element.clientWidth, height: element.clientHeight }),
    );
    observer.observe(element);
    setSize({ width: element.clientWidth, height: element.clientHeight });
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    manuallyChanged.current = false;
  }, [resource.id, resource.revision, layout]);
  useLayoutEffect(() => {
    if (!manuallyChanged.current) fit();
  }, [fit, layout]);
  const zoomAt = useCallback((factor: number, x: number, y: number) => {
    manuallyChanged.current = true;
    setView((previous) => {
      const scale = Math.max(0.05, Math.min(3, previous.scale * factor));
      const ratio = scale / previous.scale;
      return {
        scale,
        x: x - (x - previous.x) * ratio,
        y: y - (y - previous.y) * ratio,
      };
    });
  }, []);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      zoomAt(
        Math.exp(-event.deltaY * 0.001),
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
    };
    // Pointer capture routes the pan to us, but an embedded browser may
    // still scroll its parent sheet. Preserve native taps on graph controls.
    const contain = (event: TouchEvent) => {
      if (!event.cancelable) return;
      if (event.type === "touchstart" && (event.target as Element).closest("button, a, .graph-toolbar")) return;
      event.preventDefault();
    };
    element.addEventListener("touchstart", contain, { passive: false });
    element.addEventListener("touchmove", contain, { passive: false });
    element.addEventListener("wheel", wheel, { passive: false });
    return () => {
      element.removeEventListener("touchstart", contain);
      element.removeEventListener("touchmove", contain);
      element.removeEventListener("wheel", wheel);
    };
  }, [zoomAt]);
  const trace = result ? traceResult(project, result, attempts) : [];
  const jobs = trace
    .flatMap((s) => s.jobs)
    .filter(
      (job) =>
        job.graph_id === resource.id && job.revision === resource.revision,
    );
  const activity = useMemo(() => graphActivity(attempts), [attempts]);
  const latest = activity.latest.get(graphKey(resource));
  const activeId =
    selected?.kind === "node" &&
    selected.graph === resource.id &&
    selected.revision === resource.revision
      ? selected.id
      : selected?.kind === "checkpoint"
        ? graph.nodes?.find((n) => n.checkpointId === selected.id)?.id
        : undefined;
  const related = new Set(
    edges
      .filter((e) => e.from === activeId || e.to === activeId)
      .flatMap((e) => [e.from, e.to]),
  );
  return (
    <div
      className="graph-view"
      ref={viewport}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        const touch = e.pointerType === "touch";
        const target = e.target as Element;
        if (target.closest(".graph-toolbar, input, textarea, select, [contenteditable]")) return;
        if (!touch && target.closest("button, a")) return;
        // Leave a tap on a node or port with its original target. Once the
        // finger moves beyond tap slop, capture the drag on the background.
        dragging.current = { id: e.pointerId, x: e.clientX, y: e.clientY, pending: touch };
        if (!touch) {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }
      }}
      onPointerMove={(e) => {
        const drag = dragging.current;
        if (!drag || drag.id !== e.pointerId) return;
        const dx = e.clientX - drag.x,
          dy = e.clientY - drag.y;
        if (drag.pending) {
          if (Math.hypot(dx, dy) < 7) return;
          drag.pending = false;
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        manuallyChanged.current = true;
        drag.x = e.clientX;
        drag.y = e.clientY;
        setView((previous) => ({
          ...previous,
          x: previous.x + dx,
          y: previous.y + dy,
        }));
      }}
      onPointerUp={(e) => {
        if (dragging.current?.id === e.pointerId) dragging.current = null;
      }}
      onPointerCancel={(e) => {
        if (dragging.current?.id === e.pointerId) dragging.current = null;
      }}
      onLostPointerCapture={(e) => {
        if (e.target === e.currentTarget && dragging.current?.id === e.pointerId)
          dragging.current = null;
      }}
    >
      {hovered && (
        <div
          className="wire-readout"
          style={{ borderLeftColor: hovered.color }}
        >
          {hovered.title}
        </div>
      )}
      <div className="graph-toolbar" aria-label="Graph navigation">
        <button
          type="button"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => zoomAt(1 / 1.25, size.width / 2, size.height / 2)}
        >
          <Minus size={15} />
        </button>
        <button
          type="button"
          title="Fit graph"
          aria-label="Fit graph"
          onClick={() => fit(true)}
        >
          <Maximize2 size={15} />
        </button>
        <button
          type="button"
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => zoomAt(1.25, size.width / 2, size.height / 2)}
        >
          <Plus size={15} />
        </button>
      </div>
      <div
        className="graph"
        style={{
          visibility: current ? "visible" : "hidden",
          width,
          height,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
        }}
      >
        <svg width={width} height={height} aria-hidden="true">
          {wires.map(({ edge, d, color }, i) => {
            const connected = neighbors
              ? hovered
                ? i === hoverWire
                : edge.from === hoverNode || edge.to === hoverNode
              : edge.from === activeId || edge.to === activeId;
            return (
              <g
                key={i}
                style={{ "--wire": color } as React.CSSProperties}
                className={neighbors && !connected ? "dimmed" : ""}
                onPointerEnter={(e) => {
                  if (e.pointerType !== "touch" && !dragging.current)
                    setHoverWire(i);
                }}
                onPointerLeave={() => setHoverWire(undefined)}
              >
                <path
                  className={
                    (edge.target ? "binding-line" : "relation-line") +
                    (connected ? " related" : "")
                  }
                  d={d}
                />
                <path className="wire-hit" d={d} />
              </g>
            );
          })}
          {hovered && (
            <g className="wire-focus">
              <path
                d={hovered.d}
                style={{ stroke: hovered.color, strokeWidth: 3.5 }}
              />
              <path d={hovered.d} className="wire-flow" />
            </g>
          )}
        </svg>
        {graph.nodes?.map((n, index) => {
          const { inputs, outputs } = cards[index];
          const { x, y } = layout?.coords.get(n.id) ?? {
            x: index * (nodeWidth + 42),
            y: 0,
          };
          const portLabel = (port: string, side: "input" | "output") => {
            if (!port) return <span />;
            const info = media[side](n.id, port);
            const id = bindings[side](n.id, port, job);
            const lit =
              hovered &&
              (side === "output"
                ? hovered.edge.from === n.id && hovered.edge.source === port
                : hovered.edge.to === n.id && hovered.edge.target === port);
            return (
              <span
                title={[port, typeLabel(info)].filter(Boolean).join(" · ")}
                style={{ "--wire": mediaColor(info) } as React.CSSProperties}
                className={lit ? "port-active" : ""}
              >
                {id ? (
                  <PreviewLink
                    id={id}
                    port={port}
                    selection={selection}
                    side={side}
                  >
                    {port}
                  </PreviewLink>
                ) : (
                  port
                )}
              </span>
            );
          };
          const active =
            selected?.kind === "node"
              ? selected.id === n.id &&
                selected.graph === resource.id &&
                selected.revision === resource.revision
              : !!n.checkpointId && selected?.id === n.checkpointId;
          const loader =
            canonicalType(n.typedConfig?.["@type"]) ===
            "spheredim.project.v1.LoaderNode";
          const checkpoint =
            loader && n.checkpointId
              ? project.checkpoints?.find((c) => c.id === n.checkpointId)
              : undefined;
          const recorded = jobs.filter((job) => job.node_id === n.id);
          const history = checkpoint
            ? recordedAttempts(checkpoint, attempts)
            : loader
              ? []
              : recorded;
          const current = latest?.get(n.id);
          // A selected checkpoint describes the past. Show live work on
          // executable nodes without attributing it to a saved loader.
          const showCurrent =
            !loader &&
            (current?.status === "running" ||
              (selected?.kind !== "checkpoint" && !recorded.length));
          const job = showCurrent
            ? current
            : history.length === 1
              ? history[0]
              : undefined;
          const inTrace =
            !!recorded.length ||
            trace.some((s) => s.checkpoint.id === n.checkpointId);
          const selection = {
            kind: "node" as const,
            id: n.id,
            graph: resource.id,
            revision: resource.revision,
          };
          const viewers = viewersFor(n, project);
          return (
            <div
              key={n.id}
              className={
                "graph-node" +
                (neighbors && !neighbors.has(n.id) ? " dimmed" : "") +
                (isViewer(n)
                  ? " is-viewer"
                  : loader
                    ? " is-loader"
                    : " is-command") +
                (active ? " selected" : "") +
                (inTrace ? " in-trace" : "") +
                (related.has(n.id) && !active ? " related" : "")
              }
              onPointerEnter={(e) => {
                if (e.pointerType !== "touch") setHoverNode(n.id);
              }}
              onPointerLeave={() => setHoverNode(undefined)}
              data-status={job?.status?.toLowerCase() || undefined}
              style={{ left: x, top: y, width: nodeWidth }}
            >
              <button
                className="inspect-node"
                aria-pressed={active}
                onClick={() => onSelect(selection)}
              >
                <span className="node-title" style={{ height: headerHeight }}>
                  <small>
                    {nodeType(n)} {job && <b>{job.status}</b>}
                  </small>
                  <strong title={n.title || n.id}>{n.title || n.id}</strong>
                </span>
              </button>
              {Array.from(
                { length: Math.max(inputs.length, outputs.length) },
                (_, i) => (
                  <span className="ports" key={i} style={{ height: rowHeight }}>
                    {portLabel(inputs[i], "input")}
                    {portLabel(outputs[i], "output")}
                  </span>
                ),
              )}
              {viewers.length > 0 && (
                <div className="node-viewers">
                  {viewers.map((viewer, i) => {
                    const name = viewer.name || `Viewer ${i + 1}`;
                    const dest = tabRoute(
                      selectionRoute(route, selection),
                      nodeViewerId(n.id, i),
                    );
                    return (
                      <a
                        key={i}
                        href={"?" + dest.toString()}
                        title={`Open ${name} · ${n.title || n.id}`}
                        onClick={(e) => {
                          if (
                            e.button !== 0 ||
                            e.altKey ||
                            e.ctrlKey ||
                            e.shiftKey ||
                            e.metaKey
                          )
                            return;
                          e.preventDefault();
                          navigate(dest);
                        }}
                      >
                        <span>{name}</span>
                        <ArrowUpRight size={12} />
                      </a>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
