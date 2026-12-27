import { useEffect, useMemo, useRef, useState } from "react";
import type * as THREE from "three";
import { checkpointFor, usePanelChannel, type PanelProps } from "../workspace";
import { assetUrl } from "../client/api";
import { cameraBytes } from "../scene/assets";
import "./model.css";

// Keep only the last mesh transfer across tab switches. GPU buffers belong
// to the panel and are disposed whenever it closes.
let lastMesh: { url: string; bytes: ArrayBuffer } | undefined;
async function meshBytes(url: string, signal: AbortSignal) {
  if (lastMesh?.url === url) return lastMesh.bytes;
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  if (!signal.aborted && bytes.byteLength <= 128 * 1024 * 1024) {
    lastMesh = { url, bytes };
  }
  return bytes;
}

type ModelFormat = "gaussian-ply" | "mesh-ply" | "splat" | "spz" | "rad";
export function plyHasFaces(bytes: ArrayBuffer): boolean {
  const header = new TextDecoder()
    .decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 65536)))
    .split("end_header", 1)[0];
  const match = header.match(/^element\s+face\s+(\d+)\s*$/m);
  return !!match && Number(match[1]) > 0;
}
const FORMATS = new Set<ModelFormat>([
  "gaussian-ply",
  "mesh-ply",
  "splat",
  "spz",
  "rad",
]);

