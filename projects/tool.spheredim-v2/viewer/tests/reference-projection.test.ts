import { expect, test } from "bun:test";
import {
  projectFrame,
  uprightTurns,
  canProject,
} from "../src/panels/referenceProjection";

const view = { quaternion_xyzw: [0, 0, 0, 1], fov_degrees: 90, aspect: 1 };
const front = [
  [1, 0, 0, 0],
  [0, -1, 0, 0],
  [0, 0, -1, 0],
];
const back = [
  [-1, 0, 0, 0],
  [0, -1, 0, 0],
  [0, 0, 1, 0],
];
const source = {
  width: 3,
  height: 3,
  pixels: new Uint32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
  pose: {
    cameraToWorld: front,
    width: 3,
    height: 3,
    intrinsics: [
      [1.5, 0, 1.5],
      [0, 1.5, 1.5],
      [0, 0, 1],
    ],
  },
};

test("a calibrated pinhole looks forward, stays upright, and leaves missing pixels transparent", () => {
  expect(projectFrame(source, view, 3, 3).pixels).toEqual(source.pixels);
  expect(
    projectFrame(source, { ...view, quaternion_xyzw: [0, 1, 0, 0] }, 3, 3).hits,
  ).toBe(0);
  expect(
    projectFrame(source, { ...view, fov_degrees: 130 }, 3, 3).pixels,
  ).toEqual(new Uint32Array([0, 0, 0, 0, 5, 0, 0, 0, 0]));
  expect(projectFrame(source, { ...view, aspect: 2 }, 3, 3).hits).toBe(3);
  expect(canProject({})).toBe(false);
});

test("sideways iOS sensor is upright both in source and in the linked view", () => {
  const pose = {
    ...source.pose,
    cameraToWorld: [
      [0, -1, 0, 1],
      [-1, 0, 0, 2],
      [0, 0, -1, 3],
    ],
  };
  expect(uprightTurns(pose, [0, 1, 0])).toBe(1);
  expect(projectFrame({ ...source, pose }, view, 3, 3).pixels).toEqual(
    new Uint32Array([7, 4, 1, 8, 5, 2, 9, 6, 3]),
  );
});

test("Walk chooses the correct physical lens and compensates for the cropped raster margins", () => {
  const rig = {
    width: 1300,
    height: 640,
    pixels: Uint32Array.from({ length: 1300 * 640 }, (_, i) => i),
    pose: { lenses: [front, back] },
  };
  expect(projectFrame(rig, view, 1, 1).pixels[0]).toBe(320 * 1300 + 325);
  expect(
    projectFrame(rig, { ...view, quaternion_xyzw: [0, 1, 0, 0] }, 1, 1)
      .pixels[0],
  ).toBe(320 * 1300 + 975);
  const q = [0, -Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)];
  expect(
    projectFrame(rig, { ...view, quaternion_xyzw: q }, 1, 1).pixels[0],
  ).toBe(320 * 1300 + 485);
  expect(
    projectFrame(
      { ...rig, pose: { lenses: [front, front] } },
      { ...view, quaternion_xyzw: [0, 1, 0, 0] },
      1,
      1,
    ).hits,
  ).toBe(0);
});

test("aligned preview fills the panel with recorded pixels for partial and rotated views", () => {
  const angle = Math.PI / 6;
  for (const quaternion_xyzw of [
    [0, 0, 0, 1],
    [0, Math.sin(angle), 0, Math.cos(angle)],
    [0, 0, Math.sin(angle), Math.cos(angle)],
  ]) {
    for (const [w, h] of [
      [180, 90],
      [80, 170],
    ]) {
      const frame = projectFrame(
        source,
        { ...view, quaternion_xyzw },
        w,
        h,
        true,
      );
      expect(frame.hits).toBe(w * h);
      expect(frame.pixels.every((pixel) => source.pixels.includes(pixel))).toBe(
        true,
      );
    }
  }
  expect(
    projectFrame(
      source,
      { ...view, quaternion_xyzw: [0, 1, 0, 0] },
      30,
      20,
      true,
    ).hits,
  ).toBe(0);
  expect(projectFrame(source, view, 3, 3, true).pixels).toEqual(source.pixels);
});
