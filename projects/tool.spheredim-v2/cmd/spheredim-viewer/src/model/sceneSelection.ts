import { matchesType } from "./registry";
import type {
  Attempt,
  Checkpoint,
  Node,
  Project,
  Selection,
} from "../model/types";
/** Preserve the last checkpoint while a computation is selected, preferring its published result. */
export function chooseSceneCheckpoint(
  project: Project | null,
  selection: Selection | null,
  node: Node | undefined,
  attempts: Attempt[],
  attemptId: string,
  lastId: string,
): Checkpoint | undefined {
  const checkpoints = project?.checkpoints || [];
  const byId = (id?: string) =>
    id ? checkpoints.find((c) => c.id === id) : undefined;
  if (selection?.kind === "checkpoint") return byId(selection.id);
  if (selection?.kind === "node") {
    if (
      matchesType(
        node?.typedConfig?.["@type"],
        "spheredim.project.v1.LoaderNode",
      ) &&
      node
    ) {
      const cp = byId(node.checkpointId);
      return {
        ...cp,
        id: cp?.id ?? node.id,
        title: node.title,
        outputs: Object.fromEntries(
          Object.entries(node.outputs ?? {})
            .filter(([, o]) => o.artifactId)
            .map(([port, o]) => [port, o.artifactId!]),
        ),
      };
    }
    const attempt = attempts.find((a) => a.id === attemptId) || attempts[0];
    const published =
      byId(attempt?.checkpoint_id) ||
      (attempt &&
        checkpoints.find((c) =>
          c.origins?.some(
            (origin) =>
              origin.attemptId === attempt.id &&
              origin.nodeId === selection.id &&
              origin.graph?.id === selection.graph &&
              origin.graph.revision === selection.revision,
          ),
        ));
    if (node?.viewers?.length) return published || byId(node.checkpointId);
    return (
      published ||
      byId(node?.checkpointId) ||
      byId(lastId) ||
      byId(project?.preferredCheckpointId) ||
      checkpoints[0]
    );
  }
  return byId(lastId) || byId(project?.preferredCheckpointId) || checkpoints[0];
}
