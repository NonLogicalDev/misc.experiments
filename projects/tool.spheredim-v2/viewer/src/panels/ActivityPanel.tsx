import { LogTail } from "./LogTail";
import { useState } from "react";
import { matchesType, types } from "../model/registry";
import type { Attempt, Graph, Project } from "../model/types";
import "./activity.css";

type Job = Attempt & {
  worker?: string;
  updated_at?: string;
  checkpoint_id?: string;
  phase?: string;
  progress?: { done?: number | string; total?: number | string; unit?: string };
};

type Props = { attempts: Attempt[]; project: Project };

function nodeTitle(project: Project, job: Job) {
  const resource = project.resources?.find(
    (r) => r.id === job.graph_id && r.revision === job.revision,
  );
  const config = resource?.content.typedConfig;
  if (!matchesType(config?.["@type"], types.graph)) return job.node_id;
  const node = (config as Graph).nodes?.find((n) => n.id === job.node_id);
  return node?.title || job.node_id;
}

function updated(job: Job) {
  if (!job.updated_at) return "";
  const time = new Date(job.updated_at);
  return Number.isNaN(time.valueOf()) ? "" : time.toLocaleString();
}

function Progress({ progress }: Pick<Job, "progress">) {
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

export default function ActivityPanel({ attempts, project }: Props) {
  const [expanded, setExpanded] = useState(true);
  const [selected, setSelected] = useState("");
  const active = attempts.filter((job) => job.status === "running");
  const pinned = attempts.find((job) => job.id === selected);
  const job: Job | undefined = pinned || active[0] || attempts[0];

  if (!job) {
    return (
      <section className="activity-panel activity-empty">
        Activity · No jobs yet
      </section>
    );
  }
  const title = nodeTitle(project, job);
  const checkpoint = project.checkpoints?.find(
    (cp) => cp.id === job.checkpoint_id,
  );
  return (
    <section className="activity-panel" aria-label="Project activity">
      <button
        type="button"
        className="activity-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <strong>Activity</strong>
        <span className="activity-status" data-status={job.status}>
          {job.status}
        </span>
        <span className="activity-title">{title}</span>
        {job.phase && <span className="activity-phase">{job.phase}</span>}
        <Progress progress={job.progress} />
        <span className="activity-count">
          {active.length
            ? active.length + " running"
            : attempts.length === 1
              ? "1 job"
              : attempts.length + " jobs"}
        </span>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M3 10l5-5 5 5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
        </svg>
      </button>
      {expanded && (
        <div className="activity-content">
          <div className="activity-details">
            <select
              aria-label="Job attempt"
              value={pinned?.id || ""}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">
                Follow {active.length ? "running" : "latest"} job
              </option>
              {attempts.map((item) => (
                <option key={item.id} value={item.id}>
                  {nodeTitle(project, item)} · {item.status} ·{" "}
                  {updated(item) || item.id}
                </option>
              ))}
            </select>
            {job.error && <p>{job.error}</p>}
            <dl>
              <dt>Graph</dt>
              <dd>
                {job.graph_id} @ {job.revision}
              </dd>
              <dt>Attempt</dt>
              <dd>{job.id}</dd>
              {job.worker && (
                <>
                  <dt>Worker</dt>
                  <dd>{job.worker}</dd>
                </>
              )}
              {job.checkpoint_id && (
                <>
                  <dt>Checkpoint</dt>
                  <dd>{checkpoint?.title || job.checkpoint_id}</dd>
                </>
              )}
              {job.exit_code != null && (
                <>
                  <dt>Exit code</dt>
                  <dd>{job.exit_code}</dd>
                </>
              )}
              {updated(job) && (
                <>
                  <dt>Updated</dt>
                  <dd>{updated(job)}</dd>
                </>
              )}
            </dl>
          </div>
          <LogTail
            key={job.id}
            id={job.id}
            running={job.status === "running"}
          />
        </div>
      )}
    </section>
  );
}
