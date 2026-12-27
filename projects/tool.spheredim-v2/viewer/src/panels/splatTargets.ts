import { resolveCheckpoint } from "../model/checkpoints";
import { matchesType } from "../model/registry";
import type { Attempt, Checkpoint, Project } from "../model/types";
import type { LayoutSpec, WorkspaceSpec } from "../workspace";
import type { PoseSample } from "../scene/poseCollection";

type SplatFormat = "gaussian-ply" | "splat" | "spz" | "rad";
export type ModelFormat = SplatFormat | "mesh-ply";
export type SplatTarget = {
  id: string;
  checkpoint: string;
  title: string;
  port: string;
  format: SplatFormat;
  cameraId?: string;
  tracks?: unknown;
  scene?: string;
};

const formats: Record<string, SplatFormat> = {
  "model/vnd.spheredim.splat+ply": "gaussian-ply",
  "model/vnd.spheredim.splat+rad": "rad",
  "model/vnd.spheredim.splat+spz": "spz",
  "model/vnd.spheredim.splat": "splat",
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
  const checkpoints = new Map(project.checkpoints?.map((cp) => [cp.id, cp]));
  const types = new Map(
    project.artifacts?.map((a) => [a.id, a.contentType ?? a.mediaType]),
  );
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
    if (!cp || !id || targets.has(id)) return;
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
        cameraId: cameras.size === 1 ? [...cameras][0] : undefined,
        scene: capture(cp, checkpoints),
      });
    }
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
  const labels = choices.map((t) => t.title);
  for (const t of choices) {
    if (labels.indexOf(t.title) !== labels.lastIndexOf(t.title))
      t.title += " · " + t.id;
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
