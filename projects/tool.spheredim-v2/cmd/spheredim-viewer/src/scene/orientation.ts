import type { CameraRecord } from "../panels/referenceProjection";

// Recorded camera coordinates are right, down, forward.
export function recordedDirection(sample?: CameraRecord, lens = 0) {
  const matrix = sample?.cameraToWorld ?? sample?.lenses?.[lens];
  if (!matrix) return;
  const [x, y, z] = [matrix[0]?.[2], matrix[1]?.[2], matrix[2]?.[2]];
  const length = Math.hypot(x, y, z);
  if (Number.isFinite(length) && length > 1e-8)
    return [x / length, y / length, z / length];
}
