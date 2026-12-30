import { expect, onTestFinished, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { registerModelPreviews } from "../plugins/models/previews";
import { ArtifactPanel } from "../src/panels/ArtifactPanel";
import {
  checkpointFor, panelRegistry, registerPanel, Workspace,
  type PanelContext, type PanelProps, type WorkspaceSpec,
} from "../src/workspace";
import { previewWorkspace } from "../src/workspace/nodeViewers";

const model = "spheredim.viewer.v1.ModelPanel";
const component = {
  typedConfig: { "@type": "/" + model, port: "preview", format: "rad", cameraPort: "cameras" },
};
const panel = { checkpointId: "paged", component };
const scene = { windows: [{ tabs: [{ root: { panel } }] }] };
const context: PanelContext = {
  project: {
    id: "p",
    artifacts: [
      { id: "raw", contentType: "model/vnd.spheredim.splat+ply", locations: ["output/cloud.ply"] },
      { id: "route", contentType: "application/vnd.spheredim.poses+json", locations: ["capture/poses.json"] },
      { id: "page", contentType: "model/vnd.spheredim.splat+rad", locations: ["output/preview.rad"] },
    ],
    checkpoints: [
      { id: "fit", outputs: { splat: "raw", cameras: "route" } },
      { id: "paged", parentIds: ["fit"], outputs: { preview: "page" } },
    ],
    resources: [{ id: "layout", revision: "2", content: { typedConfig: {
      "@type": "/spheredim.viewer.v1.Workspace", ...scene,
    } } }],
  },
  attempts: [{
    id: "run", graph_id: "scan", revision: "1", node_id: "page", checkpoint_id: "paged",
    status: "complete", inputs: { splat: "raw" }, outputs: { preview: "page" },
  }],
  selection: null, inspector: null, checkpointList: null, renderGraph: () => null,
};

// A text renderer shows the public panel bindings without needing WebGL.
function FileNames({ panel, context }: PanelProps) {
  const outputs = checkpointFor(panel, context)?.outputs ?? {};
  const spec = panel.component!.typedConfig!;
  const camera = spec.cameraArtifactId ?? outputs[spec.cameraPort];
  const ids = new Set([outputs[spec.port], camera, ...Object.values(panel.inputs ?? {})]);
  const files = context.project.artifacts!.filter(a => ids.has(a.id));
  return <output>{files.map(a => a.locations![0].split("/").pop()).join(", ")}</output>;
}

function render(workspace: WorkspaceSpec, viewer = context) {
  onTestFinished(registerModelPreviews());
  for (const [name, viewer] of [[model, FileNames], ["spheredim.viewer.v1.ArtifactPanel", ArtifactPanel]] as const) {
    const previous = panelRegistry.get(name);
    registerPanel(name, viewer);
    onTestFinished(() => {
      if (previous) registerPanel(name, previous);
      else panelRegistry.delete(name);
    });
  }
  return renderToStaticMarkup(<Workspace workspace={workspace} context={viewer} />);
}

test("opening the raw RAD file does not include its configured scene camera", () => {
  const route = new URLSearchParams("tab=preview&asset=page&port=preview&side=output");
  const html = render(previewWorkspace({}, route, context.project));
  expect(html).toContain("<output>preview.rad</output>");
  expect(html).not.toContain("poses.json");
});

test("opening a raw Gaussian PLY preserves that file despite a completed paging receipt", () => {
  const route = new URLSearchParams("tab=preview&asset=raw&port=splat&side=output");
  const html = render(previewWorkspace({}, route, context.project));
  expect(html).toContain("<output>cloud.ply</output>");
  expect(html).toContain('download="cloud.ply"');
  expect(html).not.toContain("Paged preview");
  expect(html).not.toContain("preview.rad");
  expect(html).not.toContain("poses.json");
});

test("the only pose file at a checkpoint is never inferred for a raw file", () => {
  const project = { ...context.project, resources: [] };
  const route = new URLSearchParams("tab=preview&asset=raw&port=splat&side=output");
  const html = render(previewWorkspace({}, route, project), { ...context, project, attempts: [] });
  expect(html).toContain("<output>cloud.ply</output>");
  expect(html).not.toContain("poses.json");
});

test("the configured scene still opens its paged model and camera track together", () => {
  expect(render(scene)).toContain("<output>poses.json, preview.rad</output>");
});

test("a graph viewer still receives its explicitly bound camera and model", () => {
  const node = {
    id: "review", typedConfig: { "@type": "/spheredim.project.v1.ViewerNode" },
    dependencies: { preview: { artifactId: "page" }, cameras: { artifactId: "route" } },
    viewers: [component],
  };
  const route = new URLSearchParams("tab=node-review-0");
  const workspace = previewWorkspace({}, route, context.project, node, undefined,
    { values: { preview: "page", cameras: "route" }, missing: [] });
  expect(render(workspace)).toContain("<output>poses.json, preview.rad</output>");
});
