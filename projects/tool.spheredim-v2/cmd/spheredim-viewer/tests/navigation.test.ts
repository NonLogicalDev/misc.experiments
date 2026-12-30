import { bindJoysticks } from "../src/scene/joysticks";
import { expect, test } from "bun:test";
import { PerspectiveCamera, Vector3 } from "three";
import { Flight, nearestPose, hasTranslation } from "../src/scene/navigation";
import {
  MovementRamp,
  PoseStepper,
  sampleMovement,
  stickOffset,
} from "../src/scene/movement";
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

test("at 1× full touch stick travels three scene units per second", () => {
  const input = sampleMovement(new Set(), null, [0, -1, 0, 0, 0]);
  for (const speed of [0.5, 1, 2]) {
    const c = camera();
    new Flight().advance(c, new Vector3(), input, 0.1, speed);
    expect(c.position.y).toBeCloseTo(0.3 * speed);
  }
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
  const both = sampleMovement(keys, null, [0, -1, 1, 0, 0]);
  expect(both.forward).toBe(1);
  expect(both.yaw).toBeGreaterThan(0);
  const half = sampleMovement(keys, null, [0, -0.5, 0.5, 0, 0]);
  expect(half.forward).toBeCloseTo(0.206, 3);
  expect(half.forward).toBeLessThan(both.forward / 3);
  expect(half.yaw).toBeGreaterThan(0);
  expect(half.yaw).toBeLessThan(both.yaw / 3);
  const look = sampleMovement(keys, null, [0.04, -0.04, 0, -1, 0]);
  expect(hasTranslation(look)).toBe(false);
  expect(look.pitch).toBeCloseTo(both.yaw);
  expect(stickOffset(30, 40, 20)).toEqual([0.6, 0.8]);
  expect(stickOffset(0, 10, 20)).toEqual([0, 0.5]);
  expect(stickOffset(1, 1, 0)).toEqual([0, 0]);
});

test("full virtual look turns either axis at 1.8 radians per second without moving", () => {
  for (const [x, y] of [[1, 0], [0, -1]]) {
    const c = camera();
    const target = new Vector3();
    const input = sampleMovement(new Set(), null, [0, 0, x, y, 0]);
    new Flight().advance(c, target, input, 0.05, 1);
    expect(target.angleTo(new Vector3(0, 1, 0))).toBeCloseTo(1.8 * 0.05, 6);
    expect(c.position.length()).toBe(0);
  }
});

test("look accelerates toward the edge with the same feel on diagonals", () => {
  function turn(x: number, y = 0) {
    const c = camera();
    const target = new Vector3();
    const input = sampleMovement(new Set(), null, [0, 0, x, y, 0]);
    new Flight().advance(c, target, input, 0.05, 1);
    return target.angleTo(new Vector3(0, 1, 0)) / 0.05;
  }
  expect(turn(0.15)).toBe(0);
  expect(turn(0.2)).toBeGreaterThan(0);
  expect(turn(0.5)).toBeCloseTo(0.228, 3);
  expect(turn(0.3, 0.4)).toBeCloseTo(turn(0.5), 4);
  const h = 0.0001;
  const before = (turn(0.5) - turn(0.5 - h)) / h;
  const after = (turn(0.5 + h) - turn(0.5)) / h;
  expect(after).toBeCloseTo(before, 3);
  const rates = [0.2, 0.4, 0.6, 0.8, 1].map(x => turn(x));
  let last = 0;
  for (let i = 1; i < rates.length; i++) {
    const gain = rates[i] - rates[i - 1];
    expect(gain).toBeGreaterThan(last);
    last = gain;
  }
});

test("touch scales speed separately from direction and preserves small nudges", () => {
  const keys = new Set<string>();
  const walk = sampleMovement(new Set(["KeyW"]));
  const diagonal = sampleMovement(keys, null, [0.6, -0.8, 0, 0, 0]);
  expect(Math.hypot(diagonal.right, diagonal.forward)).toBeCloseTo(
    walk.forward,
  );
  const c = camera();
  new Flight().advance(c, new Vector3(), diagonal, 0.1, 1);
  expect(c.position.length()).toBeCloseTo(0.3);
  expect(walk.travelScale).toBe(1);
  expect(diagonal.boost).toBe(false);
  const nudge = sampleMovement(keys, null, [0, -0.2, 0, 0, 0]);
  expect(nudge.forward * nudge.travelScale).toBeCloseTo(0.012, 3);
});

test("touch height follows the scene up axis in either direction", () => {
  for (const direction of [-1, 1]) {
    const c = camera();
    const input = sampleMovement(new Set(), null, [0, 0, 0, 0, direction]);
    expect(hasTranslation(input)).toBe(true);
    new Flight().advance(c, new Vector3(), input, 0.1, 2);
    expect(c.position.z).toBeCloseTo(0.35 * direction);
    expect(c.position.x).toBe(0);
    expect(c.position.y).toBe(0);
  }
});

