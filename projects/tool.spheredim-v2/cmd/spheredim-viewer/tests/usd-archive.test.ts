import { expect, onTestFinished, test } from "bun:test";
import { openArchive } from "../plugins/usd/archive";

const url = "/projects/scene/api/assets/opaque";
const signal = new AbortController().signal;

// Reverse the directory order. USDZ selects its root by local file order.
function fixture(names = ["model.usdc", "images/photo.jpg"]) {
  const data = new Uint8Array(1024);
  const view = new DataView(data.buffer);
  const short = (at: number, n: number) => view.setUint16(at, n, true);
  const long = (at: number, n: number) => view.setUint32(at, n, true);
  const files = names.map((s) => new TextEncoder().encode(s));
  const directory = files.length * 128;
  let pos = directory;
  files.forEach((name, i) => {
    const at = i * 128;
    long(at, 0x04034b50);
    long(at + 18, 64);
    long(at + 22, 64);
    short(at + 26, name.length);
    short(at + 28, 64 - 30 - name.length);
    data.set(name, at + 30);
    for (let k = 0; k < 64; k++) data[at + 64 + k] = i * 64 + k;
  });
  for (let i = files.length - 1; i >= 0; i--) {
    const name = files[i];
    long(pos, 0x02014b50);
    long(pos + 20, 64);
    long(pos + 24, 64);
    short(pos + 28, name.length);
    long(pos + 42, i * 128);
    data.set(name, pos + 46);
    pos += 46 + name.length;
  }
  long(pos, 0x06054b50);
  short(pos + 8, files.length);
  short(pos + 10, files.length);
  long(pos + 12, pos - directory);
  long(pos + 16, directory);
  return data.slice(0, pos + 22);
}

function serve(
  data: Uint8Array,
  modify?: (bytes: Uint8Array, contentRange: string) => Response,
) {
  const original = globalThis.fetch;
  const calls: number[][] = [];
  globalThis.fetch = (async (input, options) => {
    expect(input).toBe(url);
    expect(options?.redirect).toBe("error");
    const range = new Headers(options?.headers).get("range")!;
    const [, left, right] = /^bytes=(\d*)-(\d+)$/.exec(range)!;
    const start = left ? Number(left) : data.length - Number(right);
    const end = left ? Number(right) : data.length - 1;
    calls.push([start, end]);
    const chunk = data.slice(start, end + 1);
    const content = `bytes ${start}-${end}/${data.length}`;
    return modify
      ? modify(chunk, content)
      : new Response(chunk, {status: 206, headers: {"Content-Range": content}});
  }) as typeof fetch;
  onTestFinished(() => { globalThis.fetch = original; });
  return calls;
}

test("only reads directory metadata until a member is requested", async () => {
  const data = fixture();
  const calls = serve(data);
  const entries = (await openArchive(url, signal))!;
  expect(entries.map((e) => e.name)).toEqual(["model.usdc", "images/photo.jpg"]);
  expect(calls).toEqual([[data.length - 22, data.length - 1], [256, data.length - 23]]);
  const [model, image] = entries;
  expect(await model.read(7, 3, signal)).toEqual(new Uint8Array([7, 8, 9]));
  expect(model.start).toBe(64);
  expect(await model.read(63, 1, signal)).toEqual(new Uint8Array([63]));
  expect(calls.slice(2)).toEqual([[0, 39], [71, 73], [127, 127]]);
  expect(image.start).toBe(-1);
  expect(await image.read(0, 64, signal)).toEqual(data.slice(192, 256));
  expect(calls.slice(5)).toEqual([[128, 255]]);
  expect(image.start).toBe(192);
});

test("empty, cancelled and invalid requests do not read member bytes", async () => {
  const calls = serve(fixture());
  const [model] = (await openArchive(url, signal))!;
  expect((await model.read(64, 0, signal)).length).toBe(0);
  await expect(model.read(-1, 1, signal)).rejects.toThrow();
  await expect(model.read(63, 2, signal)).rejects.toThrow();
  await expect(model.read(1, 1.5, signal)).rejects.toThrow();
  await expect(model.read(0, 1, AbortSignal.abort())).rejects.toThrow();
  expect(calls).toHaveLength(2);
});

test("an origin ignoring Range falls back without consuming the response", async () => {
  let cancelled = false;
  serve(fixture(), () => new Response(new ReadableStream({
    cancel: () => { cancelled = true; },
  })));
  expect(await openArchive(url, signal)).toBeUndefined();
  expect(cancelled).toBe(true);
});

test("compression requires the full package loader", async () => {
  const data = fixture();
  data[256 + 10] = 8;
  serve(data);
  expect(await openArchive(url, signal)).toBeUndefined();
});

test("rejects mismatched server ranges", async () => {
  serve(fixture(), (chunk) => new Response(chunk, {
    status: 206, headers: { "Content-Range": "bytes 0-21/4096" },
  }));
  await expect(openArchive(url, signal)).rejects.toThrow("Invalid USDZ range");
});

test("rejects truncated responses", async () => {
  serve(fixture(), (chunk, content) => new Response(chunk.slice(1), {
    status: 206, headers: { "Content-Range": content },
  }));
  await expect(openArchive(url, signal)).rejects.toThrow("Incomplete USDZ range");
});

for (const name of ["../outside", "a/../../b", "a\\b", "http://site/file", "/file", "model.usdc"]) {
  test("rejects unsafe or duplicate archive path " + name, async () => {
    serve(fixture(["model.usdc", name]));
    await expect(openArchive(url, signal)).rejects.toThrow("Invalid USDZ entry name");
  });
}

test("rejects oversized padding on a requested file", async () => {
  const data = fixture();
  data[28] = 250;
  const calls = serve(data);
  const [model] = (await openArchive(url, signal))!;
  await expect(model.read(0, 1, signal)).rejects.toThrow("Invalid USDZ local header");
  expect(calls.slice(2)).toEqual([[0, 39]]);
});

test("rejects overlapping directory entries before reading any file", async () => {
  const data = fixture();
  data[256 + 42] = 12;
  const calls = serve(data);
  await expect(openArchive(url, signal)).rejects.toThrow("Overlapping USDZ entries");
  expect(calls).toHaveLength(2);
});

test("rejects responses larger than the requested range", async () => {
  serve(fixture(), (chunk, content) => new Response(new Uint8Array(chunk.length + 1), {
    status: 206, headers: { "Content-Range": content },
  }));
  await expect(openArchive(url, signal)).rejects.toThrow("Excess USDZ bytes");
});
