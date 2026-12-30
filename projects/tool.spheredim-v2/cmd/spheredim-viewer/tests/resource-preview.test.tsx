import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ResourcePreview, readOverview } from "../plugins/media/ResourcePreview";

test("provider previews use same-origin URLs and defer expensive content", () => {
  function render(name: string, size?: number) {
    return renderToStaticMarkup(<ResourcePreview uri={"resource:photos/demo/" + name} name={name} size={size} />);
  }
  expect(render("a b.jpg", 12)).toContain('src="/api/resources/photos/demo/a%20b.jpg"');
  expect(render("a.jpg", 1e9)).not.toContain("src=");
  expect(render("a.jpg")).toContain("Load image");
  for (const name of ["movie.mp4", "sample.flac"])
    expect(render(name, 1e9)).toContain('preload="none"');
  for (const name of ["a.zip", "b.usdz"])
    expect(render(name, 1e9)).toContain("Reading archive directory");
  expect(render("empty.txt", 0)).toContain("Empty file");
  expect(render("../outside.jpg", 11)).toContain("Invalid resource path");
});

test("provider previews bound each read, exclude the PLY payload and handle errors", async () => {
  const saved = globalThis.fetch;
  const signal = new AbortController().signal;
  const url = "/api/resources/photos/demo/file";
  const overview = (name: string) => readOverview({ name, url }, signal);
  const header = "ply\nformat binary_little_endian 1.0\nelement vertex 100000000\nend_header";
  function reply(body: string, range: string, status = 206) {
    globalThis.fetch = (async (target, init) => {
      expect(target).toBe(url);
      expect(init?.signal).toBe(signal);
      expect(new Headers(init?.headers).get("Range")).toBe("bytes=0-" + range);
      return new Response(body, { status });
    }) as typeof fetch;
  }
  try {
    reply(header + "\npayload", "65535");
    expect(await overview("test.ply")).toBe(header);
    reply('{"n":5}', "65535");
    expect(await overview("test.json")).toBe('{\n  "n": 5\n}');
    reply("a".repeat(70000) + "payload", "65535");
    expect(await overview("notes.md")).toBe("a".repeat(65536) + "\n… preview truncated");
    reply("\0a", "255");
    expect(await overview("object.usdc")).toContain("00 61");
    reply("not found", "255", 404);
    await expect(overview("unavailable.bin")).rejects.toThrow("404");
  } finally {
    globalThis.fetch = saved;
  }
});
