export type CameraRecord = {
  cameraToWorld?: number[][];
  intrinsics?: number[][];
  width?: number;
  height?: number;
  lenses?: number[][][];
  rigId?: string;
};
export type View = {
  quaternion_xyzw: number[];
  fov_degrees: number;
  aspect: number;
};
export type Source = {
  pose: CameraRecord;
  pixels: Uint32Array;
  width: number;
  height: number;
};

export function canProject(pose?: CameraRecord) {
  return !!(
    (!pose?.rigId && pose?.lenses?.length === 2) ||
    (pose?.cameraToWorld && pose.intrinsics && pose.width && pose.height)
  );
}

// The raw iOS raster is in sensor orientation. Snap the dominant gravity
// direction to screen up for the unprojected photograph, keeping every pixel.
export function uprightTurns(pose?: CameraRecord, up = [0, 0, 1]) {
  const r = pose?.cameraToWorld;
  if (!r) return 0;
  const component = (col: number) =>
    up.reduce((sum, v, i) => sum + v * r[i][col], 0);
  const x = component(0),
    y = component(1);
  return Math.hypot(x, y) < 0.1
    ? 0
    : (Math.round(-1 - (Math.atan2(y, x) * 2) / Math.PI) + 4) % 4;
}

// Transform screen rays from Three's right/up/back basis into the recorded
// camera's right/down/forward basis. Translation would require scene depth.
function basis(pose: number[][], [x, y, z, w]: number[]) {
  const columns = [
    [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  ];
  return columns.map((axis) =>
    [0, 1, 2].map(
      (j) => axis[0] * pose[0][j] + axis[1] * pose[1][j] + axis[2] * pose[2][j],
    ),
  );
}

// references.py crops the 4096x2048 rasters to [1008,3088), then scales
// each half independently. walk.py limits source coverage to 91 degrees.
const cropFraction = (3088 - 1008) / 4096;
const cosLimit = Math.cos((91 * Math.PI) / 180);

// A sensor edge projects to a straight line on the view plane. Inset each
// line by the extent of the preview rectangle along its normal. The remaining
// polygon contains every center that can show a fully recorded rectangle.
function fitSensor(
  pose: CameraRecord,
  m: number[][],
  half: number,
  aspect: number,
  panelAspect: number,
) {
  const k = pose.intrinsics!;
  const planes = [
    [1, 0, half * aspect],
    [-1, 0, half * aspect],
    [0, 1, half],
    [0, -1, half],
  ];
  for (const axis of [0, 1]) {
    const size = axis ? pose.height! : pose.width!;
    for (const sign of [1, -1]) {
      const offset = sign > 0 ? k[axis][2] : size - k[axis][2];
      const [a, b, c] = m.map(
        (row) => sign * k[axis][axis] * row[axis] + offset * row[2],
      );
      planes.push([a, b, -c]);
    }
  }

  // The nearest feasible center is the origin, a point on an edge, or a vertex.
  function center(radius: number) {
    const bounds = planes.map(([a, b, c]) => [
      a,
      b,
      c - radius * (Math.abs(a) * panelAspect + Math.abs(b)),
    ]);
    let best: { x: number; y: number } | undefined,
      distance = Infinity;
    function consider(x: number, y: number) {
      const d = x * x + y * y;
      if (
        d < distance &&
        bounds.every(([a, b, c]) => a * x + b * y + c >= -1e-9)
      ) {
        best = { x, y };
        distance = d;
      }
    }
    consider(0, 0);
    if (best) return best;
    for (let i = 0; i < bounds.length; i++) {
      const [a, b, c] = bounds[i];
      const n = a * a + b * b;
      if (n) consider((-a * c) / n, (-b * c) / n);
      for (let j = 0; j < i; j++) {
        const [u, v, w] = bounds[j];
        const det = a * v - b * u;
        if (det) consider((b * w - c * v) / det, (c * u - a * w) / det);
      }
    }
    return best;
  }

  let lo = 0,
    hi = Math.min(half, (half * aspect) / panelAspect);
  let position = center(hi);
  if (position) return { ...position, half: hi };
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2,
      candidate = center(mid);
    if (candidate) {
      position = candidate;
      lo = mid;
    } else hi = mid;
  }
  return position && { ...position, half: lo };
}

export function projectFrame(
  source: Source,
  view: View,
  width: number,
  height: number,
  fill = false,
) {
  const { pose, pixels, width: sw, height: sh } = source;
  const dst = new Uint32Array(width * height);
  const lenses = pose.lenses;
  const k = pose.intrinsics;
  const transforms = (lenses ?? [pose.cameraToWorld!]).map((r) =>
    basis(r, view.quaternion_xyzw),
  );
  const half = Math.tan((view.fov_degrees * Math.PI) / 360);
  const aspect = fill ? width / height : view.aspect;
  const crop =
    fill && !lenses
      ? fitSensor(pose, transforms[0], half, view.aspect, aspect)
      : {
          x: 0,
          y: 0,
          half: fill ? Math.min(half, (half * view.aspect) / aspect) : half,
        };
  if (!crop) return { pixels: dst, hits: 0 };
  const step = (2 * crop.half * aspect) / width;
  let hits = 0;
  for (let row = 0; row < height; row++) {
    const ry = crop.y + (1 - ((row + 0.5) * 2) / height) * crop.half;
    for (let col = 0; col < width; col++) {
      const rx = crop.x + (col + 0.5 - width / 2) * step;
      let best = -Infinity,
        sample = -1;
      for (let l = 0; l < transforms.length; l++) {
        const m = transforms[l];
        const z = rx * m[0][2] + ry * m[1][2] - m[2][2];
        if (
          z <= best ||
          (lenses ? z <= cosLimit * Math.sqrt(1 + rx * rx + ry * ry) : z <= 0)
        )
          continue;
        const x = rx * m[0][0] + ry * m[1][0] - m[2][0];
        const y = rx * m[0][1] + ry * m[1][1] - m[2][1];
        let u: number, v: number;
        if (lenses) {
          u = 0.5 + Math.atan2(x, z) / (2 * Math.PI * cropFraction);
          v = 0.5 + Math.atan2(y, Math.sqrt(x * x + z * z)) / Math.PI;
        } else {
          u = ((k![0][0] * x) / z + k![0][2]) / pose.width!;
          v = ((k![1][1] * y) / z + k![1][2]) / pose.height!;
        }
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        best = z;
        sample =
          Math.floor(v * sh) * sw +
          Math.floor(((l + u) * sw) / transforms.length);
      }
      if (sample >= 0) {
        dst[row * width + col] = pixels[sample];
        hits++;
      }
    }
  }
  return { pixels: dst, hits };
}
