import { expect, test } from "bun:test";
import { readArtifactLocation } from "../src/client/api";
import { formatArtifactLocation } from "../src/inspector/ArtifactLocation";

test("resolves and formats the URL-encoded artifact location", async () => {
  const original = globalThis.fetch;
  let requested = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes("/api/rpc/")) return new Response(null, { status: 405 });
    requested = String(input);
    return new Response(
      JSON.stringify({ machine: "render-host", path: "/data/scene.ply" }),
      { status: 200 },
    );
  }) as typeof fetch;
  try {
    const location = await readArtifactLocation("asset/one");
    expect(requested).toBe("/api/locations/asset%2Fone");
    expect(formatArtifactLocation(location)).toBe(
      "render-host:/data/scene.ply",
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("copies a logical resource without inventing a host path", async () => {
  const original = globalThis.fetch;
  const resource = "resource:survey/results/one/model.splat";
  globalThis.fetch = (async () => Response.json({ resource })) as typeof fetch;
  try {
    expect(formatArtifactLocation(await readArtifactLocation("model"))).toBe(resource);
  } finally {
    globalThis.fetch = original;
  }
});
test("rejects unavailable or malformed metadata for fallback display", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response("missing", { status: 404 })) as typeof fetch;
    await expect(readArtifactLocation("missing")).rejects.toThrow();
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ machine: "", path: "/x" }),
      )) as typeof fetch;
    await expect(readArtifactLocation("bad")).rejects.toThrow();
  } finally {
    globalThis.fetch = original;
  }
});
