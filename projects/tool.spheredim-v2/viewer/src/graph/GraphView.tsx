import { traceResult } from "../model/lineage";
import type { Checkpoint } from "../model/types";
import React, { useMemo } from "react";
import type {
  Graph,
  Project,
  Attempt,
  Resource,
  Selection,
} from "../model/types";
import { nodeType } from "../model/registry";
import { layoutGraph, nodeWidth, headerHeight, rowHeight } from "./layout";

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
  const { coords, edges, width, height } = useMemo(
    () => layoutGraph(graph, project),
    [graph, project],
  );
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
  return (
    <div className="graph-scroll">
      <div className="graph" style={{ width, height }}>
        <svg width={width} height={height} aria-hidden="true">
          {edges.map((edge, i) => {
            const a = coords.get(edge.from),
              b = coords.get(edge.to);
            if (!a || !b) return null;
            const y = (top: number, row: number) =>
              top +
              (row < 0
                ? headerHeight / 2
                : headerHeight + (row + 0.5) * rowHeight);
            const x1 = a.x + nodeWidth,
              y1 = y(a.y, a.outputs.indexOf(edge.source ?? "")),
              x2 = b.x,
              y2 = y(b.y, b.inputs.indexOf(edge.target ?? ""));
            const bend = Math.max(32, Math.abs(x2 - x1) / 2);
            return (
              <path
                key={i}
                className={edge.target ? "binding-line" : "relation-line"}
                d={`M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`}
              >
                <title>{edge.label}</title>
              </path>
            );
          })}
        </svg>
        {graph.nodes?.map((n) => {
          const { x, y, inputs, outputs } = coords.get(n.id)!;
          const active =
            selected?.kind === "node"
              ? selected.id === n.id &&
                selected.graph === resource.id &&
                selected.revision === resource.revision
              : !!n.checkpointId && selected?.id === n.checkpointId;
          const recorded = jobs.filter((job) => job.node_id === n.id);
          const job =
            selected?.kind === "checkpoint" || recorded.length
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
                (active ? " selected" : "") +
                (inTrace ? " in-trace" : "")
              }
              aria-pressed={active}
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
                    <span title={inputs[i]}>{inputs[i]}</span>
                    <span title={outputs[i]}>{outputs[i]}</span>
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
