import { expect, test } from "bun:test";
import { coloredGeometry } from "../src/panels/ply";

test("decodes interleaved metric RGB vertices and preserves triangle order", () => {
  const header = new TextEncoder().encode(`ply
format binary_little_endian 1.0
element vertex 3
property float x
property float y
property float z
property uchar red
property uchar green
property uchar blue
element face 1
property list uchar int vertex_indices
end_header
`);
  const buffer = new ArrayBuffer(header.length + 3 * 15 + 13);
  new Uint8Array(buffer).set(header);
  const view = new DataView(buffer, header.length);
  view.setFloat32(4, 1.25, true);
  view.setUint8(12, 255);
  view.setUint8(45, 3);
  view.setUint32(50, 2, true);
  view.setUint32(54, 1, true);
  const mesh = coloredGeometry(buffer)!;
  expect(mesh.getAttribute("position").getY(0)).toBe(1.25);
  expect(mesh.getAttribute("color").getX(0)).toBe(1);
  expect(Array.from(mesh.index!.array)).toEqual([0, 2, 1]);
  view.setUint32(54, 3, true);
  expect(() => coloredGeometry(buffer)).toThrow("Invalid triangle");
  expect(coloredGeometry(buffer.slice(0, 20))).toBeUndefined();
});

test("binary point clouds have no face indices", () => {
  const header = new TextEncoder().encode(
    "ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n",
  );
  const bytes = new Uint8Array(header.length + 15);
  bytes.set(header);
  bytes[header.length + 14] = 255;
  const cloud = coloredGeometry(bytes.buffer)!;
  expect(cloud.index).toBeNull();
  expect(cloud.getAttribute("color").getZ(0)).toBe(1);
  expect(coloredGeometry(bytes.buffer.slice(0, -1))).toBeUndefined();
});
