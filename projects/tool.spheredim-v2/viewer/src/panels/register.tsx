import { ViewerPanel } from "./ViewerPanel";
import { ArtifactBinding } from "../inspector/Bindings";
import React, { lazy, Suspense, useState } from "react";
import { matchesType, types } from "../model/registry";
import {
  checkpointFor,
  filteredCheckpoint,
  registerPanel,
  type PanelProps,
} from "../workspace";
import { WebPanel } from "./WebPanel";
import ActivityPanel from "./ActivityPanel";
import { CameraPicker } from "../scene/CameraPicker";
import { ArtifactPanel } from "./ArtifactPanel";
const ModelPanel = lazy(() =>
  import("./ModelPanel").then(({ ModelPanel }) => ({ default: ModelPanel })),
);
const Scene = lazy(() => import("../scene/Scene"));
function GraphPanel({ panel, context }: PanelProps) {
  const config = panel.component?.typedConfig;
  const resources =
    context.project.resources?.filter((r) =>
      matchesType(r.content.typedConfig?.["@type"], types.graph),
    ) || [];
  const [index, setIndex] = useState(Math.max(0, resources.length - 1));
  const resource = config?.resourceId
    ? resources.find(
        (r) =>
          r.id === config.resourceId &&
          (!config.revision || r.revision === config.revision),
      )
    : (resources[index] ?? resources[0]);
  return resource ? (
    <div className="graph-picker">
      <div className="graph-options">
        {!config?.resourceId && resources.length > 1 && (
          <select
            aria-label="Graph"
            value={index}
            onChange={(e) => setIndex(+e.target.value)}
          >
            {resources.map((r, i) => (
              <option value={i} key={i}>
                {r.content.name || r.id} · {r.revision}
              </option>
            ))}
          </select>
        )}
        {context.checkpointList}
      </div>
      {context.renderGraph(resource)}
    </div>
  ) : (
    <div className="empty">Graph resource not found.</div>
  );
}
function ViewportPanel({ panel, context }: PanelProps) {
  const checkpoint = checkpointFor(panel, context);
  const config = panel.component?.typedConfig;
  if (!checkpoint)
    return <div className="empty">Select a checkpoint to view its scene.</div>;
  const filtered = filteredCheckpoint(
    checkpoint,
    config?.viewName,
    config?.layerIds,
  );
  return (
    <Suspense fallback={<div className="empty">Loading 3D viewer…</div>}>
      <Scene
        checkpoint={filtered}
        externalControls={config?.externalControls === true}
      />
    </Suspense>
  );
}
function InspectorPanel({ panel, context }: PanelProps) {
  if (!panel.checkpointId) return <>{context.inspector}</>;
  const checkpoint = checkpointFor(panel, context);
  return (
    <aside className="inspector">
      <div className="section-label">INSPECTOR</div>
      {checkpoint ? (
        <>
          <div className="kind">CHECKPOINT</div>
          <h2>{checkpoint.title || checkpoint.id}</h2>
          <p className="notes">{checkpoint.notes || "No notes."}</p>
          <h3>Outputs</h3>
          {Object.entries(checkpoint.outputs || {}).map(([port, id]) => (
            <ArtifactBinding
              key={port}
              port={port}
              id={id}
              project={context.project}
            />
          ))}
        </>
      ) : (
        <p className="notes">Pinned checkpoint not found.</p>
      )}
    </aside>
  );
}
function CheckpointListPanel({ context }: PanelProps) {
  return <>{context.checkpointList}</>;
}
export function registerBuiltinPanels() {
  registerPanel("spheredim.viewer.v1.ModelPanel", (props) => (
    <Suspense fallback={<div className="empty">Loading 3D viewer…</div>}>
      <ModelPanel {...props} />
    </Suspense>
  ));
  registerPanel("spheredim.viewer.v1.ViewerPanel", ViewerPanel);
  registerPanel("spheredim.viewer.v1.GraphPanel", GraphPanel);
  registerPanel("spheredim.viewer.v1.Viewport", ViewportPanel);
  registerPanel("spheredim.viewer.v1.Inspector", InspectorPanel);
  registerPanel("spheredim.viewer.v1.CheckpointList", CheckpointListPanel);
  registerPanel("spheredim.viewer.v1.ArtifactPanel", ArtifactPanel);
  registerPanel("spheredim.viewer.v1.CameraPicker", ({ panel, context }) => {
    const checkpoint = checkpointFor(panel, context);
    return checkpoint ? (
      <CameraPicker
        checkpoint={checkpoint}
        config={panel.component?.typedConfig}
      />
    ) : (
      <div className="empty">Select a checkpoint.</div>
    );
  });
  registerPanel("spheredim.viewer.v1.ActivityPanel", ({ context }) => (
    <ActivityPanel attempts={context.attempts} project={context.project} />
  ));
  registerPanel("spheredim.viewer.v1.WebPanel", ({ panel }) => (
    <WebPanel config={panel.component?.typedConfig} />
  ));
}
