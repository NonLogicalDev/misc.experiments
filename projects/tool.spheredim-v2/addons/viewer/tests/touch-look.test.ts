import { expect, test } from "bun:test";
import { PerspectiveCamera, Vector3 } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { bindOrbitLook, MIN_FOV, MAX_FOV } from "../src/scene/touchLook";

function viewer(axis: "Y" | "Z" = "Z") {
  // OrbitControls tracks the initial contact on the canvas and listens
  // for subsequent motion and release on its owner document.
  const canvas = Object.assign(new EventTarget(), {
    style: {},
    clientHeight: 600,
    ownerDocument: new EventTarget(),
    setPointerCapture() {},
    releasePointerCapture() {},
  });
  const camera = new PerspectiveCamera(50);
  camera.up.set(0, axis === "Y" ? 1 : 0, axis === "Z" ? 1 : 0);
  camera.position.set(6, -4, 2);
  const controls = new OrbitControls(camera, canvas as unknown as HTMLElement);
  controls.target.set(1, 2, 1);
  controls.update();
  const cleanup = bindOrbitLook(
    canvas as unknown as HTMLElement,
    camera,
    controls,
    (angle) => (camera.fov = angle),
  );
  const eye = camera.position.clone();
  const direction = () => camera.getWorldDirection(new Vector3());
  const aim = direction();
  const target = controls.target.clone();
  const radius = eye.distanceTo(target);
  function touch(type: string, id: number, x: number, y = 100) {
    const fields = {
      pointerId: id,
      pointerType: "touch",
      pageX: x,
      pageY: y,
      clientX: x,
      clientY: y,
    };
    canvas.dispatchEvent(Object.assign(new Event(type), fields));
    canvas.ownerDocument.dispatchEvent(Object.assign(new Event(type), fields));
  }
  touch("pointerdown", 1, 100);
  touch("pointerdown", 2, 200);
  return {
    camera,
    controls,
    canvas,
    touch,
    eye,
    direction,
    aim,
    target,
    radius,
    cleanup,
  };
}

for (const axis of ["Y", "Z"] as const) {
  test(
    "a two-finger drag rotates about the eye in " + axis + "-up scenes",
    () => {
      const { camera, controls, touch, eye, direction, aim, radius } =
        viewer(axis);
      touch("pointermove", 1, 160, 125);
      touch("pointermove", 2, 260, 125);
      expect(camera.position.distanceTo(eye)).toBeLessThan(1e-12);
      expect(controls.getDistance()).toBeCloseTo(radius, 10);
      expect(direction().angleTo(aim)).toBeGreaterThan(0.1);
      expect(direction().dot(camera.up)).toBeLessThan(aim.dot(camera.up));
      expect(direction().dot(aim.clone().cross(camera.up))).toBeGreaterThan(0);
      expect(camera.fov).toBe(50);
      // Lifting a finger resumes normal orbit without a discontinuity.
      const pivot = controls.target.clone();
      touch("pointerup", 1, 160, 125);
      touch("pointermove", 2, 260, 125);
      expect(camera.position.distanceTo(eye)).toBeLessThan(1e-12);
      touch("pointermove", 2, 280, 140);
      expect(camera.position.distanceTo(eye)).toBeGreaterThan(0.1);
      expect(controls.target.distanceTo(pivot)).toBeLessThan(1e-12);
    },
  );
}

const twofold = (Math.atan(Math.tan((50 * Math.PI) / 360) / 2) * 360) / Math.PI;

test("a symmetric pinch doubles image scale without changing eye, heading or pivot", () => {
  const { camera, controls, touch, radius, direction, aim, target, eye } =
    viewer();
  touch("pointermove", 2, 250);
  touch("pointermove", 1, 50);
  expect(camera.fov).toBeCloseTo(twofold, 10);
  expect(camera.position.distanceTo(eye)).toBeLessThan(1e-12);
  expect(controls.getDistance()).toBeCloseTo(radius, 10);
  expect(direction().distanceTo(aim)).toBeLessThan(1e-12);
  expect(controls.target.distanceTo(target)).toBeLessThan(1e-12);
});

