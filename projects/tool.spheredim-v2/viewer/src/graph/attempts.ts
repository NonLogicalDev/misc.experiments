import type { Attempt, Resource } from "../model/types";

export function graphKey(resource: Resource) {
  return resource.id + "@" + resource.revision;
}

// The server lists receipts by most recent update first. An old attempt
// must not wake up a node that has since finished a retry.
export function graphActivity(attempts: Attempt[]) {
  const latest = new Map<string, Map<string, Attempt>>();
  const running = new Set<string>();
  for (const job of attempts) {
    const key = job.graph_id + "@" + job.revision;
    const nodes = latest.get(key) ?? new Map<string, Attempt>();
    if (nodes.has(job.node_id)) continue;
    nodes.set(job.node_id, job);
    latest.set(key, nodes);
    if (job.status === "running") running.add(key);
  }
  return { latest, running };
}
