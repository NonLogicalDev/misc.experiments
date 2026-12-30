import { unavailableReason } from "../model/types";
import { modelFormats, modelSourceKey } from "./previewRegistry";
import { resolveCheckpoint } from "../model/checkpoints";
import { matchesType } from "../model/registry";
import type { Attempt, Checkpoint, Node, Project, RetentionTag } from "../model/types";
import type { LayoutSpec, WorkspaceSpec } from "../workspace";
import type { PoseSample } from "../scene/poseCollection";

type SplatFormat = "gaussian-ply" | "splat" | "spz" | "rad";
export type ModelFormat =
  SplatFormat | "mesh-ply" | "points-ply" | "poses" | "usdz" | "usda";
export type SplatTarget = {
  id: string;
  checkpoint: string;
  checkpointTag?: RetentionTag;
  artifactTag?: RetentionTag;
  title: string;
  port: string;
  format: Exclude<ModelFormat, "poses">;
  cameraId?: string;
  tracks?: unknown;
  scene?: string;
  number?: number;
  published?: number;
  origin?: string;
};

// Only compare viewpoints when both results descend from the same capture.
function capture(checkpoint: Checkpoint, checkpoints: Map<string, Checkpoint>) {
  const seen = new Set<string>();
  const roots = new Set<string>();
  const pending = [checkpoint];
  for (const cp of pending) {
    if (seen.has(cp.id)) continue;
    seen.add(cp.id);
    if (!cp.parentIds?.length) roots.add(cp.id);
    for (const id of cp.parentIds ?? []) {
      const parent = checkpoints.get(id);
      if (!parent) return;
      pending.push(parent);
    }
  }
  if (roots.size === 1) return [...roots][0];
}

