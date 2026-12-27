import type { Checkpoint, Project } from "./types";
import { matchesType, types } from "./registry";

export function resolveCheckpoint(
  project: Project,
  checkpoint?: Checkpoint,
): Checkpoint | undefined {
  if (!checkpoint) return undefined;
  let result = { ...checkpoint, outputs: { ...checkpoint.outputs } };
  const seen = new Set([checkpoint.id]);
  let parent =
    checkpoint.parentIds?.length === 1 ? checkpoint.parentIds[0] : undefined;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const prior = project.checkpoints?.find((c) => c.id === parent);
    if (!prior) break;
    result = {
      ...result,
      outputs: { ...prior.outputs, ...result.outputs },
      views: result.views?.length ? result.views : prior.views,
    };
    parent = prior.parentIds?.length === 1 ? prior.parentIds[0] : undefined;
  }
  return result;
}
export function filteredCheckpoint(
  checkpoint: Checkpoint,
  viewName?: string,
  layerIds?: string[],
): Checkpoint {
  const views = checkpoint.views
    ?.filter((view) => !viewName || view.name === viewName)
    .map((view) => {
      if (
        !layerIds?.length ||
        !matchesType(view.typedConfig?.["@type"], types.scene)
      )
        return view;
      return {
        ...view,
        typedConfig: {
          ...view.typedConfig,
          layers: (view.typedConfig?.layers || []).filter(
            (layer: { id?: string }) => layer.id && layerIds.includes(layer.id),
          ),
        },
      };
    });
  return { ...checkpoint, views };
}
