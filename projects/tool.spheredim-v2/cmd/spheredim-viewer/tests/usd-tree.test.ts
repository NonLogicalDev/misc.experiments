import { expect, onTestFinished, test } from "bun:test";
import { zipSync } from "three/addons/libs/fflate.module.js";
import { openTree } from "../plugins/usd/tree";
import { exposeIndex } from "../plugins/usd/packageIndex";

const url = "/projects/demo/api/assets/opaque";
const signal = new AbortController().signal;

function serve(bytes: Uint8Array, path = url) {
  const original = globalThis.fetch;
  let transferred = 0;
  globalThis.fetch = (async (input, init) => {
    expect(input).toBe(path);
    expect(init?.redirect).toBe("error");
    expect(init?.mode).toBe("same-origin");
    const range = new Headers(init?.headers).get("Range")!;
    const [, first, last] = /^bytes=(\d*)-(\d+)$/.exec(range)!;
    const start = first ? Number(first) : bytes.length - Number(last);
    const end = first ? Math.min(Number(last), bytes.length - 1) : bytes.length - 1;
    transferred += end - start + 1;
    return new Response(bytes.slice(start, end + 1), {
      status: 206, headers: { "Content-Range": "bytes " + start + "-" + end + "/" + bytes.length },
    });
  }) as typeof fetch;
  onTestFinished(() => { globalThis.fetch = original; });
  return () => transferred;
}

test("a SphereDim stage lists authored objects and small attributes without following asset paths", async () => {
  const stage = await Bun.file(import.meta.dir + "/../../../examples/composition/scene.usda").text();
  const bytes = new TextEncoder().encode(stage);
  const transferred = serve(bytes);
  const prims = await openTree(url, "scene.usda", signal);
  expect(prims.map(p => p.path)).toEqual([
    "/World", "/World/Layer_color", "/World/Layer_height", "/World/Layer_points", "/World/Layer_survey", "/World/Layer_poses",
  ]);
  expect(prims[1].attributes).toMatchObject({
    "spheredim:title": "Splats · Original colors", "spheredim:format": "splat",
    "spheredim:source": "@color.splat@", visibility: "inherited",
  });
  expect(prims[2].attributes?.visibility).toBe("invisible");
  expect(transferred()).toBe(bytes.length);
});

for (const packaged of [false, true]) {
  test((packaged ? "USDZ" : "USDC") + " reads mesh bounds without downloading mesh arrays or textures", async () => {
    const crate = new Uint8Array(await Bun.file(import.meta.dir + "/fixtures/triangles.usdc").arrayBuffer());
    const data = packaged ? zipSync({ "scene.usdc": crate, "texture.png": new Uint8Array(1 << 20) }, { level: 0 }) : crate;
    const path = "/api/resources/files/models/triangles." + (packaged ? "usdz" : "usdc");
    const transferred = serve(data, path);
    const prims = await openTree(path, path, signal);
    expect(prims.map(p => p.path).sort()).toEqual(["/Far", "/Near"]);
    expect(prims.find(p => p.path === "/Near")).toMatchObject({ type: "Mesh", extent: [0,0,-3,1,1,-3] });
    expect(transferred()).toBeLessThan(crate.length + (packaged ? 512 : 0));
  });
}

test("a package reads only its authored root layer, never resolving sublayers or referenced URLs", async () => {
  const text = `#usda 1.0
(
    subLayers = [@external.usda@]
)
def Xform "World"
{
    custom asset spheredim:source = @https://example.invalid/model.usd@
    custom string description = "${"x".repeat(300)}"
}
`;
  const encode = new TextEncoder();
  const data = zipSync({
    "scene.usda": encode.encode(text),
    "external.usda": encode.encode('#usda 1.0\ndef Xform "Child"\n{\n}\n'),
  }, { level: 0 });
  serve(data);
  const prims = await openTree(url, "Opaque project asset", signal);
  expect(prims.map(p => p.path)).toEqual(["/World"]);
  expect(prims[0].attributes?.description).toBeUndefined();
});

test("a renderer-owned index and an aborted read both avoid the network", async () => {
  const transferred = serve(new Uint8Array());
  const controller = new AbortController();
  const rows = [{ path: "/Live", type: "Xform" }];
  exposeIndex(url, () => rows, controller.signal);
  try {
    expect(await openTree(url, "live.usdz", signal)).toEqual(rows);
    await expect(openTree(url, "live.usdz", AbortSignal.abort())).rejects.toThrow();
    expect(transferred()).toBe(0);
  } finally {
    controller.abort();
  }
});

test("an oversized USDA root stops at the header", async () => {
  const bytes = new Uint8Array(10 << 20);
  bytes.set(new TextEncoder().encode("#usda 1.0\n"));
  const transferred = serve(bytes);
  await expect(openTree(url, "scene.usda", signal)).rejects.toThrow("too large");
  expect(transferred()).toBeLessThan(1024);
});

test("non-USD content, invalid ranges and failed reads are rejected", async () => {
  const original = globalThis.fetch;
  onTestFinished(() => { globalThis.fetch = original; });
  for (const response of [
    new Response("not USD"), new Response("bad", {status:503}),
    new Response("bad", {status:206, headers:{"Content-Range":"bytes 1-3/4"}}),
    new Response("bad", {status:206, headers:{"Content-Range":"bytes 0-3/4"}}),
  ]) {
    globalThis.fetch = (async () => response) as typeof fetch;
    await expect(openTree(url, "scene.usd", signal)).rejects.toThrow();
  }
});

test("small servers without Range can serve a text layer but oversized streams are cancelled", async () => {
  const original = globalThis.fetch;
  onTestFinished(() => { globalThis.fetch = original; });
  globalThis.fetch = (async () => new Response('#usda 1.0\ndef Camera "Main"\n{\n}\n')) as typeof fetch;
  expect(await openTree(url, "camera.usda", signal)).toMatchObject([{ path: "/Main", type: "Camera" }]);
  let cancelled = false;
  globalThis.fetch = (async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
    cancel() { cancelled = true; },
  }))) as typeof fetch;
  await expect(openTree(url, "unbounded.usda", signal)).rejects.toThrow("Excess USD bytes");
  expect(cancelled).toBe(true);
});
