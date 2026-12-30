import { lazy, Suspense } from "react";
import { registerPanel } from "../../src/workspace";
import { registerModelPreviews } from "./previews";

const ModelPanel = lazy(() =>
  import("../../src/panels/ModelPanel").then(({ ModelPanel }) => ({ default: ModelPanel })),
);

export function register() {
  registerModelPreviews();
  registerPanel("spheredim.viewer.v1.ModelPanel", (props) => (
    <Suspense fallback={<div className="empty">Loading 3D viewer…</div>}>
      <ModelPanel {...props} />
    </Suspense>
  ));
}
