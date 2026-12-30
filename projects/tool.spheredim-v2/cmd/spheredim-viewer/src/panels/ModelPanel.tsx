import { useSceneFeatures } from "./SceneFeatures";
import type { CameraFrame } from "../scene/cameraTrack";
import { bindOrbitLook, MIN_FOV, MAX_FOV } from "../scene/touchLook";
import {
  pointLayers,
  overlayPoses,
  type CameraTable,
  type CameraSource as PoseSource,
} from "../../plugins/scene/pointLayers";
import { PointControls, pointStyle } from "./PointControls";
import { PointLayers } from "./PointLayers";
import { modelSourceKey, sceneFormats } from "./previewRegistry";
import { FileActions } from "./FileActions";
import { resourceUrl } from "../client/api";
import { sceneUrl } from "../scene/assets";
import { artifactPanelId, navigate as navigateRoute, useRoute } from "../workspace/routes";
import { fitDistance, poseBounds } from "../scene/overview";
import { reloadCamera, rememberCamera } from "./cameraLink";
import { CameraSource, CameraTimeline, Range } from "./CameraTimeline";
import { CameraOptions, type ConeOptions } from "./CameraOptions";
import { recordedDirection } from "../scene/orientation";
import { poseCollection, type PoseSample } from "../../plugins/scene/poseCollection";
import { ModelActions, type CameraOverlay } from "./ModelActions";
import {
  correspondingPose,
  modelTargets,
  type ModelFormat,
} from "./splatTargets";
import { useId, useEffect, useMemo, useRef, useState } from "react";
import type * as THREE from "three";
import {
  ChevronDown,
  ChevronUp,
  CircleHelp,
  Gauge,
  Move,
  ScanEye,
} from "lucide-react";
import { checkpointFor, usePanelChannel, type PanelProps } from "../workspace";
import { useSceneInputs } from "../scene/useSceneInputs";
import "./model.css";
import "./model-navigation.css";
import {
  nearestPose,
  bindNavigation,
  Flight,
  hasTranslation,
  type PadStatus,
} from "../scene/navigation";

import { bindStage } from "../../plugins/scene/pointLayers";
import { identity, type LayerSpec as StagePrim } from "../../plugins/scene/layers";
import type { LayerSettings } from "../scene/renderStage";
export { plyHasFaces } from "../scene/renderStage";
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
export function ModelPanel(props: PanelProps) {
  const { panel, context } = props;
  const config = panel.component?.typedConfig;
  const Document = sceneFormats.get(config?.format)?.Document;
  const id = config && checkpointFor(panel, context)?.outputs?.[config.port];
  const route = useRoute();
  const path = panel.id === artifactPanelId(id ?? "") ? undefined : route.get("stage") || undefined;
  if (!config || !Document || (!id && !path)) return <SceneView {...props} />;
  return (
    <Document key={path || id} path={path} id={id ?? ""} port={config.port} cameraPort={config.cameraPort}>
      {(stage) => <SceneView {...props} stage={stage} stagePath={path} />}
    </Document>
  );
}

