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

// Fit the live viewport inside the panel with a small margin. Keep the
// same focal length in pixels for its outline and the surrounding photo.
export function referenceFraming(view: View, width: number, height: number) {
  const frameHeight = 0.92 * Math.min(height, width / view.aspect);
  const frameWidth = frameHeight * view.aspect;
  const focal =
    frameHeight / (2 * Math.tan((view.fov_degrees * Math.PI) / 360));
  return {
    view: {
      ...view,
      aspect: width / height,
      fov_degrees: (Math.atan(height / (2 * focal)) * 360) / Math.PI,
    },
    frame: { width: frameWidth / width, height: frameHeight / height },
  };
}

export function projectFrame(
  source: Source,
  view: View,
  width: number,
  height: number,
) {
  const { pose, pixels, width: sw, height: sh } = source;
  const dst = new Uint32Array(width * height);
  const lenses = pose.lenses;
  const k = pose.intrinsics;
  const transforms = (lenses ?? [pose.cameraToWorld!]).map((r) =>
    basis(r, view.quaternion_xyzw),
  );
  const half = Math.tan((view.fov_degrees * Math.PI) / 360);
  const step = (2 * half * view.aspect) / width;
  let hits = 0;
  for (let row = 0; row < height; row++) {
    const ry = (1 - ((row + 0.5) * 2) / height) * half;
    for (let col = 0; col < width; col++) {
      const rx = (col + 0.5 - width / 2) * step;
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
