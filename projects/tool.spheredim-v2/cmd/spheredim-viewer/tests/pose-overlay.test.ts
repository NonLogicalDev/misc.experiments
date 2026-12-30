import { test, expect } from "bun:test";
import * as THREE from "three";
import { PoseOverlay } from "../src/scene/PoseOverlay";

const camera = new THREE.PerspectiveCamera(90, 2, 0.1, 100);
const canvas = {
  getBoundingClientRect: () => ({ left: 34, top: 19, width: 400, height: 200 }),
} as HTMLElement;
const click = (x: number, y: number) =>
  ({ clientX: 34 + x, clientY: 19 + y }) as MouseEvent;
const view = (x = 0) => [
  [1, 0, 0, x],
  [0, -1, 0, 0],
  [0, 0, -1, -2],
];

function inspect(overlay: PoseOverlay, callback: (scene: THREE.Scene) => void) {
  const renderer = {
    autoClear: true,
    getPixelRatio: () => 2,
    getSize: () => new THREE.Vector2(400, 200),
    render(scene: THREE.Scene) {
      expect(this.autoClear).toBe(false);
      callback(scene);
    },
  };
  try {
    overlay.render(renderer as unknown as THREE.WebGLRenderer, camera);
  } finally {
    expect(renderer.autoClear).toBe(true);
  }
}

test("builds calibrated frusta from the camera basis and restores renderer state", () => {
  const overlay = new PoseOverlay(
    {
      positions: [[0, 0, -2]],
      cameraPoses: [
        {
          cameraToWorld: view(),
          width: 100,
          height: 80,
          intrinsics: [
            [100, 0, 40],
            [0, 80, 50],
            [0, 0, 1],
          ],
        },
      ],
    },
    () => {},
  );
  overlay.setSelected(0);
  inspect(overlay, (scene) => {
    const lines = scene.children[0] as THREE.LineSegments<
      THREE.BufferGeometry,
      THREE.ShaderMaterial
    >;
    const rays = lines.geometry.getAttribute("ray");
    expect(rays.getX(1)).toBeCloseTo(-0.4);
    expect(rays.getY(1)).toBeCloseTo(0.625);
    expect(rays.getZ(1)).toBeCloseTo(-1);
    expect(rays.getX(3)).toBeCloseTo(0.6);
    expect(rays.getY(3)).toBeCloseTo(-0.375);
    expect(lines.material.uniforms.selected.value).toBe(0);
    for (const object of scene.children) {
      const material = (
        object as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>
      ).material;
      expect(material.depthTest).toBe(false);
      expect(material.depthWrite).toBe(false);
    }
  });
  expect(() =>
    inspect(overlay, () => {
      throw Error("draw");
    }),
  ).toThrow("draw");
  overlay.dispose();
});

test("picks the closest visible camera in CSS pixels and ignores misses", () => {
  const hits: number[] = [];
  const overlay = new PoseOverlay(
    {
      positions: [
        [0, 0, 2],
        [0, 0, -4],
        [0, 0, -2],
        [1, 0, -2],
        [0, 0.5, -0.05],
        [0, 0, -180],
      ],
    },
    (i) => hits.push(i),
  );
  expect(overlay.pick(click(201, 99), canvas, camera)).toBe(true);
  expect(overlay.pick(click(258, 100), canvas, camera)).toBe(true);
  expect(overlay.pick(click(262, 100), canvas, camera)).toBe(false);
  expect(overlay.pick(click(-1, 20), canvas, camera)).toBe(false);
  expect(hits).toEqual([2, 3]);
  inspect(overlay, (scene) =>
    expect(
      (scene.children[0] as THREE.LineSegments).geometry.getIndex()!.count,
    ).toBe(0),
  );
  overlay.dispose();
});

test("both lens centers select their shared rig sample without per-pose draw calls", () => {
  const hits: number[] = [];
  const overlay = new PoseOverlay(
    {
      positions: [
        [0, 0, -2],
        [0, 0, -2],
      ],
      cameraPoses: [{}, { lenses: [view(-1), view(1)] }],
    },
    (i) => hits.push(i),
  );
  expect(overlay.pick(click(150, 100), canvas, camera)).toBe(true);
  expect(overlay.pick(click(250, 100), canvas, camera)).toBe(true);
  expect(hits).toEqual([1, 1]);
  overlay.setSelected(1);
  inspect(overlay, (scene) => {
    expect(scene.children.length).toBeLessThanOrEqual(3);
    const highlight = scene.children[2] as THREE.Points;
    expect(highlight.geometry.drawRange).toEqual({ start: 1, count: 2 });
    expect(highlight.renderOrder).toBeGreaterThan(
      scene.children[1].renderOrder,
    );
    const lines = scene.children[0] as THREE.LineSegments;
    expect(lines.geometry.getIndex()!.count).toBe(42);
    expect([...lines.geometry.getIndex()!.array.slice(20, 22)]).toEqual([1, 9]);
  });
  overlay.dispose();
});

