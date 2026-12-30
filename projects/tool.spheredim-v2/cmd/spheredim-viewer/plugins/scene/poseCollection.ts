import type { ReferencePhoto } from "../../src/scene/referencePhoto";
import type { CameraRecord } from "../../src/panels/referenceProjection";
type Model = {
  projection?: string;
  intrinsics?: number[][] | number[];
  width?: number;
  height?: number;
  horizontalFovDegrees?: number;
  verticalFovDegrees?: number;
  fovDegrees?: number;
};
type RigCamera = {
  id: string;
  title?: string;
  cameraToRig: number[];
  model?: Model;
};
type Rig = { id: string; cameras: RigCamera[] };
type LensModel = Omit<Model, "intrinsics"> & {
  id?: string;
  title?: string;
  intrinsics?: number[][];
};
export type PoseSample = CameraRecord & {
  reference?: ReferencePhoto;
  name?: string;
  id?: string;
  timeSeconds?: number;
  sourceFrame?: number;
  rigId?: string;
  rigToWorld?: number[][];
  lensModels?: LensModel[];
};
type RawSample = Omit<PoseSample, "cameraToWorld" | "rigToWorld"> & {
  model?: Model;
  cameraToWorld?: number[] | number[][];
  rigToWorld?: number[] | number[][];
};
type Track = { id: string; title?: string; poseIndices?: number[] };
export type Path = { id: string; title: string; indices: number[] };
type Collection = {
  positions?: number[][];
  cameraPoses?: RawSample[];
  tracks?: Track[];
  rigs?: Rig[];
  lensModels?: LensModel[];
  frustumSize?: number;
  up?: number[];
};

function rows(a: number[] | number[][], width = 4) {
  const flat = a.flat();
  if (flat.length !== 3 * width || !flat.every(Number.isFinite))
    throw Error("Invalid camera matrix");
  return [0, 1, 2].map((i) => flat.slice(i * width, (i + 1) * width));
}
function normalizeModel(model?: Model) {
  return {
    ...model,
    intrinsics: model?.intrinsics?.length
      ? rows(model.intrinsics, 3)
      : undefined,
  };
}
function compose(a: number[][], b: number[][]) {
  return a.map((r) =>
    [0, 1, 2, 3].map(
      (j) =>
        r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j] + (j === 3 ? r[3] : 0),
    ),
  );
}
export function poseCollection(
  data: Collection,
  configured?: Track[],
  ordered = false,
) {
  const rigs = new Map<
    string,
    { models: LensModel[]; offsets: number[][][] }
  >();
  for (const rig of data.rigs ?? []) {
    if (
      !rig.id ||
      rigs.has(rig.id) ||
      !rig.cameras?.length ||
      new Set(rig.cameras.map((c) => c.id)).size !== rig.cameras.length ||
      rig.cameras.some((c) => !c.id)
    )
      throw Error("A rig needs a unique ID and named cameras");
    rigs.set(rig.id, {
      models: rig.cameras.map((c) => ({
        ...normalizeModel(c.model),
        id: c.id,
        title: c.title,
      })),
      offsets: rig.cameras.map((c) => rows(c.cameraToRig)),
    });
  }
  const cameraPoses: PoseSample[] = (data.cameraPoses ?? []).map((raw) => {
    const { cameraToWorld, rigToWorld, model, ...sample } = raw;
    if (sample.rigId || rigToWorld?.length) {
      const rig = rigs.get(sample.rigId ?? "");
      if (!rig || !rigToWorld?.length || cameraToWorld?.length)
        throw Error("Invalid rig pose");
      const transform = rows(rigToWorld);
      return {
        ...sample,
        rigToWorld: transform,
        lensModels: rig.models,
        lenses: rig.offsets.map((offset) => compose(transform, offset)),
      };
    }
    return {
      ...sample,
      ...(model ? normalizeModel(model) : {}),
      cameraToWorld: cameraToWorld?.length ? rows(cameraToWorld) : undefined,
      lensModels: sample.lensModels ?? data.lensModels,
    };
  });
  const positions =
    data.positions ??
    cameraPoses.map(
      (p) => (p.rigToWorld ?? p.cameraToWorld)?.map((row) => row[3]) ?? [],
    );
  if (
    !Array.isArray(positions) ||
    !Array.isArray(cameraPoses) ||
    !positions.every(
      (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite),
    ) ||
    (cameraPoses.length && cameraPoses.length !== positions.length)
  )
    throw Error("Camera poses need one 3D position per sample");
  const tracks = configured?.length
    ? configured
    : (data.tracks ??
      (ordered ? [{ id: "track", title: "Camera track" }] : []));
  const ids = new Set<string>();
  const paths: Path[] = tracks.map((track) => {
    if (!track.id || ids.has(track.id)) throw Error("Track IDs must be unique");
    ids.add(track.id);
    const indices = track.poseIndices?.length
      ? track.poseIndices
      : positions.map((_, i) => i);
    if (
      !indices.every(
        (i) => Number.isInteger(i) && i >= 0 && i < positions.length,
      )
    )
      throw Error("Track refers to an unknown pose");
    return { id: track.id, title: track.title || track.id, indices };
  });
  return {
    positions,
    cameraPoses,
    paths,
    frustumSize: data.frustumSize,
    up: data.up,
  };
}
