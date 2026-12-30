import { pointCloud, stylePoints, type PointShape } from "@spheredim/point-cloud-renderer";
import { featureFilter } from "./featureFilter";
import { chunkSize, type FeatureFilter } from "./features";
import { gaussianDots } from "./gaussianDots";
import * as THREE from "three";
import { visibleGeometry } from "./visibleGeometry";
import { nativeMaterials, releaseTree } from "./geometry";
import type { SceneStage, Prim, Attribute } from "../../plugins/scene/stage";
import type { ExtSplats, PackedSplats, SparkRenderer } from "@sparkjsdev/spark";
export { plyHasFaces } from "./geometry";

// Fit a joint 95% of centers. Trimming each axis separately can discard
// different points on every axis. Only sample data already in memory.
export function pointOverview(
  total: number,
  read: (index: number) => { center: THREE.Vector3; opacity?: number },
  pagedLod = false,
) {
  const count = Math.min(total, 16_384);
  const sample: THREE.Vector3[] = [];
  const groups: THREE.Vector3[] = [];
  for (let i = 0; i < count; i++) {
    const { center, opacity } = read(Math.floor(((i + 0.5) * total) / count));
    if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !Number.isFinite(center.z)) continue;
    const p = center.clone(); // Spark reuses its unpack buffer.
    sample.push(p);
    // A RAD root page overrepresents isolated leaves. Spark encodes dense
    // aggregates above unit opacity (allow one quantization half-step).
    if (pagedLod && opacity !== undefined && opacity > 1 + 1 / 255) groups.push(p);
  }
  const points = groups.length >= Math.max(20, sample.length / 20) ? groups : sample;
  const n = points.length;
  if (n < 20) return new THREE.Box3().setFromPoints(points);
  const median = (key: "x" | "y" | "z") => {
    const values = points.map((p) => p[key]).sort((a, b) => a - b);
    return (values[n >> 1] + values[(n - 1) >> 1]) / 2;
  };
  const middle = new THREE.Vector3(median("x"), median("y"), median("z"));
  points.sort((a, b) => a.distanceToSquared(middle) - b.distanceToSquared(middle));
  points.length -= Math.floor(n / 20);
  return new THREE.Box3().setFromPoints(points);
}

export function gaussianPlyOverview(splats: PackedSplats | ExtSplats) {
  return pointOverview(splats.numSplats, (i) => splats.getSplat(i));
}

function geometryOverview(node: THREE.Object3D) {
  node.updateWorldMatrix(true, true);
  const box = new THREE.Box3();
  node.traverseVisible((obj) => {
    if (obj instanceof THREE.Points) {
      const positions = obj.geometry.getAttribute("position");
      const center = new THREE.Vector3();
      box.union(pointOverview(positions.count, (i) => ({
        center: center.fromBufferAttribute(positions, i).applyMatrix4(obj.matrixWorld),
      })));
    } else if (obj instanceof THREE.Mesh) {
      if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
      box.union(obj.geometry.boundingBox.clone().applyMatrix4(obj.matrixWorld));
    }
  });
  return box;
}

function buffer(a: Attribute) {
  return new THREE.BufferAttribute(
    a.values as THREE.TypedArray,
    a.components,
    a.normalized,
  );
}
function drawGeometry(
  stage: SceneStage, prim: Prim,
  visit?: (p: Prim, o: THREE.Object3D) => void,
): THREE.Object3D {
  const data = prim.data;
  let obj: THREE.Object3D;
  if (data.type === "Mesh" || data.type === "Points") {
    const g = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(data.geometry.attributes))
      g.setAttribute(name, buffer(a));
    if (data.geometry.indices) g.setIndex(buffer(data.geometry.indices));
    const materials = stage.related(prim, "materials").map((target) => {
      if (target.data.type !== "Material")
        throw Error("Invalid material " + target.path);
      const surface = target.data.surface;
      return (
        nativeMaterials.get(surface) ??
        new THREE.MeshStandardMaterial({
          color: new THREE.Color().fromArray(surface.color),
          roughness: surface.roughness,
          metalness: surface.metalness,
          opacity: surface.opacity,
          transparent: surface.opacity < 1,
        })
      );
    });
    const colors = g.hasAttribute("color");
    const style = {
      toneMapped: false,
      vertexColors: colors,
      color: colors ? 0xffffff : 0x9eb8c4,
    };
    if (data.type === "Points") {
      obj = pointCloud(g, data.size);
    } else {
      for (const group of data.geometry.groups ?? [])
        g.addGroup(group.start, group.count, group.materialIndex);
      const material =
        materials.length > 1
          ? materials
          : (materials[0] ??
            new THREE.MeshBasicMaterial({ ...style, side: THREE.DoubleSide }));
      obj = new THREE.Mesh(g, material);
      obj.castShadow = obj.receiveShadow = !!materials.length;
    }
  } else obj = new THREE.Group();
  obj.name = prim.title ?? prim.name;
  obj.matrixAutoUpdate = false;
  obj.matrix.fromArray(prim.matrix).transpose();
  obj.visible = prim.visible !== false;
  if (prim.bounds) visit?.(prim, obj);
  for (const child of prim.children) {
    if (
      child.data.type === "Mesh" ||
      child.data.type === "Points" ||
      child.data.type === "Xform"
    )
      obj.add(drawGeometry(stage, child, visit));
  }
  return obj;
}
export type LayerSettings = {
  hidden: string[];
  tint: boolean;
  size?: number;
  shape?: PointShape;
  dots?: boolean;
  features?: FeatureFilter;
};