test("pinching while following a recorded camera changes FOV without moving it", () => {
  const { camera, controls, touch, direction, aim, eye } = viewer();
  controls.enableZoom = controls.enablePan = false;
  touch("pointerup", 2, 200);
  touch("pointerdown", 2, 200);
  touch("pointermove", 1, 50, 120);
  touch("pointermove", 2, 250, 120);
  expect(camera.fov).toBeCloseTo(twofold, 10);
  expect(camera.position.distanceTo(eye)).toBeLessThan(1e-12);
  expect(direction().angleTo(aim)).toBeGreaterThan(0.01);
});

test("cancellation and teardown discard the pair", () => {
  const { camera, controls, touch, eye, cleanup } = viewer();
  touch("pointercancel", 2, 200);
  touch("pointerdown", 3, 300);
  touch("pointermove", 3, 340);
  touch("pointermove", 1, 140);
  expect(controls.target.distanceTo(new Vector3(1, 2, 1))).toBeGreaterThan(0.1);
  expect(camera.position.distanceTo(eye)).toBeLessThan(1e-12);
  cleanup();
  controls.dispose();
  touch("pointerdown", 3, 100);
  touch("pointerdown", 4, 200);
  touch("pointermove", 4, 300);
  expect(camera.position.distanceTo(eye)).toBeLessThan(1e-12);
});

function trackpad() {
  const view = viewer();
  view.touch("pointerup", 2, 200);
  view.touch("pointerup", 1, 100);
  function wheel(x: number, y: number, ctrlKey = false, deltaMode = 0) {
    const event = Object.assign(new Event("wheel", { cancelable: true }), {
      deltaX: x,
      deltaY: y,
      ctrlKey,
      deltaMode,
    });
    view.canvas.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return { ...view, wheel };
}

test("pixel scrolling changes heading and pitch without changing position or FOV", () => {
  const { wheel, camera, eye, aim, direction, radius, controls, cleanup } =
    trackpad();
  let saved = 0;
  controls.addEventListener("end", () => saved++);
  expect(wheel(-65, 0)).toBeTrue();
  expect(direction().angleTo(aim)).toBeGreaterThan(0.1);
  const yaw = direction();
  expect(yaw.dot(aim.clone().cross(camera.up))).toBeGreaterThan(0);
  wheel(0, 15);
  expect(direction().dot(camera.up)).toBeGreaterThan(yaw.dot(camera.up));
  expect(camera.position.distanceTo(eye)).toBeLessThan(1e-12);
  expect(controls.getDistance()).toBeCloseTo(radius, 10);
  expect(camera.fov).toBe(50);
  expect(saved).toBe(2);
  wheel(0, -3, false, 1);
  expect(camera.fov).toBeLessThan(50);
  cleanup();
  expect(wheel(50, 0)).toBeFalse();
  expect(saved).toBe(3);
});

test("pinch, mouse notches and line wheel zoom the lens without traveling", () => {
  const { wheel, camera, eye, direction, aim, controls, radius } = trackpad();
  wheel(0, -100);
  expect(camera.fov).toBeLessThan(50);
  wheel(0, 100);
  expect(camera.fov).toBeCloseTo(50, 10);
  wheel(0, -3, false, 1);
  expect(camera.fov).toBeLessThan(50);
  wheel(0, 3, false, 1);
  wheel(0, -Math.log(2) * 100, true);
  expect(camera.fov).toBeCloseTo(twofold, 10);
  for (let i = 0; i < 60; i++) wheel(0, -10, true);
  expect(camera.fov).toBe(MIN_FOV);
  wheel(0, 10, true);
  expect(camera.fov).toBeGreaterThan(MIN_FOV);
  for (let i = 0; i < 80; i++) wheel(0, 10, true);
  expect(camera.fov).toBe(MAX_FOV);
  expect(camera.position.distanceTo(eye)).toBeLessThan(1e-10);
  expect(controls.getDistance()).toBeCloseTo(radius, 10);
  expect(direction().distanceTo(aim)).toBeLessThan(1e-10);
});

test("Safari gesture scale is relative to pinch start, not the last change", () => {
  const { canvas, camera, eye } = trackpad();
  canvas.dispatchEvent(new Event("gesturestart"));
  for (const scale of [1.25, 1.75, 2])
    canvas.dispatchEvent(Object.assign(new Event("gesturechange"), { scale }));
  canvas.dispatchEvent(new Event("gestureend"));
  expect(camera.fov).toBeCloseTo(twofold, 10);
  expect(camera.position.distanceTo(eye)).toBeLessThan(1e-12);
});
