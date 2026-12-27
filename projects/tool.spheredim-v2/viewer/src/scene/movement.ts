export type Movement = {
  right: number;
  forward: number;
  up: number;
  yaw: number;
  pitch: number;
  boost: boolean;
};

const DEAD_ZONE = 0.15;
const clamp = (value: number, low = -1, high = 1) =>
  Math.max(low, Math.min(high, value));
const finite = (value: number | undefined) =>
  typeof value === "number" && Number.isFinite(value) ? clamp(value) : 0;
function stick(x: number | undefined, y: number | undefined): [number, number] {
  const sx = finite(x),
    sy = finite(y),
    length = Math.hypot(sx, sy);
  if (length <= DEAD_ZONE) return [0, 0];
  const magnitude = clamp((length - DEAD_ZONE) / (1 - DEAD_ZONE), 0, 1);
  return [(sx / length) * magnitude, (sy / length) * magnitude];
}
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

/** Two thumbsticks share the gamepad axes and radial dead zone. */
export type StickAxes = [number, number, number, number];
export function stickOffset(
  dx: number,
  dy: number,
  radius: number,
): [number, number] {
  if (!(radius > 0)) return [0, 0];
  const length = Math.max(radius, Math.hypot(dx, dy));
  return [dx / length, dy / length];
}

export function sampleMovement(
  keys: ReadonlySet<string>,
  pad?: Gamepad | null,
  touch?: StickAxes,
): Movement {
  const gamepad =
    pad?.mapping === "standard" && pad.connected !== false ? pad : null;
  const axis = (i: number) => finite(gamepad?.axes?.[i]) + finite(touch?.[i]);
  const [leftX, leftY] = stick(axis(0), axis(1));
  const [rightX, rightY] = stick(axis(2), axis(3));
  const [right, forward, up] = normalize(
    Number(keys.has("KeyD")) -
      Number(keys.has("KeyA")) +
      leftX +
      button(gamepad, 15) -
      button(gamepad, 14),
    Number(keys.has("KeyW")) -
      Number(keys.has("KeyS")) -
      leftY +
      button(gamepad, 12) -
      button(gamepad, 13),
    Number(keys.has("KeyE")) -
      Number(keys.has("KeyQ")) +
      button(gamepad, 7) -
      button(gamepad, 6),
  );
  return {
    right,
    forward,
    up,
    yaw: rightX,
    pitch: -rightY,
    boost:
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
    this.up = advance(this.up, input.up);
    const [right, forward, up] = normalize(this.right, this.forward, this.up);
    this.right = right;
    this.forward = forward;
    this.up = up;
    return {
      right,
      forward,
      up,
      yaw: input.yaw,
      pitch: input.pitch,
      boost: input.boost,
    };
  }

  reset(): void {
    this.right = 0;
    this.forward = 0;
    this.up = 0;
  }
}