test("off-center touches start at rest and all three controls release independently", () => {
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
    right = pad("look"),
    height = pad("height");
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
  expect(sticks.axes).toEqual([0, 0, 0, 0, 0]);
  send("pointermove", 1, 25, 20);
  send("pointermove", 2, 130, 50);
  hit = height;
  send("pointerdown", 3, 20, 25);
  expect(sticks.axes).toEqual([-0.5, 0, 1, 0, 1]);
  send("pointermove", 3, 200, 75);
  expect(sticks.axes).toEqual([-0.5, 0, 1, 0, -1]);
  send("pointercancel", 2, 80, 50);
  expect(sticks.axes).toEqual([-0.5, 0, 0, 0, -1]);
  send("pointerup", 3, 20, 75);
  expect(sticks.axes).toEqual([-0.5, 0, 0, 0, 0]);
  expect([...captures]).toEqual([1]);
  abort.abort();
  expect(sticks.axes).toEqual([0, 0, 0, 0, 0]);
  expect(captures.size).toBe(0);
});

test("touch boost multiplies both translations after ramp without changing aim or hardware", () => {
  for (const faster of [false, true]) {
    for (const lift of [false, true]) {
      const c = camera(),
        ramp = new MovementRamp();
      const input = sampleMovement(
        new Set(),
        null,
        lift ? [0, 0, 0, 0, 1] : [0, -1, 0, 0, 0],
        faster,
      );
      for (let i = 0; i < 90; i++) ramp.update(input, 1 / 60);
      new Flight().advance(
        c,
        new Vector3(),
        ramp.update(input, 1 / 60),
        1 / 60,
        1,
      );
      expect(c.position.length() * 60).toBeCloseTo(
        (lift ? 1.75 : 3) * (faster ? 4 : 1),
        3,
      );
    }
    const hardware = sampleMovement(
      new Set(["KeyW"]),
      null,
      [0, 0, 1, 0, 0],
      faster,
    );
    expect(hardware.yaw).toBe(sampleMovement(new Set(), null, [0, 0, 1, 0, 0]).yaw);
    expect(hardware.travelScale).toBe(1);
    expect(hardware.boost).toBe(false);
  }
});

test("Faster holds, latches on tap, ignores extra fingers and releases on cancellation", () => {
  const panel = new EventTarget();
  const abort = new AbortController();
  const attrs = new Map<string, string>();
  let captured = -1;
  const pad = {
    dataset: { stick: "faster" },
    isConnected: true,
    hasPointerCapture: (id: number) => captured === id,
    setPointerCapture: (id: number) => (captured = id),
    releasePointerCapture: () => (captured = -1),
    setAttribute: (key: string, value: string) => attrs.set(key, value),
    toggleAttribute() {},
  };
  Object.assign(panel, { focus() {}, closest: () => pad });
  const sticks = bindJoysticks(panel as HTMLElement, () => {}, abort.signal);
  function send(type: string, at: number, id = 1) {
    const e = Object.assign(new Event(type), {
      pointerId: id,
      button: 0,
      detail: 1,
    });
    Object.defineProperty(e, "timeStamp", { value: at });
    panel.dispatchEvent(e);
  }
  send("pointerdown", 0);
  expect(sticks.faster).toBe(true);
  send("pointerdown", 10, 2);
  send("pointerup", 20, 2);
  expect(captured).toBe(1);
  send("pointerup", 400);
  send("click", 401);
  expect(sticks.faster).toBe(false);
  send("pointerdown", 500);
  send("pointerup", 550);
  send("lostpointercapture", 551);
  expect(sticks.faster).toBe(true);
  expect(attrs.get("aria-pressed")).toBe("true");
  send("pointerdown", 600);
  send("pointerup", 650);
  expect(sticks.faster).toBe(false);
  send("pointerdown", 700);
  send("pointercancel", 710);
  expect(sticks.faster).toBe(false);
  panel.dispatchEvent(Object.assign(new Event("click"), { detail: 0 }));
  expect(sticks.faster).toBe(true);
  sticks.reset();
  expect(sticks.faster).toBe(false);
  send("pointerdown", 800);
  abort.abort();
  expect(captured).toBe(-1);
  expect(sticks.faster).toBe(false);
});

test("touch travel and look keep pace at 10 fps without replaying a long stall", () => {
  const flight = new Flight();
  function step(dt: number, touch: boolean) {
    const c = camera(),
      target = new Vector3();
    const input = touch
      ? sampleMovement(new Set(), null, [0, -1, 1, 0, 0])
      : sampleMovement(new Set(["KeyW"]));
    flight.advance(c, target, input, dt, 1);
    return { distance: c.position.length(), aim: target.sub(c.position) };
  }
  const slow = step(0.1, true);
  expect(slow.distance).toBeCloseTo(0.3);
  const forward = new Vector3(0, 1, 0);
  expect(slow.aim.angleTo(forward)).toBeCloseTo(0.18);
  expect(step(0.05, true).aim.angleTo(forward)).toBeCloseTo(0.09);
  expect(step(2, true).aim.distanceTo(slow.aim)).toBeCloseTo(0);
  expect(step(2, true).distance).toBeCloseTo(slow.distance);
  expect(step(0.1, false).distance).toBeCloseTo(0.1);
});

