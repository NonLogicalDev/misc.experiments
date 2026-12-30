import { expect, test } from "bun:test";
import { sampleMovement, MovementRamp } from "../src/scene/movement";
const keys = (...values: string[]) => new Set(values);
function gamepad(
  axes: number[] = [],
  pressed: Record<number, number> = {},
): Gamepad {
  return {
    mapping: "standard",
    connected: true,
    axes,
    buttons: Array.from({ length: 16 }, (_, i) => ({
      value: pressed[i] || 0,
      pressed: (pressed[i] || 0) > 0.5,
      touched: false,
    })),
  } as unknown as Gamepad;
}
test("keyboard movement normalizes diagonals and maps elevation and boost", () => {
  const result = sampleMovement(keys("KeyW", "KeyD", "KeyE", "ShiftLeft"));
  expect(Math.hypot(result.right, result.forward, result.up)).toBeCloseTo(1);
  expect(result.right).toBeGreaterThan(0);
  expect(result.forward).toBeGreaterThan(0);
  expect(result.up).toBeGreaterThan(0);
  expect(result.boost).toBe(true);
  expect(sampleMovement(keys("KeyQ")).up).toBe(-1);
  expect(sampleMovement(keys("KeyW", "KeyS", "KeyA", "KeyD")).forward).toBe(0);
});
test("standard gamepad applies radial dead zone, analog controls and look signs", () => {
  const neutral = sampleMovement(keys(), gamepad([0.05, -0.05, 0.02, 0.02]));
  expect([neutral.right, neutral.forward, neutral.yaw, neutral.pitch]).toEqual([
    0, 0, 0, -0,
  ]);
  const result = sampleMovement(
    keys(),
    gamepad([0.5, -0.5, 0.7, -0.6], { 7: 0.4, 4: 1 }),
  );
  expect(result.right).toBeGreaterThan(0);
  expect(result.forward).toBeGreaterThan(0);
  expect(result.up).toBeGreaterThan(0);
  expect(result.yaw).toBeGreaterThan(0);
  expect(result.pitch).toBeGreaterThan(0);
  expect(result.boost).toBe(true);
  expect(
    Math.hypot(result.right, result.forward, result.up),
  ).toBeLessThanOrEqual(1.000001);
  expect(sampleMovement(keys(), gamepad([], { 6: 0.75 })).up).toBe(-0.75);
});
test("missing, nonstandard and disconnected gamepads are neutral", () => {
  expect(sampleMovement(keys(), null).right).toBe(0);
  expect(
    sampleMovement(keys(), { ...gamepad([1, 1]), connected: false }).forward,
  ).toBe(0);
  expect(
    sampleMovement(keys(), { ...gamepad([1, 1]), mapping: "" }).forward,
  ).toBe(0);
  expect(sampleMovement(keys(), gamepad([Number.NaN])).right).toBe(0);
});
test("ramp accelerates, releases quickly to exact zero, and preserves look", () => {
  const ramp = new MovementRamp(),
    active = sampleMovement(keys("KeyW"));
  const first = ramp.update({ ...active, yaw: 0.4, pitch: 0.2 }, 1 / 60);
  expect(first.forward).toBeGreaterThan(0);
  expect(first.forward).toBeLessThan(1);
  expect(first.yaw).toBe(0.4);
  expect(first.pitch).toBe(0.2);
  for (let i = 0; i < 40; i++) ramp.update(active, 1 / 60);
  const released = ramp.update(sampleMovement(keys()), 1 / 60);
  expect(released.forward).toBeLessThan(0.8);
  let stopped = released;
  for (let i = 0; i < 100; i++)
    stopped = ramp.update(sampleMovement(keys()), 1 / 60);
  expect(stopped.forward).toBe(0);
  ramp.update(active, 0.1);
  ramp.reset();
  expect(ramp.update(sampleMovement(keys()), 0.1).forward).toBe(0);
});

test("either shoulder bumper boosts and an idle trigger cannot release track lock", () => {
  for (const bumper of [4, 5])
    expect(sampleMovement(keys(), gamepad([], { [bumper]: 1 })).boost).toBe(
      true,
    );
  expect(sampleMovement(keys(), gamepad([], { 10: 1 })).boost).toBe(false);
  expect(sampleMovement(keys(), gamepad([], { 7: 0.01 })).up).toBe(0);
});
