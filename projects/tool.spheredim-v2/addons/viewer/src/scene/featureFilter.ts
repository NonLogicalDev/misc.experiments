import * as THREE from "three";
import type { SplatMesh, dyno as Dyno } from "@sparkjsdev/spark";
import { chunkSize, pageLookup, rowsPerChunk, textureWidth, type FeatureFilter } from "./features";

// Spark assigns each resident page to a source chunk. The mapping changes as
// the camera moves. Keep the row labels immutable and refresh only this map.
export function featureFilter(mesh: SplatMesh, dyno: typeof Dyno, rows: number) {
  const paged = mesh.paged!;
  const entries = new Uint32Array(textureWidth * 2);
  const table = new THREE.DataTexture(entries, textureWidth, 2, THREE.RedIntegerFormat, THREE.UnsignedIntType);
  table.internalFormat = "R32UI";
  const lookup = dyno.dynoUsampler2D(table);
  const refresh = () => {
    const pages = paged.pager?.pageToSplatsChunk;
    if (pages && pageLookup(entries, paged, pages)) table.needsUpdate = true;
  };
  let labels: THREE.DataTexture | undefined;
  function install(data: Uint8Array) {
    const chunks = Math.ceil(rows / chunkSize);
    const padded = new Uint8Array(data.buffer, data.byteOffset, chunks * chunkSize);
    labels = new THREE.DataTexture(padded, textureWidth, chunks * rowsPerChunk, THREE.RGBAIntegerFormat);
    labels.internalFormat = "RGBA8UI";
    labels.needsUpdate = true;
    const tags = dyno.dynoUsampler2D(labels);
    mesh.objectModifier = dyno.dynoBlock(
      { gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat },
      ({ gsplat }) => new dyno.Dyno({
        inTypes: { gsplat: dyno.Gsplat, lookup: "usampler2D", tags: "usampler2D" },
        outTypes: { gsplat: dyno.Gsplat },
        inputs: { gsplat, lookup, tags },
        update: refresh,
        statements: ({ inputs, outputs }) => [`
          ${outputs.gsplat} = ${inputs.gsplat};
          int row = ${inputs.gsplat}.index;
          int chunk = int(texelFetch(${inputs.lookup}, ivec2(row >> 16, 0), 0).r) - 1;
          if (chunk >= 0) {
            int slot = row & 65535;
            ivec2 uv = ivec2((slot >> 2) % ${textureWidth}, chunk * ${rowsPerChunk} + (slot >> 2) / ${textureWidth});
            uint code = texelFetch(${inputs.tags}, uv, 0)[slot & 3];
            if (texelFetch(${inputs.lookup}, ivec2(int(code), 1), 0).r != 0u) {
              ${outputs.gsplat}.flags = 0u;
              ${outputs.gsplat}.rgba.a = 0.0;
              ${outputs.gsplat}.scales = vec3(0.0);
            }
          }
        `],
      }).outputs,
    );
    mesh.updateGenerator();
  }
  let previous: FeatureFilter | undefined;
  return {
    sync(filter?: FeatureFilter) {
      if (filter === previous) return;
      previous = filter;
      if (!labels && filter && filter.labels.length === rows) install(filter.labels);
      if (!labels) return;
      entries.fill(0, textureWidth);
      for (const code of filter?.hidden ?? []) entries[textureWidth + code] = 1;
      table.needsUpdate = true;
      mesh.updateVersion();
    },
    dispose() {
      labels?.dispose();
      table.dispose();
    },
  };
}
