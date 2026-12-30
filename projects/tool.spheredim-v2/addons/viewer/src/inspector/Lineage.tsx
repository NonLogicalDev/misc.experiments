import { ChevronRight } from "lucide-react";
import type { Attempt, Checkpoint, Project, Selection } from "../model/types";
import { traceResult } from "../model/lineage";
import type { Job } from "../panels/ActivityPanel";
import { ArtifactButton } from "../panels/ArtifactPanel";
import { RetentionBadge } from "../panels/RetentionBadge";

const shortDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function Ports({
  label,
  ports,
}: {
  label: string;
  ports: Record<string, string>;
}) {
  const entries = Object.entries(ports);
  if (!entries.length) return null;
  return (
    <div role="group" aria-label={label} className="history-ports">
      <span>{label}</span>
      <div>
        {entries.map(([port, id]) => (
          <ArtifactButton key={port} port={port} id={id} />
        ))}
      </div>
    </div>
  );
}

function HistoryRun({ job }: { job: Job }) {
  const inputs = job.inputs ?? {};
  const outputs = job.outputs ?? {};
  const updated = new Date(job.updated_at ?? "");
  return (
    <div className="history-run">
      <div className="history-run-name">
        <strong>{job.node_id}</strong>
        <span>
          {job.graph_id} @ {job.revision}
        </span>
      </div>
      {Number.isFinite(updated.valueOf()) && (
        <time dateTime={updated.toISOString()} title={updated.toLocaleString()}>
          Updated {shortDate.format(updated)}
        </time>
      )}
      <details>
        <summary>
          <ChevronRight size={12} aria-hidden="true" />
          Inputs {Object.keys(inputs).length} · Outputs{" "}
          {Object.keys(outputs).length}
        </summary>
        <Ports label="Inputs" ports={inputs} />
        <Ports label="Outputs" ports={outputs} />
        <code title={job.id} tabIndex={0} className="history-id">
          {job.id}
        </code>
      </details>
    </div>
  );
}

export function Lineage({
  project,
  checkpoint,
  attempts,
  select,
}: {
  project: Project;
  checkpoint: Checkpoint;
  attempts: Attempt[];
  select: (s: Selection) => void;
}) {
  const steps = traceResult(project, checkpoint, attempts);
  return (
    <section className="lineage">
      <h3>Result history</h3>
      {steps.map(({ checkpoint: cp, jobs }, i) => (
        <div className="history-step" key={cp.id}>
          {i > 0 && (
            <button onClick={() => select({ kind: "checkpoint", id: cp.id })}>
              {cp.title || cp.id}{" "}
              <RetentionBadge tag={cp.retentionTag} scope="Checkpoint" />
            </button>
          )}
          {!jobs.length &&
            (cp.origins?.length ? (
              cp.origins.map((origin, index) => (
                <code key={index}>
                  {origin.graph?.id} @ {origin.graph?.revision} ·{" "}
                  {origin.nodeId} · {origin.attemptId || "No attempt recorded"}
                </code>
              ))
            ) : (
              <span>Imported</span>
            ))}
          {jobs.map((job) => (
            <HistoryRun key={job.id} job={job} />
          ))}
        </div>
      ))}
    </section>
  );
}
