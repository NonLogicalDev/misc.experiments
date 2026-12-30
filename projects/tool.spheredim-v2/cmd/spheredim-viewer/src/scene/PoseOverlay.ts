import * as THREE from "three";

type LensModel = {
  projection?: string;
  fovDegrees?: number;
  horizontalFovDegrees?: number;
  verticalFovDegrees?: number;
  intrinsics?: number[][];
  width?: number;
  height?: number;
};

type Pose = LensModel & {
  cameraToWorld?: number[][];
  lenses?: number[][][];
  lensModels?: LensModel[];
};

type Poses = {
  positions: number[][];
  cameraPoses?: Pose[];
  /** Frustum scale in the same world units as the recorded positions. */
  frustumSize?: number;
  /** Explicit path through the collection, indexed into positions. */
  track?: number[];
};

function frustumScale({ positions, frustumSize }: Poses) {
  if (frustumSize && frustumSize > 0 && Number.isFinite(frustumSize))
    return frustumSize;
  // Trim isolated pose jumps so one bad sample cannot enlarge every glyph.
  const trim = Math.floor(positions.length * 0.05);
  const spread = [0, 1, 2].map((axis) => {
    const values = positions.map((p) => p[axis]).sort((a, b) => a - b);
    return values.length ? values[values.length - 1 - trim] - values[trim] : 0;
  });
  // A single station has no positional baseline for automatic sizing.
  return Math.hypot(...spread) * 0.006 || 0.04;
}

// Camera coordinates are right, down, forward. Vertex zero is always the
// optical center, so both models share the same picking and highlighting.
type Glyph = { rays: number[][]; edges: number[] };
const pinholeEdges = [
  0, 1, 0, 2, 0, 3, 0, 4, 1, 2, 2, 3, 3, 4, 4, 1, 5, 6, 6, 7,
];

function halfSpan(degrees?: number) {
  if (degrees && degrees > 0 && degrees < 180)
    return Math.tan((degrees * Math.PI) / 360);
}

function pinhole(model: LensModel): Glyph {
  const { width, height, intrinsics: k } = model;
  const aspect =
    width && height && width > 0 && height > 0 ? width / height : 0.9 / 0.65;
  const horizontal = halfSpan(model.horizontalFovDegrees ?? model.fovDegrees);
  const vertical = halfSpan(model.verticalFovDegrees);
  const halfWidth = horizontal ?? (vertical ? vertical * aspect : 0.45);
  const halfHeight = vertical ?? halfWidth / aspect;
  const calibrated =
    width &&
    height &&
    width > 0 &&
    height > 0 &&
    k &&
    k[0]?.[0] > 0 &&
    k[1]?.[1] > 0 &&
    Number.isFinite(k[0][2]) &&
    Number.isFinite(k[1][2]);
  const ray = (u: number, v: number) => {
    const x = calibrated
      ? (u * width - k[0][2]) / k[0][0]
      : (2 * u - 1) * halfWidth;
    const y = calibrated
      ? (v * height - k[1][2]) / k[1][1]
      : (2 * v - 1) * halfHeight;
    return [x, y, 1];
  };
  const rays = [
    [0, 0, 0],
    ray(0, 0),
    ray(1, 0),
    ray(1, 1),
    ray(0, 1),
    ray(0.32, 0),
    ray(0.5, -0.25),
    ray(0.68, 0),
  ];
  // Move a wide image plane closer to its origin without changing any angles.
  const span = Math.max(
    1,
    ...rays.map(([x, y]) => Math.max(Math.abs(x), Math.abs(y))),
  );
  if (span > 1)
    for (const ray of rays) for (let k = 0; k < 3; k++) ray[k] /= span;
  return { rays, edges: pinholeEdges };
}

