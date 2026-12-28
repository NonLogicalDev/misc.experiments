import { test, expect } from "bun:test";
import { graphPorts } from "../src/model/ports";
import {
  previewFor,
  plyFormat,
  registerPreview,
} from "../src/panels/previewRegistry";
import { previewWorkspace } from "../src/workspace/nodeViewers";
import { modelTargets } from "../src/panels/splatTargets";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewerPanel } from "../src/panels/ViewerPanel";
import { GraphView } from "../src/graph/GraphView";
const project = {
  id: "p",
  artifacts: [
    { id: "m", contentType: "model/vnd.spheredim.mesh+ply" },
    { id: "p", contentType: "model/vnd.spheredim.points+ply" },
  ],
  checkpoints: [{ id: "c", outputs: { mesh: "m", points: "p" } }],
};
const viewer = {
  id: "review",
  typedConfig: { "@type": "/spheredim.project.v1.ViewerNode" },
  dependencies: {
    geometry: { upstream: { nodeId: "scan", port: "mesh" } },
    other: { upstream: { nodeId: "fit", port: "result" } },
  },
  viewers: [
    {
      name: "Review",
      typedConfig: {
        "@type": "/spheredim.viewer.v1.ViewerPanel",
        module: "comparison",
      },
    },
  ],
};
const graph = {
  id: "g",
  revision: "2",
  content: {
    typedConfig: {
      nodes: [
        { id: "scan", checkpointId: "c" },
        { id: "fit", outputs: { result: {} } },
        viewer,
      ],
    },
  },
};
const job = {
  id: "j",
  graph_id: "g",
  revision: "2",
  node_id: "fit",
  outputs: { result: "f" },
  status: "complete",
};
test("ports use the selected revision, the recorded inputs and explicit saved outputs", () => {
  const ports = graphPorts(project, graph, [{ ...job, revision: "1" }]);
  expect(ports.bindings(viewer)).toEqual({
    values: { geometry: "m" },
    missing: ["other"],
  });
  expect(
    ports.input("review", "other", { ...job, inputs: { other: "pinned" } }),
  ).toBe("pinned");
  const html = renderToStaticMarkup(
    <GraphView
      project={project}
      resource={graph}
      attempts={[]}
      selected={null}
      onSelect={() => {}}
    />,
  );
  expect(html).toContain('aria-label="Preview output mesh"');
  expect(html).toContain('aria-label="Preview input geometry"');
  expect(html).not.toContain('aria-label="Preview input other"');
});
test("opening a custom viewer is explicit and passes only named bindings", () => {
  const bindings = graphPorts(project, graph, [job]).bindings(viewer);
  const base = { windows: [{ tabs: [{ title: "Project" }] }] };
  expect(
    previewWorkspace(
      base,
      new URLSearchParams("tab=graph"),
      project,
      viewer,
      graph,
      bindings,
    ),
  ).toBe(base);
  const w = previewWorkspace(
    base,
    new URLSearchParams("tab=node-review-0"),
    project,
    viewer,
    graph,
    bindings,
  );
  const panel = w.windows![1].tabs![0].root!.panel!;
  const html = renderToStaticMarkup(
    <ViewerPanel
      panel={panel}
      context={{
        project,
        attempts: [],
        selection: null,
        selectedCheckpoint: { id: "unexpected" },
        inspector: null,
        checkpointList: null,
        renderGraph: () => null,
      }}
    />,
  );
  expect(html).toContain("input.geometry=m&amp;input.other=f");
  expect(html).not.toContain("unexpected");
  expect(base.windows.length).toBe(1);
});
test("content registrations beat generic MIME and can be removed", () => {
  const file = {
    id: "file",
    mediaType: "application/json",
    contentType: "application/vnd.example+json; version=1",
  };
  const off = registerPreview("application/vnd.example+json", () => ({
    kind: "image",
  }));
  expect(previewFor(file, "result")?.kind).toBe("image");
  off();
  expect(previewFor(file, "result")?.kind).toBe("text");
  expect(
    previewFor({ id: "file", locations: ["preview.rad"] }, "out")?.kind,
  ).toBe("panel");
  expect(PLY()).toBe("gaussian-ply");
  function PLY() {
    return plyFormat(
      "ply\n" +
        ["f_dc_0", "opacity", "scale_0", "rot_0"]
          .map((k) => "property float " + k + "\n")
          .join("") +
        "end_header",
    );
  }
});
test("mesh sources exclude point clouds and splats", () => {
  expect(modelTargets(project, [], "mesh").choices.map((c) => c.id)).toEqual([
    "m",
  ]);
  expect(modelTargets(project, [], "splat").choices).toEqual([]);
});

test("an inspected legacy Gaussian uses its own paged result only after a receipt", () => {
  const legacy = {
    id: "legacy",
    checkpoints: [
      { id: "one", outputs: { fit: "raw" } },
      { id: "two", outputs: { preview: "stream" } },
    ],
    artifacts: [
      { id: "raw", locations: ["raw.ply"] },
      { id: "stream", locations: ["view.rad"] },
    ],
  };
  const page = {
    ...job,
    inputs: { fit: "raw" },
    outputs: { preview: "stream" },
  };
  expect(modelTargets(legacy, [page], "splat").aliases.size).toBe(0);
  expect(modelTargets(legacy, [], "splat", "raw").aliases.size).toBe(0);
  expect(modelTargets(legacy, [page], "splat", "raw").aliases.get("raw")).toBe(
    "stream",
  );
});

test("unavailable files cannot start a preview by MIME or extension", () => {
  for (const availability of ["EXPIRED", "EVICTED"] as const)
    expect(previewFor({ id: "a", availability, mediaType: "image/png", locations: ["a.rad"] }, "preview")).toBeUndefined();
});