test("poses alone never imply a track, and switching tracks reuses camera and path buffers", () => {
  const positions = [
    [0, 0, -2],
    [1, 0, -2],
    [2, 0, -2],
  ];
  const overlay = new PoseOverlay(
    { positions, cameraPoses: [{ lenses: [view(-1), view(1)] }] },
    () => {},
  );
  overlay.setTrackVisible(true);
  overlay.setTrack([0]);
  inspect(overlay, (scene) => expect(scene.children).toHaveLength(3));
  overlay.setTrack([2, 0, 1]);
  inspect(overlay, (scene) => {
    const path = scene.children[3] as THREE.Line<
      THREE.BufferGeometry,
      THREE.LineBasicMaterial
    >;
    expect(path.isLine).toBe(true);
    expect(path.renderOrder).toBeLessThan(scene.children[0].renderOrder);
    expect(path.material.depthTest).toBe(false);
    expect(path.material.depthWrite).toBe(false);
    const vertices = path.geometry.getAttribute("position");
    const order = path.geometry.getIndex()!;
    expect([...vertices.array]).toEqual(positions.flat());
    expect([...order.array]).toEqual([2, 0, 1]);
    overlay.setTrack([1, 0]);
    expect(path.geometry.getAttribute("position")).toBe(vertices);
    expect(path.geometry.getIndex()).toBe(order);
    expect([...order.array].slice(0, 2)).toEqual([1, 0]);
    expect(path.geometry.drawRange.count).toBe(2);
    overlay.setTrack([0, 1, 2, 0]);
    expect([...path.geometry.getIndex()!.array]).toEqual([0, 1, 2, 0]);
    overlay.setTrack();
    overlay.setTrackVisible(true);
    expect(path.visible).toBe(false);
    expect(path.geometry.drawRange.count).toBe(0);
  });
  overlay.dispose();
});

test("visibility and picking are independent, and track resources are released", () => {
  const hits: number[] = [];
  const overlay = new PoseOverlay(
    {
      positions: [
        [0, 0, -2],
        [1, 0, -2],
      ],
      track: [0, 1],
    },
    (i) => hits.push(i),
  );
  let disposed = 0;
  overlay.setPosesVisible(false);
  expect(overlay.pick(click(200, 100), canvas, camera)).toBe(false);
  inspect(overlay, (scene) => {
    expect(scene.children.map((o) => o.visible)).toEqual([
      false,
      false,
      false,
      true,
    ]);
    const path = scene.children[3] as THREE.Line<
      THREE.BufferGeometry,
      THREE.LineBasicMaterial
    >;
    path.geometry.addEventListener("dispose", () => disposed++);
    path.material.addEventListener("dispose", () => disposed++);
  });
  overlay.setTrackVisible(false);
  inspect(overlay, () => {
    throw Error("hidden overlays should not render");
  });
  overlay.setTrack([1, 0]);
  overlay.setPosesVisible(true);
  inspect(overlay, (scene) =>
    expect(scene.children.map((o) => o.visible)).toEqual([
      true,
      true,
      true,
      false,
    ]),
  );
  expect(overlay.pick(click(200, 100), canvas, camera)).toBe(true);
  overlay.dispose();
  expect(disposed).toBe(2);
  expect(overlay.pick(click(200, 100), canvas, camera)).toBe(false);
  expect(hits).toEqual([0]);
});

test("pinhole angles determine the image-plane dimensions and calibration takes priority", () => {
  const overlay = new PoseOverlay(
    {
      positions: [
        [0, 0, -2],
        [0, 0, -2],
        [0, 0, -2],
      ],
      cameraPoses: [
        {
          cameraToWorld: view(),
          projection: "pinhole",
          horizontalFovDegrees: 120,
          verticalFovDegrees: 60,
        },
        {
          cameraToWorld: view(),
          projection: "pinhole",
          horizontalFovDegrees: 90,
          width: 200,
          height: 100,
        },
        {
          cameraToWorld: view(),
          projection: "pinhole",
          horizontalFovDegrees: 90,
          width: 200,
          height: 100,
          intrinsics: [
            [200, 0, 100],
            [0, 200, 50],
            [0, 0, 1],
          ],
        },
      ],
    },
    () => {},
  );
  inspect(overlay, (scene) => {
    const lines = scene.children[0] as THREE.LineSegments;
    const rays = lines.geometry.getAttribute("ray");
    expect(rays.getX(1) / rays.getZ(1)).toBeCloseTo(Math.tan(Math.PI / 3));
    expect(-rays.getY(1) / rays.getZ(1)).toBeCloseTo(Math.tan(Math.PI / 6));
    expect(rays.getX(9)).toBeCloseTo(-1);
    expect(rays.getY(9)).toBeCloseTo(0.5);
    expect(rays.getX(17)).toBeCloseTo(-0.5);
    expect(rays.getY(17)).toBeCloseTo(0.25);
  });
  overlay.dispose();
});

