import { SceneStage, worldMatrix, type PrimSpec, type Prim } from "./stage";
import { identity, type BoundLayer } from "./layers";
import { placePoses, type CameraTable } from "./pointLayers";
import { poseCollection } from "./poseCollection";

export type SceneSource = {
  read: (id: string, signal: AbortSignal) => Promise<Uint8Array>;
  url?: (id: string) => string;
  cameras?: (id: string, signal: AbortSignal) => Promise<Uint8Array>;
};
type Tracks = Parameters<typeof poseCollection>[1];
export type SceneOptions = { tracks?: Tracks; ordered?: Set<string> };
type StreamReader = (
  url: string, signal: AbortSignal, layer: BoundLayer,
) => Promise<PrimSpec[] | undefined>;
export type Importer = ((
  bytes: ArrayBuffer,
  path: string,
  layer: BoundLayer,
) => Promise<PrimSpec[]>) & { stream?: StreamReader };
const readers = new Map<string, Importer>();
export const geometryReaders: ReadonlyMap<string, Importer> = readers;

export function registerGeometryReader(format: string, reader: Importer) {
  const previous = readers.get(format);
  readers.set(format, reader);
  return () => {
    if (readers.get(format) !== reader) return;
    if (previous) readers.set(format, previous);
    else readers.delete(format);
  };
}

function cameraSet(table: CameraTable, path: string): PrimSpec {
  const name = (i: number) => "Pose_" + i;
  const samples: PrimSpec[] = table.positions.map(([x, y, z], i) => {
    const sample = table.cameraPoses[i];
    const pose = sample?.rigToWorld ?? sample?.cameraToWorld;
    return {
      name: name(i),
      title: sample?.name,
      matrix: pose
        ? [...pose.flat(), 0, 0, 0, 1]
        : [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1],
      data: { type: "Camera", sample },
    };
  });
  const tracks: PrimSpec[] = table.paths.map((track, i) => ({
    name: "Track_" + i,
    title: track.title,
    data: { type: "Track", id: track.id, indices: track.indices },
    relationships: {
      poses: track.indices.map((index) => path + "/Set/" + name(index)),
    },
  }));
  return {
    name: "Set",
    data: { type: "CameraSet", table },
    children: [...samples, ...tracks],
  };
}

// Each input becomes a transform with independent payload and camera
// relationships. Identical cameras in the same frame share a single set.
export function composeScene(
  layers: BoundLayer[],
  source: SceneSource,
  options: SceneOptions = {},
  readers = geometryReaders,
) {
  const key = (l: BoundLayer) => JSON.stringify([l.cameraId, l.matrix]);
  const uses = new Map<string, number>();
  for (const l of layers)
    if (l.cameraId) uses.set(key(l), (uses.get(key(l)) ?? 0) + 1);
  const shared = new Map<string, PrimSpec>();
  const roots: PrimSpec[] = layers.map((layer) => {
    const path = "/World/" + layer.id;
    const children: PrimSpec[] = [];
    const relationships: Record<string, string[]> = {};
    const { cameraId, artifact, format } = layer;
    if (cameraId) {
      const share = uses.get(key(layer))! > 1;
      const name = share ? "_Cameras_" + layer.id : "Cameras";
      let cameras = shared.get(key(layer));
      if (!cameras) {
        const cameraPath = (share ? "/World" : path) + "/" + name;
        const read = (signal: AbortSignal) =>
          source.cameras
            ? source.cameras(cameraId, signal)
            : source.read(cameraId, signal);
        cameras = {
          name,
          matrix: share ? layer.matrix : identity,
          data: {
            type: "Payload",
            artifact: cameraId,
            contents: "Cameras",
            read,
          },
          load: async (signal) => {
            const bytes = await read(signal);
            signal.throwIfAborted();
            const table = poseCollection(
              JSON.parse(new TextDecoder().decode(bytes)),
              options.tracks,
              options.ordered?.has(cameraId),
            );
            return [cameraSet(table, cameraPath)];
          },
        };
        if (share) shared.set(key(layer), cameras);
        else children.push(cameras);
      }
      relationships.cameras = [(share ? "/World" : path) + "/" + cameras.name];
    }
    const reader = readers.get(format);
    if (reader) {
      const read = (signal: AbortSignal) => source.read(artifact, signal);
      children.push({
        name: "Geometry",
        data: { type: "Payload", artifact, contents: "Geometry", read },
        load: async (signal) => {
          const url = source.url?.(artifact);
          if (url && reader.stream) {
            const spatial = await reader.stream(url, signal, layer);
            if (spatial) return spatial;
          }
          const bytes = await read(signal);
          signal.throwIfAborted();
          const buffer =
            bytes.byteOffset === 0 &&
            bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer
              : bytes.slice().buffer;
          return reader(buffer as ArrayBuffer, path + "/Geometry", layer);
        },
      });
      relationships.geometry = [path + "/Geometry"];
    } else if (["rad", "spz", "splat", "gaussian-ply"].includes(format)) {
      children.push({
        name: "Splats",
        data: {
          type: "GaussianSplat",
          encoding: format,
          url: source.url?.(artifact),
          read: (signal) => source.read(artifact, signal),
        },
      });
      relationships.geometry = [path + "/Splats"];
    } else if (format !== "poses")
      throw Error("Unsupported scene format " + format);
    return {
      name: layer.id,
      title: layer.title,
      matrix: layer.matrix,
      visible: layer.visible,
      data: { type: "Xform", color: layer.color },
      relationships,
      children,
    };
  });
  return new SceneStage([...roots, ...shared.values()]);
}

const placed = new WeakMap<Prim, CameraTable>();
export async function sceneCameras(
  scene: SceneStage,
  root: Prim,
  signal?: AbortSignal,
) {
  const [payload] = scene.related(root, "cameras");
  if (!payload) return;
  await scene.load(payload, signal);
  const set = scene.query("CameraSet", payload)[0];
  if (!set) return;
  let table = placed.get(set);
  if (!table) {
    table = placePoses(set.data.table, worldMatrix(set));
    placed.set(set, table);
  }
  return table;
}
