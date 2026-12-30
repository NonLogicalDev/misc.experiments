import type { Box3, Vector3 } from "three";

export function poseBounds(
  box: Box3,
  point: Vector3,
  positions: readonly (readonly number[])[],
) {
  for (const p of positions) {
    if (p.length === 3 && p.every(Number.isFinite))
      box.expandByPoint(point.fromArray(p));
  }
  return !box.isEmpty() && box.min.distanceToSquared(box.max) > 1e-12
    ? box
    : undefined;
}

// Place the eye just far enough away to fit all eight corners, including
// the ones closer to the eye. Leave a margin for pose markers on every side.
export function fitDistance(
  size: Vector3,
  eye: Vector3,
  up: Vector3,
  fov: number,
  aspect: number,
) {
  const right = up.clone().cross(eye).normalize();
  const vertical = eye.clone().cross(right).normalize();
  const slope = Math.tan((fov * Math.PI) / 360);
  const corner = size.clone();
  let distance = 0;
  for (let i = 0; i < 8; i++) {
    corner
      .set(
        i & 1 ? size.x : -size.x,
        i & 2 ? size.y : -size.y,
        i & 4 ? size.z : -size.z,
      )
      .multiplyScalar(0.5);
    const halfHeight = Math.max(
      Math.abs(corner.dot(vertical)),
      Math.abs(corner.dot(right)) / aspect,
    );
    distance = Math.max(
      distance,
      corner.dot(eye) + (1.15 * halfHeight) / slope,
    );
  }
  return distance;
}
