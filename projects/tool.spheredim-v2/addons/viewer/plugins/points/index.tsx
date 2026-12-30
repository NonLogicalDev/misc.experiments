import { lazy, Suspense } from "react";
import { CameraPicker } from "../../src/scene/CameraPicker";
import {
  registerPanel,
  checkpointFor,
  filteredCheckpoint,
  type PanelProps,
} from "../../src/workspace";

const Scene = lazy(() => import("../../src/scene/Scene"));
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

export function register() {
  registerPanel("spheredim.viewer.v1.Viewport", ViewportPanel);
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
}