// A layer is resident only after it has been shown. Toggling layers never
// resets the camera, re-parses geometry, or starts a second Spark renderer.
export function mountStage(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  stage: SceneStage,
  signal: AbortSignal,
  invalidate: () => void,
  framePage: (box: THREE.Box3, initial: boolean) => void,
  status: (message: string) => void,
) {
  const records = stage.root.children
    .filter((p) => p.data.type === "Xform")
    .map((layer) => {
      const node = new THREE.Group();
      node.name = layer.name;
      node.matrixAutoUpdate = false;
      node.matrix.fromArray(layer.matrix).transpose();
      scene.add(node);
      return {
        layer,
        gaussian: stage.related(layer, "geometry")[0]?.data.type === "GaussianSplat",
        node,
        lit: false,
        started: false,
        error: "",
        pending: false,
        box: undefined as THREE.Box3 | undefined,
      };
    });
  let spark: SparkRenderer | undefined;
  let features: ReturnType<typeof featureFilter> | undefined;
  let displayDots: ReturnType<typeof gaussianDots> | undefined;
  const cleanup: (() => void)[] = [];
  let settings: LayerSettings = { hidden: [], tint: false };
  const bounds = () => {
    const box = new THREE.Box3();
    for (const r of records) if (r.node.visible && r.box) box.union(r.box);
    return box.isEmpty() ? undefined : box;
  };
  function updateStatus() {
    if (signal.aborted) return;
    const shown = records.filter((r) => r.node.visible);
    const failure = shown.find((r) => r.error);
    const busy = shown.filter((r) => r.pending);
    status(
      failure?.error ||
        (busy.length
          ? "Loading " + busy.map((r) => r.layer.title).join(", ") + "…"
          : ""),
    );
  }
  function style({ node, layer, lit }: (typeof records)[number]) {
    const visible = !settings.hidden.includes(layer.name);
    layer.visible = visible;
    if (node.visible !== visible && lit) renderer.shadowMap.needsUpdate = true;
    node.visible = visible;
    stylePoints(
      node,
      settings.size,
      settings.tint && layer.data.type === "Xform"
        ? (layer.data.color ?? "#ffffff")
        : undefined,
      settings.shape,
    );
  }
  const spatial = visibleGeometry(stage, signal,
    (p) => drawGeometry(stage, p),
    () => {
      renderer.shadowMap.needsUpdate = true;
      invalidate();
    },
    (prim, error) => {
      const owner = records.find((r) => prim.path.startsWith(r.layer.path + "/"));
      if (owner) owner.error = prim.name + " · " + String(error);
      updateStatus();
    });
  async function load(r: (typeof records)[number], initial: boolean) {
    const { layer, node } = r;
    const [geometry] = stage.related(layer, "geometry");
    if (
      !geometry &&
      !layer.children.some(
        (p) =>
          p.data.type === "Mesh" ||
          p.data.type === "Points" ||
          p.data.type === "Xform",
      )
    )
      return;
    const prim = geometry ?? layer;
    await stage.load(prim, signal);
    if (signal.aborted) return;
    if (prim.data.type !== "GaussianSplat") {
      const spatialBounds = new THREE.Box3();
      const object = drawGeometry(stage, prim, (p, o) =>
        spatialBounds.union(spatial.add(p, o)));
      if (prim === layer) {
        object.matrix.identity();
        object.visible = true;
      }
      r.lit = !spatialBounds.isEmpty() || stage.query("Material", prim).length > 0;
      if (r.lit) {
        const sky = new THREE.HemisphereLight(0xfffaff, 0xe6ddd0, 1.55);
        sky.position.set(0, 0, 1);
        const sun = new THREE.DirectionalLight(0xfff2d8, 1.9);

        if (!scene.getObjectByName("Scene daylight")) {
          const rig = new THREE.Group();
          rig.name = "Scene daylight";
          rig.add(sky, sun, sun.target);
          scene.add(rig);
          node.updateMatrixWorld(true);
          const extent = new THREE.Box3()
            .setFromObject(object)
            .applyMatrix4(node.matrix)
            .union(spatialBounds)
            .getBoundingSphere(new THREE.Sphere());
          const radius = Math.max(extent.radius, 0.01);
          sun.target.position.copy(extent.center);
          sun.position
            .set(-4, 4, 7)
            .setLength(2 * radius)
            .add(extent.center);
          sun.castShadow = true;
          const resolution = Math.min(
            renderer.capabilities.maxTextureSize,
            2048,
          );
          sun.shadow.mapSize.set(resolution, resolution);
          sun.shadow.normalBias = radius / resolution;
          Object.assign(sun.shadow.camera, {
            left: -radius,
            right: radius,
            top: radius,
            bottom: -radius,
            near: radius * 0.5,
            far: radius * 3.5,
          });
          sun.shadow.camera.updateProjectionMatrix();
          renderer.shadowMap.enabled = true;
          renderer.shadowMap.type = THREE.PCFShadowMap;
          renderer.shadowMap.autoUpdate = false;
          cleanup.push(() => sun.shadow.dispose());
        }
        renderer.shadowMap.needsUpdate = true;
      }
      node.add(object);
      cleanup.push(() => releaseTree(object));
      r.box = geometryOverview(node).union(spatialBounds);
    } else {
      const { encoding: format, read } = prim.data;
      let url = prim.data.url;
      if (!url) {
        const bytes = await read(signal);
        if (signal.aborted) return;
        const localURL = URL.createObjectURL(new Blob([bytes.slice().buffer]));
        url = localURL;
        cleanup.push(() => URL.revokeObjectURL(localURL));
      }
      const {
        dyno,
        SplatMesh,
        SparkRenderer,
        PagedSplats,
        SplatFileType,
        unpackSplat,
      } = await import("@sparkjsdev/spark");
      if (signal.aborted) return;
      if (!spark) {
        spark = new SparkRenderer({
          renderer,
          onDirty: invalidate,
          lodSplatCount: 2_000_000,
          numLodFetchers: 4,
        });
        displayDots = gaussianDots(spark, renderer.getPixelRatio());
        displayDots(!!settings.dots);
        spark.visible = records.some((r) => r.gaussian && r.node.visible);
        scene.add(spark);
      }
      // The paged model has no resident centers until the first page arrives.
      // Use that page once. Never enumerate the whole scene or fetch it twice.
      let multiplePages = false;
      class FramedPages extends PagedSplats {
        override async fetchDecodeChunk(chunk: number) {
          const page = await super.fetchDecodeChunk(chunk);
          if (
            !signal.aborted &&
            !r.box &&
            chunk === 0 &&
            "packedArray" in page
          ) {
            const box = pointOverview(
              page.numSplats,
              (i) => unpackSplat(page.packedArray, i, page.splatEncoding),
              multiplePages && page.splatEncoding.lodOpacity,
            );
            if (!box.isEmpty()) {
              r.box = box.applyMatrix4(node.matrix);
              if (node.visible) framePage(bounds()!, initial);
            }
          }
          return page;
        }
      }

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
              // The asset URL ends in an opaque ID. Spark's worker needs
              // the layer's declared encoding even for extensionless URLs.
              fileType:
                format === "splat"
                  ? SplatFileType.SPLAT
                  : format === "spz"
                    ? SplatFileType.SPZ
                    : SplatFileType.PLY,
            };
      const splats = new SplatMesh(options);

      cleanup.push(() => splats.dispose());
      await splats.initialized;
      if (signal.aborted) return;
      if (splats.paged) {
        const { meta } = await splats.paged.getRadMeta();
        if (signal.aborted) return;
        multiplePages = meta.chunks.length > 1;
        if (records.length === 1 && meta.chunkSize === chunkSize) {
          features = featureFilter(splats, dyno, meta.count);
          cleanup.push(features.dispose);
          features.sync(settings.features);
        }
      } else {
        const resident = splats.packedSplats ?? splats.extSplats;
        const bounds = resident
          ? gaussianPlyOverview(resident)
          : splats.getBoundingBox(true);
        r.box = bounds.applyMatrix4(node.matrix);
      }
      if (signal.aborted) return;
      node.add(splats);
    }
    style(r);
  }
  let firstSync = true;
  function sync(next: LayerSettings) {
    settings = next;
    features?.sync(next.features);
    displayDots?.(!!settings.dots);
    const pending = [];
    for (const r of records) {
      style(r);
      if (!r.node.visible || r.started) continue;
      r.started = true;
      r.pending = true;
      pending.push(
        load(r, firstSync)
          .catch((error) => {
            r.error = r.layer.title + " · " + String(error);
          })
          .finally(() => {
            r.pending = false;
            if (!signal.aborted) {
              updateStatus();
              invalidate();
            }
          }),
      );
    }
    firstSync = false;
    // Spark keeps the last sorted batch when no splats remain to sort.
    if (spark) spark.visible = records.some((r) => r.gaussian && r.node.visible);
    updateStatus();
    invalidate();
    return Promise.all(pending);
  }
  return {
    sync,
    update: spatial.update,
    bounds,
    dispose() {
      for (const dispose of cleanup) dispose();
      spark?.dispose();
    },
  };
}
