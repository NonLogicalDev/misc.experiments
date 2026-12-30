import { expect, test } from "bun:test";
import { nodePatch } from "../src/inspector/AmendNode";

test("amendments replace changed fields only and preserve immutable IDs", () => {
  const node = { id: "fit", notes: "old", title: "Fit", dependencies: { frames: {artifactId:"source"} }, executor: {name:"python"} };
  expect(nodePatch(node, JSON.stringify(node))).toEqual({});
  expect(nodePatch(node, JSON.stringify({...node, title: "New", dependencies: {}, notes: undefined}))).toEqual({ title: "New", dependencies: {}, notes: null });
  expect(() => nodePatch(node, '{"id":"copy"}')).toThrow("ID");
});
