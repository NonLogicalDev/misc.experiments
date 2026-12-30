import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectFilePreview, ResourcePreview, readOverview } from "../plugins/media/ResourcePreview";
import type { Artifact } from "../src/model/types";
import { assetUrl } from "../src/client/api";
import { archiveListing } from "../src/panels/assetRead";

test("local previews use the project asset and respect availability and size", () => {
  function render(name: string, info: Partial<Artifact> = {}) {
    const artifact = { id: "photo 45", locations: ["file.jpg", "resource:other/file.jpg"], ...info };
    return renderToStaticMarkup(<ProjectFilePreview name={name} artifact={artifact} />);
  }
  const photo = render("frame", { sizeBytes: "3456", mediaType: "image/jpeg", contentType: "example/Frame" });
  expect(photo).toContain('src="' + assetUrl("photo 45") + '"');
  expect(photo).not.toContain("/api/resources/");
  expect(render("large.png", { sizeBytes: "1000000000" })).not.toContain("src=");
  expect(render("photo.png")).toContain("Load image");
  expect(render("audio.wav")).toContain('preload="none"');
  expect(render("clip.mov")).toContain('preload="none"');
  expect(render("empty.zip", { sizeBytes: "0" })).toContain("Empty file");
  expect(render("scene.usdz", { sizeBytes: "1000000000" })).toContain("Reading archive directory");
  expect(render("old.png", { sizeBytes: "54", availability: "EVICTED" })).toContain("Evicted");
});

test("local previews bound reads of project archives and text", async () => {
  const saved = globalThis.fetch;
  const signal = new AbortController().signal;
  const url = assetUrl("local");
  const ranges: string[] = [];
  try {
    globalThis.fetch = (async (target, init) => {
      expect(target).toBe(url);
      ranges.push(new Headers(init?.headers).get("Range")!);
      if (ranges.length === 1) {
        const tail = new Uint8Array(65557);
        tail.set([0x50, 0x4b, 5, 6], tail.length - 22);
        return new Response(tail, { status: 206 });
      }
      return new Response("hello", { status: 206 });
    }) as typeof fetch;
    expect(await archiveListing("local", 1e9, signal)).toBe("Empty archive");
    expect(await readOverview({ name: "notes.txt", size: 1e9, url }, signal)).toContain("preview truncated");
    expect(ranges).toEqual(["bytes=999934443-999999999", "bytes=0-65535"]);
  } finally {
    globalThis.fetch = saved;
  }
});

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
