import { expect, test } from "bun:test";
import { gaussianDots } from "../src/scene/gaussianDots";
import { cameraURL } from "../src/panels/cameraLink";
import { tabRoute } from "../src/workspace/routes";

test("dot mode clamps both projected axes and restores the renderer's own settings", () => {
  const material = {
    depthWrite: false, transparent: true, premultipliedAlpha: true, needsUpdate: false,
  };
  const spark = { maxPixelRadius: 384, preBlurAmount: 0.12, blurAmount: 0.3, falloff: 0.91, material };
  const initial = structuredClone(spark);
  const toggle = gaussianDots(spark, 2);
  toggle(false);
  expect(spark).toEqual(initial);
  toggle(true);
  expect(spark.maxPixelRadius).toBeLessThan(1.2);
  expect(Math.sqrt(8 * spark.preBlurAmount)).toBeGreaterThan(spark.maxPixelRadius);
  expect(spark.falloff).toBe(0);
  expect(spark.blurAmount).toBe(0);
  expect(material).toEqual({ depthWrite: true, premultipliedAlpha: false, transparent: false, needsUpdate: true });
  material.needsUpdate = false;
  toggle(true);
  expect(material.needsUpdate).toBe(false);
  toggle(false);
  expect(material.needsUpdate).toBe(true);
  material.needsUpdate = false;
  expect(spark).toEqual(initial);
});

test("the dots option travels with a camera link and clears on tab change", () => {
  const url = cameraURL("http://host/?tab=preview&splat=A&dots=1", {
    position: [0, 0, 1], target: [1, 0, 1], fov_degrees: 65,
  }, { artifact: "B", selectable: true, format: "rad", follow: false }, true);
  const params = new URL(url).searchParams;
  expect(params.get("dots")).toBe("1");
  expect(params.get("splat")).toBe("B");
  expect(tabRoute(params, "graph").has("dots")).toBe(false);
});
