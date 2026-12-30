import { registerPanel } from "../../src/workspace";
import { ViewerPanel } from "../../src/panels/ViewerPanel";
import { WebPanel } from "../../src/panels/WebPanel";

export function register() {
  registerPanel("spheredim.viewer.v1.ViewerPanel", ViewerPanel);
  registerPanel("spheredim.viewer.v1.WebPanel", ({ panel }) => (
    <WebPanel config={panel.component?.typedConfig} />
  ));
}
