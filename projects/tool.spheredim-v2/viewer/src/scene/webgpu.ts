import type { CameraChoice } from "./useCameraSelection";

type GpuViewer = {
  selectCamera(index: number, connected: boolean, follow: boolean): void;
  draw(
    width: number,
    height: number,
    yaw: number,
    pitch: number,
    zoom: number,
    showTrack: boolean,
  ): void;
  free(): void;
};
type GpuModule = {
  default(): Promise<unknown>;
  createViewer(
    canvas: HTMLCanvasElement,
    ply: Uint8Array,
    poses: Uint8Array,
  ): Promise<GpuViewer>;
};
let modulePromise: Promise<GpuModule> | undefined;
export function loadGpu(): Promise<GpuModule> {
  if (!modulePromise) {
    const url = new URL("gpu/spheredim_view.js", document.baseURI).href;
    modulePromise = import(/* @vite-ignore */ url).then(
      async (module: GpuModule) => {
        await module.default();
        return module;
      },
    );
  }
  return modulePromise;
}
export function setupGpu(
  el: HTMLElement,
  canvas: HTMLCanvasElement,
  viewer: GpuViewer,
  track: React.RefObject<boolean>,
  camera: React.RefObject<CameraChoice>,
) {
  let yaw = 0.6,
    pitch = 0.45,
    zoom = 1,
    frame = 0,
    disposed = false;
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDistance = 0;
  const invalidate = () => {
    if (!frame && !disposed)
      frame = requestAnimationFrame(() => {
        frame = 0;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const width = Math.max(1, Math.round(el.clientWidth * dpr)),
          height = Math.max(1, Math.round(el.clientHeight * dpr));
        const { index, connected, follow } = camera.current;
        viewer.selectCamera(index, connected, follow);
        viewer.draw(width, height, yaw, pitch, zoom, track.current);
      });
  };
  const distance = () => {
    const p = [...pointers.values()];
    return p.length >= 2 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;
  };
  const down = (e: PointerEvent) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pinchDistance = distance();
  };
  const move = (e: PointerEvent) => {
    const old = pointers.get(e.pointerId);
    if (!old) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      yaw -= (e.clientX - old.x) * 0.007;
      pitch = Math.max(
        -1.5,
        Math.min(1.5, pitch + (e.clientY - old.y) * 0.007),
      );
    } else {
      const d = distance();
      if (d && pinchDistance)
        zoom = Math.max(0.1, Math.min(100, (zoom * pinchDistance) / d));
      pinchDistance = d;
    }
    invalidate();
  };
  const up = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    pinchDistance = distance();
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    zoom = Math.max(0.1, Math.min(100, zoom * Math.exp(e.deltaY * 0.001)));
    invalidate();
  };
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.touchAction = "none";
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", wheel, { passive: false });
  const observer = new ResizeObserver(invalidate);
  observer.observe(el);
  window.addEventListener("resize", invalidate);
  invalidate();
  const dispose = () => {
    disposed = true;
    cancelAnimationFrame(frame);
    observer.disconnect();
    window.removeEventListener("resize", invalidate);
    canvas.removeEventListener("pointerdown", down);
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerup", up);
    canvas.removeEventListener("pointercancel", up);
    canvas.removeEventListener("wheel", wheel);
    viewer.free();
    canvas.remove();
  };
  return { dispose, invalidate };
}
