import { expect, test } from "bun:test";
import { bindJoysticks } from "../src/scene/joysticks";

function fixture() {
  const abort = new AbortController();
  const viewport = new EventTarget();
  const view = Object.assign(new EventTarget(), { visualViewport: viewport });
  function pad(stick: string) {
    const captures = new Set<number>();
    return {
      captures, dataset: { stick }, isConnected: true,
      hasPointerCapture: (id: number) => captures.has(id),
      setPointerCapture: (id: number) => captures.add(id),
      releasePointerCapture: (id: number) => captures.delete(id),
      getBoundingClientRect: () => ({ top: 0, width: 100, height: 100 }),
      style: { setProperty() {}, removeProperty() {} },
      setAttribute() {}, toggleAttribute() {},
    };
  }
  const move = pad("move"), look = pad("look"), faster = pad("faster");
  type Pad = ReturnType<typeof pad> | null;
  let target: Pad = null;
  const panel = Object.assign(new EventTarget(), {
    focus() {}, ownerDocument: { defaultView: view }, closest: () => target,
  });
  const controls = bindJoysticks(panel as unknown as HTMLElement, () => {}, abort.signal);
  function send(hit: Pad, type: string, pointerId = 1, x = 0, remaining = 0) {
    target = hit;
    const event = Object.assign(new Event(type, { cancelable: true }), {
      pointerId, clientX: x, clientY: 0, button: 0, targetTouches: { length: remaining },
    });
    panel.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return { controls, send, move, look, faster, viewport, view, abort };
}

test("holding a stick suppresses native gestures only on the stick targets", () => {
  const { send, move, faster, abort } = fixture();
  send(move, "pointerdown");
  for (const type of ["touchstart", "touchmove", "contextmenu", "gesturestart", "gesturechange", "dragstart", "selectstart"]) {
    expect(send(move, type)).toBe(true);
    expect(send(faster, type)).toBe(true);
    expect(send(null, type)).toBe(false);
  }
  abort.abort();
  expect(send(move, "touchstart")).toBe(false);
});

test("losing a thumb leaves the other thumb in control and never latches a cancelled boost", () => {
  const { send, move, look, faster, controls } = fixture();
  send(move, "pointerdown", 5);
  send(look, "pointerdown", 8);
  send(faster, "pointerdown", 9);
  send(move, "pointermove", 5, 25);
  send(look, "pointermove", 8, -50);
  send(move, "pointerdown", 7);
  send(move, "touchcancel", 7, 0, 1);
  expect(controls.axes).toEqual([0.5, 0, -1, 0, 0]);
  send(faster, "touchcancel", 100);
  send(faster, "pointerup", 9);
  expect(controls.faster).toBe(false);
  send(move, "touchcancel", 101);
  expect(controls.axes).toEqual([0, 0, -1, 0, 0]);
  expect(move.captures.size).toBe(0);
  send(look, "lostpointercapture", 8);
  expect(controls.axes).toEqual([0, 0, 0, 0, 0]);
});

test("interrupted captures and viewport changes stop movement without disabling the next gesture", () => {
  const { send, move, faster, viewport, view, controls } = fixture();
  for (const type of ["blur", "pagehide", "resize", "viewport", "lost"]) {
    send(move, "pointerdown");
    send(move, "pointermove", 1, 50);
    send(faster, "pointerdown", 2);
    expect(controls.axes[0]).toBe(1);
    expect(controls.faster).toBe(true);
    if (type === "lost") {
      move.captures.clear();
      faster.captures.clear();
    } else if (type === "viewport") viewport.dispatchEvent(new Event("resize"));
    else view.dispatchEvent(new Event(type));
    expect(controls.axes).toEqual([0, 0, 0, 0, 0]);
    expect(controls.faster).toBe(false);
    expect(move.captures.size + faster.captures.size).toBe(0);
  }
});