function fisheye(degrees: number): Glyph {
  // Spherical coverage remains finite across 180 degrees. The rim of a
  // 182-degree lens sits one degree behind its equatorial plane.
  const angle = (degrees * Math.PI) / 360;
  const rays = [
    [0, 0, 0],
    [0, 0, 1],
  ];
  const edges = [0, 1];
  const rim = 24;
  for (let i = 0; i < rim; i++) {
    const azimuth = (i * 2 * Math.PI) / rim;
    rays.push([
      Math.sin(angle) * Math.cos(azimuth),
      Math.sin(angle) * Math.sin(azimuth),
      Math.cos(angle),
    ]);
    edges.push(2 + i, 2 + ((i + 1) % rim));
  }
  // Two perpendicular great-circle arcs through the forward direction.
  for (let i = 0; i < rim; i += rim / 4) {
    const azimuth = (i * 2 * Math.PI) / rim;
    let previous = 1;
    for (let step = 1; step < 5; step++) {
      const theta = (angle * step) / 5;
      edges.push(previous, rays.length);
      previous = rays.length;
      rays.push([
        Math.sin(theta) * Math.cos(azimuth),
        Math.sin(theta) * Math.sin(azimuth),
        Math.cos(theta),
      ]);
    }
    edges.push(previous, 2 + i);
  }
  return { rays, edges };
}

