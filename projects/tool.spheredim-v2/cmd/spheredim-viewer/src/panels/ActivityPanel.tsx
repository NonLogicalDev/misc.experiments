import { useState } from "react";
import { LogTail } from "./LogTail";
import { ChevronRight, ListFilter, Terminal, Workflow } from "lucide-react";
import { matchesType, types } from "../model/registry";
import type { Attempt, Graph, Project } from "../model/types";
import type { LayoutSpec, WorkspaceSpec } from "../workspace/context";
import { navigate, selectionRoute, tabKeys, tabRoute, useRoute } from "../workspace/routes";
import "./activity.css";

export type Job = Attempt & {
  worker?: string;
  updated_at?: string;
  checkpoint_id?: string;
  phase?: string;
  progress?: { done?: number | string; total?: number | string; unit?: string };
};

type Props = { attempts: Attempt[]; project: Project; workspace?: WorkspaceSpec };

function jobNode(project: Project, job: Job) {
  if (!job.graph_id || !job.revision || !job.node_id) return;
  const resource = project.resources?.find(
    (r) => r.id === job.graph_id && r.revision === job.revision,
  );
  const config = resource?.content.typedConfig;
  if (matchesType(config?.["@type"], types.graph))
    return (config as Graph).nodes?.find((n) => n.id === job.node_id);
}

export function nodeTitle(project: Project, job: Job) {
  return jobNode(project, job)?.title || job.node_id || job.id;
}

// Saved workspaces can rename the Graph tab or pin it to a particular revision.
function graphTabs(workspace: WorkspaceSpec | undefined, project: Project) {
  if (!workspace) return () => "graph";
  const tabs = workspace.windows?.flatMap(w => w.tabs ?? []) ?? [];
  const keys = tabKeys(tabs);
  function shows(layout: LayoutSpec | undefined, job: Job): boolean {
    if (layout?.split) return shows(layout.split.first, job) || shows(layout.split.second, job);
    const config = layout?.panel?.component?.typedConfig;
    if (!matchesType(config?.["@type"], "spheredim.viewer.v1.GraphPanel")) return false;
    if (!config?.resourceId) return true;
    const revision = config.revision || project.resources?.find(r =>
      r.id === config.resourceId && matchesType(r.content.typedConfig?.["@type"], types.graph),
    )?.revision;
    return config.resourceId === job.graph_id && revision === job.revision;
  }
  return (job: Job) => keys[tabs.findIndex(t => shows(t.root, job))];
}

function GraphLink({ job, tab, route }: { job: Job; tab: string; route: URLSearchParams }) {
  const dest = selectionRoute(tabRoute(route, tab), {
    kind: "node", graph: job.graph_id, revision: job.revision, id: job.node_id,
  });
  const label = `View ${job.node_id} in graph ${job.graph_id}, revision ${job.revision}`;
  return (
    <a href={"?" + dest} className="job-graph" aria-label={label} title={label}
      onClick={(event) => {
        if (event.button !== 0 || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
        event.preventDefault();
        navigate(dest);
      }}
    >
      <Workflow size={13} aria-hidden="true" /> Graph
    </a>
  );
}

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
function JobTime({ value }: { value?: string }) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return null;
  const label = date.toLocaleString();
  const today = date.toDateString() === new Date().toDateString();
  return (
    <time dateTime={value} title={label} aria-label={label}>
      {!today && date.toLocaleDateString() + " "}
      {clock.format(date)}
    </time>
  );
}

export function Progress({ progress }: Pick<Job, "progress">) {
  if (progress?.done == null) return null;
  const done = Number(progress.done);
  const total = Number(progress.total);
  if (!Number.isFinite(done) || done < 0) return null;
  const hasTotal = Number.isFinite(total) && total > 0;
  return (
    <span className="activity-progress">
      {done.toLocaleString()}
      {hasTotal && " / " + total.toLocaleString()} {progress.unit}
      {hasTotal && (
        <progress aria-label="Job progress" value={done} max={total} />
      )}
    </span>
  );
}

