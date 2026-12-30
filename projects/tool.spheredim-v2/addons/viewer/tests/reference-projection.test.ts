import { expect, test } from "bun:test";
import {
  projectFrame,
  referenceFraming,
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

test("a partial reference remains off-center at the viewer's angular scale", () => {
  const angle = Math.PI / 6;
  const frame = projectFrame(
    source,
    { ...view, quaternion_xyzw: [0, Math.sin(angle), 0, Math.cos(angle)] },
    100,
    100,
  );
  expect(frame.hits).toBeGreaterThan(0);
  expect(frame.hits).toBeLessThan(5000);
  expect(frame.pixels[5050]).toBe(0);
  expect(frame.pixels[5090]).toBeGreaterThan(0);
});

test("aligned previews show photo content beyond a correctly proportioned viewport", () => {
  for (const [width, height, aspect] of [
    [240, 360, 2],
    [360, 240, 0.5],
    [320, 320, 1],
  ]) {
    const camera = { ...view, aspect, fov_degrees: 50 };
    const preview = referenceFraming(camera, width, height);
    const { frame } = preview;
    expect(preview.view.aspect).toBeCloseTo(width / height);
    expect((frame.width * width) / (frame.height * height)).toBeCloseTo(aspect);
    expect(Math.max(frame.width, frame.height)).toBeCloseTo(0.92);
    expect(
      Math.tan((preview.view.fov_degrees * Math.PI) / 360) * frame.height,
    ).toBeCloseTo(Math.tan((25 * Math.PI) / 180));
  }
  const preview = referenceFraming({ ...view, fov_degrees: 40 }, 180, 100);
  const { pixels } = projectFrame(source, preview.view, 180, 100);
  expect(pixels[50 * 180 + 1]).toBe(4);
  expect(pixels[50 * 180 + 90]).toBe(5);
  expect(pixels[50 * 180 + 178]).toBe(6);
});