/** Build a catalog from published results. Viewing a result never changes the graph selection. */
export function splatTargets(project: Project, attempts: Attempt[]) {
  return modelTargets(project, attempts, "splat");
}
export function modelTargets(
  project: Project,
  attempts: Attempt[],
  family: ReturnType<typeof modelSourceKey>,
  verifiedGaussian?: string,
) {
  const formats = Object.fromEntries(
    Object.entries(modelFormats).filter(
      ([, fmt]) =>
        fmt !== "poses" && fmt !== "usda" && modelSourceKey(fmt) === family,
    ),
  ) as Record<string, SplatTarget["format"]>;
  const checkpoints = new Map(project.checkpoints?.map((cp) => [cp.id, cp]));
  const types = new Map(
    project.artifacts?.map((a) => [a.id, a.contentType ?? a.mediaType]),
  );
  // Older imports only recorded the file encoding. A PLY header or an explicit
  // model panel can identify a Gaussian. A generic .ply suffix cannot.
  for (const asset of project.artifacts ?? []) {
    if (
      !asset.contentType &&
      asset.locations?.[0]?.toLowerCase().endsWith(".rad")
    )
      types.set(asset.id, "model/vnd.spheredim.splat+rad");
  }
  if (verifiedGaussian)
    types.set(verifiedGaussian, "model/vnd.spheredim.splat+ply");
  const targets = new Map<string, SplatTarget>();
  const names = new Map<string, string>();

  // Newer workspace revisions supersede older labels and independent camera bindings.
  function visit(layout?: LayoutSpec, title?: string) {
    if (layout?.split) {
      visit(layout.split.first, title);
      visit(layout.split.second, title);
    }
    const panel = layout?.panel;
    const config = panel?.component?.typedConfig;
    if (
      !panel?.checkpointId ||
      !matchesType(config?.["@type"], "spheredim.viewer.v1.ModelPanel")
    )
      return;
    if (!config || !Object.values(formats).includes(config.format)) return;
    const cp = resolveCheckpoint(project, checkpoints.get(panel.checkpointId));
    const id = cp?.outputs?.[config.port];
    if (
      !cp ||
      !id ||
      (family !== "points" &&
        types.get(id) === "model/vnd.spheredim.points+ply") ||
      targets.has(id)
    )
      return;
    if (panel.component?.name) names.set(id, panel.component.name);
    targets.set(id, {
      id,
      checkpoint: cp.id,
      title: title || cp.title || cp.id,
      port: config.port,
      format: config.format,
      cameraId: config.cameraArtifactId ?? cp.outputs?.[config.cameraPort],
      tracks: config.tracks,
      scene: capture(cp, checkpoints),
    });
  }
  for (const r of [...(project.resources ?? [])].reverse()) {
    if (
      !matchesType(
        r.content.typedConfig?.["@type"],
        "spheredim.viewer.v1.Workspace",
      )
    )
      continue;
    const workspace = r.content.typedConfig as WorkspaceSpec;
    for (const w of workspace.windows ?? [])
      for (const tab of w.tabs ?? []) visit(tab.root, tab.title);
  }

  // A merge has no single parent to inherit from. Its producing node may
  // explicitly bind a camera even when the latest workspace predates it.
  const producers = new Map<string, Node>();
  for (const resource of project.resources ?? []) {
    const graph = resource.content.typedConfig;
    if (!matchesType(graph?.["@type"], "spheredim.project.v1.Graph")) continue;
    for (const node of graph?.nodes ?? [])
      producers.set(JSON.stringify([resource.id, resource.revision, node.id]), node);
  }
  function originCamera(cp: Checkpoint, port: string, format: SplatTarget["format"],
                        inherited: Record<string, string>) {
    const bindings = new Map<string, { cameraId: string; tracks?: unknown }>();
    for (const { graph, nodeId } of cp.origins ?? []) {
      if (!graph || !nodeId) continue;
      const node = producers.get(JSON.stringify([graph.id, graph.revision, nodeId]));
      for (const viewer of node?.viewers ?? []) {
        const config = viewer.typedConfig;
        if (!config || config.port !== port || config.format !== format ||
            !matchesType(config["@type"], "spheredim.viewer.v1.ModelPanel")) continue;
        const cameraId = config.cameraArtifactId ?? inherited[config.cameraPort];
        if (!cameraId) continue;
        const binding = { cameraId, tracks: config.tracks };
        bindings.set(JSON.stringify(binding), binding);
      }
    }
    // Conflicting explicit bindings must not silently choose a different track.
    if (bindings.size > 1) return { cameraId: undefined };
    return bindings.values().next().value;
  }

  // A new attempt may finish before a workspace has been updated to feature it.
  for (const cp of checkpoints.values()) {
    for (const [port, id] of Object.entries(cp.outputs ?? {})) {
      const format = formats[types.get(id) ?? ""];
      if (!format || targets.has(id)) continue;
      const inherited = resolveCheckpoint(project, cp)?.outputs ?? {};
      const cameras = new Set(
        Object.values(inherited).filter((a) =>
          [
            "application/vnd.spheredim.track+json",
            "application/vnd.spheredim.poses+json",
          ].includes(types.get(a) ?? ""),
        ),
      );
      targets.set(id, {
        id,
        checkpoint: cp.id,
        title: cp.title || cp.id,
        port,
        format,
        ...(originCamera(cp, port, format, inherited) ?? {
          cameraId: cameras.size === 1 ? [...cameras][0] : undefined,
        }),
        scene: capture(cp, checkpoints),
      });
    }
  }

  // Historical bindings remain inspectable but cannot be preview targets.
  for (const asset of project.artifacts ?? []) {
    if (!unavailableReason(asset)) continue;
    targets.delete(asset.id);
    names.delete(asset.id);
    for (const target of targets.values())
      if (target.cameraId === asset.id) target.cameraId = undefined;
  }

  // A paging receipt, unlike inherited outputs or similar names, proves exactly
  // which full-size model the browser can replace with a streamed preview.
  const aliases = new Map<string, string>();
  for (const job of attempts) {
    if (job.status !== "complete") continue;
    const sources = Object.values(job.inputs ?? {}).filter(
      (id) => targets.get(id)?.format === "gaussian-ply",
    );
    const pages = Object.values(job.outputs ?? {}).filter(
      (id) => targets.get(id)?.format === "rad",
    );
    if (sources.length !== 1 || pages.length !== 1) continue;
    const source = targets.get(sources[0])!;
    const page = targets.get(pages[0])!;
    page.cameraId ??= source.cameraId;
    if (!aliases.has(source.id)) aliases.set(source.id, page.id);
  }
  const choices = [...targets.values()].filter((t) => !aliases.has(t.id));
  // A named component can identify the default source of a generic viewer tab.
  // Shared component names identify the renderer, so retain their tab titles.
  const counts = new Map<string, number>();
  for (const name of names.values())
    counts.set(name, (counts.get(name) ?? 0) + 1);
  for (const t of choices) {
    const name = names.get(t.id);
    if (name && counts.get(name) === 1) t.title = name;
  }
  // The picker shows the number separately. Only ports within one checkpoint
  // need extra detail when their titles match.
  const labels = choices.map(t => t.checkpoint + "\n" + t.title);
  choices.forEach((t, i) => {
    if (labels.indexOf(labels[i]) !== labels.lastIndexOf(labels[i]))
      t.title += " · " + t.port;
  });
  // Keep default selection independent of the sort order in the picker.
  const numbers = new Map(project.checkpoints?.map((cp, i) => [cp.id, i + 1]));
  const tags = new Map(project.artifacts?.map((asset) => [asset.id, asset.retentionTag]));
  for (const t of choices) {
    const job = attempts.find((a) =>
      a.status === "complete" && a.checkpoint_id === t.checkpoint &&
      Object.values(a.outputs ?? {}).includes(t.id)
    );
    t.number = numbers.get(t.checkpoint);
    t.checkpointTag = checkpoints.get(t.checkpoint)?.retentionTag;
    t.artifactTag = tags.get(t.id);
    if (job) {
      const stamp = Date.parse(job.updated_at ?? "");
      if (Number.isFinite(stamp)) t.published = stamp;
      t.origin = job.graph_id + "@" + job.revision + "/" + job.node_id;
    }
  }
  return { choices, aliases };
}

