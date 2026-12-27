import { projectBase } from "../client/api";
import { checkpointFor, type PanelProps } from "../workspace";

export function ViewerPanel({ panel, context }: PanelProps) {
  const config = panel.component?.typedConfig;
  const name = config?.module;
  if (typeof name !== "string" || !name || name === "." || name === "..")
    return <div className="empty">Missing viewer name</div>;
  const checkpoint = checkpointFor(panel, context);
  const path = projectBase + "/viewers/" + encodeURIComponent(name) + "/";
  const query = new URLSearchParams();
  for (const [port, id] of Object.entries(panel.inputs ?? {}))
    query.set("input." + port, id);
  if (checkpoint && !panel.inputs) query.set("checkpoint", checkpoint.id);
  const selected = context.selection;
  if (selected?.kind === "node") {
    query.set("graph", selected.graph);
    query.set("revision", selected.revision);
    query.set("node", selected.id);
    if (context.selectedAttempt)
      query.set("attempt", context.selectedAttempt.id);
  }
  return <iframe title={config?.title || name} src={path + "?" + query} />;
}
