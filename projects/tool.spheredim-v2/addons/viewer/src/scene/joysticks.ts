import { stickOffset, type StickAxes } from "./movement";

// Capture each control separately so movement, aim and height can overlap.
export function bindJoysticks(
  panel: HTMLElement,
  start: () => void,
  signal: AbortSignal,
) {
  const axes: StickAxes = [0, 0, 0, 0, 0];
  const active = new Map<
    number,
    { pad: HTMLElement; axis: 0 | 2 | 4; x: number; y: number; radius: number }
  >();
  // Pointer capture keeps a held boost independent of the other thumbs.
  let fasterPad: HTMLElement | undefined;
  let press: { id: number; at: number } | undefined;
  let latched = false;
  function paint() {
    fasterPad?.setAttribute("aria-pressed", String(latched));
    fasterPad?.toggleAttribute("data-held", !!press);
  }
  function endPress(event?: PointerEvent) {
    if (!press) return;
    const { id, at } = press;
    press = undefined;
    if (event?.type === "pointerup" && event.timeStamp - at < 300)
      latched = !latched;
    paint();
    if (fasterPad?.hasPointerCapture(id)) fasterPad.releasePointerCapture(id);
  }
  function release(id: number) {
    const stick = active.get(id);
    if (!stick) return;
    active.delete(id);
    axes[stick.axis] = 0;
    if (stick.axis !== 4) axes[stick.axis + 1] = 0;
    stick.pad.style.removeProperty("--dx");
    stick.pad.style.removeProperty("--dy");
    if (stick.pad.hasPointerCapture(id)) stick.pad.releasePointerCapture(id);
  }
  function reset() {
    for (const id of active.keys()) release(id);
    endPress();
    latched = false;
    paint();
    fasterPad = undefined;
  }
  function move(e: PointerEvent) {
    const stick = active.get(e.pointerId);
    if (!stick) return;
    const { pad, axis, x, y, radius } = stick;
    if (axis === 4) {
      const [, dy] = stickOffset(0, e.clientY - y, radius);
      axes[4] = -dy;
      pad.style.setProperty("--dy", dy * radius + "px");
    } else {
      const [dx, dy] = stickOffset(e.clientX - x, e.clientY - y, radius);
      axes[axis] = dx;
      axes[axis + 1] = dy;
      // The thumb can travel farther than the visible knob.
      pad.style.setProperty("--dx", dx * radius * 0.6 + "px");
      pad.style.setProperty("--dy", dy * radius * 0.6 + "px");
    }
    start();
  }
  function down(e: PointerEvent) {
    const pad = (e.target as Element).closest<HTMLElement>("[data-stick]");
    if (!pad || e.button !== 0) return;
    e.preventDefault();
    for (const stick of active.values()) if (stick.pad === pad) return;
    panel.focus({ preventScroll: true });
    if (pad.dataset.stick === "faster") {
      if (press) return;
      if (pad !== fasterPad) latched = false;
      fasterPad = pad;
      pad.setPointerCapture(e.pointerId);
      press = { id: e.pointerId, at: e.timeStamp };
      paint();
      return;
    }
    const rect = pad.getBoundingClientRect();
    // Start each drag at rest. The height rocker responds to a direct press.
    const height = pad.dataset.stick === "height";
    pad.setPointerCapture(e.pointerId);
    active.set(e.pointerId, {
      pad,
      axis: height ? 4 : pad.dataset.stick === "move" ? 0 : 2,
      x: e.clientX,
      y: height ? rect.top + rect.height / 2 : e.clientY,
      radius: height ? rect.height / 4 : rect.width / 2,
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
    panel.addEventListener(
      type,
      (e) => {
        if (press?.id === e.pointerId) endPress(e);
        else release(e.pointerId);
      },
      { signal },
    );
  // Keyboard and assistive activation have no pointer sequence.
  panel.addEventListener(
    "click",
    (e) => {
      if (e.detail !== 0 || press) return;
      const pad = (e.target as Element).closest<HTMLElement>(
        '[data-stick="faster"]',
      );
      if (!pad) return;
      latched = pad !== fasterPad || !latched;
      fasterPad = pad;
      paint();
    },
    { signal },
  );
  signal.addEventListener("abort", reset, { once: true });
  return {
    get faster() {
      return !!fasterPad?.isConnected && (latched || !!press);
    },
    get axes() {
      for (const [id, stick] of active) if (!stick.pad.isConnected) release(id);
      return axes;
    },
    reset,
  };
}
