import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphView } from "../src/graph/GraphView";
import type { Attempt, Resource } from "../src/model/types";
import { registerBuiltinPanels } from "../src/panels/register";
import { Workspace } from "../src/workspace";

registerBuiltinPanels();

const result = { id: "saved" };
const job = {
  graph_id: "pipeline",
  revision: "2",
  id: "current",
  node_id: "train",
  status: "running",
};
const previous = {
  ...job,
  id: "prior",
  status: "complete",
  checkpoint_id: result.id,
};
const graph = (id: string, revision: string, loader = false) => ({
  id,
  revision,
  content: {
    typedConfig: {
      "@type": "/spheredim.project.v1.Graph",
      nodes: ["train", "page"].map((name) => ({
        id: name,
        viewers: [{ name: "Render" }, { name: "Metrics" }],
        checkpointId: loader && name === "train" ? result.id : undefined,
        typedConfig: {
          "@type":
            "/spheredim.project.v1." + (loader ? "LoaderNode" : "CommandNode"),
        },
      })),
    },
  },
});

function render(attempts: Attempt[], pin?: Resource) {
  const project = {
    id: "p",
    resources: [
      graph("pipeline", "1"),
      graph("pipeline", "2"),
      graph("operations", "1", true),
    ],
    checkpoints: [result],
  };
  const selection = { kind: "checkpoint" as const, id: result.id };
  const panel = {
    component: {
      typedConfig: {
        "@type": "/spheredim.viewer.v1.GraphPanel",
        resourceId: pin?.id,
        revision: pin?.revision,
      },
    },
  };
  return renderToStaticMarkup(
    <Workspace
      workspace={{ windows: [{ tabs: [{ root: { panel } }] }] }}
      context={{
        project,
        attempts,
        selection,
        inspector: null,
        checkpointList: null,
        renderGraph: (resource) => (
          <GraphView
            resource={resource}
            selected={selection}
            result={result}
            project={project}
            attempts={attempts}
            onSelect={() => {}}
          />
        ),
      }}
    />,
  );
}

test("active commands remain visible over the selected checkpoint", () => {
  const html = render([
    job,
    { ...job, id: "second", node_id: "page" },
    previous,
  ]);
  expect(html).toContain("pipeline · 2 · Running");
  expect(html.match(/data-status="running"/g)).toHaveLength(2);
});

test("saved operations and other revisions do not pulse for a matching node name", () => {
  const saved = render([job, previous], graph("operations", "1"));
  expect(saved).toContain('data-status="complete"');
  expect(saved).not.toContain('data-status="running"');
  expect(render([job, previous], graph("pipeline", "1"))).not.toContain(
    'data-status="running"',
  );
});

test("terminal retries clear running indicators and restore the default graph", () => {
  for (const status of ["complete", "failed", "canceled"]) {
    const html = render([{ ...job, id: "latest", status }, job, previous]);
    expect(html).not.toContain('data-status="running"');
    expect(html).not.toContain("· Running");
    expect(html).toContain("is-loader");
  }
});

test("graph cards link directly to each viewer on the right graph revision", () => {
  const html = render([job, previous]);
  expect(html).toContain(
    "node=train&amp;graph=pipeline&amp;revision=2&amp;tab=node-train-0",
  );
  expect(html).toContain(
    "node=page&amp;graph=pipeline&amp;revision=2&amp;tab=node-page-1",
  );
});