function material(points: boolean, selected: THREE.IUniform<number>) {
  return new THREE.ShaderMaterial({
    uniforms: {
      selected,
      pixelRatio: { value: 1 },
      worldSize: { value: 0 },
      sizePerDepth: { value: 0 },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    vertexShader: `
      attribute float poseIndex;
      attribute vec3 ray;
      uniform float selected, pixelRatio, worldSize, sizePerDepth;
      varying float activePose;
      void main() {
        activePose = float(poseIndex == selected);
        vec4 view = modelViewMatrix * vec4(position, 1.);
        // Scale around each lens's true center, including on multi-lens rigs.
        float scale = sizePerDepth > 0. ? max(0., -view.z) * sizePerDepth : worldSize;
        view.xyz += mat3(modelViewMatrix) * ray * scale;
        gl_Position = projectionMatrix * view;
        gl_PointSize = pixelRatio * mix(5., 11., activePose);
      }`,
    fragmentShader: `
      varying float activePose;
      void main() {
        vec3 color = mix(vec3(.18, .78, .73), vec3(1., .65, .09), activePose);
        ${
          points
            ? `
          float radius = length(gl_PointCoord - vec2(.5));
          color = mix(color, vec3(.006,.014,.024), smoothstep(.28,.4,radius));
          gl_FragColor = vec4(color, 1. - smoothstep(.39,.5,radius));
        `
            : `
          gl_FragColor = vec4(color, mix(.38,1.,activePose));
        `
        }
        #include <colorspace_fragment>
      }`,
  });
}

/** Static frusta and centers. The selected centers reuse the same GPU buffers. */
export class PoseOverlay {
  private readonly scene = new THREE.Scene();
  private readonly selected = { value: -1 };
  private readonly geometry = new THREE.BufferGeometry();
  private readonly lines = material(false, this.selected);
  private readonly points = material(true, this.selected);
  private readonly dots = new THREE.BufferGeometry();
  private readonly highlight = new THREE.BufferGeometry();
  private readonly starts: number[] = [];
  private readonly size = new THREE.Vector2();
  private readonly markers: THREE.Object3D[];
  private readonly positions: number[][];
  private track?: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private showTrack = true;
  private readonly baseSize: number;
  private fixedPixels = 0;

  constructor(
    poses: Poses,
    private readonly onSelect: (index: number, lens: number) => void,
  ) {
    this.baseSize = frustumScale(poses);
    this.setConeSize(1, false);
    const origins: number[] = [],
      rays: number[] = [],
      ids: number[] = [];
    const lineIndices: number[] = [],
      pointIndices: number[] = [];
    const caps = new Map<number, Glyph>();
    function glyph(model: LensModel) {
      if (model.projection !== "fisheye") return pinhole(model);
      const fov =
        model.fovDegrees ??
        model.horizontalFovDegrees ??
        model.verticalFovDegrees;
      const degrees = fov && fov > 0 && fov <= 360 ? fov : 180;
      if (!caps.has(degrees)) caps.set(degrees, fisheye(degrees));
      return caps.get(degrees)!;
    }
    poses.positions.forEach((position, index) => {
      this.starts.push(pointIndices.length);
      const pose = poses.cameraPoses?.[index] ?? {};
      const matrices = pose.lenses?.length ? pose.lenses : [pose.cameraToWorld];
      for (const [lens, matrix] of matrices.entries()) {
        const valid =
          matrix &&
          [0, 1, 2].every(
            (i) =>
              Array.isArray(matrix[i]) &&
              matrix[i].length >= 3 &&
              matrix[i].slice(0, 3).every(Number.isFinite),
          );
        const center =
          valid && [0, 1, 2].every((i) => Number.isFinite(matrix[i][3]))
            ? [matrix[0][3], matrix[1][3], matrix[2][3]]
            : position;
        const start = ids.length;
        if (lens > 0) lineIndices.push(pointIndices[this.starts[index]], start);
        pointIndices.push(start);
        if (!valid) {
          origins.push(...center);
          rays.push(0, 0, 0);
          ids.push(index);
          continue;
        }
        const shape = glyph(pose.lensModels?.[lens] ?? pose);
        for (const [x, y, z] of shape.rays) {
          origins.push(...center);
          for (let axis = 0; axis < 3; axis++) {
            const row = matrix[axis];
            rays.push(row[0] * x + row[1] * y + row[2] * z);
          }
          ids.push(index);
        }
        for (const edge of shape.edges) lineIndices.push(start + edge);
      }
    });
    this.geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(origins, 3),
    );
    this.geometry.setAttribute(
      "ray",
      new THREE.Float32BufferAttribute(rays, 3),
    );
    this.geometry.setAttribute(
      "poseIndex",
      new THREE.Float32BufferAttribute(ids, 1),
    );
    this.geometry.setIndex(lineIndices);
    this.starts.push(pointIndices.length);
    for (const [name, attr] of Object.entries(this.geometry.attributes)) {
      this.dots.setAttribute(name, attr);
      this.highlight.setAttribute(name, attr);
    }
    this.dots.setIndex(pointIndices);
    this.highlight.setIndex(this.dots.getIndex());
    this.highlight.setDrawRange(0, 0);
    const frames = new THREE.LineSegments(this.geometry, this.lines);
    const centers = new THREE.Points(this.dots, this.points);
    const highlight = new THREE.Points(this.highlight, this.points);
    frames.frustumCulled =
      centers.frustumCulled =
      highlight.frustumCulled =
        false;
    centers.renderOrder = 1;
    // Multiple cameras may project onto one pixel in a dense capture.
    highlight.renderOrder = 2;
    this.markers = [frames, centers, highlight];
    this.scene.add(...this.markers);
    this.positions = poses.positions;
    this.setTrack(poses.track);
  }

  setTrack(track?: number[]) {
    if (!track || track.length < 2) {
      if (this.track) {
        this.track.geometry.setDrawRange(0, 0);
        this.track.visible = false;
      }
      return;
    }
    if (!this.track) {
      // A rig follows its midpoint even when its lenses have distinct centers.
      const path = new Float32Array(this.positions.length * 3);
      this.positions.forEach((position, i) => path.set(position, 3 * i));
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(path, 3));
      this.track = new THREE.Line(
        geometry,
        new THREE.LineBasicMaterial({
          color: 0x80d8d1,
          transparent: true,
          opacity: 0.55,
          depthTest: false,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      this.track.renderOrder = -1;
      this.scene.add(this.track);
    }
    // Switch paths by uploading only the ordered indices. Paths may revisit
    // the same camera, so the index count can exceed the number of positions.
    const geometry = this.track.geometry;
    let indices = geometry.getIndex();
    if (!indices || indices.count < track.length) {
      if (indices) geometry.dispose();
      indices = new THREE.BufferAttribute(
        new Uint32Array(Math.max(track.length, this.positions.length)),
        1,
      ).setUsage(THREE.DynamicDrawUsage);
      geometry.setIndex(indices);
    }
    indices.set(track);
    indices.clearUpdateRanges();
    indices.addUpdateRange(0, track.length);
    indices.needsUpdate = true;
    geometry.setDrawRange(0, track.length);
    this.track.visible = this.showTrack;
  }

  setTrackVisible(visible: boolean) {
    this.showTrack = visible;
    if (this.track)
      this.track.visible = visible && this.track.geometry.drawRange.count > 0;
  }

  setConeSize(scale: number, fixed: boolean) {
    this.lines.uniforms.worldSize.value = this.baseSize * scale;
    this.fixedPixels = fixed ? 12 * scale : 0;
  }

  setPosesVisible(visible: boolean) {
    for (const marker of this.markers) marker.visible = visible;
  }

  setSelected(index: number | null) {
    const valid =
      index !== null &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < this.starts.length - 1;
    this.selected.value = valid ? index : -1;
    this.highlight.setDrawRange(
      valid ? this.starts[index] : 0,
      valid ? this.starts[index + 1] - this.starts[index] : 0,
    );
  }

  render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) {
    if (!this.markers[0].visible && !this.track?.visible) return;
    const height = renderer.getSize(this.size).height;
    if (!height) return;
    // Convert CSS pixels to view-space length per unit of depth.
    this.lines.uniforms.sizePerDepth.value =
      (2 * this.fixedPixels) / (height * camera.projectionMatrix.elements[5]);
    this.points.uniforms.pixelRatio.value = renderer.getPixelRatio();
    const clear = renderer.autoClear;
    try {
      renderer.autoClear = false;
      renderer.render(this.scene, camera);
    } finally {
      renderer.autoClear = clear;
    }
  }

  /** Compare only on clicks, in CSS pixels. Break coincident hits by depth. */
  pick(
    event: MouseEvent,
    element: HTMLElement,
    camera: THREE.PerspectiveCamera,
  ): boolean {
    if (!this.markers[0].visible) return false;
    const { left, top, width, height } = element.getBoundingClientRect();
    const x = event.clientX - left,
      y = event.clientY - top;
    if (x < 0 || x >= width || y < 0 || y >= height) return false;
    camera.updateWorldMatrix(true, false);
    const positions = this.dots.getAttribute("position");
    const ids = this.dots.getAttribute("poseIndex");
    const point = new THREE.Vector3();
    const indices = this.dots.getIndex()!;
    let best = 9 * 9,
      depth = Infinity,
      selected = -1,
      lens = 0;
    for (let i = 0; i < indices.count; i++) {
      const index = indices.getX(i);
      point.fromBufferAttribute(positions, index).project(camera);
      if (
        point.z < -1 ||
        point.z > 1 ||
        Math.abs(point.x) > 1 ||
        Math.abs(point.y) > 1
      )
        continue;
      const dx = ((point.x + 1) * width) / 2 - x;
      const dy = ((1 - point.y) * height) / 2 - y;
      const d = dx * dx + dy * dy;
      if (d < best || (d === best && point.z < depth)) {
        best = d;
        depth = point.z;
        selected = ids.getX(index);
        lens = i - this.starts[selected];
      }
    }
    if (selected < 0) return false;
    this.onSelect(selected, lens);
    return true;
  }

  dispose() {
    this.setPosesVisible(false);
    this.setTrackVisible(false);
    this.track?.geometry.dispose();
    this.track?.material.dispose();
    this.geometry.dispose();
    this.dots.dispose();
    this.highlight.dispose();
    this.lines.dispose();
    this.points.dispose();
    this.scene.clear();
  }
}
