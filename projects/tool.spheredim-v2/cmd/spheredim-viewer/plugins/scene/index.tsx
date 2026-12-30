import { registerGeometryReader } from "./compose";

export function register() {
  for (const format of ["points-ply", "mesh-ply"]) {
    registerGeometryReader(format, async (bytes, _, layer) => {
      const { importPLY } = await import("../../src/scene/geometry");
      return importPLY(bytes, format === "mesh-ply", layer.size);
    });
  }
}

export * from "./stage";
export * from "./compose";
export { bindStage, identity, type LayerSpec, type BoundLayer } from "./layers";
