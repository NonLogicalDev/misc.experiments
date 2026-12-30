import { identity } from "./layers";
import type { PoseSample } from "./poseCollection";
import type { CameraTable } from "./pointLayers";

// The stage has no dependency on a renderer, storage API or serialization.
export type Attribute = {
  values: ArrayBufferView;
  components: number;
  normalized?: boolean;
};
export type Geometry = {
  attributes: Record<string, Attribute>;
  indices?: Attribute;
  groups?: { start: number; count: number; materialIndex?: number }[];
};
export type Surface = {
  color: number[];
  opacity: number;
  roughness?: number;
  metalness?: number;
  texture?: { image: unknown; colorSpace: string; transform: number[] };
};
export type PrimData =
  | { type: "Xform"; color?: string }
  | { type: "Mesh"; geometry: Geometry }
  | { type: "Points"; geometry: Geometry; size: number }
  | { type: "Material"; surface: Surface }
  | {
      type: "Camera";
      sample?: PoseSample;
      fov?: number;
      orthographic?: boolean;
    }
  | { type: "CameraSet"; table: CameraTable }
  | { type: "Track"; id: string; indices: number[] }
  | {
      type: "GaussianSplat";
      encoding: string;
      url?: string;
      read: (signal: AbortSignal) => Promise<Uint8Array>;
    }
  | {
      type: "Payload";
      artifact: string;
      contents: "Geometry" | "Cameras";
      read: (signal: AbortSignal) => Promise<Uint8Array>;
    };

export type PrimSpec = {
  name: string;
  title?: string;
  data: PrimData;
  matrix?: number[];
  visible?: boolean;
  relationships?: Record<string, string[]>;
  children?: PrimSpec[];
  // Local min/max XYZ for on-demand geometry. Bounds precede the heavy data.
  bounds?: number[];
  load?: (signal: AbortSignal, path: string) => Promise<PrimSpec[]>;
};
export type Prim = Omit<PrimSpec, "children" | "load"> & {
  path: string;
  parent?: Prim;
  children: Prim[];
  matrix: number[];
  relationships: Record<string, string[]>;
};
function product(a: number[], b: number[]) {
  return Array.from({ length: 16 }, (_, i) => {
    const r = i & 12,
      c = i % 4;
    return (
      a[r] * b[c] +
      a[r + 1] * b[c + 4] +
      a[r + 2] * b[c + 8] +
      a[r + 3] * b[c + 12]
    );
  });
}

export function worldMatrix(p: Prim): number[] {
  return p.parent ? product(worldMatrix(p.parent), p.matrix) : p.matrix.slice();
}
export function isVisible(p: Prim): boolean {
  return p.visible !== false && (!p.parent || isVisible(p.parent));
}

export class SceneStage {
  readonly root: Prim;
  private index = new Map<string, Prim>();
  private loaders = new Map<Prim, NonNullable<PrimSpec["load"]>>();
  private pending = new Map<
    Prim,
    { signal: AbortSignal; work: Promise<void> }
  >();
  constructor(children: PrimSpec[] = []) {
    this.root = this.attach(undefined, [
      { name: "World", data: { type: "Xform" }, children },
    ])[0];
  }
  private attach(parent: Prim | undefined, specs: PrimSpec[]) {
    // Validate the entire subtree before publishing any of its paths.
    const added = new Map<string, Prim>();
    const loaders = new Map<Prim, NonNullable<PrimSpec["load"]>>();
    const build = (spec: PrimSpec, parent?: Prim): Prim => {
      const {
        children,
        load,
        matrix = identity,
        relationships = {},
        ...rest
      } = spec;
      const path = (parent?.path ?? "") + "/" + spec.name;
      if (
        !spec.name ||
        spec.name.includes("/") ||
        this.index.has(path) ||
        added.has(path)
      )
        throw Error("Invalid or duplicate prim path " + path);
      if (matrix.length !== 16 || !matrix.every(Number.isFinite))
        throw Error("Invalid transform at " + path);
      const p: Prim = {
        ...rest,
        path,
        parent,
        matrix: matrix.slice(),
        relationships,
        children: [],
      };
      added.set(path, p);
      if (load) loaders.set(p, load);
      p.children = (children ?? []).map((c) => build(c, p));
      return p;
    };
    const roots = specs.map((s) => build(s, parent));
    for (const [path, p] of added) this.index.set(path, p);
    for (const [p, load] of loaders) this.loaders.set(p, load);
    if (parent) parent.children.push(...roots);
    return roots;
  }
  get(path: string) {
    return this.index.get(path);
  }
  *traverse(root: Prim = this.root): Generator<Prim> {
    yield root;
    for (const child of root.children) yield* this.traverse(child);
  }
  query<T extends PrimData["type"]>(type: T, root = this.root) {
    return [...this.traverse(root)].filter(
      (p): p is Prim & { data: Extract<PrimData, { type: T }> } =>
        p.data.type === type,
    );
  }
  related(p: Prim, relationship: string) {
    return (p.relationships[relationship] ?? []).map((path) => {
      const target = this.get(path);
      if (!target) throw Error("Unresolved scene relationship " + path);
      return target;
    });
  }
  canLoad(p: Prim) {
    return this.loaders.has(p);
  }
  // Loading is explicit. A camera query never triggers mesh or splat IO.
  async load(p: Prim, signal: AbortSignal = new AbortController().signal) {
    signal.throwIfAborted();
    const loader = this.loaders.get(p);
    if (!loader) return;
    let pending = this.pending.get(p);
    if (!pending || pending.signal.aborted) {
      const work = loader(signal, p.path)
        .then((children) => {
          signal.throwIfAborted();
          this.attach(p, children);
          this.loaders.delete(p);
        })
        .finally(() => {
          if (this.pending.get(p)?.work === work) this.pending.delete(p);
        });
      pending = { signal, work };
      this.pending.set(p, pending);
    }
    await pending.work;
    signal.throwIfAborted();
  }
}
