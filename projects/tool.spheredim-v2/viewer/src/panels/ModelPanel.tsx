import { pointLayers, placePoses } from "../scene/pointLayers";
import { PointLayers, useCloudGroup, styleClouds } from "./PointLayers";
import { modelSourceKey } from "./previewRegistry";
import { navigate as navigateRoute, useRoute } from "../workspace/routes";
import { fitDistance, poseBounds } from "../scene/overview";
import { cameraFromURL } from "./cameraLink";
import { CameraSource, CameraTimeline, Range } from "./CameraTimeline";
import { CameraOptions, type ConeOptions } from "./CameraOptions";
import { recordedDirection } from "../scene/orientation";
import {
  poseCollection,
  type PoseSample,
  type Path,
} from "../scene/poseCollection";
import { ModelActions } from "./ModelActions";
import {
  correspondingPose,
  modelTargets,
  type ModelFormat,
} from "./splatTargets";
import { useId, useEffect, useMemo, useRef, useState } from "react";
import type * as THREE from "three";
import { CircleHelp, Gauge, Move, ScanEye } from "lucide-react";
import { checkpointFor, usePanelChannel, type PanelProps } from "../workspace";
import { assetUrl } from "../client/api";
import { cameraBytes } from "../scene/assets";
import "./model.css";
import "./model-navigation.css";
import {
  nearestPose,
  bindNavigation,
  Flight,
  hasTranslation,
  type PadStatus,
} from "../scene/navigation";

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
  "points-ply",
  "poses",
  "splat",
  "spz",
  "rad",
]);