export function correspondingPose(sample: PoseSample, photos: PoseSample[]) {
  if (sample.sourceFrame != null)
    return photos.findIndex(
      (other) => other.sourceFrame === sample.sourceFrame,
    );
  if (sample.name)
    return photos.findIndex((other) => other.name === sample.name);
  return -1;
}

// A stage artifact describes named inputs. A raw file preview can borrow
// its pinned panel's bindings only when the document identifies one set.
export function stageInputs(project: Project, id: string) {
  const bindings = new Map<string, Record<string, string>>();
  function visit(root?: LayoutSpec) {
    if (root?.split) {
      visit(root.split.first);
      visit(root.split.second);
    }
    const panel = root?.panel,
      config = panel?.component?.typedConfig;
    if (
      !panel?.inputs ||
      config?.format !== "usda" ||
      panel.inputs[config.port] !== id ||
      !matchesType(config["@type"], "spheredim.viewer.v1.ModelPanel")
    )
      return;
    bindings.set(
      JSON.stringify(
        Object.entries(panel.inputs).sort(([a], [b]) => a.localeCompare(b)),
      ),
      panel.inputs,
    );
  }
  for (const r of project.resources ?? []) {
    if (
      !matchesType(
        r.content.typedConfig?.["@type"],
        "spheredim.viewer.v1.Workspace",
      )
    )
      continue;
    const workspace = r.content.typedConfig as WorkspaceSpec;
    for (const win of workspace.windows ?? [])
      for (const tab of win.tabs ?? []) visit(tab.root);
  }
  return bindings.size === 1 ? bindings.values().next().value : undefined;
}
