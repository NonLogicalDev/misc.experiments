import { expect, test } from "bun:test";
import { PerspectiveCamera, Vector3 } from "three";
import { Flight, nearestPose, hasTranslation } from "../src/scene/navigation";
import { sampleMovement } from "../src/scene/movement";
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
