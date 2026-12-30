import { Vector3, type PerspectiveCamera } from "three";
import { bindJoysticks } from "./joysticks";
import { MovementRamp, PoseStepper, sampleMovement, type Movement } from "./movement";

const TRAVEL_SPEED = 2; // scene units per second at 1×
const LOOK_SPEED = 2.2; // radians per second
const MAX_PITCH = Math.PI / 2 - 0.001;

/** A position and an aim point, independent of orbit radius and scene up axis. */
export class Flight {
  private direction = new Vector3();
  private right = new Vector3();
  private offset = new Vector3();

  advance(
    camera: PerspectiveCamera,
    target: Vector3,
    input: Movement,
    dt: number,
    speed: number,
  ) {
    const direction = camera.getWorldDirection(this.direction);
    const up = camera.up;
    // Keep touch input responsive down to 10 fps, without replaying a long
    // stall or extending a keyboard step when the other thumb is turning.
    const lookDt = Math.min(dt, input.touchLook ? 0.1 : 0.05);
    const travelDt = Math.min(dt, input.touchTravel ? 0.1 : 0.05);
    direction.applyAxisAngle(up, -input.yaw * lookDt * LOOK_SPEED);
    const right = this.right.crossVectors(direction, up).normalize();
    const pitch = Math.asin(Math.min(1, Math.max(-1, direction.dot(up))));
    const nextPitch = Math.max(
      -MAX_PITCH,
      Math.min(MAX_PITCH, pitch + input.pitch * lookDt * LOOK_SPEED),
    );
    direction.applyAxisAngle(right, nextPitch - pitch);
    const offset = this.offset;
    if (input.horizontal) offset.crossVectors(up, right).normalize();
    else offset.copy(direction);
    offset
      .multiplyScalar(input.forward)
      .addScaledVector(right, input.right)
      .addScaledVector(up, input.up)
      .clampLength(0, 1);
    const rate =
      TRAVEL_SPEED * speed * input.travelScale * (input.boost ? 4 : 1);
    camera.position.addScaledVector(offset, travelDt * rate);
    target.copy(camera.position).add(direction);
  }
}

export function hasTranslation(input: Movement): boolean {
  return input.right !== 0 || input.forward !== 0 || input.up !== 0;
}

export type PadStatus = "ready" | "waiting" | "unmapped" | "unavailable";

function controller(report: (status: PadStatus) => void) {
  try {
    if (navigator.getGamepads) {
      let connected = false;
      for (const pad of navigator.getGamepads()) {
        if (!pad?.connected) continue;
        if (pad.mapping === "standard") {
          report("ready");
          return pad;
        }
        connected = true;
      }
      report(connected ? "unmapped" : "waiting");
      return null;
    }
  } catch {
    // An embedding page can deny gamepad access. Keyboard input still works.
  }
  report("unavailable");
  return null;
}

export function nearestPose(
  eye: Vector3,
  positions: readonly (readonly number[])[],
  path?: number[],
) {
  let best = Infinity;
  let index = -1;
  const point = new Vector3();
  for (let i = 0; i < (path?.length ?? positions.length); i++) {
    const id = path?.[i] ?? i;
    const p = positions[id];
    if (!p) continue;
    const distance = point.fromArray(p).distanceToSquared(eye);
    if (distance < best) {
      best = distance;
      index = id;
    }
  }
  return index;
}

const travelKeys = new Set([
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
]);
const navigationKeys = new Set([
  ...travelKeys,
  "AltLeft",
  "AltRight",
  "KeyF",
  "KeyX",
  "KeyQ",
  "KeyE",
  "ShiftLeft",
  "ShiftRight",
]);

