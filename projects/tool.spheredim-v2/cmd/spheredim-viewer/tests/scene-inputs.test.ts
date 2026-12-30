import { expect, test, onTestFinished } from "bun:test";
import { cameraLoader } from "../src/scene/useSceneInputs";
import { bindStage, composeScene, identity } from "../plugins/scene";
import type { CameraSource } from "../plugins/scene/pointLayers";
import { register as registerUSD } from "../plugins/usd";
import { cameraURL } from "../src/panels/cameraLink";

const poses = new TextEncoder().encode(
  JSON.stringify({ positions: [[1, 2, 3], [2, 3, 4]] }),
);

function fixture(read: (id: string) => Promise<Uint8Array>) {
  const layers = bindStage(
    ["first", "second", "shared", "no-camera"].map((id) => ({
      id, title: id, port: id, format: "rad", matrix: identity,
      visible: id === "first",
      cameraPort: id === "no-camera" ? undefined : id === "second" ? "b" : "a",
    })),
    {
      first: "scan-1", second: "scan-2", shared: "scan-3",
      "no-camera": "scan-4", a: "poses-1", b: "poses-2",
    },
  );
  const scene = composeScene(layers, { read });
  const abort = new AbortController();
  const first = Promise.withResolvers<void>();
  let tables: ReadonlyMap<typeof layers[number], CameraSource | null> = new Map();
  const load = cameraLoader(scene, abort.signal, (next) => {
    tables = next;
    first.resolve();
  });
  return { layers, load, abort, tables: () => tables, firstReady: first.promise };
}

test("hidden layers defer their camera reads and shared tracks retain layer identity", async () => {
  const reads: string[] = [];
  const { layers, load, tables } = fixture(async (id) => {
    reads.push(id);
    return poses;
  });
  const [first, second, shared] = layers;
  const hidden = new Set([second.id, shared.id]);
  await load(layers, first, hidden);
  expect(reads).toEqual(["poses-1"]);
  const active = tables().get(first);
  expect(active?.table.positions[0]).toEqual([1, 2, 3]);
  expect(tables().has(shared)).toBe(false);
  await load(layers, first, new Set());
  expect(reads).toEqual(["poses-1", "poses-2"]);
  expect(tables().get(shared)?.table).toBe(active!.table);
  expect(tables().get(shared)?.layer).toBe(shared);
  await load(layers, first, hidden);
  await load(layers, first, new Set());
  expect(tables().get(first)).toBe(active);
  expect(reads).toEqual(["poses-1", "poses-2"]);
});

test("a restored source can follow its hidden camera while all other layers stay unloaded", async () => {
  const reads: string[] = [];
  const { layers, load, tables } = fixture(async (id) => {
    reads.push(id);
    return poses;
  });
  onTestFinished(registerUSD());
  const url = cameraURL(
    "https://example.test/?hidden=first&hidden=second&hidden=shared",
    {},
    { artifact: "model", format: "usda", layer: "second", selectable: true, follow: true, index: 1 },
  );
  const route = new URL(url).searchParams;
  const active = layers.find((l) => l.id === route.get("scene"))!;
  await load(layers, active, new Set(route.getAll("hidden")));
  expect(reads).toEqual(["poses-2"]);
  expect(tables().get(active)?.layer).toBe(active);
});

test("a delayed overlay neither blocks the active source nor restarts on a visibility change", async () => {
  const delayed = Promise.withResolvers<Uint8Array>();
  const reads: string[] = [];
  const { layers, load, tables, firstReady } = fixture(async (id) => {
    reads.push(id);
    return id === "poses-2" ? delayed.promise : poses;
  });
  const [first, second] = layers;
  const initial = load(layers, first, new Set());
  await load(layers, first, new Set([second.id]));
  await load(layers, first, new Set());
  await firstReady;
  const selected = tables().get(first);
  expect(selected?.layer).toBe(first);
  expect(tables().has(second)).toBe(false);
  delayed.resolve(poses);
  await initial;
  expect(tables().get(first)).toBe(selected);
  expect(tables().get(second)?.layer).toBe(second);
  expect(reads).toEqual(["poses-1", "poses-2"]);
});

test("a camera-free layer is ready immediately and obsolete requests never publish", async () => {
  const { layers, abort, load, tables } = fixture(async () => poses);
  const active = layers[3];
  const pending = load(layers, active, new Set());
  expect(tables().get(active)).toBeNull();
  abort.abort();
  await pending;
  expect(tables().size).toBe(1);
});