const groupingKey = "spheredim.activity.groupByStatus";

function preferredGrouping() {
  try {
    return localStorage.getItem(groupingKey) !== "false";
  } catch {
    return true;
  }
}

export function jobGroups(attempts: Job[], grouped: boolean) {
  if (!grouped) return [{ status: "", jobs: attempts }];
  const groups = new Map<string, Job[]>();
  for (const job of attempts) {
    const status = job.status || "unknown";
    if (!groups.has(status)) groups.set(status, []);
    groups.get(status)!.push(job);
  }
  // Keep the server's chronology within each group, including unfamiliar states.
  const order = ["running", "queued", "pending", "complete", "failed"];
  const keys = new Set([...order, ...groups.keys()]);
  return Array.from(keys).flatMap((status) => {
    const jobs = groups.get(status);
    return jobs ? [{ status, jobs }] : [];
  });
}

export default function ActivityPanel({ attempts, project, workspace }: Props) {
  const route = useRoute();
  const graphTab = graphTabs(workspace, project);
  const [grouped, setGrouped] = useState(preferredGrouping);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const active = attempts.filter((a) => a.status === "running").length;
  function toggleGrouping() {
    setGrouped(!grouped);
    try {
      localStorage.setItem(groupingKey, String(!grouped));
    } catch {
      // The current view still works with storage disabled.
    }
  }
  return (
    <section className="activity-panel" aria-label="Project activity">
      <div className="activity-title">
        <strong>Jobs</strong>
        <span>
          {attempts.length} total · {active} running
        </span>
        <button type="button" aria-pressed={grouped} onClick={toggleGrouping}>
          <ListFilter size={13} /> Group by status
        </button>
      </div>
      {!attempts.length && <p className="notes">No jobs yet.</p>}
      {jobGroups(attempts, grouped).flatMap(({ status, jobs }) => {
        const closed = grouped && !!collapsed[status];
        const label = status === "complete" ? "Completed" : status;
        return [
          grouped && (
            <button
              type="button"
              key={"group:" + status}
              className="job-group"
              aria-expanded={!closed}
              onClick={() =>
                setCollapsed((prev) => ({ ...prev, [status]: !closed }))
              }
            >
              <ChevronRight size={13} />
              {label} <span>{jobs.length}</span>
            </button>
          ),
          ...jobs.map((job) => {
            const running = job.status === "running";
            const node = jobNode(project, job);
            const tab = node && graphTab(job);
            const open =
              expanded[job.id] ?? (running || (!active && job === attempts[0]));
            return (
              <details
                key={job.id}
                className="job"
                hidden={closed}
                open={open}
                onToggle={(event) => {
                  const value = event.currentTarget.open;
                  if (value !== open)
                    setExpanded((prev) => ({ ...prev, [job.id]: value }));
                }}
              >
                <summary>
                  <ChevronRight size={14} />
                  <strong>{node?.title || job.node_id || job.id}</strong>
                  <span className="job-state" data-status={job.status}>
                    {job.status}
                  </span>
                  {job.phase && <span>{job.phase}</span>}
                  <Progress progress={job.progress} />
                  <JobTime value={job.updated_at} />
                  {tab && <GraphLink job={job} tab={tab} route={route} />}
                </summary>
                {open && !closed && (
                  <>
                    <div className="job-meta">
                      <Terminal size={13} />
                      {job.graph_id && job.node_id && job.revision && (
                        <span>{job.graph_id} · {job.node_id} @ {job.revision}</span>
                      )}
                      {job.worker && <span>{job.worker}</span>}
                      {job.exit_code != null && (
                        <span>Exit {job.exit_code}</span>
                      )}
                      <code title={job.id}>{job.id}</code>
                    </div>
                    {job.error && <p className="error">{job.error}</p>}
                    <div className="job-output">
                      <LogTail id={job.id} running={running} />
                    </div>
                  </>
                )}
              </details>
            );
          }),
        ];
      })}
    </section>
  );
}