function SceneView({
  panel,
  context,
  stage,
  stagePath,
}: PanelProps & { stage?: StagePrim[]; stagePath?: string }) {
  const config = panel.component?.typedConfig;
  const checkpoint = checkpointFor(panel, context);
  const initialPort = typeof config?.port === "string" ? config.port : "";
  const initialFormat =
    typeof config?.format === "string" &&
    (FORMATS.has(config.format as ModelFormat) || sceneFormats.has(config.format))
      ? (config.format as ModelFormat)
      : undefined;
  const initialId = checkpoint?.outputs?.[initialPort];
  const sourceKey = modelSourceKey(initialFormat);
  // Project refreshes return fresh objects, even when all layer bindings are unchanged.
  const route = useRoute();
  const layerSpec = stage
    ? JSON.stringify([stage, stagePath ? {} : checkpoint?.outputs ?? {}])
    : initialFormat === "points-ply" && config?.layers?.length
      ? JSON.stringify([config.layers, checkpoint?.outputs ?? {}])
      : "";
  const collection = useMemo(() => {
    try {
      if (layerSpec) {
        const [layers, inputs] = JSON.parse(layerSpec);
        return {
          layers: stage
            ? bindStage(layers, inputs)
            : pointLayers(layers, inputs),
        };
      }
      return { layers: [] };
    } catch (e) {
      return { layers: [], error: String(e) };
    }
  }, [layerSpec, stage]);
  const layers = collection.layers;
  const sync = useRef<(settings: LayerSettings) => void>(() => {});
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
    : layers
        .filter((l) => (stage && choice ? l !== active : !l.visible))
        .map((l) => l.id);
  const tint = route.get("tint") === "1";
  const { size, shape } = pointStyle(route);
  const dots = route.get("dots") === "1";
  const visibility = JSON.stringify(hidden);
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
  const adapter = format && sceneFormats.get(format);
  const isPackage = !!adapter && !adapter.Document;
  const packagedLayer = layers.find((l) => sceneFormats.get(l.format)?.Open);
  const Open = isPackage ? adapter.Open :
    packagedLayer && sceneFormats.get(packagedLayer.format)?.Open;
  const packageId = isPackage ? id : packagedLayer?.artifact;
  const { filter, controls } = useSceneFeatures(context.project.id,
    format === "rad" && !active && !panel.preview ? id : undefined);
  const options = useRef<LayerSettings>({ hidden, tint, size, shape, dots, features: filter });
  options.current = { hidden, tint, size, shape, dots, features: filter };
  useEffect(() => {
    sync.current(options.current);
    redraw.current();
  }, [layers, visibility, tint, size, shape, dots, filter]);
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
  const trackConfig = JSON.stringify(
    (id === initialId ? config?.tracks ?? (cameraId === target?.cameraId ? target?.tracks : undefined) : target?.tracks) ?? [],
  );
  const inputs = useMemo(() => {
    if (layers.length || !id || !port || !format || adapter?.Document)
      return layers;
    const cameraPort =
      cameraId && format !== "poses"
        ? port === "poses"
          ? "camera"
          : "poses"
        : undefined;
    return bindStage(
      [
        {
          id: "model",
          title: port,
          port,
          format,
          cameraPort,
          matrix: identity,
          visible: true,
        },
      ],
      {
        [port]: id,
        ...(cameraPort && cameraId ? { [cameraPort]: cameraId } : {}),
      },
    );
  }, [layers, id, port, format, cameraId, adapter]);
  const ordered = JSON.stringify(
    inputs
      .filter(
        (l) =>
          l.cameraId &&
          context.project.artifacts?.some(
            (a) =>
              a.id === l.cameraId &&
              a.contentType === "application/vnd.spheredim.track+json",
          ),
      )
      .map((l) => l.cameraId),
  );
  const { loaded, cameras } = useSceneInputs(
    inputs, trackConfig, ordered, active, visibility,
  );
  const bookmarkKey = active
    ? JSON.stringify([
        active.id,
        active.artifact,
        active.cameraId,
        active.matrix,
      ])
    : cameraId || (checkpointId ? `checkpoint:${checkpointId}` : undefined);
  const viewKey = JSON.stringify([panel.id, id, bookmarkKey]);
  const [linkedView] = useState(() =>
    typeof window === "undefined" ? undefined : reloadCamera(viewKey),
  );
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
    overview: !linkedView && !stage && !isPackage,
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
  const [table, setTable] = useState<CameraTable>();
  const samples = table?.cameraPoses ?? [];
  const paths = table?.paths ?? [];
  const linkedSource = useRef(id);
  const selected =
    bookmark && bookmark.artifact === bookmarkKey
      ? bookmark
      : linkedView && linkedSource.current === id && bookmarkKey
        ? {
            ...linkedView,
            artifact: bookmarkKey,
            // A free view can name a track without specifying a global pose.
            index:
              linkedView.index ??
              paths.find((p) => p.id === linkedView.trackId)?.indices[0] ??
              0,
            trackStep: undefined,
          }
        : undefined;
  const sources = useMemo<PoseSource[]>(() => {
    if (!table) return [];
    if (!active || !loaded) return [{ table }];
    const off = new Set<string>(JSON.parse(visibility));
    const visible = cameras.filter((s) => !off.has(s.layer!.id));
    return visible.filter(
      (s) =>
        s ===
        (visible.find(
          (other) => other.table === s.table && other.layer === active,
        ) ?? visible.find((other) => other.table === s.table)),
    );
  }, [table, loaded, cameras, visibility, active]);
  const display = useMemo(
    () => overlayPoses(sources, active),
    [sources, active],
  );
  const [trackVisible, setTrackVisible] = useState({
    overview: !linkedView && !stage && !isPackage,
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
  const [overlay, setOverlay] = useState<CameraOverlay>(null);
  const savedOverlays = useRef<{
    poses: boolean;
    track: boolean;
    overlay: CameraOverlay;
    mode: typeof poseMode;
  } | null>(null);
  useEffect(() => {
    savedOverlays.current = null;
    setOverlay((open) => (open === "radar" ? null : open));
  }, [id]);
  const showPoses = posesVisible[poseMode];
  const showTrack = !!activePath && trackVisible[poseMode];
  const toggleOverlays = () => {
    const visible = showPoses || showTrack || overlay !== null;
    const saved = savedOverlays.current;
    const restore = saved?.mode === poseMode ? saved : null;
    savedOverlays.current = visible
      ? { poses: showPoses, track: trackVisible[poseMode], overlay, mode: poseMode }
      : null;
    setPosesVisible((prev) => ({
      ...prev,
      [poseMode]: !visible && (restore?.poses ?? true),
    }));
    setTrackVisible((prev) => ({
      ...prev,
      [poseMode]: !visible && (restore?.track ?? true),
    }));
    setOverlay(visible ? null : restore?.overlay ?? null);
  };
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
  // The timeline and D-pad both step through the selected path, including
  // repeated visits to the same pose and paths with nonconsecutive indices.
  const go = (position: number) => {
    if (position < 0 || position >= (activePath?.indices.length ?? count)) return;
    if (activePath) choose(activePath.indices[position], true, position);
    else choose(position, true);
  };
  const stepPose = follow && count
    ? (delta: number) => go((activePath ? step : index) + delta)
    : undefined;
  const navigationActions = useRef({ toggleOverlays, stepPose });
  navigationActions.current = { toggleOverlays, stepPose };
  const seekTrack = useRef<(frame: CameraFrame, save: boolean) => void>(() => {});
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
    route.delete("omit");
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
      route.set(sourceKey, next.id);
      if (stage) route.delete("hidden");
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
    setTable(undefined);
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
    continuous = selected?.continuous ?? true;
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
  const buildOverlay = useRef<(poses: ReturnType<typeof overlayPoses>) => void>(
    () => {},
  );
  function visitPose({
    index: i,
    layer,
    lens: cameraLens,
    trackId,
    trackStep,
  }: {
    index: number;
    layer?: typeof active;
    lens: number;
    trackId: string;
    trackStep?: number;
  }) {
    if (!bookmarkKey) return;
    const switching = layer && layer !== active;
    const artifact = switching
      ? JSON.stringify([layer.id, layer.artifact, layer.cameraId, layer.matrix])
      : bookmarkKey;
    const current = exposeView.current();
    snapPending.current = true;
    publish({
      artifact,
      index: i,
      lens: cameraLens,
      trackId,
      trackStep,
      follow: true,
      continuous,
      fov: current?.fov_degrees,
    });
    if (switching) {
      setCount(0);
      setTable(undefined);
      route.set(sourceKey, layer.id);
      route.delete("camera");
      if (panel.id) route.set("panel", panel.id);
      navigateRoute(route);
    } else if (follow && i === index && cameraLens === lens) {
      navigate.current(i);
    }
    mount.current?.parentElement?.focus({ preventScroll: true });
  }
  const visit = useRef(visitPose);
  visit.current = visitPose;
  const selectOverlay = useRef<(index: number | null) => void>(() => {});
  const saveView = useRef<() => void>(() => {});
  const resetView = useRef<() => void>(() => {});
  const restore = useRef(selected);
  restore.current = selected;
  const navigate = useRef<(index: number | null) => void>(() => {});
  const mount = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("");
  // A USD package can reveal point primitives as its payloads finish loading.
  const cloud = inputs.find((layer) => layer.format === "points-ply");
  const hasPoints = useMemo(
    () => !!cloud || !!(packagedLayer && loaded?.scene.query("Points").length),
    [cloud, packagedLayer, loaded, status],
  );
  const [up, setUp] = useState<"Z" | "Y">(linkedView?.up ?? "Z");
  const upRef = useRef(up);
  upRef.current = up;
  const updateUp = useRef<(up: "Z" | "Y") => void>(() => {});

  useEffect(() => {
    if (!id || panel.preview) return;
    function capture() {
      const view = exposeView.current();
      if (view && !status) {
        rememberCamera(viewKey, view, index, follow);
      }
    }
    function onVisibility() {
      if (document.hidden) capture();
    }
    window.addEventListener("pagehide", capture);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", capture);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [viewKey, id, panel.preview, index, follow, status]);

  useEffect(() => {
    const el = mount.current;
    if (!el || !id || !format || !loaded) return;
    const model = loaded;
    let disposed = false;
    let dispose = () => {};
    const abort = new AbortController();
    setCount(0);
    setTable(undefined);

    setStatus("Loading model…");
    async function load() {
      const THREE = await import("three");
      const { OrbitControls } =
        await import("three/examples/jsm/controls/OrbitControls.js");
      if (disposed) return;
      const renderer = new THREE.WebGLRenderer({
        antialias: format === "mesh-ply" || isPackage || !!stage,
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
      // A FOV change can invalidate during pose restoration. Keep the prior
      // orbit direction separate from the incoming direction being applied.
      const orbitDirection = new THREE.Vector3();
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
      const beginOrbit = () => { restoredFreeView = true; };
      controls.addEventListener("start", beginOrbit);
      controls.addEventListener("end", save);
      controls.enableDamping = false;
      let frame = 0;

      let disposeModel = () => {};
      let updateVisible = () => {};
      let boundingBox: THREE.Box3 | undefined;
      const invalidate = () => {
        if (anchor) {
          // OrbitControls turns around a target. Translate that orbit back onto
          // the recorded optical center after each change in orientation.
          camera.position.copy(anchor);
          controls.target
            .copy(anchor)
            .add(camera.getWorldDirection(orbitDirection));
        }
        if (!frame && !disposed)
          frame = requestAnimationFrame(() => {
            frame = 0;
            updateVisible();
            renderer.render(scene, camera);
            if (overlayVisible.current) overlay?.render(renderer, camera);
          });
      };
      redraw.current = invalidate;
      const fit = () => {
        if (!boundingBox || boundingBox.isEmpty() || anchor || restoredFreeView)
          return;
        const center = boundingBox.getCenter(new THREE.Vector3());
        const size = boundingBox.getSize(new THREE.Vector3());
        const radius = Math.max(size.length() * 0.5, 0.01);
        controls.target.copy(center);
        const direction = camera.up.z
          ? stage || isPackage
            ? new THREE.Vector3(-0.7, 1.2, 0.8)
            : new THREE.Vector3(0.7, -1.2, 0.8)
          : new THREE.Vector3(0.7, 0.8, 1.2);
        direction.normalize();
        const distance = Math.max(
          0.03,
          fitDistance(size, direction, camera.up, camera.fov, camera.aspect),
        );
        camera.position.copy(center).addScaledVector(direction, distance);
        camera.near = Math.max(radius * 0.001, 0.0001);
        camera.far = radius * 1000;
        camera.updateProjectionMatrix();
        controls.update();
        invalidate();
      };
      const applyFov = (degrees: number) => {
        camera.fov = THREE.MathUtils.clamp(degrees, MIN_FOV, MAX_FOV);
        camera.updateProjectionMatrix();
        setFov(camera.fov);
        invalidate();
      };
      seekTrack.current = (view, persist) => {
        // A recording may end while the movement ramp is still coasting.
        navigation.resetTravel();
        anchor = undefined;
        restoredFreeView = true;
        controls.enablePan = true;
        controls.rotateSpeed = 1;
        camera.position.fromArray(view.position);
        controls.target.fromArray(view.target);
        camera.lookAt(controls.target);
        if (camera.fov !== view.fov_degrees) applyFov(view.fov_degrees);
        controls.update();
        invalidate();
        if (persist) save();
      };
      changeFov.current = (degrees) => {
        restoredFreeView = true;
        applyFov(degrees);
        save();
      };
      applyFov(50);
      const releaseTouch = bindOrbitLook(
        renderer.domElement,
        camera,
        controls,
        applyFov,
      );
      resetView.current = () => {
        anchor = undefined;
        restoredFreeView = false;
        controls.enablePan = true;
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
            controls.enablePan = true;
            controls.rotateSpeed = 1;
            if (bookmarkKey)
              publish({
                ...restore.current,
                artifact: bookmarkKey,
                index: restore.current?.index ?? 0,
                follow: false,
              });
          }
          if (hasTranslation(input) || input.yaw || input.pitch) restoredFreeView = true;
          flight.advance(camera, controls.target, input, dt, speedRef.current);
          camera.lookAt(controls.target);
          controls.update();
          invalidate();
        },
        () => saveView.current(),
        setPadStatus,
        () => jumpToPose(),
        () => navigationActions.current,
      );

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
        // A second contact cancels pose picking, even if one finger stays put.
        clickStart =
          event.pointerType === "touch" && !event.isPrimary
            ? undefined
            : { x: event.clientX, y: event.clientY };
      };
      const pointerUp = (event: PointerEvent) => {
        if (
          clickStart &&
          Math.hypot(
            event.clientX - clickStart.x,
            event.clientY - clickStart.y,
          ) < 4 &&
          showPosesRef.current
        ) {
          // OrbitControls saves the old view at the end of this pointer event.
          // Apply the picked camera after that save, including across scans.
          window.setTimeout(() => {
            if (!disposed) overlay?.pick(event, renderer.domElement, camera);
          }, 0);
        }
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
        navigation.dispose();
        releaseTouch();
        renderer.domElement.removeEventListener("pointerdown", pointerDown);
        renderer.domElement.removeEventListener("pointerup", pointerUp);
        overlay?.dispose();
        controls.removeEventListener("change", invalidate);
        controls.removeEventListener("start", beginOrbit);
        controls.removeEventListener("end", save);
        controls.dispose();
        disposeModel();
        renderer.dispose();
        renderer.domElement.remove();
      };
      try {
        const poses =
          model.cameras.find((s) => s.layer === (active ?? inputs[0]))?.table ??
          (active ? poseCollection({}) : undefined);
        if (disposed) return;
        if (poses && format !== "mesh-ply" && (!active || stage)) {
          boundingBox = poseBounds(
            new THREE.Box3(),
            new THREE.Vector3(),
            poses.positions,
          );
        }
        if (format === "poses" && !poses?.positions.length)
          throw Error("No camera poses in this file");
        if (format === "poses" && poses)
          boundingBox ??= new THREE.Box3().setFromCenterAndSize(
            new THREE.Vector3().fromArray(poses.positions[0]),
            new THREE.Vector3(1, 1, 1),
          );
        {
          const { mountStage } = await import("../scene/renderStage");
          if (disposed) return;
          const world = mountStage(
            scene,
            renderer,
            model.scene,
            abort.signal,
            invalidate,
            (box, initial) => {
              const shouldFit = initial || !boundingBox;
              boundingBox = box;
              if (shouldFit) fit();
            },
            setStatus,
          );
          disposeModel = world.dispose;
          sync.current = (settings) => {
            void world.sync(settings).then(() => {
              if (disposed) return;
              const visible = world.bounds();
              if (visible) {
                const initial = !boundingBox;
                boundingBox = visible;
                if (initial) fit();
              }
            });
          };
          await world.sync(options.current);
          if (disposed) return;
          updateVisible = () => world.update(camera);
          // Pose-only stages use the trajectory until geometry is available.
          boundingBox = world.bounds() ?? boundingBox;
          if (!boundingBox && format === "rad") {
            camera.position.set(0, -3, 2);
            controls.update();
          }
        }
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

        if (poses && !disposed) {
          const { positions, cameraPoses } = poses;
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
                  follow_orientation: restore.current?.continuous ?? true,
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
          buildOverlay.current = (merged) => {
            overlay?.dispose();
            overlay = new PoseOverlay(merged, (i, lens) => {
              const match = merged.resolve(i);
              if (!match || !bookmarkKey) return;
              const { source, index } = match;
              if (source.layer) {
                const track = source.table.paths.find((p) =>
                  p.indices.includes(index),
                );
                visit.current({
                  layer: source.layer,
                  index,
                  lens,
                  trackId: track?.id ?? "",
                });
              } else {
                publish({
                  ...restore.current,
                  artifact: bookmarkKey,
                  index,
                  trackStep: undefined,
                  trackId: pathRef.current?.indices.includes(index)
                    ? pathRef.current.id
                    : "",
                  follow: true,
                });
              }
            });
            let currentTrack: number[] | undefined;
            updateOverlay.current = (
              track,
              posesVisible,
              lineVisible,
              cones,
            ) => {
              if (currentTrack !== track) {
                overlay?.setTrack(track);
                currentTrack = track;
              }
              overlay?.setTrackVisible(lineVisible);
              overlay?.setPosesVisible(posesVisible);
              overlay?.setConeSize(cones.scale, cones.fixed);
              invalidate();
            };
          };
          // A splat viewed from outside the capture can obscure the whole scene.
          // Start inside it, unless a link or a saved camera supplied a view.
          const first = poses.paths[0]?.indices[0] ?? 0;
          if (!previous && bookmarkKey && !restoredFreeView &&
              ["rad", "spz", "splat", "gaussian-ply"].includes(active?.format ?? format ?? "") &&
              recordedDirection(cameraPoses[first])) {
            publish({ artifact: bookmarkKey, index: first, follow: true });
          }
          setTable(poses);
          invalidate();
          navigate.current = (i) => {
            const entering = !anchor;
            controls.enablePan = i === null;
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
            const snap = (restore.current?.continuous ?? true) || snapPending.current;
            snapPending.current = false;
            const direction =
              snap &&
              recordedDirection(cameraPoses?.[i], restore.current?.lens);
            if (direction) {
              forward.fromArray(direction);
              const physical =
                cameraPoses[i]?.cameraToWorld ??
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
      sync.current = () => {};
      abort.abort();
      changeFov.current = () => {};
      updateUp.current = () => {};
      navigate.current = () => {};
      dispose();
      saveView.current = () => {};
      resetView.current = () => {};
      seekTrack.current = () => {};
      exposeView.current = () => null;

      buildOverlay.current = () => {};
      updateOverlay.current = () => {};
      selectOverlay.current = () => {};
    };
  }, [
    format,
    cameraId,
    publish,
    trackConfig,
    ordered,
    loaded,
    active,
    stage,
    layers,
    id,
    port,
  ]);
  useEffect(() => {
    if (count) navigate.current(follow ? index : null);
  }, [count, index, follow, continuous, lens]);

  const overlayPath = useMemo(() => {
    const offset = display.offset;
    if (offset === undefined) return;
    return offset
      ? activePath?.indices.map((i) => i + offset)
      : activePath?.indices;
  }, [display, activePath]);
  useEffect(() => {
    if (table) buildOverlay.current(display);
  }, [display, table]);
  useEffect(() => {
    selectOverlay.current(
      count && display.offset !== undefined ? index + display.offset : null,
    );
  }, [count, index, display]);
  useEffect(() => {
    updateOverlay.current(overlayPath, showPoses, showTrack, cones);
  }, [overlayPath, showPoses, showTrack, cones, display]);
  useEffect(() => {
    updateUp.current(up);
  }, [up, id, format]);
  // A node's Scene shortcut opens the model directly. Keep its actions
  // bound to the document, even while another layer is selected.
  const sceneFormat = sceneFormats.get(initialFormat ?? "");
  const sceneId = sceneFormat?.Document ? initialId : id;
  const file = context.project.artifacts?.find(a => a.id === sceneId);
  const actions = sceneFormat && (stagePath || sceneId) && panel.id !== artifactPanelId(sceneId ?? "") ? (
    <FileActions
      name={stagePath || file?.locations?.[0] || sceneId || ""}
      url={stagePath ? resourceUrl(stagePath) : sceneUrl(sceneId!)}
      mediaType={sceneFormat.mime}
      source={stagePath ? "resource:" + stagePath : sceneId}
      inputs={stagePath ? undefined : checkpoint?.outputs}
    />
  ) : null;
  if (collection.error)
    return <div className="model-message">{actions}{collection.error}</div>;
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
  const modelStatus =
    active && !loaded
      ? stage
        ? "Loading scene cameras…"
        : `Loading ${layers.length} point clouds…`
      : status;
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
      {(hasPoints || active || actions || modelStatus) && (
        <div className="model-overlays">
          <div className="model-layer-actions">
            {hasPoints && <PointControls defaultSize={cloud?.size ?? 3} />}
            {active && (
              <PointLayers
                attempts={context.attempts}
                project={context.project}
                layers={layers}
                settings={{ hidden, tint, size }}
                change={(settings) => {
                  route.delete("hidden");
                  for (const id of settings.hidden) route.append("hidden", id);
                  if (!settings.hidden.length) route.set("hidden", "");
                  if (settings.tint) route.set("tint", "1");
                  else route.delete("tint");
                  navigateRoute(route, true);
                }}
              />
            )}
            {actions}
          </div>
          {modelStatus && (
            <div className="model-status" role="status">
              {modelStatus}
            </div>
          )}
        </div>
      )}
      {!panel.preview && (
        <ModelActions
          features={controls}
          dots={dots}
          toggleDots={() => {
            if (dots) route.delete("dots");
            else route.set("dots", "1");
            navigateRoute(route, true);
          }}
          overlay={overlay}
          setOverlay={setOverlay}
          project={context.project.id}
          checkpoint={checkpointId}
          artifact={id}
          packageAction={Open && packageId && (
            <Open id={packageId} project={context.project.id} />
          )}
          targets={active ? layers : target ? catalog?.choices : undefined}
          activeLayer={active}
          layers={layers}
          switchTarget={switchTarget}
          port={port}
          format={format}
          table={table}
          cameraId={count ? cameraId : undefined}
          index={index}
          follow={follow}
          sources={sources}
          visit={visitPose}
          read={() => exposeView.current()}
          seek={(frame, persist) => seekTrack.current(frame, persist)}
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
            <div data-stick="height" role="img" aria-label="Move up or down">
              <ChevronUp size={20} />
              <span />
              <ChevronDown size={20} />
            </div>
            <button
              type="button"
              data-stick="faster"
              aria-pressed="false"
              title="Hold for 4× speed or tap to lock and unlock"
            >
              <Gauge size={16} aria-hidden="true" />
              Faster
            </button>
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
            go={go}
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
            showPoses={
              count || display.positions.length ? showPoses : undefined
            }
            setShowPoses={(value) =>
              setPosesVisible({ ...posesVisible, [poseMode]: value })
            }
            lensNames={sample?.lensModels?.map((m) => m.title || m.id || "")}
            lensCount={lensCount}
            lens={lens}
            setLens={(value) => setTracking({ lens: value })}
            hasDirection={!!recordedDirection(sample, lens)}
            continuous={continuous && !!recordedDirection(sample, lens)}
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
              Virtual joysticks in Camera options · Drag left stick to move ·
              Drag right stick to look · Hold ▲ or ▼ to change height · Hold
              Faster for 4× speed or tap it to lock and unlock
            </p>
            <p>
              Two-finger pan to look around in place · Pinch or use the mouse wheel to change FOV
            </p>
            <p>W A S D to move · Alt + W A S D to stay level · Q down · E up · Shift to boost</p>
            <p>
              Left stick to move · Right stick to look · Triggers for height ·
              Either bumper to boost
            </p>
            {count > 0 && <p>F or Y / △ to jump to the nearest camera</p>}
            {count > 0 && (
              <p>While following, D-pad ← / ↑ for previous pose · → / ↓ for next · Hold to repeat</p>
            )}
            <p>X on keyboard or X / □ on controller to toggle camera overlays</p>
            <small>Gamepad · {padStatus}</small>
          </div>
        </div>
      </div>
    </div>
  );
}
