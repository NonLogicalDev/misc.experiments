import { USDCParser, type ValueRep } from "three/addons/loaders/usd/USDCParser.js";
import type { ArchiveEntry } from "./archive";

class Deferred {
  constructor(readonly rep: ValueRep) {}
}

// Index the crate without decoding arrays that have not been fetched. The
// pinned Three parser can then decode each value at its original byte offset.
class Index extends USDCParser {
  indexing = true;
  override _readValue(rep: ValueRep): unknown {
    if (this.indexing && !rep.isInlined && rep.payload) return new Deferred(rep);
    return super._readValue(rep);
  }
}

type Field = { fields: Record<string, unknown>; key: string; rep: ValueRep };

export async function indexCrate(file: ArchiveEntry, signal: AbortSignal) {
  // Reserve virtual address space for a bounded crate. Only fetched ranges
  // populate the buffer. Other package layouts use the ordinary USD loader.
  if (file.size < 96 || file.size > 256 * 1024 * 1024) return;
  const head = await file.read(0, 88, signal);
  if (new TextDecoder().decode(head.subarray(0, 8)) !== "PXR-USDC") return;
  const offset = (b: Uint8Array, i: number) =>
    Number(new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(i, true));
  const toc = offset(head, 16);
  if (toc < 88 || toc + 8 > file.size || file.size - toc > 65536) return;
  const directory = await file.read(toc, file.size - toc, signal);
  const count = offset(directory, 0);
  if (count < 6 || count * 32 + 8 > directory.length) return;
  let index = toc;
  for (let i = 0; i < count; i++) {
    const start = offset(directory, 24 + i * 32);
    const size = offset(directory, 32 + i * 32);
    if (start < 88 || start + size > toc) return;
    index = Math.min(index, start);
  }
  if (toc - index > 32 * 1024 * 1024) return;
  const buffer = new Uint8Array(file.size);
  buffer.set(head);
  buffer.set(directory, toc);
  buffer.set(await file.read(index, toc - index, signal), index);
  const parser = new Index();
  const data = parser.parseData(buffer.buffer);
  parser.indexing = false;
  const specs = data.specsByPath;
  const metadata: Field[] = [];
  const arrays = new Map<string, Field[]>();
  for (const [path, spec] of Object.entries(specs)) {
    if (spec.fields.typeName === "Mesh") arrays.set(path, []);
    if (path.includes("{") || "timeSamples" in spec.fields ||
        "references" in spec.fields || "payload" in spec.fields ||
        ["SkelRoot", "Points", "PointInstancer"].includes(String(spec.fields.typeName))) return;
  }
  if (!arrays.size) return;
  // In a static crate the next distinct non-inline offset bounds this value.
  // Include subset indices with the mesh that owns them.
  const ends = new Map<number, number>();
  let end = index;
  const offsets = new Set(parser.fields.map((f) => f.valueRep)
    .filter((v) => !v.isInlined && v.payload).map((v) => v.payload));
  for (const start of [...offsets].sort((a, b) => b - a)) {
    if (start < 88 || start >= end) return;
    if (end - start > 128 * 1024 * 1024) return;
    ends.set(start, end);
    end = start;
  }
  for (const [path, {fields}] of Object.entries(specs)) {
    const [owner, attr] = path.split(".", 2);
    const mesh = specs[owner]?.fields.typeName === "GeomSubset"
      ? owner.slice(0, owner.lastIndexOf("/")) : owner;
    for (const [key, v] of Object.entries(fields)) {
      if (!(v instanceof Deferred)) continue;
      const target = v.rep.isArray && key === "default" && attr !== "extent" &&
        !attr?.startsWith("xformOp") && arrays.get(mesh);
      (target || metadata).push({fields, key, rep: v.rep});
      delete fields[key];
    }
  }
  const loaded = new Map<number, { work: Promise<void>; signal?: AbortSignal }>();
  const sorted = [...offsets].sort((a, b) => a - b);
  const positions = new Map(sorted.map((start, index) => [start, index]));
  async function populate(fields: Field[], signal: AbortSignal) {
    signal.throwIfAborted();
    const starts = [...new Set(fields.map((f) => f.rep.payload))].sort((a,b) => a-b);
    const pending = starts.filter((start) => {
      // A new renderer may request these bytes before the old fetch rejects.
      if (loaded.get(start)?.signal?.aborted) loaded.delete(start);
      return !loaded.has(start);
    });
    // Coalesce neighbouring reads, with a bounded gap for tiny inline metadata.
    for (let i = 0; i < pending.length;) {
      const start = pending[i++];
      let stop = ends.get(start)!;
      while (i < pending.length && pending[i] - stop <= (fields === metadata ? 0 : 4096) &&
             ends.get(pending[i])! - start < 8 * 1024 * 1024) {
        stop = ends.get(pending[i++])!;
      }
      const task: { work: Promise<void>; signal?: AbortSignal } = {
        work: read(start, stop, signal), signal,
      };
      const claimed: number[] = [];
      // A coalesced read can also satisfy a later mesh sharing this span.
      for (let j = positions.get(start)!; j < sorted.length && sorted[j] < stop; j++) {
        const offset = sorted[j];
        if (loaded.has(offset)) continue;
        loaded.set(offset, task);
        claimed.push(offset);
      }
      task.work.then(() => { delete task.signal; }, () => {
        for (const offset of claimed)
          if (loaded.get(offset) === task) loaded.delete(offset);
      });
    }
    await Promise.all(starts.map((s) => loaded.get(s)!.work));
    signal.throwIfAborted();
    for (const {fields: target, key, rep} of fields) target[key] = parser._readValue(rep);
  }
  let active = 0;
  const waiting: (() => void)[] = [];
  async function read(start: number, stop: number, signal: AbortSignal) {
    if (active >= 5) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      buffer.set(await file.read(start, stop - start, signal), start);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }
  await populate(metadata, signal);
  for (const path of arrays.keys()) {
    const extent = specs[path+".extent"]?.fields.default;
    if (!(extent instanceof Float32Array || Array.isArray(extent)) ||
        extent.length !== 6 || !extent.every(Number.isFinite) ||
        [0,1,2].some((i) => extent[i] > extent[i+3])) return;
  }
  // Meshes requested in the same frame often have adjacent buffers. Group
  // their fields before scheduling reads, while keeping cancellation local
  // to the current renderer. A remount can reuse completed ranges.
  const batches = new WeakMap<AbortSignal, { fields: Field[]; work: Promise<void> }>();
  function load(path: string, request = signal) {
    let batch = batches.get(request);
    if (!batch) {
      const fields: Field[] = [];
      const work = Promise.resolve().then(async () => {
        batches.delete(request);
        await populate(fields, request);
      });
      batch = {fields, work};
      batches.set(request, batch);
    }
    batch.fields.push(...arrays.get(path)!);
    return batch.work;
  }
  return { data, load };
}
