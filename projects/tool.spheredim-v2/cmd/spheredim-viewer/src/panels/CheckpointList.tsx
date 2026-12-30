import {
  History,
  GitFork,
  ChevronDown,
  Search,
  ArrowUpRight,
  Check,
  Workflow,
  X,
} from "lucide-react";
import { useState, useRef, useMemo } from "react";
import type { Attempt, Project, Resource, Selection } from "../model/types";
import { orderedCheckpoints, historyLanes, checkpointLinks } from "../model/history";
import { RetentionBadge, retentionLabel, retentionLabels } from "./RetentionBadge";
import { graphKey } from "../graph/attempts";
import {
  checkpointNode,
  viewersFor,
  nodeViewerId,
} from "../workspace/nodeViewers";
import {
  useRoute,
  navigate,
  tabRoute,
  selectionRoute,
} from "../workspace/routes";
import "./history.css";

const localTime = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const color = (lane: number) =>
  ["#c2a8fc", "#7bdcca", "#eda976", "#8cbfff", "#ef92bc"][lane % 5];

export function CheckpointList({
  project,
  attempts = [],
  selection,
  select,
  graph,
  revisions = [],
  running,
}: {
  project: Project | null;
  attempts?: Attempt[];
  selection: Selection | null;
  select: (s: Selection) => void;
  graph?: Resource;
  revisions?: Resource[];
  running?: Set<string>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [graphs, setGraphs] = useState(false);
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState("");
  const [retention, setRetention] = useState("");
  const route = useRoute();
  const [full, setFull] = useState(false);
  const [focus, setFocus] = useState("");
  const { entries, width, dense } = useMemo(
    () =>
      historyLanes(orderedCheckpoints(project?.checkpoints ?? [], attempts), full ? Infinity : 7),
    [project, attempts, full],
  );
  const links = useMemo(() => checkpointLinks(entries), [entries]);
  const related = links.get(focus);
  const selected =
    selection?.kind === "checkpoint"
      ? entries.find((e) => e.checkpoint.id === selection.id)
      : undefined;
  const search = query.trim().toLowerCase();
  const matches = (...fields: unknown[]) =>
    fields.join(" ").toLowerCase().includes(search);
  const hasTags = entries.some(({ checkpoint }) =>
    retentionLabel(checkpoint.retentionTag),
  );
  const results = entries.filter(({ checkpoint: c, number, time, outputs }) =>
    (!related || c.id === focus || related.parents.includes(c.id) || related.children.includes(c.id)) &&
    (!retention || (c.retentionTag ?? "RETENTION_TAG_UNSPECIFIED") === retention) &&
    matches(
      c.id,
      c.title,
      retentionLabel(c.retentionTag),
      outputs.join(" "),
      "#" + number,
      c.origins?.[0]?.graph?.id,
      Number.isFinite(time) ? localTime.format(time) : "",
    ),
  );
  const definitions = revisions
    .filter((r) => matches(r.content.name, graphKey(r)))
    .reverse();
  function close() {
    dialog.current?.close();
  }
  function visit(dest: URLSearchParams) {
    close();
    navigate(dest);
  }
  return (
    <>
      <button
        className="history-trigger"
        aria-haspopup="dialog"
        onClick={() => {
          setQuery("");
          setRetention("");
          setFocus("");
          setFull(false);
          setGraphs(false);
          setOpened(true);
          dialog.current?.showModal();
        }}
      >
        <History size={14} />
        History
        <ChevronDown size={12} />
        {selected && (
          <span>
            #{selected.number} ·{" "}
            {selected.checkpoint.title || selected.checkpoint.id}
          </span>
        )}
      </button>
      <dialog
        className="project-history"
        ref={dialog}
        aria-label="Project history"
        onClose={() => setOpened(false)}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <section>
          <header>
            <button
              aria-pressed={!graphs}
              onClick={() => {
                setGraphs(false);
                setQuery("");
              }}
            >
              Checkpoints <small>{entries.length}</small>
            </button>
            {!!revisions.length && (
              <button
                aria-pressed={graphs}
                onClick={() => {
                  setGraphs(true);
                  setQuery("");
                }}
              >
                Graph revisions <small>{revisions.length}</small>
              </button>
            )}
            <button aria-label="Close history" onClick={close}>
              <X size={15} />
            </button>
          </header>
          <div className="history-search">
            <Search size={14} />
            <input
              type="search"
              autoFocus
              aria-label={graphs ? "Search graphs" : "Search checkpoints"}
              placeholder={
                graphs
                  ? "Find a graph or revision"
                  : "Find a checkpoint by name, output, number or date"
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {!graphs && hasTags && (
              <select
                aria-label="Checkpoint retention"
                value={retention}
                onChange={(e) => setRetention(e.target.value)}
              >
                <option value="">All tags</option>
                {Object.entries(retentionLabels).map(([tag, label]) => (
                  <option key={tag} value={tag}>{label}</option>
                ))}
              </select>
            )}
          </div>
          {!graphs && width > 94 && (
            <div className="history-layout">
              {related ? (
                <>
                  <button onClick={() => setFocus("")}>All checkpoints</button>
                  <span>#{related.number} · {related.parents.length} inputs · {related.children.length} downstream</span>
                </>
              ) : (
                <>
                  <span>{dense ? "Select a branch count to inspect dependencies" : "All dependency lines"}</span>
                  <button onClick={() => setFull(!full)}>{dense ? "Show lines" : "Compact"}</button>
                </>
              )}
            </div>
          )}
          <div className="history-rows" key={focus}>
            {!opened
              ? null
              : graphs
                ? definitions.map((r) => {
                    const key = graphKey(r);
                    const jobs = attempts.filter(
                      (a) => a.graph_id === r.id && a.revision === r.revision,
                    );
                    const count = jobs.filter((a) => a.checkpoint_id).length;
                    return (
                      <button
                        className="history-definition"
                        key={key}
                        aria-pressed={graph && graphKey(graph) === key}
                        onClick={() => {
                          const next = tabRoute(
                            route,
                            route.get("tab") || "graph",
                          );
                          next.delete("checkpoint");
                          next.delete("node");
                          next.set("graph", r.id);
                          next.set("revision", r.revision);
                          visit(next);
                        }}
                      >
                        <Workflow size={15} />
                        <span>
                          {r.content.name || r.id} <small>r{r.revision}</small>
                        </span>
                        <small>
                          {running?.has(key)
                            ? "Running"
                            : count
                              ? count + " result" + (count === 1 ? "" : "s")
                              : "Definition only"}
                        </small>
                        {graph && graphKey(graph) === key && (
                          <Check size={14} />
                        )}
                      </button>
                    );
                  })
                : results.map(
                    ({ checkpoint: c, lane, lines, number, time, outputs }) => {
                      const link = links.get(c.id)!;
                      const description = (ids: string[]) =>
                        ids.map((id) => "#" + links.get(id)!.number).join(", ") || "none";
                      const origin = c.origins?.[0]?.graph;
                      const definition = revisions.find(
                        (g) =>
                          g.id === origin?.id && g.revision === origin.revision,
                      );
                      const node = checkpointNode(revisions, c);
                      const actions = node
                        ? viewersFor(node, project ?? undefined)
                        : [];
                      const modelIndex = actions.findIndex(
                        (v) => v.typedConfig?.format,
                      );
                      const index =
                        modelIndex >= 0 ? modelIndex : actions.length ? 0 : -1;
                      const dest =
                        node && index >= 0
                          ? tabRoute(
                              selectionRoute(route, {
                                kind: "checkpoint",
                                id: c.id,
                              }),
                              nodeViewerId(node.id, index),
                            )
                          : undefined;
                      return (
                        <div
                          className="checkpoint-row"
                          key={c.id}
                          data-current={(related ? focus : selected?.checkpoint.id) === c.id}
                        >
                          {(dense || related) && (
                            <button
                              className="history-links"
                              title={`Inputs: ${description(link.parents)}\nDownstream: ${description(link.children)}`}
                              aria-label={`Dependencies of #${number}, ${link.parents.length} inputs and ${link.children.length} downstream`}
                              onClick={() => {
                                setFocus(c.id === focus ? "" : c.id);
                                setQuery("");
                                setRetention("");
                              }}
                            >
                              <GitFork size={13} />
                              {link.parents.length}
                            </button>
                          )}
                          <button
                            className="history-entry"
                            onClick={() => {
                              close();
                              select({ kind: "checkpoint", id: c.id });
                            }}
                            title={(c.title || c.id) + "\n" + c.id}
                          >
                            {!dense && !related && !search && !retention && (
                              <svg
                                aria-hidden="true"
                                width={width}
                                height="44"
                                viewBox={`0 0 ${width} 44`}
                                preserveAspectRatio="none"
                              >
                                {lines.map(
                                  ({ from, to, start, end, color: ink }, i) => {
                                    const x = 11 + from * 12,
                                      y = 11 + to * 12;
                                    return (
                                      <path
                                        key={i}
                                        d={`M${x} ${start} C${x} ${start + 14} ${y} ${end - 14} ${y} ${end}`}
                                        fill="none"
                                        stroke={color(ink)}
                                        strokeWidth={1.5}
                                      />
                                    );
                                  },
                                )}
                                <circle
                                  cx={11 + lane * 12}
                                  cy={22}
                                  r={4}
                                  fill={color(lane)}
                                  stroke="#121b25"
                                  strokeWidth={1.5}
                                />
                              </svg>
                            )}
                            <span>
                              <strong>
                                <small>#{number}</small>
                                {related && <small>{c.id === focus ? "Selected" : related.parents.includes(c.id) ? "Input" : "Downstream"}</small>}
                                {c.title || c.id}
                              </strong>
                              <small>
                                {origin
                                  ? (definition?.content.name || origin.id) +
                                    " · r" +
                                    origin.revision
                                  : "Imported"}{" "}
                                ·{" "}
                                {Number.isFinite(time)
                                  ? localTime.format(time)
                                  : "Undated"}
                              </small>
                            </span>
                          </button>
                          <RetentionBadge tag={c.retentionTag} scope="Checkpoint" />
                          {!!outputs.length && (
                            <span
                              className="result-ports"
                              title={outputs.join(", ")}
                            >
                              {outputs.slice(0, 2).join(" · ")}
                              {outputs.length > 2
                                ? " +" + (outputs.length - 2)
                                : ""}
                            </span>
                          )}
                          {dest && (
                            <a
                              href={"?" + dest.toString()}
                              aria-label={actions[index].name || "Open"}
                              title={actions[index].name || "Open"}
                              onClick={(e) => {
                                if (
                                  e.ctrlKey ||
                                  e.metaKey ||
                                  e.shiftKey ||
                                  e.altKey
                                )
                                  return;
                                e.preventDefault();
                                visit(dest);
                              }}
                            >
                              <span>{actions[index].name || "Open"}</span>
                              <ArrowUpRight size={12} />
                            </a>
                          )}
                        </div>
                      );
                    },
                  )}
            {!(graphs ? definitions : results).length && (
              <div className="empty">No matches</div>
            )}
          </div>
          <footer>
            {graphs
              ? "Select a revision to inspect its nodes and dependencies."
              : "Newest results first · Local update times"}
          </footer>
        </section>
      </dialog>
    </>
  );
}
