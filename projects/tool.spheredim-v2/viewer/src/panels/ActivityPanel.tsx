import { useEffect, useRef, useState } from "react";
import { LogTail } from "./LogTail";
import { ChevronRight, Terminal } from "lucide-react";
import { matchesType, types } from "../model/registry";
import type { Attempt, Graph, Project } from "../model/types";
import "./activity.css";

export type Job = Attempt & {
  worker?: string;
  updated_at?: string;
  checkpoint_id?: string;
  phase?: string;
  progress?: { done?: number | string; total?: number | string; unit?: string };
};

type Props = { attempts: Attempt[]; project: Project };

export function nodeTitle(project: Project, job: Job) {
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

export default function ActivityPanel({ attempts, project }: Props) {
  const active = attempts.filter((a) => a.status === "running");
  return (
    <section className="activity-panel" aria-label="Project activity">
      <div className="activity-title">
        <strong>Jobs</strong>
        <span>
          {attempts.length} total · {active.length} running
        </span>
      </div>
      {!attempts.length && <p className="notes">No jobs yet.</p>}
      {attempts.map((job: Job, i) => (
        <details
          key={job.id}
          className="job"
          open={i === 0 || job.status === "running"}
        >
          <summary>
            <ChevronRight size={14} />
            <strong>{nodeTitle(project, job)}</strong>
            <span className="job-state" data-status={job.status}>
              {job.status}
            </span>
            {job.phase && <span>{job.phase}</span>}
            <Progress progress={job.progress} />
            <time>{updated(job)}</time>
          </summary>
          <div className="job-meta">
            <Terminal size={13} />
            <span>
              {job.graph_id} · {job.node_id} @ {job.revision}
            </span>
            {job.worker && <span>{job.worker}</span>}
            {job.exit_code != null && <span>Exit {job.exit_code}</span>}
            <code>{job.id}</code>
          </div>
          {job.error && <p className="error">{job.error}</p>}
          <JobOutput job={job} />
        </details>
      ))}
    </section>
  );
}

function JobOutput({ job }: { job: Job }) {
  const el = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const details = el.current!.closest("details")!;
    const toggle = () => setOpen(details.open);
    toggle();
    details.addEventListener("toggle", toggle);
    return () => details.removeEventListener("toggle", toggle);
  }, []);
  return (
    <div ref={el} className="job-output">
      {open && <LogTail id={job.id} running={job.status === "running"} />}
    </div>
  );
}
