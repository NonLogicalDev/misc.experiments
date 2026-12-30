import { resourcePrefix } from "../../src/client/resources";
import type { Attempt, Project } from "../../src/model/types";

// Only a recorded output establishes who wrote the file. Checkpoints may
// include files inherited from previous jobs, under the same or a new port.
export function sources(project: Project, attempts: Attempt[]) {
  const artifacts = new Map(project.artifacts?.map(a => [a.id, a]));
  const locations = new Map<string, string | null>();
  for (const item of artifacts.values())
    for (const path of item.locations ?? [])
      if (path.startsWith(resourcePrefix))
        locations.set(path, locations.has(path) && locations.get(path) !== item.id ? null : item.id);
  const writers = new Map<string, { job: Attempt; port: string } | null>();
  for (const job of attempts) {
    for (const [port, id] of Object.entries(job.outputs ?? {})) {
      if (!id) continue;
      const previous = writers.get(id);
      writers.set(id, previous === null || (previous && previous.job.id !== job.id) ? null : { job, port });
    }
  }
  const checkpoints = new Map(project.checkpoints?.map((cp, i) => [cp.id, { ...cp, number: i + 1 }]));
  function find(ref: string) {
    const id = locations.get(ref) ?? ref;
    const writer = writers.get(id);
    const checkpoint = writer?.job.checkpoint_id ? checkpoints.get(writer.job.checkpoint_id) : undefined;
    return { id, artifact: artifacts.get(id), writer, checkpoint };
  }
  function metadata(ref: string) {
    const { id, artifact, writer, checkpoint } = find(ref);
    const result: Record<string, string> = {};
    if (ref.startsWith(resourcePrefix)) result.resource = ref;
    if (artifact) {
      result.artifactId = id;
      for (const key of ["artifactType", "contentType", "mediaType", "sizeBytes"] as const) {
        const value = artifact[key];
        if (value) result[key] = value;
      }
      if (artifact.locations?.length) result.locations = JSON.stringify(artifact.locations);
    }
    if (writer) {
      const { job, port } = writer;
      Object.assign(result, {
        graphId: job.graph_id, graphRevision: job.revision, nodeId: job.node_id,
        attemptId: job.id, outputPort: port, inputs: JSON.stringify(job.inputs ?? {}),
      });
      if (job.checkpoint_id) result.checkpointId = job.checkpoint_id;
      if (checkpoint?.title) result.checkpointTitle = checkpoint.title;
      const upstream = Object.entries(job.inputs ?? {}).map(([input, value]) => {
        const source = find(value);
        const origin = source.writer?.job;
        return {
          input, artifactId: value, graphId: origin?.graph_id, graphRevision: origin?.revision,
          nodeId: origin?.node_id, outputPort: source.writer?.port, attemptId: origin?.id,
          checkpointId: origin?.checkpoint_id, checkpointTitle: source.checkpoint?.title,
        };
      });
      if (upstream.length) result.upstream = JSON.stringify(upstream);
    }
    return result;
  }
  return { find, metadata };
}

export type Sources = ReturnType<typeof sources>;

// Keep the data address in the layer, independent of provenance. If the
// layer uses a separate camera port, export a hidden pose layer for it too.
export function portableLayers(layers: import("../scene/layers").BoundLayer[], catalog: Sources) {
  const result = [...layers];
  for (const layer of layers) {
    const port = layer.cameraPort;
    if (!port || !layer.cameraId || result.some(l => l.port === port)) continue;
    let id = "poses";
    while (result.some(l => l.id === id)) id += "_";
    result.push({
      id, title: "Camera poses", port, format: "poses", artifact: layer.cameraId,
      matrix: layer.matrix, visible: false, size: 3, color: "",
    });
  }
  return result.map(layer => {
    const ref = layer.artifact;
    const { artifact } = catalog.find(ref);
    const uri = ref.startsWith(resourcePrefix) ? ref :
      artifact?.locations?.find(loc => loc.startsWith(resourcePrefix));
    const resource = layer.resource ?? uri;
    const prior = layer.metadata;
    const retain = !prior?.artifactId || !artifact || artifact.id === prior.artifactId;
    return {
      ...layer, resource, source: resource ? undefined : layer.source,
      metadata: { ...(retain && prior), ...catalog.metadata(ref) },
    };
  });
}