export function bindNavigation(
  panel: HTMLElement,
  move: (input: Movement, dt: number) => void,
  settled: () => void,
  onPad: (status: PadStatus) => void,
  jumpToPose: () => void,
  actions: () => { toggleOverlays: () => void; stepPose?: (delta: number) => void },
) {
  const keys = new Set<string>();
  const ramp = new MovementRamp();
  const stepper = new PoseStepper();
  let frame = 0;
  let previous = 0;
  let moving = false;
  let northDown = false;
  let westDown = false;
  function jump() {
    ramp.reset();
    finish();
    jumpToPose();
  }
  let status: PadStatus | undefined;
  function report(next: PadStatus) {
    if (status !== next) onPad(next);
    status = next;
  }
  // A lone viewport works immediately. In a split layout, only the selected
  // panel consumes movement. Text entry and shortcuts outside it remain native.
  function ownsInput() {
    const focus = document.activeElement;
    if (document.hidden || !document.hasFocus()) return false;
    if (
      focus instanceof HTMLElement &&
      (focus.isContentEditable ||
        focus.matches("textarea, select, input:not([type=range])"))
    )
      return false;
    if (focus && panel.contains(focus)) return true;
    return (
      document.querySelectorAll(".model-panel").length === 1 &&
      (!focus || focus === document.body || !!focus.closest(".workspace-tabs"))
    );
  }
  function finish() {
    if (moving) settled();
    moving = false;
  }
  function stop() {
    cancelAnimationFrame(frame);
    frame = previous = 0;
    ramp.reset();
    keys.clear();
    sticks.reset();
    stepper.sample(null, 0);
    finish();
  }
  function tick(now: number) {
    frame = 0;
    if (!ownsInput()) return stop();
    const dt = previous ? Math.max(0, (now - previous) / 1000) : 1 / 60;
    previous = now;
    const pad = controller(report);
    // North face button on standard controllers (Xbox Y, PlayStation Triangle).
    const north = pad?.buttons[3]?.pressed ?? false;
    if (north && !northDown) jump();
    northDown = north;
    // West face button on standard controllers (Xbox X, PlayStation Square).
    const west = pad?.buttons[2]?.pressed ?? false;
    const { toggleOverlays, stepPose } = actions();
    if (west && !westDown) toggleOverlays();
    westDown = west;
    const delta = stepper.sample(stepPose ? pad : null, now);
    if (delta) stepPose?.(delta);
    const sampled = sampleMovement(keys, pad, sticks.axes, sticks.faster, !!stepPose);
    const input = ramp.update(
      sampled,
      sampled.touchTravel ? dt : Math.min(dt, 0.05),
    );
    if (input.right || input.forward || input.up || input.pitch || input.yaw) {
      moving = true;
      move(input, dt);
    } else finish();
    if (pad || moving || keys.size > Number(keys.has("Alt")))
      frame = requestAnimationFrame(tick);
    else previous = 0;
  }
  function start() {
    if (!frame && ownsInput()) frame = requestAnimationFrame(tick);
  }
  function keydown(event: KeyboardEvent) {
    if (
      !navigationKeys.has(event.code) ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      (event.altKey && event.code.startsWith("Key") && !travelKeys.has(event.code)) ||
      event.isComposing ||
      !ownsInput()
    )
      return;
    // The viewport can gain focus after Alt was pressed.
    if (event.altKey) keys.add("Alt");
    else keys.delete("Alt");
    if (event.code.startsWith("Alt")) return;
    if (event.code.startsWith("Key")) event.preventDefault();
    if (event.code === "KeyX") {
      if (!event.repeat) actions().toggleOverlays();
      return;
    }
    if (event.code === "KeyF") {
      if (!event.repeat) jump();
      return;
    }
    keys.add(event.code);
    start();
  }
  function keyup(event: KeyboardEvent) {
    keys.delete(event.code);
    if (!event.altKey) keys.delete("Alt");
  }
  function focusChanged() {
    if (ownsInput()) start();
    else stop();
  }
  function disconnect() {
    stop();
    start();
  }
  const abort = new AbortController();
  const options = { signal: abort.signal };
  const sticks = bindJoysticks(panel, start, abort.signal);
  window.addEventListener("keydown", keydown, options);
  window.addEventListener("keyup", keyup, options);
  window.addEventListener("blur", stop, options);
  window.addEventListener("focus", start, options);
  window.addEventListener("gamepadconnected", start, options);
  window.addEventListener("gamepaddisconnected", disconnect, options);
  document.addEventListener("visibilitychange", focusChanged, options);
  document.addEventListener("focusin", focusChanged, options);
  start();
  return {
    resetTravel() {
      ramp.reset();
      moving = false;
    },
    dispose() {
      abort.abort();
      stop();
    },
  };
}
