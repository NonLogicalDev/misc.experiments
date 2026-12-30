export type Movement = {
  right: number;
  forward: number;
  horizontal: boolean;
  up: number;
  yaw: number;
  pitch: number;
  boost: boolean;
  touchTravel: boolean;
  touchLook: boolean;
  travelScale: number;
};

export const LOOK_SPEED = 2.2; // radians per second at full gamepad input
const TOUCH_LOOK_LIMIT = 1.8 / LOOK_SPEED;
const DEAD_ZONE = 0.15;
const clamp = (value: number, low = -1, high = 1) =>
  Math.max(low, Math.min(high, value));
const finite = (value: number | undefined) =>
  typeof value === "number" && Number.isFinite(value) ? clamp(value) : 0;
function stick(
  x: number | undefined,
  y: number | undefined,
  response?: (radius: number) => number,
): [number, number] {
  const sx = finite(x),
    sy = finite(y),
    length = Math.hypot(sx, sy);
  if (length <= DEAD_ZONE) return [0, 0];
  const radius = clamp((length - DEAD_ZONE) / (1 - DEAD_ZONE), 0, 1);
  const magnitude = response ? response(radius) : radius;
  return [(sx / length) * magnitude, (sy / length) * magnitude];
}
// Preserve fine aim through half of the physical stick radius. The extra
// turn rate starts with zero slope and curvature and reaches the touch limit at the edge.
function touchLook(r: number) {
  const radius = DEAD_ZONE + r * (1 - DEAD_ZONE);
  const outer = Math.max(0, 2 * radius - 1);
  const ramp = outer ** 3 * (2 - outer);
  return 0.45 * r * (0.25 + 0.75 * r) + (TOUCH_LOOK_LIMIT - 0.45) * ramp;
}
const touchMove = (r: number) => r * (0.15 + 0.85 * r);
const touchHeight = (r: number) => 0.875 * r * (0.1 + 0.9 * r);

function button(pad: Gamepad | null | undefined, index: number): number {
  const entry = pad?.buttons?.[index];
  const pressure = entry
    ? clamp(
        Number.isFinite(entry.value) ? entry.value : entry.pressed ? 1 : 0,
        0,
        1,
      )
    : 0;
  // Resting trigger noise must not detach the viewer from a track.
  return pressure < 0.05 ? 0 : pressure;
}
function normalize(
  right: number,
  forward: number,
  up: number,
): [number, number, number] {
  const length = Math.hypot(right, forward, up);
  return length > 1
    ? [right / length, forward / length, up / length]
    : [right, forward, up];
}

export type StickAxes = [
  moveX: number,
  moveY: number,
  lookX: number,
  lookY: number,
  height: number,
];
export function stickOffset(
  dx: number,
  dy: number,
  radius: number,
): [number, number] {
  if (!(radius > 0)) return [0, 0];
  const length = Math.max(radius, Math.hypot(dx, dy));
  return [dx / length, dy / length];
}

// D-pad arrows follow the timeline in pose mode. A held direction repeats
// without replaying missed steps after a slow render.
export class PoseStepper {
  private direction = 0;
  private repeatAt = 0;

  sample(pad: Gamepad | null, now: number) {
    const previous = button(pad, 14) > 0.5 || button(pad, 12) > 0.5;
    const next = button(pad, 15) > 0.5 || button(pad, 13) > 0.5;
    const direction = Number(next) - Number(previous);
    const changed = direction !== this.direction;
    this.direction = direction;
    if (!direction || (!changed && now < this.repeatAt)) return 0;
    this.repeatAt = now + (changed ? 400 : 125);
    return direction;
  }
}

export function sampleMovement(
  keys: ReadonlySet<string>,
  pad?: Gamepad | null,
  touch?: StickAxes,
  faster = false,
  following = false,
): Movement {
  const gamepad =
    pad?.mapping === "standard" && pad.connected !== false ? pad : null;
  const dpad = following ? null : gamepad;
  const axes = gamepad?.axes;
  const [leftX, leftY] = stick(axes?.[0], axes?.[1]);
  const [rightX, rightY] = stick(axes?.[2], axes?.[3]);
  // At 1×, full touch travel is 3 scene units/s horizontally and 1.75 vertically.
  // Keep small nudges gentle and scale planar travel after normalization.
  const [moveX, moveY] = stick(touch?.[0], touch?.[1], touchMove);
  const [lookX, lookY] = stick(touch?.[2], touch?.[3], touchLook);
  const [height] = stick(touch?.[4], 0, touchHeight);
  const travel = Math.hypot(moveX, moveY);
  const touchTravel = travel > 0 || height !== 0;
  const travelScale = 1 + 0.5 * Math.min(1, travel / 0.4);
  const [right, forward, up] = normalize(
    Number(keys.has("KeyD")) -
      Number(keys.has("KeyA")) +
      leftX +
      moveX +
      button(dpad, 15) -
      button(dpad, 14),
    Number(keys.has("KeyW")) -
      Number(keys.has("KeyS")) -
      leftY -
      moveY +
      button(dpad, 12) -
      button(dpad, 13),
    Number(keys.has("KeyE")) -
      Number(keys.has("KeyQ")) +
      height +
      button(gamepad, 7) -
      button(gamepad, 6),
  );
  return {
    right,
    forward,
    horizontal: keys.has("Alt") && (keys.has("KeyW") || keys.has("KeyS")),
    up,
    yaw: clamp(rightX + lookX),
    pitch: -clamp(rightY + lookY),
    touchTravel,
    touchLook: lookX !== 0 || lookY !== 0,
    travelScale,
    boost:
      (faster && touchTravel) ||
      keys.has("ShiftLeft") ||
      keys.has("ShiftRight") ||
      button(gamepad, 4) > 0.5 ||
      button(gamepad, 5) > 0.5,
  };
}

/** Smooth translation onset and release; look input remains immediate. */
export class MovementRamp {
  private right = 0;
  private forward = 0;
  private horizontal = false;
  private up = 0;

  update(input: Movement, dtSeconds: number): Movement {
    const dt = Number.isFinite(dtSeconds) ? clamp(dtSeconds, 0, 0.1) : 0;
    const advance = (current: number, target: number) => {
      const rate =
        Math.abs(target) < Math.abs(current) || current * target < 0 ? 18 : 8;
      const result = current + (target - current) * (1 - Math.exp(-rate * dt));
      return target === 0 && Math.abs(result) < 0.001 ? 0 : result;
    };
    this.right = advance(this.right, input.right);
    this.forward = advance(this.forward, input.forward);
    // Keep coasting on the same plane when the chord is released together.
    if (input.forward || !this.forward) this.horizontal = input.horizontal;
    this.up = advance(this.up, input.up);
    const [right, forward, up] = normalize(this.right, this.forward, this.up);
    this.right = right;
    this.forward = forward;
    this.up = up;
    return { ...input, right, forward, up, horizontal: this.horizontal };
  }

  reset(): void {
    this.right = 0;
    this.forward = 0;
    this.horizontal = false;
    this.up = 0;
  }
}
