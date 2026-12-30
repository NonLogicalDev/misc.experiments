import type { SparkRenderer } from "@sparkjsdev/spark";

type DotRenderer = Pick<
  SparkRenderer,
  "preBlurAmount" | "blurAmount" | "maxPixelRadius" | "falloff"
> & {
  material: Pick<
    SparkRenderer["material"],
    "depthWrite" | "premultipliedAlpha" | "transparent" | "needsUpdate"
  >;
};

// Keep Spark's selected LOD, culling, colors and sort order. A positive
// variance on both axes makes even the minor radius exceed the cap. Both
// axes then clamp to the same screen radius, independent of depth and scale.
export function gaussianDots(spark: DotRenderer, pixelRatio: number) {
  const { material } = spark;
  const original = {
    blurAmount: spark.blurAmount,
    preBlurAmount: spark.preBlurAmount,
    maxPixelRadius: spark.maxPixelRadius,
    falloff: spark.falloff,
  };
  const shading = {
    depthWrite: material.depthWrite,
    premultipliedAlpha: material.premultipliedAlpha,
    transparent: material.transparent,
  };
  const radius = 0.8 * Math.sqrt(pixelRatio);
  let dots = false;
  return (enabled: boolean) => {
    if (enabled === dots) return;
    dots = enabled;
    Object.assign(spark, enabled ? {
      blurAmount: 0,
      preBlurAmount: radius * radius,
      maxPixelRadius: radius,
      falloff: 0,
    } : original);
    // Show the nearest center's color even for translucent Gaussians.
    Object.assign(material, enabled ? {
      depthWrite: true,
      premultipliedAlpha: false,
      transparent: false,
    } : shading);
    material.needsUpdate = true;
  };
}
