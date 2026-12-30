import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pluginEntries } from "../resolvePlugins";
import { registerBuiltinPanels } from "../src/panels/register";
import { panelRegistry } from "../src/workspace/context";

test("the default workspace loads no optional plugin or renderer", () => {
  expect(pluginEntries("plugins", "")).toEqual([]);
  const previous = new Map(panelRegistry);
  try {
    panelRegistry.clear();
    registerBuiltinPanels();
    expect([...panelRegistry.keys()].sort()).toEqual(
      ["ActivityPanel", "ArtifactPanel", "CheckpointList", "GraphPanel", "Inspector"]
        .map((name) => "spheredim.viewer.v1." + name),
    );
  } finally {
    panelRegistry.clear();
    previous.forEach((component, name) => panelRegistry.set(name, component));
  }
});

test("load dependencies before dependents and share the scene graph", () => {
  const plugins = resolve(import.meta.dir, "../plugins");
  expect(pluginEntries(plugins, "usd,points,usd")).toEqual(
    ["scene", "models", "usd", "points"].map((name) => join(plugins, name, "index.tsx")),
  );
  expect(() => pluginEntries(plugins, "../points")).toThrow("Invalid");
  expect(() => pluginEntries(plugins, "missing")).toThrow("Unknown");
});

test("local plugins can declare dependencies without changing the viewer", () => {
  const root = mkdtempSync(join(tmpdir(), "spheredim-plugins-"));
  try {
    for (const name of ["alpha", "beta"]) {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, "index.tsx"), "export function register() {}");
    }
    writeFileSync(join(root, "alpha/plugin.json"), '{"requires":["beta"]}');
    expect(pluginEntries(root, "alpha")[0]).toBe(join(root, "beta/index.tsx"));
    writeFileSync(join(root, "beta/plugin.json"), '{"requires":["alpha"]}');
    expect(() => pluginEntries(root, "beta")).toThrow("Cyclic");
  } finally {
    rmSync(root, { recursive: true });
  }
});