/** Render a checkpoint artifact without loading the 3D stack until this panel mounts. */
export function ModelPanel({ panel, context }: PanelProps) {
  const config = panel.component?.typedConfig;
  const checkpoint = checkpointFor(panel, context);
  const initialPort = typeof config?.port === "string" ? config.port : "";
  const initialFormat =
    typeof config?.format === "string" &&
    FORMATS.has(config.format as ModelFormat)
      ? (config.format as ModelFormat)
      : undefined;
  const [linkedView] = useState(() =>
    cameraFromURL(globalThis.location?.search ?? ""),
  );
  const initialId = checkpoint?.outputs?.[initialPort];
  const sourceKey = modelSourceKey(initialFormat);
  // Project refreshes return fresh objects, even when all layer bindings are unchanged.
  const layerSpec =
    initialFormat === "points-ply" && config?.layers?.length
      ? JSON.stringify([config.layers, checkpoint?.outputs ?? {}])
      : "";
  const collection = useMemo(() => {
    try {
      if (layerSpec) {
        const [layers, inputs] = JSON.parse(layerSpec);
        return { layers: pointLayers(layers, inputs) };
      }
      return { layers: [] };
    } catch (e) {
      return { layers: [], error: String(e) };
    }
  }, [layerSpec]);
  const layers = collection.layers;
  const { clouds, error: loadError } = useCloudGroup(layers);
  const redraw = useRef(() => {});

  const catalog = useMemo(
    () =>
      !layerSpec && !panel.inputs && initialFormat && initialFormat !== "poses"
        ? modelTargets(
            context.project,
            context.attempts,
            sourceKey,
            initialFormat === "gaussian-ply" ? initialId : undefined,
          )
        : undefined,
    [
      context.project,
      context.attempts,
      layerSpec,
      initialFormat,
      panel.inputs,
      sourceKey,
      initialId,
    ],
  );
  const route = useRoute();
  const choice =
    !route.has("panel") || route.get("panel") === panel.id
      ? (route.get(sourceKey) ?? undefined)
      : undefined;
  const active =
    layers.find((l) => l.id === choice) ??
    layers.find((l) => l.visible) ??
    layers[0];
  const hidden = route.has("hidden")
    ? layers
        .filter((l) => route.getAll("hidden").includes(l.id))
        .map((l) => l.id)
    : layers.filter((l) => !l.visible).map((l) => l.id);
  const tint = route.get("tint") === "1";
  const size = route.has("size")
    ? Math.max(1, Math.min(10, Number(route.get("size")) || 3))
    : undefined;
  const visibility = JSON.stringify(hidden);
  useEffect(() => {
    if (clouds) {
      styleClouds(clouds, { hidden: JSON.parse(visibility), tint, size });
      redraw.current();
    }
  }, [clouds, visibility, tint, size]);
  const findTarget = (id?: string) =>
    id
      ? catalog?.choices.find((t) => t.id === (catalog.aliases.get(id) ?? id))
      : undefined;
  const target =
    findTarget(choice) ??
    findTarget(initialId) ??
    (!initialId && !panel.checkpointId && context.selection?.kind !== "node"
      ? catalog?.choices[0]
      : undefined);
  const id = active?.artifact ?? target?.id ?? initialId;
  const port = active?.port ?? target?.port ?? initialPort;
  const format = target?.format ?? initialFormat;
  const checkpointId = target?.checkpoint ?? checkpoint?.id;
  const configuredCamera: string | undefined =
    config?.cameraArtifactId ??
    (config?.cameraPort ? checkpoint?.outputs?.[config.cameraPort] : undefined);
  const cameraId = active
    ? active.cameraId
    : id === initialId
      ? (configuredCamera ?? target?.cameraId)
      : (target?.cameraId ??
        (initialId && catalog?.aliases.get(initialId) === id
          ? configuredCamera
          : undefined));
  const bookmarkKey = active
    ? JSON.stringify([
        active.id,
        active.artifact,
        active.cameraId,
        active.matrix,
      ])
    : cameraId || (checkpointId ? `checkpoint:${checkpointId}` : undefined);
  const [count, setCount] = useState(0);
  const [fov, setFov] = useState(50);
  const changeFov = useRef<(degrees: number) => void>(() => {});
  const [joysticks, setJoysticks] = useState(() => {
    try {
      return localStorage.getItem("spheredim.joysticks") === "1";
    } catch {
      return false;
    }
  });
  const [speed, setSpeed] = useState(1);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const helpId = useId();
  const [coneOverride, setCones] = useState<ConeOptions>();
  const [posesVisible, setPosesVisible] = useState({
    overview: !linkedView,
    follow: false,
  });
  const [padStatus, setPadStatus] = useState<PadStatus>("waiting");
  const [bookmark, publish] = usePanelChannel<{
    artifact: string;
    index: number;
    follow: boolean;
    trackId?: string;
    trackStep?: number;
    continuous?: boolean;
    lens?: number;
    direction?: number[];
    position?: number[];
    target?: number[];
    fov?: number;
  }>("modelCamera");
  const selected =
    bookmark && bookmark.artifact === bookmarkKey ? bookmark : undefined;
  const [paths, setPaths] = useState<Path[]>([]);
  const [trackVisible, setTrackVisible] = useState({
    overview: !linkedView,
    follow: false,
  });
  const path =
    selected?.trackId === ""
      ? undefined
      : (paths.find((p) => p.id === selected?.trackId) ?? paths[0]);
  const index =
    selected && selected.index < count
      ? selected.index
      : (path?.indices[0] ?? 0);
  const step =
    path && path.indices[selected?.trackStep ?? -1] === index
      ? selected!.trackStep!
      : (path?.indices.indexOf(index) ?? -1);
  const activePath = step >= 0 ? path : undefined;
  const pathRef = useRef(activePath);
  pathRef.current = activePath;
  const updateOverlay = useRef<
    (
      path: number[] | undefined,
      showPoses: boolean,
      showTrack: boolean,
      cones: ConeOptions,
    ) => void
  >(() => {});
  const changePath = (id: string) => {
    const next = paths.find((p) => p.id === id);
    if (bookmarkKey)
      publish({
        ...selected,
        artifact: bookmarkKey,
        trackId: id,
        index: next && !next.indices.includes(index) ? next.indices[0] : index,
        trackStep: undefined,
        follow: selected?.follow ?? false,
      });
  };
  const follow = selected?.follow ?? false;
  const poseMode = follow ? "follow" : "overview";
  const showPoses = posesVisible[poseMode];
  const showTrack = !!activePath && trackVisible[poseMode];
  const showPosesRef = useRef(showPoses);
  showPosesRef.current = showPoses;
  const overlayVisible = useRef(false);
  overlayVisible.current = showPoses || showTrack;
  const choose = (i: number, active: boolean, trackStep?: number) => {
    if (bookmarkKey)
      publish({
        ...selected,
        artifact: bookmarkKey,
        index: i,
        follow: active,
        trackStep,
        trackId: activePath?.id ?? "",
      });
  };
  const exposeView = useRef<
    () => {
      position: number[];
      quaternion_xyzw: number[];
      up: number[];
      fov_degrees: number;
      aspect: number;
      near: number;
      far: number;
      target: number[];
      viewport: { width: number; height: number };
      source_pose: { artifact: string; index: number } | null;
    } | null
  >(() => null);
  const [samples, setSamples] = useState<PoseSample[]>([]);
  const sample = samples[index];
  const fisheye = samples[0]?.lensModels?.some(
    (m) => m.projection === "fisheye",
  );
  const cones = useMemo(
    () => coneOverride ?? { scale: fisheye ? 0.3 : 1, fixed: false },
    [coneOverride, fisheye],
  );
  const pendingPose = useRef<PoseSample | undefined>(undefined);
  function switchTarget(nextId: string) {
    if (active) {
      const next = layers.find((l) => l.id === nextId);
      if (!next || next === active) return;
      const view = exposeView.current();
      if (view)
        publish({
          artifact: JSON.stringify([
            next.id,
            next.artifact,
            next.cameraId,
            next.matrix,
          ]),
          index: 0,
          follow: false,
          position: view.position,
          target: view.target,
          direction: view.target.map((v, i) => v - view.position[i]),
          fov: view.fov_degrees,
        });
      route.set("points", next.id);
      route.delete("camera");
      if (panel.id) route.set("panel", panel.id);
      navigateRoute(route);
      mount.current?.parentElement?.focus({ preventScroll: true });
      return;
    }
    const next = catalog?.choices.find((t) => t.id === nextId);
    if (!next || next.id === id) return;
    const view = exposeView.current();
    const related =
      (cameraId && cameraId === next.cameraId) ||
      (target?.scene && target.scene === next.scene);
    pendingPose.current = undefined;
    if (related && view) {
      if (cameraId !== next.cameraId && next.cameraId)
        pendingPose.current = sample;
      publish({
        ...selected,
        artifact: next.cameraId || `checkpoint:${next.checkpoint}`,
        index: cameraId === next.cameraId ? index : 0,
        follow:
          !!next.cameraId && follow && (cameraId === next.cameraId || !!sample),
        position: view.position,
        direction: view.target.map((value, i) => value - view.position[i]),
        target: view.target,
        fov: view.fov_degrees,
      });
    }
    setCount(0);
    setPaths([]);
    setSamples([]);
    route.set(sourceKey, next.id);
    if (panel.id) route.set("panel", panel.id);
    if (!related) {
      route.delete("camera");
      route.delete("up");
    }
    navigateRoute(route);
    mount.current?.parentElement?.focus({ preventScroll: true });
  }
  const lensCount = sample?.cameraToWorld ? 1 : (sample?.lenses?.length ?? 0);
  const lens = selected?.lens ?? 0,
    continuous = selected?.continuous ?? false;
  const snapPending = useRef(false);
  const setTracking = (
    options: { continuous?: boolean; lens?: number },
    activate = false,
  ) => {
    if (bookmarkKey)
      publish({
        ...selected,
        artifact: bookmarkKey,
        index,
        follow: follow || activate,
        ...options,
      });
  };
  const selectOverlay = useRef<(index: number | null) => void>(() => {});
  const saveView = useRef<() => void>(() => {});
  const resetView = useRef<() => void>(() => {});
  const restore = useRef(selected);
  restore.current = selected;
  const navigate = useRef<(index: number | null) => void>(() => {});
  const mount = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("");
  const [up, setUp] = useState<"Z" | "Y">(linkedView?.up ?? "Z");
  const upRef = useRef(up);
  upRef.current = up;
  const updateUp = useRef<(up: "Z" | "Y") => void>(() => {});
  const ordered =
    context.project.artifacts?.find((a) => a.id === cameraId)?.contentType ===
    "application/vnd.spheredim.track+json";
  const trackConfig = JSON.stringify(
    (id === initialId ? config?.tracks : target?.tracks) ?? [],
  );
  const url = useMemo(() => (id ? assetUrl(id) : ""), [id]);

  useEffect(() => {
    const el = mount.current;
    if (!el || !url || !format || (active && !clouds)) return;
    let disposed = false;
    let dispose = () => {};
    const abort = new AbortController();
    setCount(0);
    setSamples([]);
    setPaths([]);

    setStatus("Loading model…");
    async function load() {
      const THREE = await import("three");
      const { OrbitControls } = await import(
        "three/examples/jsm/controls/OrbitControls.js"
      );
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
      let restoredFreeView = false;
      let overlay: import("../scene/PoseOverlay").PoseOverlay | undefined;
      exposeView.current = () => ({
        position: camera.position.toArray(),
        quaternion_xyzw: camera.quaternion.toArray(),
        up: camera.up.toArray(),
        fov_degrees: camera.fov,
        aspect: camera.aspect,
        near: camera.near,
        far: camera.far,
        target: controls.target.toArray(),
        viewport: { width: el!.clientWidth, height: el!.clientHeight },
        source_pose:
          anchor && cameraId
            ? { artifact: cameraId, index: restore.current?.index ?? 0 }
            : null,
      });
      saveView.current = () => {
        if (!bookmarkKey || disposed) return;
        const previous = restore.current;
        publish({
          ...previous,
          artifact: bookmarkKey,
          index: previous?.index ?? 0,
          follow: !!anchor && !!previous?.follow,
          position: camera.position.toArray(),
          target: controls.target.toArray(),
          direction: camera.getWorldDirection(forward).toArray(),
          fov: camera.fov,
        });
      };
      const save = () => saveView.current();
      controls.addEventListener("end", save);
      controls.enableDamping = false;
      let frame = 0;
      let model: THREE.Object3D | undefined;
      let disposeModel = () => {};
      let boundingBox: THREE.Box3 | undefined;
      let cameraBox: THREE.Box3 | undefined;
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
            if (overlayVisible.current) overlay?.render(renderer, camera);
          });
      };
      redraw.current = invalidate;
      const fit = () => {
        if (!boundingBox || boundingBox.isEmpty() || anchor || restoredFreeView)
          return;
        const center = boundingBox.getCenter(new THREE.Vector3());
        const radius = Math.max(
          boundingBox.getSize(new THREE.Vector3()).length() * 0.5,
          0.01,
        );
        controls.target.copy(center);
        const direction = camera.up.z
          ? new THREE.Vector3(0.7, -1.2, 0.8)
          : new THREE.Vector3(0.7, 0.8, 1.2);
        direction.normalize();
        const distance = cameraBox
          ? fitDistance(
              cameraBox.getSize(new THREE.Vector3()),
              direction,
              camera.up,
              camera.fov,
              camera.aspect,
            )
          : radius * 3;
        camera.position.copy(center).addScaledVector(direction, distance);
        camera.near = Math.max(radius * 0.001, 0.0001);
        camera.far = radius * 1000;
        camera.updateProjectionMatrix();
        controls.update();
        invalidate();
      };
      const applyFov = (degrees: number) => {
        camera.fov = THREE.MathUtils.clamp(degrees, 15, 110);
        camera.updateProjectionMatrix();
        setFov(camera.fov);
        invalidate();
      };
      changeFov.current = (degrees) => {
        applyFov(degrees);
        save();
      };
      applyFov(50);
      resetView.current = () => {
        anchor = undefined;
        restoredFreeView = false;
        controls.enablePan = controls.enableZoom = true;
        controls.rotateSpeed = 1;
        applyFov(50);
        if (bookmarkKey)
          publish({
            artifact: bookmarkKey,
            index: restore.current?.index ?? 0,
            follow: false,
            trackId: restore.current?.trackId,
            trackStep: restore.current?.trackStep,
            continuous: restore.current?.continuous,
            lens: restore.current?.lens,
          });
        fit();
      };
      updateUp.current = (axis) => {
        camera.up.set(0, axis === "Y" ? 1 : 0, axis === "Z" ? 1 : 0);
        fit();
      };
      controls.addEventListener("change", invalidate);
      let jumpToPose = () => {};
      const flight = new Flight();
      const navigation = bindNavigation(
        el!.parentElement!,
        (input, dt) => {
          if (anchor && hasTranslation(input)) {
            anchor = undefined;
            controls.enablePan = controls.enableZoom = true;
            controls.rotateSpeed = 1;
            if (bookmarkKey)
              publish({
                ...restore.current,
                artifact: bookmarkKey,
                index: restore.current?.index ?? 0,
                follow: false,
              });
          }
          if (hasTranslation(input)) restoredFreeView = true;
          flight.advance(camera, controls.target, input, dt, speedRef.current);
          camera.lookAt(controls.target);
          controls.update();
          invalidate();
        },
        () => saveView.current(),
        setPadStatus,
        () => jumpToPose(),
      );

      const zoom = (event: WheelEvent) => {
        if (!anchor) return;
        event.preventDefault();
        changeFov.current(camera.fov + event.deltaY * 0.045);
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
      let clickStart: { x: number; y: number } | undefined;
      const pointerDown = (event: PointerEvent) => {
        clickStart = { x: event.clientX, y: event.clientY };
      };
      const pointerUp = (event: PointerEvent) => {
        if (
          clickStart &&
          Math.hypot(
            event.clientX - clickStart.x,
            event.clientY - clickStart.y,
          ) < 4 &&
          showPosesRef.current
        )
          overlay?.pick(event, renderer.domElement, camera);
        clickStart = undefined;
      };
      renderer.domElement.addEventListener("pointerdown", pointerDown);
      renderer.domElement.addEventListener("pointerup", pointerUp);

      selectOverlay.current = (i) => {
        overlay?.setSelected(i);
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
        navigation();
        renderer.domElement.removeEventListener("pointerdown", pointerDown);
        renderer.domElement.removeEventListener("pointerup", pointerUp);
        overlay?.dispose();
        controls.removeEventListener("change", invalidate);
        renderer.domElement.removeEventListener("wheel", zoom);
        controls.removeEventListener("end", save);
        controls.dispose();
        disposeModel();
        renderer.dispose();
        renderer.domElement.remove();
      };
      try {
        const poses = cameraId
          ? await cameraBytes(cameraId)
              .then((bytes) =>
                placePoses(
                  poseCollection(
                    JSON.parse(new TextDecoder().decode(bytes)),
                    JSON.parse(trackConfig),
                    ordered,
                  ),
                  active?.matrix,
                ),
              )
              .catch((error) => {
                if (active) throw error;
                console.warn("Camera positions unavailable", error);
                return undefined;
              })
          : undefined;
        if (disposed) return;
        if (!active && format !== "mesh-ply" && poses) {
          cameraBox = poseBounds(
            new THREE.Box3(),
            new THREE.Vector3(),
            poses.positions,
          );
          boundingBox = cameraBox;
        }
        if (format === "poses") {
          if (!poses?.positions.length)
            throw Error("No camera poses in this file");
          boundingBox ??= new THREE.Box3().setFromCenterAndSize(
            new THREE.Vector3().fromArray(poses.positions[0]),
            new THREE.Vector3(1, 1, 1),
          );
        } else if (clouds) {
          model = clouds.group;
          // Frame the union in world space, leaving each local point buffer intact.
          boundingBox = new THREE.Box3().setFromObject(model);
          cameraBox = boundingBox;
        } else if (format === "mesh-ply" || format === "points-ply") {
          const [{ PLYLoader }, bytes] = await Promise.all([
            import("three/examples/jsm/loaders/PLYLoader.js"),
            meshBytes(url, abort.signal),
          ]);
          if (disposed) return;
          const hasFaces = plyHasFaces(bytes);
          const { coloredGeometry } = await import("./ply");
          const geometry =
            coloredGeometry(bytes) ?? new PLYLoader().parse(bytes);
          if (disposed) {
            geometry.dispose();
            return;
          }
          geometry.computeBoundingBox();
          boundingBox = geometry.boundingBox?.clone();
          if (hasFaces && format === "mesh-ply") {
            // The scan already contains the lighting that reached the camera.
            const material = new THREE.MeshBasicMaterial({
              toneMapped: false,
              vertexColors: geometry.hasAttribute("color"),
              color: geometry.hasAttribute("color") ? 0xffffff : 0x9eb8c4,
              side: THREE.DoubleSide,
            });
            model = new THREE.Mesh(geometry, material);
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
          const {
            SplatMesh,
            SparkRenderer,
            PagedSplats,
            SplatFileType,
            unpackSplat,
          } = await import("@sparkjsdev/spark");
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
              if (
                !disposed &&
                !boundingBox &&
                chunk === 0 &&
                "packedArray" in page
              ) {
                const axes: number[][] = [[], [], []];
                for (let i = 0; i < page.numSplats; i += 16) {
                  const { center } = unpackSplat(page.packedArray, i);
                  axes[0].push(center.x);
                  axes[1].push(center.y);
                  axes[2].push(center.z);
                }
                for (const axis of axes) axis.sort((a, b) => a - b);
                const percentile = (p: number) =>
                  new THREE.Vector3().fromArray(
                    axes.map((axis) => axis[Math.floor(p * axis.length)]),
                  );
                if (page.numSplats) {
                  boundingBox = new THREE.Box3(
                    percentile(0.05),
                    percentile(0.95),
                  );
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
            boundingBox ??= splats.getBoundingBox(true);
          }
        }
        if (model) scene.add(model);
        fit();
        const previous = restore.current ?? linkedView;
        if (
          previous?.position?.length === 3 &&
          previous.direction?.length === 3 &&
          (!previous.follow || pendingPose.current) &&
          [...previous.position, ...previous.direction].every(Number.isFinite)
        ) {
          restoredFreeView = true;
          camera.position.fromArray(previous.position);
          forward.fromArray(previous.direction).normalize();
          if (
            previous.target?.length === 3 &&
            previous.target.every(Number.isFinite)
          )
            controls.target.fromArray(previous.target);
          else controls.target.copy(camera.position).add(forward);
          applyFov(previous.fov ?? 50);
          controls.update();
        }
        invalidate();
        if (!disposed && boundingBox) setStatus("");
        if (poses && !disposed) {
          const { positions, cameraPoses, paths } = poses;
          // Refined tracks can drop or reorder samples. Resolve by original
          // frame, and retain a free view if there is no corresponding photo.
          if (pendingPose.current && restore.current) {
            const match = correspondingPose(pendingPose.current, cameraPoses);
            pendingPose.current = undefined;
            publish({
              ...restore.current,
              index: Math.max(0, match),
              follow: match >= 0 && restore.current.follow,
              trackStep: undefined,
            });
          }
          setPaths(paths);
          const live = exposeView.current;
          exposeView.current = () => {
            const view = live();
            const sample = cameraPoses?.[restore.current?.index ?? 0];
            return view
              ? {
                  ...view,
                  pose_id: sample?.id,
                  rig_id: sample?.rigId,
                  camera_id:
                    sample?.lensModels?.[restore.current?.lens ?? 0]?.id,
                  track_id: pathRef.current?.id,
                  timestamp_seconds: sample?.timeSeconds,
                  follow_orientation: restore.current?.continuous ?? false,
                  lens: sample?.lenses
                    ? (restore.current?.lens ?? 0)
                    : undefined,
                  source_frame: sample?.sourceFrame,
                  source_name: sample?.name,
                }
              : null;
          };
          const { PoseOverlay } = await import("../scene/PoseOverlay");
          if (disposed) return;
          overlay = new PoseOverlay(poses, (i) => {
            if (bookmarkKey)
              publish({
                ...restore.current,
                artifact: bookmarkKey,
                index: i,
                trackStep: undefined,
                trackId: pathRef.current?.indices.includes(i)
                  ? pathRef.current.id
                  : "",
                follow: true,
              });
          });
          let currentTrack: number[] | undefined;
          updateOverlay.current = (track, posesVisible, lineVisible, cones) => {
            if (currentTrack !== track) {
              overlay?.setTrack(track);
              currentTrack = track;
            }
            overlay?.setTrackVisible(lineVisible);
            overlay?.setPosesVisible(posesVisible);
            overlay?.setConeSize(cones.scale, cones.fixed);
            invalidate();
          };
          overlay.setSelected(restore.current?.index ?? null);
          setSamples(cameraPoses ?? []);
          invalidate();
          navigate.current = (i) => {
            const entering = !anchor;
            controls.enablePan = controls.enableZoom = i === null;
            controls.rotateSpeed = i === null ? 1 : -0.45;
            if (i === null) {
              anchor = undefined;
              return;
            }
            anchor = new THREE.Vector3().fromArray(positions[i]);
            camera.getWorldDirection(forward);
            if (entering) {
              const pose = recordedDirection(cameraPoses?.[i]);
              if (restore.current?.direction) {
                forward.fromArray(restore.current.direction);
              } else if (pose && cameraPoses[i]?.cameraToWorld) {
                forward.fromArray(pose);
              } else if (pathRef.current) {
                const order = pathRef.current.indices,
                  k = order.indexOf(i);
                const next =
                  positions[order[Math.min(k + 1, order.length - 1)]];
                const prev = positions[order[Math.max(k - 1, 0)]];
                const travel = new THREE.Vector3()
                  .fromArray(next)
                  .sub(new THREE.Vector3().fromArray(prev))
                  .projectOnPlane(camera.up);
                if (travel.lengthSq() > 1e-10) forward.copy(travel);
                forward.projectOnPlane(camera.up).normalize();
              }
              camera.near = 0.01;
              applyFov(restore.current?.fov ?? 70);
            }
            const snap = restore.current?.continuous || snapPending.current;
            snapPending.current = false;
            const direction =
              snap &&
              recordedDirection(cameraPoses?.[i], restore.current?.lens);
            if (direction) {
              forward.fromArray(direction);
              const physical =
                cameraPoses[i]?.lenses?.[restore.current?.lens ?? 0];
              if (physical && physical.every((row) => Number.isFinite(row[3])))
                anchor.set(physical[0][3], physical[1][3], physical[2][3]);
            }
            camera.position.copy(anchor);
            controls.target.copy(anchor).add(forward);
            controls.update();
            invalidate();
            if (direction || (entering && !restore.current?.direction)) save();
          };
          jumpToPose = () => {
            if (!bookmarkKey) return;
            const track = pathRef.current;
            const index = nearestPose(
              camera.position,
              positions,
              track?.indices,
            );
            if (index < 0) return;
            publish({
              ...restore.current,
              artifact: bookmarkKey,
              index,
              follow: true,
              trackId: track?.id ?? "",
              trackStep: track?.indices.indexOf(index),
              direction: camera.getWorldDirection(forward).toArray(),
              fov: camera.fov,
            });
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
      redraw.current = () => {};
      abort.abort();
      changeFov.current = () => {};
      updateUp.current = () => {};
      navigate.current = () => {};
      dispose();
      saveView.current = () => {};
      resetView.current = () => {};
      exposeView.current = () => null;

      updateOverlay.current = () => {};
      selectOverlay.current = () => {};
    };
  }, [url, format, cameraId, publish, trackConfig, ordered, clouds, active]);
  useEffect(() => {
    if (count) navigate.current(follow ? index : null);
  }, [count, index, follow, continuous, lens]);

  useEffect(() => {
    selectOverlay.current(count ? index : null);
  }, [count, index]);
  useEffect(() => {
    updateOverlay.current(activePath?.indices, showPoses, showTrack, cones);
  }, [activePath, showPoses, showTrack, cones, count]);
  useEffect(() => {
    updateUp.current(up);
  }, [up, url, format]);
  if (collection.error || loadError)
    return <div className="model-message">{collection.error || loadError}</div>;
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
    <div
      className="model-panel"
      tabIndex={0}
      onPointerDownCapture={(event) => {
        if (event.target instanceof HTMLCanvasElement)
          event.currentTarget.focus({ preventScroll: true });
      }}
    >
      <div className="model-canvas" ref={mount} />
      {active && !clouds && (
        <div className="model-status">
          Loading {layers.length} point clouds…
        </div>
      )}
      {active && (
        <PointLayers
          layers={layers}
          settings={{ hidden, tint, size }}
          change={(settings) => {
            route.delete("hidden");
            for (const id of settings.hidden) route.append("hidden", id);
            if (!settings.hidden.length) route.set("hidden", "");
            if (settings.tint) route.set("tint", "1");
            else route.delete("tint");
            if (settings.size) route.set("size", String(settings.size));
            navigateRoute(route, true);
          }}
        />
      )}
      {!panel.preview && (
        <ModelActions
          project={context.project.id}
          checkpoint={checkpointId}
          artifact={id}
          targets={active ? layers : target ? catalog?.choices : undefined}
          activeLayer={active}
          layers={layers}
          switchTarget={switchTarget}
          port={port}
          format={format}
          cameraId={count ? cameraId : undefined}
          index={index}
          follow={follow}
          read={() => exposeView.current()}
        />
      )}
      <div className="model-tools">
        {joysticks && (
          <div
            className="touch-sticks"
            role="group"
            aria-label="Virtual joysticks"
          >
            <div data-stick="move" role="img" aria-label="Move camera">
              <span>
                <Move size={16} />
              </span>
            </div>
            <div data-stick="look" role="img" aria-label="Look around">
              <span>
                <ScanEye size={16} />
              </span>
            </div>
          </div>
        )}
        <div className="camera-selection">
          <div className="camera-mode" role="group" aria-label="Camera mode">
            <button
              title="Reset to overview"
              aria-pressed={!follow}
              onClick={() => resetView.current()}
            >
              Overview
            </button>
            {count > 0 && (
              <button
                aria-pressed={follow}
                onClick={() => {
                  choose(index, true);
                }}
              >
                {activePath ? "Follow track" : "View pose"}
              </button>
            )}
          </div>
          {count > 0 && (
            <CameraSource
              paths={paths}
              path={activePath}
              changePath={changePath}
            />
          )}
        </div>
        {count > 0 && (
          <CameraTimeline
            path={activePath}
            count={count}
            index={index}
            step={step}
            samples={samples}
            choose={choose}
          />
        )}
        <div className="camera-utilities">
          <label className="model-speed" title="Movement speed">
            <Gauge size={15} aria-hidden="true" />
            <Range
              label="Movement speed"
              min={0.1}
              max={10}
              step={0.1}
              value={speed}
              onChange={setSpeed}
              valueText={speed.toFixed(1) + "×"}
            />
            <output>{speed.toFixed(1)}×</output>
          </label>
          <CameraOptions
            joysticks={joysticks}
            setJoysticks={(enabled) => {
              setJoysticks(enabled);
              try {
                localStorage.setItem(
                  "spheredim.joysticks",
                  enabled ? "1" : "0",
                );
              } catch {
                /* Session only when storage is unavailable. */
              }
            }}
            up={up}
            setUp={setUp}
            fov={fov}
            defaultFov={follow ? 70 : 50}
            setFov={(value) => changeFov.current(value)}
            cones={cones}
            setCones={setCones}
            showTrack={activePath ? showTrack : undefined}
            setShowTrack={(value) =>
              setTrackVisible({ ...trackVisible, [poseMode]: value })
            }
            showPoses={count ? showPoses : undefined}
            setShowPoses={(value) =>
              setPosesVisible({ ...posesVisible, [poseMode]: value })
            }
            lensNames={sample?.lensModels?.map((m) => m.title || m.id || "")}
            lensCount={lensCount}
            lens={lens}
            setLens={(value) => setTracking({ lens: value })}
            hasDirection={!!recordedDirection(sample, lens)}
            continuous={continuous}
            setContinuous={(value) => setTracking({ continuous: value }, value)}
            snap={() => {
              snapPending.current = true;
              if (follow) navigate.current(index);
              else choose(index, true);
            }}
          />
          <button
            type="button"
            className="model-navigation-help"
            popoverTarget={helpId}
            aria-label={`Navigation help. Gamepad ${padStatus}`}
            title="Navigation help"
          >
            <CircleHelp size={15} aria-hidden="true" />
          </button>
          <div id={helpId} popover="auto" className="model-help">
            <strong>Move around</strong>
            <p>
              Virtual joysticks in Camera options · Left to move · Right to look
            </p>
            <p>W A S D to move · Q down · E up · Shift to boost</p>
            <p>
              Left stick to move · Right stick to look · Triggers for height ·
              Either bumper to boost
            </p>
            {count > 0 && <p>F or Y / △ to jump to the nearest camera</p>}
            <small>Gamepad · {padStatus}</small>
          </div>
        </div>
      </div>
      {status && <div className="model-status">{status}</div>}
    </div>
  );
}
