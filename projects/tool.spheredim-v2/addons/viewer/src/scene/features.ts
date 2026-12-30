export type Feature = {
  id: string;
  label: string;
  codes: number[];
  group?: string;
  note?: string;
};

export type SceneFeatures = {
  version: 1;
  artifact: string;
  project: string;
  rows: number;
  features: Feature[];
  // Rows shared with a separate switch, e.g. a generated door.
  groupExtras?: Record<string, number[]>;
  aliases?: Record<string,string>;
};
export type FeatureFilter = { labels: Uint8Array; hidden: number[] };

export const chunkSize = 65536;
export const textureWidth = 4096;
export const rowsPerChunk = chunkSize / (textureWidth * 4);

// Each code belongs to one control. Zero is unclassified and 255 can
// represent a coarse parent with both captured and generated children.
export function readFeatures(input: unknown, project: string, artifact: string) {
  const m = input as SceneFeatures;
  if (!m || m.version !== 1 || m.project !== project || m.artifact !== artifact ||
      !Number.isSafeInteger(m.rows) || m.rows < 1 || m.rows > textureWidth ** 2 * 4 ||
      !Array.isArray(m.features) || !m.features.length || m.features.length > 254) return;
  const ids = new Set<string>();
  const codes = new Set<number>();
  for (const f of m.features) {
    if (!f || typeof f.id !== "string" || !/^[a-z0-9-]{1,64}$/.test(f.id) || ids.has(f.id) ||
        typeof f.label !== "string" || !f.label.trim() ||
        (f.group !== undefined && typeof f.group !== "string") ||
        (f.note !== undefined && typeof f.note !== "string") ||
        !Array.isArray(f.codes) || !f.codes.length) return;
    ids.add(f.id);
    for (const code of f.codes) {
      if (!Number.isInteger(code) || code < 1 || code > 254 || codes.has(code)) return;
      codes.add(code);
    }
  }
  if (m.groupExtras !== undefined) {
    if (!m.groupExtras || typeof m.groupExtras !== "object") return;
    for (const [group, extra] of Object.entries(m.groupExtras)) {
      if (!m.features.some(f => f.group === group) ||
          !Array.isArray(extra) || !extra.every(code => codes.has(code))) return;
    }
  }
  if (m.aliases !== undefined && (!m.aliases || typeof m.aliases !== "object" ||
      !Object.values(m.aliases).every(id => ids.has(id)))) return;
  return m;
}

// Bound inflation to the declared row count, including a partial last chunk.
export async function readLabels(response: Response, manifest: SceneFeatures) {
  if (!response.ok || !response.body) throw Error("Missing feature labels");
  const padded = Math.ceil(manifest.rows / chunkSize) * chunkSize;
  const labels = new Uint8Array(padded).subarray(0, manifest.rows);
  const reader = response.body.pipeThrough(new DecompressionStream("gzip")).getReader();
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      labels.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== labels.length) throw Error("Incomplete feature labels");
  return labels;
}

export function pageLookup<T>(map: Uint32Array, owner: T,
  pages: ({ splats: T; chunk: number } | undefined)[]) {
  let dirty = false;
  // The pager can pop trailing slots. The second texture row stores feature visibility.
  const slots = Math.min(textureWidth, map.length);
  for (let i = 0; i < slots; i++) {
    const page = pages[i];
    const next = page && page.splats === owner ? page.chunk + 1 : 0;
    if (map[i] !== next) {
      map[i] = next;
      dirty = true;
    }
  }
  return dirty;
}

export function hiddenFeatures(m: SceneFeatures, omit: string) {
  const absent = new Set(omit.split(",").map(id => m.aliases?.[id] ?? id));
  return m.features.filter(f => absent.has(f.id));
}

export function hiddenCodes(m: SceneFeatures, hidden: Feature[]) {
  const codes = new Set(hidden.flatMap(f => f.codes));
  for (const [group, extra] of Object.entries(m.groupExtras ?? {})) {
    if (m.features.every(f => f.group !== group || hidden.includes(f)))
      for (const code of extra) codes.add(code);
  }
  return Array.from(codes);
}
