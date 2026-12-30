import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "../plugins/media";
import { CacheUsage, readCacheInfo } from "../plugins/media/FileCache";
import { serviceDetailFor } from "../src/panels/serviceDetails";

const service = "spheredim.files.v1.FileService";

test("media adds file cache details for the lifetime of the plugin", () => {
  const remove = register();
  try {
    expect(serviceDetailFor(service)).toBeDefined();
  } finally {
    remove();
  }
  expect(serviceDetailFor(service)).toBeUndefined();
});

test("cache usage comes from the mounted service and respects the configured units", async () => {
  const saved = globalThis.fetch;
  const controller = new AbortController();
  try {
    globalThis.fetch = (async (url, options) => {
      expect(url).toBe("/api/resources/nas/photos/old%20scans/rpc/" + service + "/GetCacheInfo");
      expect(options?.method).toBe("POST");
      expect(options?.body).toBe("{}");
      expect(options?.signal).toBeDefined();
      return Response.json({ limitBytes: "3000000000", usedBytes: "750000000", sourceBytes: "2500000000", hitBytes: "100000000" });
    }) as typeof fetch;
    const info = await readCacheInfo("nas", "photos/old scans", controller.signal);
    const html = renderToStaticMarkup(<CacheUsage {...info} />);
    expect(html).toContain("750 MB / 3 GB");
    expect(html).toContain('aria-label="File cache usage"');
    expect(html).toContain("2.5 GB from files");
    expect(html).toContain("100 MB from cache");
  } finally {
    globalThis.fetch = saved;
  }
  expect(renderToStaticMarkup(<CacheUsage limitBytes="134217728" />)).toContain("0 B / 128 MiB");
  expect(renderToStaticMarkup(<CacheUsage limitBytes="1024" />)).toContain("ZIP cache");
  expect(renderToStaticMarkup(<CacheUsage />)).toContain("File cache disabled");
  expect(renderToStaticMarkup(<CacheUsage limitBytes="0" />)).not.toContain("<meter");
});

test("older services without GetCacheInfo are distinct from temporary failures", async () => {
  const saved = globalThis.fetch;
  const signal = new AbortController().signal;
  try {
    for (const status of [404, 501, 503]) {
      globalThis.fetch = (async url => {
        expect(url).toBe("/api/resources/nas/rpc/" + service + "/GetCacheInfo");
        return new Response(null, { status });
      }) as typeof fetch;
      const request = readCacheInfo("nas", undefined, signal);
      if (status === 503) await expect(request).rejects.toThrow("503");
      else expect(await request).toBeNull();
    }
  } finally {
    globalThis.fetch = saved;
  }
});
