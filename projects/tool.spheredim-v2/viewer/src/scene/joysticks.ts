import { stickOffset, type StickAxes } from "./movement";

// Pointer capture keeps the two thumbs independent when they leave their pads.
export function bindJoysticks(
  panel: HTMLElement,
  start: () => void,
  signal: AbortSignal,
) {
  const axes: StickAxes = [0, 0, 0, 0];
  const active = new Map<
    number,
    { pad: HTMLElement; axis: 0 | 2; x: number; y: number; radius: number }
  >();
  function release(id: number) {
    const stick = active.get(id);
    if (!stick) return;
    active.delete(id);
    axes[stick.axis] = axes[stick.axis + 1] = 0;
    stick.pad.style.removeProperty("--dx");
    stick.pad.style.removeProperty("--dy");
    if (stick.pad.hasPointerCapture(id)) stick.pad.releasePointerCapture(id);
  }
  function reset() {
    for (const id of active.keys()) release(id);
  }
  function move(e: PointerEvent) {
    const stick = active.get(e.pointerId);
    if (!stick) return;
    const { pad, axis, x, y, radius } = stick;
    const [dx, dy] = stickOffset(e.clientX - x, e.clientY - y, radius);
    axes[axis] = dx;
    axes[axis + 1] = dy;
    pad.style.setProperty("--dx", dx * radius + "px");
    pad.style.setProperty("--dy", dy * radius + "px");
    start();
  }
  function down(e: PointerEvent) {
    const pad = (e.target as Element).closest<HTMLElement>("[data-stick]");
    if (!pad || e.button !== 0) return;
    e.preventDefault();
    for (const stick of active.values()) if (stick.pad === pad) return;
    panel.focus({ preventScroll: true });
    const rect = pad.getBoundingClientRect();
    pad.setPointerCapture(e.pointerId);
    active.set(e.pointerId, {
      pad,
      axis: pad.dataset.stick === "move" ? 0 : 2,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      radius: rect.width * 0.3,
    });
    move(e);
  }
  panel.addEventListener("pointerdown", down, { signal });
  panel.addEventListener("pointermove", move, { signal });
  for (const type of [
    "lostpointercapture",
    "pointerup",
    "pointercancel",
  ] as const)
    panel.addEventListener(type, (e) => release(e.pointerId), { signal });
  signal.addEventListener("abort", reset, { once: true });
  return {
    get axes() {
      for (const [id, stick] of active) if (!stick.pad.isConnected) release(id);
      return axes;
    },
    reset,
  };
}
