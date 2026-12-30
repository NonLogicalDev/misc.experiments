import { test, expect } from "bun:test";
import { poseCollection } from "../plugins/scene/poseCollection";
import { recordedDirection } from "../src/scene/orientation";
const pose = [1, 0, 0, 1, 0, 1, 0, 2, 0, 0, 1, 3];
test("unconnected poses have no invented path; paths retain original camera indices", () => {
  const data = {
    cameraPoses: [
      { cameraToWorld: pose },
      { cameraToWorld: pose },
      { cameraToWorld: pose },
    ],
  };
  expect(poseCollection(data).paths).toEqual([]);
  expect(poseCollection(data, [], true).paths[0].indices).toEqual([0, 1, 2]);
  const tracks = [{ id: "loop", poseIndices: [2, 0, 2] }];
  expect(poseCollection({ ...data, tracks }).paths[0].indices).toEqual([
    2, 0, 2,
  ]);
  expect(() =>
    poseCollection(data, [{ id: "bad", poseIndices: [3] }]),
  ).toThrow();
});
test("fixed rig cameras rotate around the rig origin, preserving their separation", () => {
  const cameras = [
    { id: "a", cameraToRig: [1, 0, 0, -1, 0, 1, 0, 0, 0, 0, 1, 0] },
    { id: "b", cameraToRig: [-1, 0, 0, 1, 0, 1, 0, 0, 0, 0, -1, 0] },
  ];
  const { positions, cameraPoses } = poseCollection({
    rigs: [{ id: "rig", cameras }],
    cameraPoses: [
      { rigId: "rig", rigToWorld: pose },
      { rigId: "rig", rigToWorld: [0, 0, 1, 1, 0, 1, 0, 2, -1, 0, 0, 3] },
    ],
  });
  expect(positions).toEqual([
    [1, 2, 3],
    [1, 2, 3],
  ]);
  expect(cameraPoses[0].lenses!.map((m) => m[0][3])).toEqual([0, 2]);
  expect(cameraPoses[1].lenses!.map((m) => m[2][3])).toEqual([4, 2]);
  expect(recordedDirection(cameraPoses[0], 0)).toEqual([0, 0, 1]);
  expect(recordedDirection(cameraPoses[1], 1)).toEqual([-1, 0, 0]);
  expect(recordedDirection(cameraPoses[1], 2)).toBeUndefined();
  expect(() =>
    poseCollection({ cameraPoses: [{ rigId: "missing", rigToWorld: pose }] }),
  ).toThrow();
});
