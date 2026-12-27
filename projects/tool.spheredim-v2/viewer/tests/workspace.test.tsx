import React from "react";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Workspace,
  filteredCheckpoint,
  registerPanel,
  resolveCheckpoint,
  type PanelContext,
} from "../src/workspace";
import { types } from "../src/model/registry";

import { registerBuiltinPanels } from "../src/panels/register";
registerBuiltinPanels();
const context: PanelContext = {
  project: {
    id: "p",
    checkpoints: [
      {
        id: "one",
        outputs: { data: "a" },
        views: [
          {
            name: "main",
            typedConfig: {
              "@type": "/" + types.scene,
              layers: [{ id: "track" }, { id: "points" }],
            },
          },
        ],
      },
      { id: "two", parentIds: ["one"], outputs: { score: "b" } },
    ],
    resources: [
      {
        id: "g",
        revision: "1",
        content: { typedConfig: { "@type": "/" + types.graph } },
      },
    ],
  },
  attempts: [],
  selection: null,
  checkpointList: <div>Checkpoints content</div>,
  inspector: <div>Inspector content</div>,
  renderGraph: (resource) => <div>Graph {resource.id}</div>,
};
const panel = (type: string, extra: Record<string, unknown> = {}) => ({
  panel: {
    id: type,
    component: { typedConfig: { "@type": "/" + type, ...extra } },
  },
});
test("nested splits use registered builtins and custom panels with unknown fallback", () => {
  registerPanel("/example.v1.Custom", () => <div>Custom content</div>);
  const workspace = {
    windows: [
      {
        tabs: [
          {
            title: "Overview",
            root: {
              split: {
                fraction: 0.3,
                first: panel("spheredim.viewer.v1.CheckpointList"),
                second: {
                  split: {
                    vertical: true,
                    first: panel("spheredim.viewer.v1.GraphPanel", {
                      resourceId: "g",
                      revision: "1",
                    }),
                    second: panel("example.v1.Custom"),
                  },
                },
              },
            },
          },
        ],
      },
    ],
  };
  const html = renderToStaticMarkup(
    <Workspace workspace={workspace} context={context} />,
  );
  expect(html).toContain("Checkpoints content");
  expect(html).toContain("Graph g");
  expect(html).toContain("Custom content");
  expect(html).toContain("workspace-split vertical");
  const missing = renderToStaticMarkup(
    <Workspace
      workspace={{
        windows: [{ tabs: [{ root: panel("example.v1.Missing") }] }],
      }}
      context={context}
    />,
  );
  expect(missing).toContain("Unsupported panel: example.v1.Missing");
});
test("single parent inheritance and view/layer filters do not mutate original", () => {
  const resolved = resolveCheckpoint(
    context.project,
    context.project.checkpoints![1],
  )!;
  expect(resolved.outputs).toEqual({ data: "a", score: "b" });
  const filtered = filteredCheckpoint(resolved, "main", ["track"]);
  expect(filtered.views?.[0].typedConfig?.layers).toEqual([{ id: "track" }]);
  expect(
    context.project.checkpoints![0].views?.[0].typedConfig?.layers,
  ).toHaveLength(2);
  expect(filteredCheckpoint(resolved, "absent").views).toEqual([]);
});
