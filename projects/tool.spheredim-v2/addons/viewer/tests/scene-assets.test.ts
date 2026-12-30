import { expect, test } from "bun:test";
import { sceneAssets, cameraBytes } from "../src/scene/assets";
import { types } from "../src/model/registry";

test("resolves scene layer ports to artifact ids and ignores unrelated checkpoint changes", () => {
  const checkpoint = {
    id: "sample",
    outputs: { cloud: "points-id", track: "poses-id" },
    views: [
      {
        typedConfig: {
          "@type": "/" + types.scene,
          layers: [
            {
              sources: { points: "cloud" },
              representation: {
                typedConfig: {
                  "@type": "https://example.test/types/" + types.points,
                  pointSizePx: 4,
                },
              },
            },
            {
              sources: { poses: "track" },
              representation: {
                typedConfig: { "@type": "type.googleapis.com/" + types.path },
              },
            },
          ],
        },
      },
    ],
  };
  expect(sceneAssets(checkpoint)).toEqual({
    points: "points-id",
    poses: "poses-id",
    pointSize: 4,
  });
  expect(JSON.stringify(sceneAssets(checkpoint))).toBe(
    JSON.stringify(sceneAssets({ ...checkpoint, title: "Changed" })),
  );
});

test("camera data is shared between panels and failures can be retried", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = (async () =>
      new Response("{}", {
        status: ++calls === 1 ? 503 : 200,
      })) as typeof fetch;
    await expect(cameraBytes("test-id")).rejects.toThrow("503");
    const [picker, scene] = await Promise.all([
      cameraBytes("test-id"),
      cameraBytes("test-id"),
    ]);
    expect(picker).toBe(scene);
    expect(calls).toBe(2);
  } finally {
    globalThis.fetch = original;
  }
});
