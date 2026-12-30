import { expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { hiddenCodes, hiddenFeatures, readFeatures, readLabels, textureWidth, pageLookup } from "../src/scene/features";
import { cameraURL } from "../src/panels/cameraLink";
import { tabRoute } from "../src/workspace/routes";

const feature = { id: "doors", label: "Doors", codes: [1, 4] };
const manifest = { version: 1 as const, project: "one", artifact: "a", rows: 4, features: [feature] };
test("feature controls require matching artifact, project and unambiguous codes", () => {
  const parse = (fields = {}) => readFeatures({ ...manifest, ...fields }, "one", "a");
  expect(parse()).toEqual(manifest);
  for (const fields of [{ version: 2 }, { project: "two" }, { artifact: "b" }, { rows: 2**32 },
    { features: [feature, { ...feature, id: "other" }] },
    { features: [feature, { ...feature, codes: [5] }] },
    ...[0,255,1.1,-1,256].map(n => ({ features: [{ ...feature, codes: [n] }] }))])
    expect(parse(fields)).toBeUndefined();
});
test("reject truncated, oversized and missing labels", async () => {
  const labels = (a: number[]) => readLabels(new Response(gzipSync(new Uint8Array(a))), manifest);
  expect(await labels([0,1,4,255])).toEqual(new Uint8Array([0,1,4,255]));
  await expect(labels([1])).rejects.toThrow();
  await expect(labels([0,1,2,3,4])).rejects.toThrow();
  await expect(readLabels(new Response(null,{status:404}),manifest)).rejects.toThrow();
});
test("page reuse maps resident indices to source chunks only for this mesh", () => {
  const a = {}, b = {}, map = new Uint32Array(3);
  const pages = [{splats:a,chunk:0},undefined,{splats:b,chunk:3}];
  expect(pageLookup(map,a,pages)).toBe(true);
  expect(Array.from(map)).toEqual([1,0,0]);
  expect(pageLookup(map,a,pages)).toBe(false);
  expect(pageLookup(map,a,[undefined,{splats:a,chunk:616},pages[2]])).toBe(true);
  expect(Array.from(map)).toEqual([0,617,0]);
});
test("scene visibility travels with a view and clears when changing tabs", () => {
  const link = new URL(cameraURL("https://localhost/?omit=doors,sky",{}));
  expect(link.searchParams.get("omit")).toBe("doors,sky");
  expect(tabRoute(link.searchParams,"mesh").has("omit")).toBe(false);
});

test("one door switch can hide both captured and generated doors independently of backfill", () => {
  const m = readFeatures({
    ...manifest, features: [feature, {id:"roof", label:"Roof", group:"Generated", codes:[2]},
      {id:"trim", label:"Trim", group:"Generated", codes:[3]}],
    groupExtras: { Generated: [4] }, aliases: { "roof-door": "doors" },
  }, "one","a")!;
  for (const [query, codes] of [["doors", [1,4]], ["roof-door", [1,4]], ["roof", [2]],
    ["roof,trim",[2,3,4]], ["doors,trim,roof",[1,4,2,3]], ["",[]]] as const)
    expect(hiddenCodes(m, hiddenFeatures(m, query))).toEqual([...codes]);
});

test("evict trailing pages without overwriting scene visibility", () => {
  const owner = {}, map = new Uint32Array(textureWidth * 2);
  map[textureWidth + 1] = 1;
  expect(pageLookup(map, owner, [undefined, {splats:owner,chunk:4}])).toBe(true);
  expect(map[1]).toEqual(5);
  expect(pageLookup(map, owner, [])).toBe(true);
  expect(map[1]).toEqual(0);
  expect(map[textureWidth + 1]).toEqual(1);
  expect(pageLookup(map, owner, [])).toBe(false);
});
