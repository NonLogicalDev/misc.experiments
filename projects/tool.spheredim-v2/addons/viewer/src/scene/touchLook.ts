import type { PerspectiveCamera } from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

type Look = (yaw: number, pitch: number, zoom: number) => void;

// Keep perspective finite while allowing close inspection and wide views.
export const MIN_FOV = 1;
export const MAX_FOV = 170;

// A twofold spread doubles image scale. Perspective is linear in tan(FOV / 2).
export function zoomFov(degrees: number, ratio: number) {
  if (ratio === 1) return degrees;
  const half = Math.PI / 360;
  const fov = Math.atan(Math.tan(degrees * half) * ratio) / half;
  return Math.max(MIN_FOV, Math.min(MAX_FOV, fov));
}

// Browsers expose trackpad pans as pixel wheel events. Reserve line/page
// units and conventional vertical wheel ticks for mouse zoom.
function wheelTick(e: WheelEvent) {
  if (e.deltaX || !e.deltaY) return false;
  const ticks = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
  return (
    (ticks && ticks % 120 === 0 && ticks !== -3 * e.deltaY) ||
    e.deltaY % 100 === 0 ||
    e.deltaY % 120 === 0
  );
}

// Pointer events arrive one finger at a time. Measure the midpoint and span
// from the start of the pair so equal drags cancel any intermediate pinch.
export function bindTouchLook(
  canvas: HTMLElement,
  begin: () => Look,
  save?: () => void,
) {
  const touches = new Map<number, PointerEvent>();
  const abort = new AbortController();
  const options = { signal: abort.signal };
  let update: (() => void) | undefined;

  function pair() {
    const [a, b] = touches.values();
    return {
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
      span: Math.max(
        1,
        Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      ),
    };
  }
  function reset() {
    update = undefined;
    if (touches.size !== 2) return;
    const start = pair();
    // Match the sensitivity of the recorded-camera look gesture.
    const radians = (0.9 * Math.PI) / Math.max(1, canvas.clientHeight);
    const look = begin();
    update = () => {
      const current = pair();
      look(
        (start.x - current.x) * radians,
        (start.y - current.y) * radians,
        start.span / current.span,
      );
    };
  }
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      if (e.pointerType !== "touch") return;
      touches.set(e.pointerId, e);
      reset();
    },
    options,
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, e);
      update?.();
    },
    options,
  );
  for (const type of [
    "pointerup",
    "pointercancel",
    "lostpointercapture",
  ] as const) {
    canvas.addEventListener(
      type,
      (e) => {
        if (touches.delete(e.pointerId)) reset();
      },
      options,
    );
  }
  // A pan and a pinch can be delivered as separate wheel events within
  // one gesture. Apply each delta to the latest eye and heading.
  const wheelOptions = { ...options, passive: false };
  let lastPan = -Infinity;
  let pinch: Look | undefined;
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (pinch || touches.size >= 2) return;
      if (
        e.ctrlKey ||
        e.deltaMode !== 0 ||
        (wheelTick(e) && e.timeStamp - lastPan > 150)
      ) {
        const pixels =
          e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
        begin()(0, 0, Math.exp(pixels * (e.ctrlKey ? 0.01 : 0.001)));
      } else {
        lastPan = e.timeStamp;
        const radians = (0.9 * Math.PI) / Math.max(1, canvas.clientHeight);
        // With natural scrolling the wheel delta opposes finger travel.
        begin()(e.deltaX * radians, e.deltaY * radians, 1);
      }
      save?.();
    },
    wheelOptions,
  );
  // Safari delivers trackpad pinch as a cumulative scale. Touchscreen
  // pointer pairs already handle their own zoom and rotation above.
  canvas.addEventListener(
    "gesturestart",
    (e) => {
      e.preventDefault();
      if (!touches.size) pinch = begin();
    },
    wheelOptions,
  );
  canvas.addEventListener(
    "gesturechange",
    (e) => {
      e.preventDefault();
      const { scale } = e as Event & { scale: number };
      if (scale > 0 && !touches.size) pinch?.(0, 0, 1 / scale);
    },
    wheelOptions,
  );
  canvas.addEventListener(
    "gestureend",
    () => {
      if (pinch) save?.();
      pinch = undefined;
    },
    options,
  );
  return () => abort.abort();
}

export function bindOrbitLook(
  canvas: HTMLElement,
  camera: PerspectiveCamera,
  controls: OrbitControls,
  setFov: (degrees: number) => void,
) {
  // OrbitControls still tracks both pointers and resumes its original
  // one-finger orbit automatically when one of them lifts.
  controls.touches.TWO = null;
  controls.enableZoom = false;
  function begin(): Look {
    const eye = camera.position.clone();
    const forward = camera.getWorldDirection(eye.clone());
    const distance = eye.distanceTo(controls.target);
    const up = camera.up.clone();
    const right = forward.clone().cross(up).normalize();
    const elevation = Math.asin(Math.max(-1, Math.min(1, forward.dot(up))));
    const limit = Math.PI / 2 - 0.001;
    const aim = forward.clone();
    const fov = camera.fov;
    const sensitivity = Math.min(1, fov / 50);
    return (yaw, pitch, zoom) => {
      const angle = Math.max(
        -limit,
        Math.min(limit, elevation + pitch * sensitivity),
      );
      aim
        .copy(forward)
        .applyAxisAngle(right, angle - elevation)
        .applyAxisAngle(up, yaw * sensitivity);
      camera.position.copy(eye);
      controls.target.copy(eye).addScaledVector(aim, distance);
      controls.update();
      const next = zoomFov(fov, zoom);
      if (camera.fov !== next) setFov(next);
    };
  }
  return bindTouchLook(canvas, begin, () =>
    controls.dispatchEvent({ type: "end" }),
  );
}
