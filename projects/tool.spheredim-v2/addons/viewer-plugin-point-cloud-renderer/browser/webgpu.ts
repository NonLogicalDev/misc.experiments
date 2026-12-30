import type { CameraChoice, Current, PointShape } from "./points";

type GpuViewer = {
  beginLook(): void;
  retarget(yaw0: number, pitch0: number, yaw: number, pitch: number): void;
  selectCamera(index: number, connected: boolean, follow: boolean): void;
  draw(
    width: number,
    height: number,
    yaw: number,
    pitch: number,
    fov: number,
    showTrack: boolean,
    pointSize: number,
    circle: boolean,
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
  track: Current<boolean>,
  camera: Current<CameraChoice>,
  onFov: (degrees: number) => void,
  bindTouchLook: (
    canvas: HTMLElement,
    begin: () => (yaw: number, pitch: number, zoom: number) => void,
  ) => () => void,
  zoomFov: (degrees: number, ratio: number) => number,
) {
  let yaw = 0.6,
    pitch = 0.45,
    fov = 50,
    pointSize = 4,
    circle = false,
    frame = 0,
    disposed = false;
  const pointers = new Map<number, { x: number; y: number }>();
  const invalidate = () => {
    if (!frame && !disposed)
      frame = requestAnimationFrame(() => {
        frame = 0;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const width = Math.max(1, Math.round(el.clientWidth * dpr)),
          height = Math.max(1, Math.round(el.clientHeight * dpr));
        const { index, connected, follow } = camera.current;
        viewer.selectCamera(index, connected, follow);
        viewer.draw(
          width,
          height,
          yaw,
          pitch,
          fov,
          track.current,
          pointSize * dpr,
          circle,
        );
      });
  };
  const releaseTouch = bindTouchLook(canvas, () => {
    const yaw0 = yaw,
      pitch0 = pitch,
      fov0 = fov;
    const sensitivity = Math.min(1, fov / 50);
    viewer.beginLook();
    return (dx, dy, scale) => {
      yaw = yaw0 + dx * sensitivity;
      pitch = Math.max(-1.5, Math.min(1.5, pitch0 - dy * sensitivity));
      fov = zoomFov(fov0, scale);
      onFov(fov);
      if (!camera.current.follow) viewer.retarget(yaw0, pitch0, yaw, pitch);
      invalidate();
    };
  });
  const down = (e: PointerEvent) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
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
    }
    invalidate();
  };
  const up = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
  };
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.touchAction = "none";
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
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
    releaseTouch();
    viewer.free();
    canvas.remove();
  };
  return {
    dispose,
    invalidate,
    setPoints(size: number, shape: PointShape) {
      pointSize = size;
      circle = shape === "circle";
      invalidate();
    },
  };
}