test("fisheye rim extends past 90 degrees and both lenses share a line batch", () => {
  const overlay = new PoseOverlay(
    {
      positions: [[0, 0, -2]],
      cameraPoses: [
        {
          lenses: [view(-1), view(1)],
          lensModels: [
            { projection: "fisheye", fovDegrees: 182 },
            { projection: "fisheye", fovDegrees: 140 },
          ],
        },
      ],
    },
    () => {},
  );
  inspect(overlay, (scene) => {
    expect(scene.children).toHaveLength(3);
    const lines = scene.children[0] as THREE.LineSegments;
    const rays = lines.geometry.getAttribute("ray");
    const dots = scene.children[1] as THREE.Points;
    const second = dots.geometry.getIndex()!.getX(1);
    expect(rays.getZ(2)).toBeCloseTo(-Math.cos((91 * Math.PI) / 180));
    expect(rays.getZ(second + 2)).toBeCloseTo(-Math.cos((70 * Math.PI) / 180));
    expect(rays.getX(2)).toBeCloseTo(Math.sin((91 * Math.PI) / 180));
    // The arcs and rims lie on a sphere around each optical center.
    for (let i = 1; i < rays.count; i++) {
      if (i !== second)
        expect(
          Math.hypot(rays.getX(i), rays.getY(i), rays.getZ(i)),
        ).toBeCloseTo(1);
    }
    expect(lines.geometry.getIndex()!.count).toBeGreaterThan(100);
  });
  overlay.dispose();
});

test("frustum size uses world units independently of point size or selection", () => {
  const positions = Array.from({ length: 21 }, (_, i) => [
    i === 20 ? 1000000 : i,
    0,
    -2,
  ]);
  for (const [frustumSize, expected] of [
    [undefined, 18 * 0.006],
    [0.4, 0.4],
  ] as const) {
    const overlay = new PoseOverlay(
      {
        positions,
        frustumSize,
        cameraPoses: [
          { projection: "fisheye", fovDegrees: 182, cameraToWorld: view() },
        ],
      },
      () => {},
    );
    overlay.setSelected(0);
    inspect(overlay, (scene) => {
      const lines = scene.children[0] as THREE.LineSegments<
        THREE.BufferGeometry,
        THREE.ShaderMaterial
      >;
      const dots = scene.children[1] as THREE.Points<
        THREE.BufferGeometry,
        THREE.ShaderMaterial
      >;
      expect(lines.material.uniforms.worldSize.value).toBeCloseTo(expected);
      expect(lines.geometry.getAttribute("ray").getZ(2)).toBeGreaterThan(0);
      expect(dots.material.uniforms.pixelRatio.value).toBe(2);
    });
    overlay.dispose();
  }
});

test("fixed cone size compensates for zoom without moving lens centers", () => {
  const overlay = new PoseOverlay(
    {
      positions: [[0, 0, -2]],
      frustumSize: 0.1,
      cameraPoses: [{ cameraToWorld: view() }],
    },
    () => {},
  );
  const check = (expected: number) =>
    inspect(overlay, (scene) => {
      const lines = scene.children[0] as THREE.LineSegments<
        THREE.BufferGeometry,
        THREE.ShaderMaterial
      >;
      const uniforms = lines.material.uniforms;
      expect(uniforms.worldSize.value).toBeCloseTo(0.15);
      expect(uniforms.sizePerDepth.value).toBeCloseTo(expected);
      expect(lines.geometry.getAttribute("position").getZ(0)).toBe(-2);
    });
  try {
    overlay.setConeSize(1.5, true);
    check(0.18);
    camera.zoom = 2;
    camera.updateProjectionMatrix();
    check(0.09);
    overlay.setConeSize(1.5, false);
    check(0);
  } finally {
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    overlay.dispose();
  }
});
