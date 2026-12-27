import type { Attempt, Checkpoint, Project } from "./types";

// Checkpoints can carry their parent's outputs. Only a receipt identifies
// which artifacts the attempt actually read and wrote.
export function recordedAttempts(checkpoint: Checkpoint, attempts: Attempt[]) {
  return attempts.filter((job) => {
    if (job.checkpoint_id && job.checkpoint_id !== checkpoint.id) return false;
    const origins = checkpoint.origins ?? [];
    if (!origins.length) return job.checkpoint_id === checkpoint.id;
    return origins.some(
      (origin) =>
        origin.attemptId === job.id &&
        origin.nodeId === job.node_id &&
        origin.graph?.id === job.graph_id &&
        origin.graph.revision === job.revision,
    );
  });
}

export function traceResult(
  project: Project,
  checkpoint: Checkpoint,
  attempts: Attempt[],
) {
  const seen = new Set<string>();
  const pending = [checkpoint];
  const steps: { checkpoint: Checkpoint; jobs: Attempt[] }[] = [];
  const byId = new Map(project.checkpoints?.map((c) => [c.id, c]));
  for (const result of pending) {
    if (seen.has(result.id)) continue;
    seen.add(result.id);
    const jobs = recordedAttempts(result, attempts);
    steps.push({ checkpoint: result, jobs });
    for (const id of result.parentIds ?? []) {
      const parent = byId.get(id);
      if (parent) pending.push(parent);
    }
  }
  return steps;
}