/** Render a checkpoint artifact without loading the 3D stack until this panel mounts. */
export function ModelPanel({ panel, context }: PanelProps) {
  const config = panel.component?.typedConfig;
  const checkpoint = checkpointFor(panel, context);
  const port = typeof config?.port === "string" ? config.port : "";
  const format =
    typeof config?.format === "string" &&
    FORMATS.has(config.format as ModelFormat)
      ? (config.format as ModelFormat)
      : undefined;
  const id = checkpoint?.outputs?.[port];
  const cameraId: string | undefined = config?.cameraArtifactId ??
    (config?.cameraPort ? checkpoint?.outputs?.[config.cameraPort] : undefined);
  const [count, setCount] = useState(0);
  const [bookmark, publish] = usePanelChannel<{
    artifact: string;
    index: number;
    follow: boolean;
    direction?: number[];
    fov?: number;
  }>("modelCamera");
  const selected = bookmark && bookmark.artifact === cameraId ? bookmark : undefined;
  const index = selected && selected.index < count ? selected.index : 0;
  const follow = selected?.follow ?? false;
  const choose = (i: number, active: boolean) => {
    if (cameraId) publish({ ...selected, artifact: cameraId, index: i, follow: active });
  };
  const saveView = useRef<() => void>(() => {});
  const restore = useRef(selected);
  restore.current = selected;
  const navigate = useRef<(index: number | null) => void>(() => {});
  const mount = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("");
  const [up, setUp] = useState<"Z" | "Y">("Z");
  const upRef = useRef(up);
  upRef.current = up;
  const updateUp = useRef<(up: "Z" | "Y") => void>(() => {});
  const url = useMemo(() => (id ? assetUrl(id) : ""), [id]);

  useEffect(() => {
    const el = mount.current;
    if (!el || !url || !format) return;
    let disposed = false;
    let dispose = () => {};
    const abort = new AbortController();
    setCount(0);

    setStatus("Loading model…");
    async function load() {
      const THREE = await import("three");
      const { OrbitControls } =
        await import("three/examples/jsm/controls/OrbitControls.js");
      if (disposed) return;
      const renderer = new THREE.WebGLRenderer({
        antialias: format === "mesh-ply",
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setClearColor(0x101923);
      el!.appendChild(renderer.domElement);
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 100000);
      camera.up.set(
        0,
        upRef.current === "Y" ? 1 : 0,
        upRef.current === "Z" ? 1 : 0,
      );
      const controls = new OrbitControls(camera, renderer.domElement);
      let anchor: THREE.Vector3 | undefined;
      const forward = new THREE.Vector3();
      saveView.current = () => {
        const previous = restore.current;
        if (anchor && previous?.follow) {
          publish({ ...previous, direction: camera.getWorldDirection(forward).toArray(), fov: camera.fov });
        }
      };
      const save = () => saveView.current();
      controls.addEventListener("end", save);
      controls.enableDamping = false;
      let frame = 0;
      let model: THREE.Object3D | undefined;
      let disposeModel = () => {};
      let boundingBox: THREE.Box3 | undefined;
      const invalidate = () => {
        if (anchor) {
          // OrbitControls turns around a target. Translate that orbit back onto
          // the recorded optical center after each change in orientation.
          camera.position.copy(anchor);
          controls.target.copy(anchor).add(camera.getWorldDirection(forward));
        }
        if (!frame && !disposed)
          frame = requestAnimationFrame(() => {
            frame = 0;
            renderer.render(scene, camera);
          });
      };
      const fit = () => {
        if (!boundingBox || boundingBox.isEmpty() || anchor) return;
        const center = boundingBox.getCenter(new THREE.Vector3());
        const radius = Math.max(
          boundingBox.getSize(new THREE.Vector3()).length() * 0.5,
          0.01,
        );
        controls.target.copy(center);
        const direction = camera.up.z
          ? new THREE.Vector3(0.7, -1.2, 0.8)
          : new THREE.Vector3(0.7, 0.8, 1.2);
        camera.position
          .copy(center)
          .addScaledVector(direction.normalize(), radius * 3);
        camera.near = Math.max(radius * 0.001, 0.0001);
        camera.far = radius * 1000;
        camera.updateProjectionMatrix();
        controls.update();
        invalidate();
      };
      updateUp.current = (axis) => {
        camera.up.set(0, axis === "Y" ? 1 : 0, axis === "Z" ? 1 : 0);
        fit();
      };
      controls.addEventListener("change", invalidate);
      const zoom = (event: WheelEvent) => {
        if (!anchor) return;
        event.preventDefault();
        camera.fov = THREE.MathUtils.clamp(camera.fov + event.deltaY * 0.045, 15, 110);
        camera.updateProjectionMatrix();
        invalidate();
        save();
      };
      renderer.domElement.addEventListener("wheel", zoom, { passive: false });
      const resize = () => {
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        const w = Math.max(1, el!.clientWidth),
          h = Math.max(1, el!.clientHeight);
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        invalidate();
      };
      const observer = new ResizeObserver(resize);
      observer.observe(el!);
      window.addEventListener("resize", resize);
      resize();
      dispose = () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        window.removeEventListener("resize", resize);
        controls.removeEventListener("change", invalidate);
        renderer.domElement.removeEventListener("wheel", zoom);
        controls.removeEventListener("end", save);
        controls.dispose();
        disposeModel();
        renderer.dispose();
        renderer.domElement.remove();
      };
      try {
        if (format === "mesh-ply") {
          const [{ PLYLoader }, bytes] = await Promise.all([
            import("three/examples/jsm/loaders/PLYLoader.js"),
            meshBytes(url, abort.signal),
          ]);
          if (disposed) return;
          const hasFaces = plyHasFaces(bytes);
          const { coloredTriangles } = await import("./ply");
          const geometry = coloredTriangles(bytes) ?? new PLYLoader().parse(bytes);
          if (disposed) {
            geometry.dispose();
            return;
          }
          geometry.computeBoundingBox();
          boundingBox = geometry.boundingBox?.clone();
          if (hasFaces) {
            if (!geometry.getAttribute("normal"))
              geometry.computeVertexNormals();
            const material = new THREE.MeshStandardMaterial({
              vertexColors: geometry.hasAttribute("color"),
              color: geometry.hasAttribute("color") ? 0xffffff : 0x9eb8c4,
              side: THREE.DoubleSide,
            });
            model = new THREE.Mesh(geometry, material);
            scene.add(new THREE.HemisphereLight(0xffffff, 0x526173, 2));
            disposeModel = () => {
              geometry.dispose();
              material.dispose();
            };
          } else {
            const material = new THREE.PointsMaterial({
              size: 3,
              sizeAttenuation: false,
              vertexColors: geometry.hasAttribute("color"),
              color: geometry.hasAttribute("color") ? 0xffffff : 0xa8c5cf,
            });
            model = new THREE.Points(geometry, material);
            disposeModel = () => {
              geometry.dispose();
              material.dispose();
            };
          }
        } else {
          const { SplatMesh, SparkRenderer, PagedSplats, SplatFileType, unpackSplat } =
            await import("@sparkjsdev/spark");
          if (disposed) return;
          const spark = new SparkRenderer({
            renderer,
            onDirty: invalidate,
            lodSplatCount: 2_000_000,
            numLodFetchers: 4,
          });
          // The paged model has no resident centers until the first page arrives.
          // Use that page once. Never enumerate the whole scene or fetch it twice.
          class FramedPages extends PagedSplats {
            override async fetchDecodeChunk(chunk: number) {
              const page = await super.fetchDecodeChunk(chunk);
              if (!disposed && !boundingBox && chunk === 0 && "packedArray" in page) {
                const axes: number[][] = [[], [], []];
                for (let i = 0; i < page.numSplats; i += 16) {
                  const { center } = unpackSplat(page.packedArray, i);
                  axes[0].push(center.x);
                  axes[1].push(center.y);
                  axes[2].push(center.z);
                }
                for (const axis of axes) axis.sort((a, b) => a - b);
                const percentile = (p: number) => new THREE.Vector3().fromArray(
                  axes.map((axis) => axis[Math.floor(p * axis.length)]),
                );
                if (page.numSplats) {
                  boundingBox = new THREE.Box3(percentile(0.05), percentile(0.95));
                  fit();
                  setStatus("");
                }
              }
              return page;
            }
          }
          scene.add(spark);
          const options =
            format === "rad"
              ? {
                  paged: new FramedPages({
                    rootUrl: new URL(url, location.href).href,
                    fileType: SplatFileType.RAD,
                  }),
                }
              : {
                  url,
                  fileName:
                    format === "splat"
                      ? "model.splat"
                      : format === "spz"
                        ? "model.spz"
                        : "model.ply",
                };
          const splats = new SplatMesh(options);
          disposeModel = () => {
            splats.dispose();
            spark.dispose();
          };
          await splats.initialized;
          if (disposed) return;
          model = splats;
          if (splats.paged) {
            await splats.paged.getRadMeta();
            if (disposed) return;
            camera.position.set(0, -3, 2);
            controls.update();
          } else {
            boundingBox = splats.getBoundingBox(true);
          }
        }
        if (model) scene.add(model);
        fit();
        invalidate();
        if (!disposed && boundingBox) setStatus("");
        if (cameraId && !disposed) {
          const bytes = await cameraBytes(cameraId);
          if (disposed) return;
          const { positions, cameraPoses } = JSON.parse(new TextDecoder().decode(bytes));
          if (!Array.isArray(positions) || !positions.every((v) =>
            Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
          )) throw Error("Expected a list of camera positions");
          navigate.current = (i) => {
            const entering = !anchor;
            controls.enablePan = controls.enableZoom = i === null;
            controls.rotateSpeed = i === null ? 1 : -0.45;
            if (i === null) {
              anchor = undefined;
              camera.fov = 50;
              fit();
              return;
            }
            anchor = new THREE.Vector3().fromArray(positions[i]);
            camera.getWorldDirection(forward);
            if (entering) {
              const pose = cameraPoses?.[i]?.cameraToWorld;
              if (restore.current?.direction) {
                forward.fromArray(restore.current.direction);
              } else if (pose) {
                forward.set(pose[0][2], pose[1][2], pose[2][2]).normalize();
              } else {
                forward.projectOnPlane(camera.up).normalize();
              }
              camera.fov = restore.current?.fov ?? 70;
              camera.near = 0.01;
              camera.updateProjectionMatrix();
            }
            camera.position.copy(anchor);
            controls.target.copy(anchor).add(forward);
            controls.update();
            invalidate();
            if (entering && !restore.current?.direction) save();
          };
          setCount(positions.length);
        }
      } catch (e) {
        if (!disposed && (e as Error).name !== "AbortError")
          setStatus(`Model failed: ${String(e)}`);
      }
    }
    load().catch((e) => {
      if (!disposed) setStatus(`Model failed: ${String(e)}`);
    });
    return () => {
      disposed = true;
      abort.abort();
      updateUp.current = () => {};
      navigate.current = () => {};
      saveView.current = () => {};
      dispose();
    };
  }, [url, format, cameraId, publish]);
  useEffect(() => {
    if (count) navigate.current(follow ? index : null);
  }, [count, index, follow]);

  useEffect(() => {
    updateUp.current(up);
  }, [up, url, format]);
  if (!port || !format)
    return (
      <div className="model-message">
        Configure a model port and supported format.
      </div>
    );
  if (!id)
    return (
      <div className="model-message">No model artifact for port “{port}”.</div>
    );
  return (
    <div className="model-panel">
      <div className="model-canvas" ref={mount} />
      <div className="model-tools" style={count ? { right: 12 } : undefined}>
        {count > 0 ? <>
          <button aria-pressed={!follow} onClick={() => {
            choose(index, false);
          }}>Overview</button>
          <button aria-pressed={follow} onClick={() => {
            choose(index, true);
          }}>Follow track</button>
          <input type="range" aria-label="Camera position" min={0} max={count - 1}
            value={index} onChange={(event) => {
              const i = event.currentTarget.valueAsNumber;
              choose(i, true);
            }} />
          <output>{index + 1} / {count}</output>
        </> : <span>Drag to orbit · scroll to zoom</span>}
        <label>
          Up{" "}
          <select
            value={up}
            onChange={(e) => setUp(e.target.value as "Z" | "Y")}
          >
            <option>Z</option>
            <option>Y</option>
          </select>
        </label>
      </div>
      {status && <div className="model-status">{status}</div>}
    </div>
  );
}
