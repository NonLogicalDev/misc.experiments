import { bindJoysticks } from "../src/scene/joysticks";
import { expect, test } from "bun:test";
import { PerspectiveCamera, Vector3 } from "three";
import { Flight, nearestPose, hasTranslation } from "../src/scene/navigation";
import { sampleMovement, stickOffset } from "../src/scene/movement";
const neutral = sampleMovement(new Set());
function camera() {
  const c = new PerspectiveCamera();
  c.up.set(0, 0, 1);
  c.position.set(0, 0, 0);
  c.lookAt(0, 1, 0);
  c.updateMatrixWorld();
  return c;
}
test("look rotates without translation or detaching follow", () => {
  const c = camera(),
    target = new Vector3(0, 1, 0);
  const input = { ...neutral, yaw: 0.5, pitch: 0.3 };
  expect(hasTranslation(input)).toBe(false);
  new Flight().advance(c, target, input, 0.1, 1);
  expect(c.position.length()).toBe(0);
  expect(target.x).toBeGreaterThan(0);
  expect(target.z).toBeGreaterThan(0);
});
test("flight translates forward and E moves along scene up", () => {
  const c = camera(),
    target = new Vector3(0, 1, 0);
  const input = sampleMovement(new Set(["KeyW", "KeyE"]));
  expect(hasTranslation(input)).toBe(true);
  new Flight().advance(c, target, input, 0.1, 2);
  expect(c.position.y).toBeGreaterThan(0);
  expect(c.position.z).toBeGreaterThan(0);
  expect(target.distanceTo(c.position)).toBeCloseTo(1);
});

test("jump to nearest searches only the selected track in world space", () => {
  const eye = new Vector3(3, 4, 5);
  const points = [
    [3, 4, 5],
    [3, 4, 9],
    [4, 4, 5],
    [NaN, 0, 0],
  ];
  expect(nearestPose(eye, points, [1, 3, 2])).toBe(2);
  expect(nearestPose(eye, points)).toBe(0);
  expect(nearestPose(eye, points, [])).toBe(-1);
});

test("touch movement and aim combine without changing follow on look alone", () => {
  const keys = new Set<string>();
  const both = sampleMovement(keys, null, [0, -1, 1, 0]);
  expect(both.forward).toBe(1);
  expect(both.yaw).toBe(1);
  const look = sampleMovement(keys, null, [0.04, -0.04, 0, -1]);
  expect(hasTranslation(look)).toBe(false);
  expect(look.pitch).toBe(1);
  expect(stickOffset(30, 40, 20)).toEqual([0.6, 0.8]);
  expect(stickOffset(0, 10, 20)).toEqual([0, 0.5]);
  expect(stickOffset(1, 1, 0)).toEqual([0, 0]);
});

test("two captured pointers move independently and cancel cleanly", () => {
  const panel = new EventTarget();
  const abort = new AbortController();
  const captures = new Set<number>();
  function pad(stick: string) {
    return {
      dataset: { stick },
      isConnected: true,
      style: { setProperty() {}, removeProperty() {} },
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 100,
        height: 100,
      }),
      hasPointerCapture: (id: number) => captures.has(id),
      setPointerCapture: (id: number) => captures.add(id),
      releasePointerCapture: (id: number) => captures.delete(id),
    };
  }
  const left = pad("move"),
    right = pad("look");
  let hit = left;
  Object.assign(panel, { focus() {}, closest: () => hit });
  const sticks = bindJoysticks(panel as HTMLElement, () => {}, abort.signal);
  function send(type: string, id: number, x: number, y: number) {
    panel.dispatchEvent(
      Object.assign(new Event(type), {
        pointerId: id,
        clientX: x,
        clientY: y,
        button: 0,
      }),
    );
  }
  send("pointerdown", 1, 50, 20);
  hit = right;
  send("pointerdown", 2, 80, 50);
  expect(sticks.axes).toEqual([0, -1, 1, 0]);
  send("pointermove", 1, 20, 50);
  expect(sticks.axes).toEqual([-1, 0, 1, 0]);
  send("pointercancel", 2, 80, 50);
  expect(sticks.axes).toEqual([-1, 0, 0, 0]);
  expect([...captures]).toEqual([1]);
  abort.abort();
  expect(sticks.axes).toEqual([0, 0, 0, 0]);
  expect(captures.size).toBe(0);
});
