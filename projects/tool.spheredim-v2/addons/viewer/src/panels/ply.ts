import { BufferAttribute, BufferGeometry, Color } from "three";

// Avoid millions of JS arrays in PLYLoader for interleaved RGB meshes and point clouds.
// Unknown layouts and polygons fall back to the general-purpose loader.
export function coloredGeometry(buffer: ArrayBuffer) {
  const header = new TextDecoder().decode(
    new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4096)),
  );
  const match =
    /^ply\nformat binary_little_endian 1\.0\nelement vertex (\d+)\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\n(?:element face (\d+)\nproperty list uchar int vertex_indices\n)?end_header\n/.exec(
      header,
    );
  if (!match) return;
  const vertices = Number(match[1]),
    faces = Number(match[2] ?? 0);
  let offset = match[0].length;
  if (offset + 15 * vertices + 13 * faces !== buffer.byteLength) return;

  const data = new DataView(buffer);
  const xyz = new Float32Array(vertices * 3);
  const rgb = new Float32Array(vertices * 3);
  const indices = new Uint32Array(faces * 3);
  const linear = Float32Array.from(
    { length: 256 },
    (_, i) => new Color().setRGB(i / 255, 0, 0).convertSRGBToLinear().r,
  );
  for (let i = 0; i < xyz.length; i += 3, offset += 15) {
    for (let j = 0; j < 3; ++j) {
      xyz[i + j] = data.getFloat32(offset + 4 * j, true);
      rgb[i + j] = linear[data.getUint8(offset + 12 + j)];
    }
  }
  for (let i = 0; i < indices.length; i += 3, offset += 13) {
    if (data.getUint8(offset) !== 3) return;
    for (let j = 0; j < 3; ++j) {
      const index = data.getUint32(offset + 1 + 4 * j, true);
      if (index >= vertices) throw Error("Invalid triangle vertex");
      indices[i + j] = index;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(xyz, 3));
  geometry.setAttribute("color", new BufferAttribute(rgb, 3));
  if (faces) geometry.setIndex(new BufferAttribute(indices, 1));
  return geometry;
}
