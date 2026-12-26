import { Quaternion, Vector3 } from 'three';
import { arcballPoint, composeFreeLook, turntablePitch } from './rotation.mjs';

// Reset the gesture baseline whenever fingers join or leave.
export function touchGesture() {
  const points = new Map();
  let prior = null;
  const measure = () => {
    const values = [...points.values()],
      center = {
        x: values.reduce((a, p) => a + p.x, 0) / values.length,
        y: values.reduce((a, p) => a + p.y, 0) / values.length,
      };
    return {
      center,
      span: values.length === 2 ? Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y) : null,
    };
  };
  return {
    down(id, x, y) {
      points.set(id, { x, y });
      prior = measure();
      return points.size;
    },
    move(id, x, y) {
      if (!points.has(id)) return null;
      points.set(id, { x, y });
      const next = measure(),
        result = {
          count: points.size,
          from: prior.center,
          to: next.center,
          scale: prior.span > 0 && next.span > 0 ? next.span / prior.span : 1,
        };
      prior = next;
      return result;
    },
    up(id) {
      points.delete(id);
      prior = points.size ? measure() : null;
      return points.size;
    },
    clear() {
      points.clear();
      prior = null;
    },
    ids() {
      return [...points.keys()];
    },
  };
}

// Combine both fingers before rotating. The first pointer of a symmetric
// pinch moves the midpoint temporarily while its partner is still pending.
export function pairedMotion() {
  let first,
    last,
    scale = 1;
  return {
    add(g) {
      first ??= g.from;
      last = g.to;
      scale *= g.scale;
    },
    take() {
      const result = { dx: last.x - first.x, dy: last.y - first.y, scale };
      first = last = undefined;
      scale = 1;
      return result;
    },
  };
}

// Precision trackpads report pixel scrolling and synthesize ctrl-wheel for
// pinch. Browsers don't expose a wheel-vs-trackpad device identifier.
export function wheelMotion({ deltaMode, deltaX, deltaY, ctrlKey, metaKey, shiftKey }) {
  const notch = deltaMode !== 0 || (!deltaX && deltaY !== 0 && (deltaY % 100 === 0 || deltaY % 120 === 0));
  if (!ctrlKey && !metaKey && (!notch || shiftKey)) return { dx: -deltaX, dy: -deltaY, scale: 1 };
  const amount = deltaMode === 1 ? deltaY * 32 : deltaMode === 2 ? deltaY * 100 : deltaY;
  const factor = ctrlKey || metaKey ? 0.01 : 0.001;
  return { dx: 0, dy: 0, scale: Math.exp(Math.max(-1, Math.min(1, -amount * factor))) };
}

export const defaultFov = 55,
  minFov = 10,
  maxFov = 115;

export function zoomFov(fov, scale) {
  if (scale === 1 || !Number.isFinite(scale) || scale <= 0) return fov;
  const degrees = (Math.atan(Math.tan((fov * Math.PI) / 360) / scale) * 360) / Math.PI;
  return Math.max(minFov, Math.min(maxFov, degrees));
}

export function rotateView(
  camera,
  target,
  motion,
  { viewMode, centerMode, rotationMode, pivotDistance },
  rect,
) {
  // Use relative motion for two fingers. At the rim of the virtual
  // arcball a physical midpoint can otherwise produce only roll.
  const from = motion.from ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  const to = motion.to ?? { x: from.x + motion.dx, y: from.y + motion.dy };
  if (from.x === to.x && from.y === to.y) return;
  const old = camera.quaternion,
    track = viewMode === 'track';
  let next;
  if (rotationMode === 'turntable') {
    const sign = track ? 1 : -1;
    const dx = (to.x - from.x) / Math.max(1, rect.width),
      dy = (to.y - from.y) / Math.max(1, rect.height);
    const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), sign * dx * Math.PI * 2);
    next = turntablePitch(old.clone().premultiply(yaw), sign * dy * Math.PI);
  } else {
    const a = arcballPoint(from.x, from.y, rect),
      b = arcballPoint(to.x, to.y, rect);
    next = composeFreeLook(old, track ? b : a, track ? a : b);
  }
  if (!track && centerMode === 'pivot') {
    const world = next.clone().multiply(old.clone().invert());
    camera.position.sub(target).applyQuaternion(world).add(target);
  } else {
    target.set(0, 0, -pivotDistance).applyQuaternion(next).add(camera.position);
  }
  camera.quaternion.copy(next);
}
