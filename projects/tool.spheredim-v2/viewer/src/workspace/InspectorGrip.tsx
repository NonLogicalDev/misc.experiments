import { useLayoutEffect, useRef, useState } from "react";
export function InspectorGrip() {
  const ref = useRef<HTMLSpanElement>(null);
  const [vertical, setVertical] = useState(true);
  const [size, setSize] = useState(0);
  const [max, setMax] = useState(720);
  const min = vertical ? 230 : 120;
  useLayoutEffect(() => {
    const split = ref.current!.parentElement!;
    const update = () => {
      const side = getComputedStyle(split).flexDirection === "row";
      const prop = side ? "--inspector-width" : "--inspector-height";
      const limit = side
        ? Math.max(230, split.clientWidth - 320)
        : Math.max(120, split.clientHeight - 160);
      setVertical(side);
      setMax(limit);
      split.style.setProperty("--inspector-max", limit + "px");
      try {
        const stored = Number(localStorage.getItem(prop));
        if (stored > 0) split.style.setProperty(prop, stored + "px");
      } catch {}
      const panel = split.lastElementChild!;
      setSize(side ? panel.clientWidth : panel.clientHeight);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(split);
    return () => observer.disconnect();
  }, []);
  function resize(value?: number) {
    const split = ref.current!.parentElement!;
    const prop = vertical ? "--inspector-width" : "--inspector-height";
    const next =
      value == null
        ? undefined
        : Math.round(Math.min(max, Math.max(min, value)));
    if (next == null) split.style.removeProperty(prop);
    else split.style.setProperty(prop, next + "px");
    const panel = split.lastElementChild!;
    setSize(next ?? (vertical ? panel.clientWidth : panel.clientHeight));
    try {
      if (next == null) localStorage.removeItem(prop);
      else localStorage.setItem(prop, String(next));
    } catch {}
  }
  return (
    <span
      ref={ref}
      className="inspector-grip"
      role="separator"
      tabIndex={0}
      aria-label="Resize inspector"
      title="Drag to resize · Double-click to reset"
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          const rect = e.currentTarget.parentElement!.getBoundingClientRect();
          resize(vertical ? rect.right - e.clientX : rect.bottom - e.clientY);
        }
      }}
      onDoubleClick={() => resize()}
      onKeyDown={(e) => {
        const keys = vertical
          ? ["ArrowLeft", "ArrowRight"]
          : ["ArrowUp", "ArrowDown"];
        if (keys.includes(e.key)) {
          e.preventDefault();
          resize(size + (e.key === keys[0] ? 16 : -16));
        }
        if (e.key === "Home") resize(min);
        if (e.key === "End") resize(max);
        if (e.key === "Enter") resize();
      }}
    />
  );
}
