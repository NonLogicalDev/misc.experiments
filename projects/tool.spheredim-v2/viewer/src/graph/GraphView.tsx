import { graphMedia, mediaColor, typeLabel } from "./media";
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
import { Maximize2, Minus, Plus } from "lucide-react";
import type {
  Graph,
  Project,
  Attempt,
  Resource,
  Selection,
} from "../model/types";
import { canonicalType, nodeType } from "../model/registry";
import {
  graphDirection,
  routeEdges,
  layoutGraph,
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
  const graph = resource.content.typedConfig as Graph;
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const dragging = useRef<{ id: number; x: number; y: number } | null>(null);
  const manuallyChanged = useRef(false);
  const direction = graphDirection(size.width, size.height);
  const { coords, edges, width, height, rowSize } = useMemo(
    () => layoutGraph(graph, project, direction, size),
    [graph, project, direction, size],
  );
  const [hoverNode, setHoverNode] = useState<string>();
  const [hoverWire, setHoverWire] = useState<number>();
  const media = useMemo(() => graphMedia(graph, project), [graph, project]);
  const wires = useMemo(() => {
    const y = (top: number, row: number) =>
      top +
      (row < 0 ? headerHeight / 2 : headerHeight + (row + 0.5) * rowHeight);
    const routed = edges.flatMap((edge, lane) => {
      const a = coords.get(edge.from),
        b = coords.get(edge.to);
      if (!a || !b) return [];
      const info = edge.source
        ? media.output(edge.from, edge.source)
        : undefined;
      return [
        {
          edge,
          color: mediaColor(info),
          title: [edge.label, typeLabel(info)].filter(Boolean).join(" · "),
          x1: a.x + nodeWidth,
          y1: y(a.y, a.outputs.indexOf(edge.source ?? "")),
          x2: b.x,
          y2: y(b.y, b.inputs.indexOf(edge.target ?? "")),
          sourceRow: a.y,
          targetRow: b.y,
          lane,
        },
      ];
    });
    const paths = routeEdges(routed, rowSize);
    return routed.map((wire, i) => ({ ...wire, d: paths[i] }));
  }, [edges, coords, media, rowSize]);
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
  const fit = useCallback(() => {
    if (!size.width || !size.height) return;
    const scale = Math.max(
      0.05,
      Math.min(1.25, (size.width - 24) / width, (size.height - 24) / height),
    );
    setView({
      scale,
      x: (size.width - width * scale) / 2,
      y: (size.height - height * scale) / 2,
    });
    manuallyChanged.current = false;
  }, [size.width, size.height, width, height]);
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
  useEffect(() => {
    if (!manuallyChanged.current) fit();
  }, [fit]);
  useEffect(() => {
    manuallyChanged.current = false;
    fit();
  }, [resource.id, resource.revision, direction, width, height]);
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
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [zoomAt]);
  const trace = result ? traceResult(project, result, attempts) : [];
  const jobs = trace
    .flatMap((s) => s.jobs)
    .filter(
      (job) =>
        job.graph_id === resource.id && job.revision === resource.revision,
    );
  const latest = new Map<string, Attempt>();
  for (const job of attempts) {
    if (
      job.graph_id === resource.id &&
      job.revision === resource.revision &&
      !latest.has(job.node_id)
    )
      latest.set(job.node_id, job);
  }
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
        if (e.button !== 0 || (e.target as Element).closest("button")) return;
        manuallyChanged.current = true;
        dragging.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const drag = dragging.current;
        if (!drag || drag.id !== e.pointerId) return;
        const dx = e.clientX - drag.x,
          dy = e.clientY - drag.y;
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
      onPointerCancel={() => {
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
          onClick={fit}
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
        {graph.nodes?.map((n) => {
          const { x, y, inputs, outputs } = coords.get(n.id)!;
          const portLabel = (port: string, side: "input" | "output") => {
            if (!port) return <span />;
            const info = media[side](n.id, port);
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
                {port}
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
          const loaderJobs = checkpoint
            ? recordedAttempts(checkpoint, attempts)
            : [];
          const recorded = jobs.filter((job) => job.node_id === n.id);
          const job = loader
            ? loaderJobs.length === 1
              ? loaderJobs[0]
              : undefined
            : selected?.kind === "checkpoint" || recorded.length
              ? recorded.length === 1
                ? recorded[0]
                : undefined
              : latest.get(n.id);
          const inTrace =
            !!recorded.length ||
            trace.some((s) => s.checkpoint.id === n.checkpointId);
          return (
            <button
              key={n.id}
              className={
                "graph-node" +
                (neighbors && !neighbors.has(n.id) ? " dimmed" : "") +
                (loader ? " is-loader" : " is-command") +
                (active ? " selected" : "") +
                (inTrace ? " in-trace" : "") +
                (related.has(n.id) && !active ? " related" : "")
              }
              onPointerEnter={(e) => {
                if (e.pointerType !== "touch") setHoverNode(n.id);
              }}
              onPointerLeave={() => setHoverNode(undefined)}
              aria-pressed={active}
              data-status={job?.status?.toLowerCase() || undefined}
              style={{ left: x, top: y, width: nodeWidth }}
              onClick={() =>
                onSelect({
                  kind: "node",
                  id: n.id,
                  graph: resource.id,
                  revision: resource.revision,
                })
              }
            >
              <span className="node-title" style={{ height: headerHeight }}>
                <small>
                  {nodeType(n)} {job && <b>{job.status}</b>}
                </small>
                <strong title={n.title || n.id}>{n.title || n.id}</strong>
              </span>
              {Array.from(
                { length: Math.max(inputs.length, outputs.length) },
                (_, i) => (
                  <span className="ports" key={i} style={{ height: rowHeight }}>
                    {portLabel(inputs[i], "input")}
                    {portLabel(outputs[i], "output")}
                  </span>
                ),
              )}
              {!!n.viewers?.length && (
                <em>{n.viewers.map((v) => v.name).join(" · ")}</em>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
