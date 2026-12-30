import { expect, onTestFinished, test } from "bun:test";
import { listResources, projectFiles, projectFilter } from "../plugins/media/resources";

const signal = new AbortController().signal;
const service = "rpc/spheredim.files.v1.FileService/";

function serve(out: unknown) {
  const original = globalThis.fetch;
  const calls: { url: string; input: object }[] = [];
  globalThis.fetch = (async (url, init) => {
    expect(init?.method).toBe("POST");
    expect(init?.signal).toBe(signal);
    expect(new Headers(init?.headers).get("Connect-Protocol-Version")).toBe("1");
    calls.push({ url: String(url), input: JSON.parse(String(init?.body)) });
    return Response.json(out);
  }) as typeof fetch;
  onTestFinished(() => { globalThis.fetch = original; });
  return calls;
}

test("published roots use the full registered name and retain file metadata", async () => {
  const calls = serve({ resources: {
    "z/scan 1 + 2.ply": { bytes: "12345678901", contentType: "model/ply", artifactType: "org.example.v1/Cloud" },
    "a.txt": { bytes: "0" },
    "z/maps & photos": { directory: true },
  } });
  const rows = await listResources("survey", undefined, "", signal);
  expect(calls).toEqual([{ url: "/api/resources/survey/" + service + "ListResources", input: {} }]);
  expect(rows.map(e => e.name)).toEqual(["z/maps & photos", "a.txt", "z/scan 1 + 2.ply"]);
  expect(rows[0].directory).toBe(true);
  expect(rows[0].size).toBeUndefined();
  expect(rows[1].size).toBe(0);
  expect(rows[2]).toEqual({
    path: "z/scan 1 + 2.ply", name: "z/scan 1 + 2.ply", directory: false,
    size: 12345678901, contentType: "model/ply", artifactType: "org.example.v1/Cloud",
  });
});

test("a mount prefix is URL-encoded while directory paths remain literal in ProtoJSON", async () => {
  const calls = serve({ children: [
    { name: "a + b.png", contentType: "image/png" }, { name: "Дача & фото", directory: true },
  ] });
  const path = "z/maps & photos/1+2";
  const rows = await listResources("survey", "walk A/1+2 & 3", path, signal);
  expect(calls).toEqual([{
    url: "/api/resources/survey/walk%20A/1%2B2%20%26%203/" + service + "ListDirectory",
    input: { path },
  }]);
  expect(rows.map(e => e.path)).toEqual([path + "/Дача & фото", path + "/a + b.png"]);
  expect(rows[0].name).toBe("Дача & фото");
  expect(rows[1].contentType).toBe("image/png");
  expect(rows[1].size).toBeUndefined();
});

test("empty ProtoJSON listings are valid", async () => {
  serve({});
  expect(await listResources("survey", "camera", "", signal)).toEqual([]);
  expect(await listResources("survey", "", "tree", signal)).toEqual([]);
});

test("invalid providers, prefixes and directory paths never reach the service", async () => {
  const calls = serve({});
  for (const path of [".", "..", "/tree", "tree/", "a//b", "a/../b", "x%2fy", "a?b", "a#b", "a\\b", "\0"]) {
    await expect(listResources("survey", "", path, signal)).rejects.toThrow();
    await expect(listResources("survey", path, "", signal)).rejects.toThrow();
  }
  await expect(listResources("survey/other", "", "", signal)).rejects.toThrow();
  expect(calls).toEqual([]);
});

test("a response cannot introduce an unsafe root or a descendant as a direct child", async () => {
  serve({ resources: { "bad/../path": {} }, children: [{ name: "nested/file" }] });
  await expect(listResources("survey", "", "", signal)).rejects.toThrow();
  await expect(listResources("survey", "", "tree", signal)).rejects.toThrow();
});

test("project scope follows explicit references through directories and excludes unrelated siblings", () => {
  const project = { id: "flat", artifacts: [
    { id: "shared", locations: ["assets/room.zip", "resource:store/photos/day/room.zip"] },
    { id: "tree", locations: ["resource:store/photos/points"] },
    { id: "gone", availability: "EVICTED" as const, locations: ["assets/old", "resource:store/photos/day/old"] },
    { id: "similar", locations: ["resource:store/photos2/other", "resource:store2/photos/other"] },
    { id: "here", locations: ["attempts/run/outputs/test.ply"] },
  ] };
  const match = projectFilter(project, "store/photos");
  const shown = (path: string, directory = false) => match({ name: path, path, directory });
  expect(shown("day", true)).toBe(true);
  expect(shown("day/room.zip")).toBe(true);
  expect(shown("day/other.zip")).toBe(false);
  expect(shown("day/old")).toBe(false);
  expect(shown("points", true)).toBe(true);
  expect(shown("points/detail/a.ply")).toBe(true);
  expect(shown("points2/detail/a.ply")).toBe(false);
  expect(shown("other")).toBe(false);
  expect(projectFiles(project).map(row => row.path)).toEqual(["assets/room.zip", "attempts/run/outputs/test.ply"]);
});
