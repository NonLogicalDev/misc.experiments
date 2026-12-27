import React from "react";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelPanel, plyHasFaces } from "../src/panels/ModelPanel";
import type { PanelContext } from "../src/workspace";

const bytes = (text: string) =>
  new TextEncoder().encode(text).buffer as ArrayBuffer;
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