function controllerWith(...pressed: number[]) {
  return {
    mapping: "standard",
    connected: true,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 16 }, (_, i) => ({
      value: Number(pressed.includes(i)),
      pressed: pressed.includes(i),
    })),
  } as Gamepad;
}

test("touch look does not extend keyboard steps, and touch travel does not accelerate gamepad turns", () => {
  const c = camera(), target = new Vector3();
  const forward = new Vector3(0, 1, 0);
  const input = sampleMovement(new Set(["KeyW"]), null, [0, 0, 1, 0, 0]);
  new Flight().advance(c, target, input, 0.1, 1);
  expect(c.position.length()).toBeCloseTo(0.1);
  expect(target.sub(c.position).angleTo(forward)).toBeCloseTo(0.18);
  const pad = controllerWith();
  const other = camera();
  const mixed = sampleMovement(new Set(), { ...pad, axes: [0, 0, 1, 0] }, [0, -1, 0, 0, 0]);
  new Flight().advance(other, target, mixed, 0.1, 1);
  expect(other.position.length()).toBeCloseTo(0.3);
  expect(target.sub(other.position).angleTo(forward)).toBeCloseTo(0.11);
});

test("D-pad steps through poses without moving off the track", () => {
  for (const [button, delta] of [[12, -1], [13, 1], [14, -1], [15, 1]]) {
    const pad = controllerWith(button);
    expect(new PoseStepper().sample(pad, 0)).toBe(delta);
    expect(hasTranslation(sampleMovement(new Set(), pad))).toBe(true);
    expect(sampleMovement(new Set(), pad, undefined, false, true)).toEqual(neutral);
  }
  const pad = controllerWith(15, 7);
  expect(sampleMovement(new Set(), pad, undefined, false, true).up).toBe(1);
});

test("a D-pad tap steps once and a hold repeats without catching up in bursts", () => {
  const stepper = new PoseStepper();
  const right = controllerWith(15);
  expect(stepper.sample(right, 0)).toBe(1);
  expect(stepper.sample(right, 399)).toBe(0);
  expect(stepper.sample(right, 400)).toBe(1);
  expect(stepper.sample(right, 525)).toBe(1);
  expect(stepper.sample(right, 1100)).toBe(1);
  expect(stepper.sample(right, 1101)).toBe(0);
  expect(stepper.sample(controllerWith(14), 1102)).toBe(-1);
  expect(stepper.sample(controllerWith(14, 15), 1103)).toBe(0);
  expect(stepper.sample(controllerWith(13, 15), 1104)).toBe(1);
  expect(stepper.sample(null, 1105)).toBe(0);
  expect(stepper.sample(right, 1106)).toBe(1);
});

test("Alt + WASD keeps eye height, view direction and travel speed on both up axes", () => {
  for (const zUp of [true, false]) {
    for (const pitch of [-150, -1, 1, 150]) {
      for (const key of ["KeyW", "KeyS", "KeyA", "KeyD"]) {
        const c = camera();
        if (!zUp) c.up.set(0, 1, 0);
        const flat = zUp ? new Vector3(0, 1, 0) : new Vector3(0, 0, -1);
        const aim = flat.clone().addScaledVector(c.up, pitch).normalize();
        c.lookAt(aim);
        const target = aim.clone();
        const input = sampleMovement(new Set(["Alt", key]));
        new Flight().advance(c, target, input, 0.05, 1);
        const along = key === "KeyW" ? 1 : key === "KeyS" ? -1 : 0;
        const across = key === "KeyD" ? 1 : key === "KeyA" ? -1 : 0;
        expect(c.position.dot(c.up)).toBeCloseTo(0, 10);
        expect(c.position.dot(flat)).toBeCloseTo(0.1 * along, 10);
        expect(c.position.x).toBeCloseTo(0.1 * across, 10);
        expect(target.sub(c.position).distanceTo(aim)).toBeLessThan(1e-9);
      }
    }
  }
});

test("releasing Alt restores pitched flight, releasing WASD first coasts level", () => {
  const c = camera();
  const aim = new Vector3(0, 1, -2);
  c.lookAt(aim);
  const flight = new Flight();
  const ramp = new MovementRamp();
  const diagonal = sampleMovement(new Set(["Alt", "KeyW", "KeyA", "ShiftLeft"]));
  flight.advance(c, aim, ramp.update(diagonal, 0.05), 0.05, 1);
  expect(c.position.x).toBeLessThan(0);
  expect(c.position.length()).toBeCloseTo(0.4 * (1 - Math.exp(-0.4)));
  flight.advance(c, aim, ramp.update(neutral, 0.05), 0.05, 1);
  expect(c.position.z).toBeCloseTo(0, 10);
  const normal = sampleMovement(new Set(["KeyW"]));
  flight.advance(c, aim, ramp.update(normal, 0.05), 0.05, 1);
  expect(c.position.z).toBeLessThan(0);
});
