import { expect, test } from "bun:test";
import { poseCollection } from "../plugins/scene/poseCollection";
import {
  placePoses,
  overlayPoses,
  pointLayers,
} from "../plugins/scene/pointLayers";
import { pitchBand, radarMarkers, radarPoses, rankPoses } from "../src/scene/poseRadar";
const view = { position: [0, 0, 0], target: [0, 1, 0], up: [0, 0, 1] };
const matrix = (x: number, y: number, dir = 1) => [
  dir,
  0,
  0,
  x,
  0,
  0,
  dir,
  y,
  0,
  -1,
  0,
  0,
];
test("ranks all tracks by 3D position and direction, preserving original frames", () => {
  const table = poseCollection({
    cameraPoses: [
      { cameraToWorld: matrix(0, 0, -1) },
      { cameraToWorld: matrix(0, 1), sourceFrame: 0 },
      { cameraToWorld: matrix(-1, 2) },
      { cameraToWorld: matrix(0, 4) },
    ],
    tracks: [
      { id: "garden", poseIndices: [0, 2, 3] },
      { id: "rooms", poseIndices: [1] },
    ],
  });
  const hits = rankPoses(radarPoses(table), view, 3);
  expect(hits.map((hit) => hit.pose.index)).toEqual([1, 2, 0]);
  expect(hits[0]).toMatchObject({
    distance: 1,
    angle: 0,
    y: -1,
    heading: 0,
    pose: { trackId: "rooms", trackStep: 0, frame: "Frame 0" },
  });
  expect(hits[1].x).toBe(-1);
  expect(hits[2].angle).toBe(180);
  expect(
    rankPoses(radarPoses(table), { ...view, target: [0, -1, 0] }, 1)[0].pose
      .index,
  ).toBe(0);
});
test("uses the physical lens center and facing even on vertical views", () => {
  const table = poseCollection({
    rigs: [
      {
        id: "stereo",
        cameras: [
          { id: "back", cameraToRig: matrix(-0.2, 0, -1) },
          { id: "front", cameraToRig: matrix(0.2, 0) },
        ],
      },
    ],
    cameraPoses: [
      { rigId: "stereo", rigToWorld: [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0] },
    ],
  });
  const poses = radarPoses(table);
  expect(rankPoses(poses, view)[0]).toMatchObject({
    pose: { lens: 1, label: "front", position: [1.2, 0, 0] },
    angle: 0,
  });
  expect(rankPoses(poses, { ...view, target: [0, 0, 1] })[0].angle).toBeCloseTo(
    90,
  );
  expect(radarPoses(poseCollection({ positions: [[0, 0, 0]] }))).toEqual([]);
});
test("aligned layers share world coordinates and picks retain local indexing after hiding a layer", () => {
  const layers = pointLayers(
    ["a", "b", "c"].map((id, i) => ({
      id,
      sources: { points: id },
      representation: {
        typedConfig: { "@type": "/spheredim.viewer.v1.PointCloud" },
      },
      worldFromLayer: [1, 0, 0, i * 10, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    })),
    { a: "a", b: "b", c: "c" },
  );
  const data = poseCollection({
    cameraPoses: [
      { cameraToWorld: matrix(0, 0) },
      { cameraToWorld: matrix(1, 0) },
    ],
  });
  const sources = layers.map((layer) => ({
    layer,
    table: placePoses(data, layer.matrix),
  }));
  const all = overlayPoses(sources, layers[2]);
  expect(all.offset).toBe(4);
  expect(all.cameraPoses.map((p) => p.cameraToWorld![0][3])).toEqual([
    0, 1, 10, 11, 20, 21,
  ]);
  expect(all.resolve(3)).toEqual({ source: sources[1], index: 1 });
  const hidden = overlayPoses(sources.slice(1), layers[0]);
  expect(hidden.offset).toBeUndefined();
  expect(hidden.resolve(3)).toEqual({ source: sources[2], index: 1 });
  expect(hidden.resolve(4)).toBeUndefined();
});

test("coincident cameras keep their true anchors and separate labels", () => {
  const poses = radarPoses(
    poseCollection({
      cameraPoses: Array.from({ length: 8 }, () => ({
        cameraToWorld: matrix(0, 0),
      })),
    }),
  );
  const markers = radarMarkers(rankPoses(poses, view), 1);
  for (const [i, { x, y, label }] of markers.entries()) {
    expect(x).toEqual(0);
    expect(Math.abs(y)).toEqual(0);
    expect(Math.hypot(label.x, label.y)).toBeLessThanOrEqual(66);
    for (const { label: p } of markers.slice(0, i))
      expect(Math.hypot(label.x - p.x, label.y - p.y)).toBeGreaterThanOrEqual(
        24,
      );
  }
});

test("arrow colors track the pitch difference independently of yaw, height and rank", () => {
  const [pose] = radarPoses(poseCollection({cameraPoses:[{cameraToWorld:matrix(0,0)}]}));
  for (const yUp of [false,true]) {
    const up = yUp ? [0,1,0] : [0,0,1];
    function direction(degrees: number, yaw = 0) {
      const r = degrees * Math.PI / 180;
      const x = Math.cos(r) * Math.sin(yaw);
      const a = Math.cos(r) * Math.cos(yaw);
      return yUp ? [x, Math.sin(r), a] : [x, a, Math.sin(r)];
    }
    for (const delta of [-15, -5, 0, 5, 15]) {
      const [hit] = rankPoses(
        [{...pose, position: up.map(n => -n*delta), direction: direction(25+delta,0.6)}],
        {...view, target: direction(25), up},
      );
      expect(hit.pitchDelta).toBeCloseTo(delta, 8);
      expect(pitchBand(hit.pitchDelta)).toBe(delta < -5 ? "low" : delta > 5 ? "high" : "aligned");
    }
  }
});
