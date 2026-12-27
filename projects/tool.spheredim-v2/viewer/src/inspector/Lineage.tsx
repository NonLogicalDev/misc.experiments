import type { Attempt, Checkpoint, Project, Selection } from "../model/types";
import { traceResult } from "../model/lineage";
import { assetUrl } from "../client/api";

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
              {cp.title || cp.id}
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
              <span>No recorded run</span>
            ))}
          {jobs.map((job) => (
            <div key={job.id}>
              <strong>
                {job.node_id} · {job.graph_id} @ {job.revision}
              </strong>
              <code>{job.id}</code>
              {Object.entries(job.inputs ?? {}).map(([port, id]) => (
                <div key={port}>
                  In · {port} → <a href={assetUrl(id)}>{id}</a>
                </div>
              ))}
              {Object.entries(job.outputs ?? {}).map(([port, id]) => (
                <div key={port}>
                  Out ·{" "}
                  <a href={assetUrl(id)} title={id}>
                    {port}
                  </a>
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}
