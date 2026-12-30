import { expect, test } from "bun:test";
import { USDCParser } from "three/addons/loaders/usd/USDCParser.js";
import { indexCrate } from "../plugins/usd/crate";

// OpenUSD 26.08 fixture. Two unit triangles in XY at Z=-3 and -9, each
// with authored extent and sharing the same face counts and indices.
test("a partial crate defers points, survives a remount and agrees with a full decode", async () => {
  const file = Bun.file(import.meta.dir + "/fixtures/triangles.usdc");
  const initial = new AbortController();
  let bytes = 0;
  const crate = await indexCrate({
    name: "triangles.usdc", start: 0, size: file.size,
    async read(offset, size, signal) {
      signal.throwIfAborted();
      bytes += size;
      return new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
    },
  }, initial.signal);
  expect(crate).toBeDefined();
  const specs = crate!.data.specsByPath;
  expect(bytes).toBeLessThan(file.size);
  expect(Array.from(specs["/Near.extent"].fields.default as Float32Array)).toEqual([0,0,-3,1,1,-3]);
  expect(specs["/Near.points"].fields.default).toBeUndefined();
  await crate!.load("/Near", initial.signal);
  expect(specs["/Near.points"].fields.default).toBeDefined();
  expect(specs["/Far.points"].fields.default).toBeUndefined();
  initial.abort();
  await crate!.load("/Far", new AbortController().signal);
  const full = new USDCParser().parseData(await file.arrayBuffer());
  expect(specs).toEqual(full.specsByPath);
});
