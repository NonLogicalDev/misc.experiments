import * as THREE from "three";
import { USDComposer } from "three/addons/loaders/usd/USDComposer.js";
import type { Spec } from "three/addons/loaders/usd/USDCParser.js";
import { openArchive, type ArchiveEntry } from "./archive";
import { exposeIndex } from "./packageIndex";
import { indexCrate } from "./crate";
import { describeUSD, fixNormals } from "./geometry";
import type { PrimSpec } from "../scene/stage";

// Load only embedded images referenced by meshes the renderer requested.
// The composer sees opaque member keys. No authored path reaches fetch().
function images(composer: USDComposer, entries: ArchiveEntry[]) {
  const assets: Record<string,string> = Object.create(null);
  const files = new Map<string, ArchiveEntry>();
  const cache = new Map<string, Promise<HTMLImageElement>>();
  for (const entry of entries) {
    if (!/\.(png|jpe?g|avif)$/i.test(entry.name)) continue;
    const key = "member:" + entry.name;
    files.set(key, entry);
    assets[entry.name] = key;
  }
  composer.imageLoader.load = (key, done, _, failed) => {
    const entry = files.get(key);
    if (!entry) throw Error("Unknown USDZ image");
    const image = new Image();
    let ready = cache.get(key);
    if (!ready) {
      // A texture can be shared by several renderers of the same stage.
      // Let an in-flight decode finish even when one renderer unmounts.
      ready = entry.read(0, entry.size, AbortSignal.timeout(60000)).then(async (bytes) => {
        const url = URL.createObjectURL(new Blob([bytes.slice().buffer]));
        try {
          image.src = url;
          await image.decode();
          return image;
        } finally {
          URL.revokeObjectURL(url);
        }
      });
      cache.set(key, ready);
    }
    ready.then(done, failed);
    return image;
  };
  return assets;
}

export async function streamUSDZ(url: string, signal: AbortSignal) {
  const entries = await openArchive(url, signal);
  if (!entries?.length || !/\.usdc?$/i.test(entries[0].name) ||
      entries.slice(1).some((e) => /\.usd[acz]?$/i.test(e.name))) return;
  const crate = await indexCrate(entries[0], signal);
  if (!crate) return;

  exposeIndex(url, () => {
    const specs = crate.data.specsByPath;
    return Object.entries(specs)
      .filter(([path]) => path !== "/" && !path.includes("."))
      .map(([path, spec]) => {
        const bounds = specs[path + ".extent"]?.fields.default;
        return {
          path, type: String(spec.fields.typeName || "Prim"),
          extent: bounds instanceof Float32Array ? Array.from(bounds) : bounds,
        };
      });
  }, signal);
  const deferred = new WeakMap<THREE.Object3D, Pick<PrimSpec, "bounds" | "load">>();
  // Compose the transform hierarchy immediately. Let the same Three composer
  // build each real mesh, subsets and materials once its arrays are present.
  class SpatialComposer extends USDComposer {
    override _buildMesh(path: string, spec: Spec) {
      const obj = new THREE.Group();
      obj.name = path.slice(path.lastIndexOf("/") + 1);
      const attrs = this._getAttributes(path);
      this.applyTransform(obj, spec.fields, attrs);
      for (let owner = path; owner; owner = owner.substring(0, owner.lastIndexOf("/"))) {
        const prim = this.specsByPath[owner];
        const visibility = this.specsByPath[owner + ".visibility"];
        if (prim?.fields.active === false || visibility?.fields.default === "invisible") {
          obj.visible = false;
          break;
        }
      }
      deferred.set(obj, {
        bounds: Array.from(attrs.extent as ArrayLike<number>),
        load: async (request, primPath) => {
          request.throwIfAborted();
          await crate!.load(path, request);
          request.throwIfAborted();
          const mesh = super._buildMesh(path, spec);
          // Its parent already owns the authored local transform.
          mesh.matrixAutoUpdate = false;
          mesh.matrix.identity();
          fixNormals(mesh);
          await Promise.all(this.texturePromises);
          request.throwIfAborted();
          return describeUSD(mesh, primPath);
        },
      });
      return obj;
    }
  }
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(() => { throw Error("External USDZ resource"); });
  const composer = new SpatialComposer(manager);
  const root = new THREE.Group();
  root.rotation.x = Math.PI / 2;
  root.add(composer.compose(crate.data, images(composer, entries)));
  return describeUSD(root, "", deferred);
}
