import { register as registerScene } from "../plugins/scene";
import React from "react";
import { expect, test, onTestFinished } from "bun:test";
import { register as registerUSD } from "../plugins/usd";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelPanel, plyHasFaces } from "../src/panels/ModelPanel";
import type { PanelContext } from "../src/workspace";

registerScene();
const bytes = (text: string) =>
  new TextEncoder().encode(text).buffer as ArrayBuffer;
test("point-cloud layers stay available during loading and the layout export follows plugin registration", () => {
  const layers = ["garden", "living", "rooms"].map((id) => ({
    id,
    sources: { points: id },
    representation: {
      typedConfig: { "@type": "/spheredim.viewer.v1.PointCloud" },
    },
  }));
  const checkpoint = {
    id: "c",
    outputs: { garden: "a", living: "b", rooms: "c" },
  };
  const context: PanelContext = {
    project: { id: "p", checkpoints: [checkpoint] },
    attempts: [],
    selection: { kind: "checkpoint", id: "c" },
    selectedCheckpoint: checkpoint,
    checkpointList: null,
    inspector: null,
    renderGraph: () => null,
  };
  const panel = {
    component: { typedConfig: { format: "points-ply", layers } },
  };
  const html = renderToStaticMarkup(
    <ModelPanel context={context} panel={panel} />,
  );
  expect(html).toContain("Layers");
  expect(html).toContain("Point shape");
  expect(html).toContain("Point size");
  for (const { id } of layers) expect(html).toContain(id);
  expect(html).toContain("Loading 3 point clouds");
  expect(html.match(/role="status"/g)).toHaveLength(1);
  expect(html).not.toContain("Save layout");
  const remove = registerUSD();
  onTestFinished(remove);
  expect(renderToStaticMarkup(
    <ModelPanel context={context} panel={panel} />,
  )).toContain("Save layout");
  remove();
  expect(renderToStaticMarkup(
    <ModelPanel context={context} panel={panel} />,
  )).not.toContain("Save layout");
});

test("detects triangle mesh PLY headers for both ASCII and binary", () => {
  expect(
    plyHasFaces(bytes("ply\nformat ascii 1.0\nelement face 12\nend_header\n")),
  ).toBe(true);
  expect(
    plyHasFaces(
      bytes(
        "ply\nformat binary_little_endian 1.0\nelement face 5\nend_header\n",
      ),
    ),
  ).toBe(true);
  expect(
    plyHasFaces(
      bytes(
        "ply\nformat ascii 1.0\nelement vertex 3\nelement face 0\nend_header\n",
      ),
    ),
  ).toBe(false);
});
test("uses selected checkpoint output and gives useful empty states", () => {
  const context: PanelContext = {
    project: {
      id: "p",
      checkpoints: [{ id: "c", outputs: { model: "asset" } }],
    },
    attempts: [],
    selection: { kind: "checkpoint", id: "c" },
    selectedCheckpoint: { id: "c", outputs: { model: "asset" } },
    checkpointList: null,
    inspector: null,
    renderGraph: () => null,
  };
  const panel = {
    component: { typedConfig: { port: "model", format: "gaussian-ply" } },
  };
  expect(
    renderToStaticMarkup(<ModelPanel context={context} panel={panel} />),
  ).toContain("model-canvas");
  expect(
    renderToStaticMarkup(
      <ModelPanel
        context={context}
        panel={{
          component: { typedConfig: { port: "missing", format: "mesh-ply" } },
        }}
      />,
    ),
  ).toContain("No model artifact");
  expect(
    renderToStaticMarkup(
      <ModelPanel
        context={context}
        panel={{
          component: { typedConfig: { port: "model", format: "unknown" } },
        }}
      />,
    ),
  ).toContain("supported format");
});

test("a single point cloud offers size and shape without requiring a layer list", () => {
  const checkpoint = { id: "c", outputs: { cloud: "scan" } };
  const context: PanelContext = {
    project: { id: "p", checkpoints: [checkpoint] },
    attempts: [],
    selection: { kind: "checkpoint", id: "c" },
    selectedCheckpoint: checkpoint,
    checkpointList: null,
    inspector: null,
    renderGraph: () => null,
  };
  const render = (format: string) => renderToStaticMarkup(
    <ModelPanel context={context} panel={{ component: { typedConfig: { port: "cloud", format } } }} />,
  );
  const cloud = render("points-ply");
  expect(cloud).toContain("Point size");
  expect(cloud).toContain("Square");
  expect(cloud).toContain("Circle");
  expect(render("mesh-ply")).not.toContain("Point shape");
  expect(render("gaussian-ply")).not.toContain("Point shape");
});
