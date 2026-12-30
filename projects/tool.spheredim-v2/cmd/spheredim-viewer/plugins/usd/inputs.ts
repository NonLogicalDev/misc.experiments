import type { Project } from "../../src/model/types";
import { resolveCheckpoint } from "../../src/model/checkpoints";
import { matchesType } from "../../src/model/registry";
import type { LayoutSpec, WorkspaceSpec } from "../../src/workspace";

// A stage artifact describes named inputs. A raw file preview can borrow
// its pinned panel's bindings only when the document identifies one set.
export function stageInputs(project: Project, id: string) {
  const bindings = new Map<string, Record<string, string>>();
  function add(inputs: Record<string, string>) {
    const entries = Object.entries(inputs).sort(([a], [b]) => a.localeCompare(b));
    bindings.set(JSON.stringify(entries), inputs);
  }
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
    add(panel.inputs);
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
  // Graph outputs need not have a saved workspace tab. Use the checkpoint
  // that publishes the stage, including any inherited poses. Never mix
  // outputs from different revisions or override conflicting panel bindings.
  if (!bindings.size) {
    for (const checkpoint of project.checkpoints ?? []) {
      if (!Object.values(checkpoint.outputs ?? {}).includes(id)) continue;
      const outputs = resolveCheckpoint(project, checkpoint)?.outputs;
      if (outputs) add(outputs);
    }
  }
  return bindings.size === 1 ? bindings.values().next().value : undefined;
}
