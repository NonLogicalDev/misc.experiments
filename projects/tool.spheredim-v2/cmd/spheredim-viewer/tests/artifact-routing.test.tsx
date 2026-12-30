import { expect, test, onTestFinished } from "bun:test";
import { registerMediaPreviews } from "../plugins/media/previews";
import { registerModelPreviews } from "../plugins/models/previews";
import { renderToStaticMarkup } from "react-dom/server";
import { AttemptBindings } from "../src/inspector/Bindings";
import { readHexPrefix } from "../src/panels/assetRead";
import { previewFor } from "../src/panels/previewRegistry";
import { previewWorkspace } from "../src/workspace/nodeViewers";
import { selectedTab, tabRoute } from "../src/workspace/routes";

const base = {
  windows: [
    {
      tabs: [
        { title: "Graph", initial: true },
        { title: "Gaussian splat", root: { panel: { id: "preview" } } },
      ],
    },
  ],
};
const project = {
  id: "p",
  artifacts: [
    { id: "track", mediaType: "application/json" },
    { id: "script", mediaType: "text/x-python" },
    { id: "stats", mediaType: "application/json" },
    { id: "raw", contentType: "model/vnd.spheredim.splat+ply" },
    { id: "clean", contentType: "model/vnd.spheredim.splat+ply" },
  ],
};
const owner = {
  id: "clean",
  dependencies: {
    poses: { contentType: "application/vnd.spheredim.poses+json" },
  },
};
const graph = {
  id: "g",
  revision: "1",
  content: { typedConfig: { nodes: [owner] } },
};
function resolve(route: URLSearchParams) {
  const workspace = previewWorkspace(base, route, project, owner, graph);
  const tabs = workspace.windows!.flatMap((w) => w.tabs!);
  const { index, keys } = selectedTab(tabs, route);
  return { tab: tabs[index], key: keys[index] };
}
test("artifact URLs select the bound file even with a permanent preview tab", () => {
  onTestFinished(registerModelPreviews());
  onTestFinished(registerMediaPreviews());
  const keys = new Set<string>();
  for (const [side, port, id, kind] of [
    ["input", "poses", "track", "poses"],
    ["input", "program", "script", "text"],
    ["output", "metrics", "stats", "text"],
    ["input", "splat", "raw", "gaussian-ply"],
    ["output", "splat", "clean", "gaussian-ply"],
  ]) {
    const route = new URLSearchParams({
      tab: "preview",
      asset: id,
      port,
      side,
    });
    const { tab, key } = resolve(route);
    expect(tab.group).toBe("temporary");
    expect(key).not.toBe("preview");
    keys.add(key);
    const panel = tab.root!.panel!;
    expect(panel.inputs).toEqual({ [port]: id });
    const preview = previewFor(
      project.artifacts.find((a) => a.id === id)!,
      port,
      panel.hint,
    );
    expect(
      preview?.kind === "panel"
        ? preview.component.typedConfig?.format
        : preview?.kind,
    ).toBe(kind);
    expect(resolve(tabRoute(route, "preview")).tab.title).toBe(
      "Gaussian splat",
    );
  }
  expect(keys.size).toBe(5);
  expect(resolve(new URLSearchParams("tab=preview&splat=raw")).tab.title).toBe(
    "Gaussian splat",
  );
  expect(
    resolve(new URLSearchParams("tab=preview&asset=missing")).tab.group,
  ).toBe("temporary");
});

test("inspector links name the exact input or output sharing a port name", () => {
  for (const side of ["input", "output"] as const) {
    const id = side === "input" ? "raw" : "clean";
    const html = renderToStaticMarkup(
      <AttemptBindings
        title="Bindings"
        bindings={{ splat: id }}
        project={project}
        side={side}
      />,
    );
    expect(html).toContain("Preview " + side + " splat");
    expect(html).toContain("asset=" + id + "&amp;port=splat&amp;side=" + side);
  }
});

test("binary previews request at most 256 bytes and reject whole-file responses", async () => {
  const original = globalThis.fetch;
  const signal = new AbortController().signal;
  try {
    globalThis.fetch = (async (url, init) => {
      expect(url).toBe("/api/assets/binary");
      expect(new Headers(init?.headers).get("Range")).toBe("bytes=0-255");
      return new Response(new Uint8Array([0, 65, 255]), { status: 206 });
    }) as typeof fetch;
    const bytes = await readHexPrefix("binary", signal);
    expect(bytes).toMatch(/^0000  00 41 ff +\.A\.$/);
    globalThis.fetch = (async () =>
      new Response("a complete file")) as typeof fetch;
    await expect(readHexPrefix("binary", signal)).rejects.toThrow(
      "Partial reads unavailable",
    );
  } finally {
    globalThis.fetch = original;
  }
});
