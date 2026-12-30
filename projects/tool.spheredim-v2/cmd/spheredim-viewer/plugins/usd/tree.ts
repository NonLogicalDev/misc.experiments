import { USDAParser } from "three/addons/loaders/usd/USDAParser.js";
import { USDCParser } from "three/addons/loaders/usd/USDCParser.js";
import { openArchive, type ArchiveEntry } from "./archive";
import { indexCrate } from "./crate";
import { readStage } from "./usdStage";
import { packageIndex, type PrimInfo } from "./packageIndex";

export type TreePrim = PrimInfo & { attributes?: Record<string, string> };

const layerLimit = 4 * 1024 * 1024;
const headerSize = 88;

// Only accept a whole response for a small layer. A server may ignore Range
// or omit Content-Length, so enforce the limit while consuming the stream.
async function directLayer(url: string, name: string, signal: AbortSignal): Promise<ArchiveEntry> {
  let total = 0;
  async function range(start: number, size: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const response = await fetch(url, {
      mode: "same-origin", redirect: "error", signal,
      headers: { Range: "bytes=" + start + "-" + (start + size - 1) },
    });
    const reader = response.body?.getReader();
    if (!reader) throw Error("Missing USD response body");
    try {
      const whole = response.status === 200 && !total;
      if (whole) {
        if (Number(response.headers.get("Content-Length")) > layerLimit)
          throw Error("Large USD layers require byte ranges");
      } else {
        if (response.status !== 206) throw Error("USD read failed (HTTP " + response.status + ")");
        const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("Content-Range") ?? "");
        const length = Number(match?.[3]);
        if (!match || !Number.isSafeInteger(length) || length <= start || (total && length !== total) ||
            Number(match[1]) !== start || Number(match[2]) !== Math.min(start + size, length) - 1)
          throw Error("Invalid USD range");
        total = length;
      }
      const data = new Uint8Array(whole ? layerLimit : Math.min(size, total - start));
      let pos = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (pos + value.length > data.length) throw Error("Excess USD bytes");
        data.set(value, pos);
        pos += value.length;
      }
      if (whole) total = pos;
      else if (pos !== data.length) throw Error("Incomplete USD range");
      return data.subarray(0, pos);
    } finally {
      await reader.cancel();
    }
  }
  const head = await range(0, headerSize, signal);
  return {
    name, size: total, start: 0,
    read: async (start, size, signal) => start + size <= head.length
      ? head.subarray(start, start + size) : range(start, size, signal),
  };
}

type Specs = Record<string, { fields: { typeName?: unknown; default?: unknown } }>;

function prims(specs: Specs): TreePrim[] {
  const result = new Map<string, TreePrim>();
  for (const [path, spec] of Object.entries(specs)) {
    if (path === "/" || path.includes(".")) continue;
    const extent = specs[path + ".extent"]?.fields.default;
    result.set(path, {
      path, type: String(spec.fields.typeName || "Prim"),
      extent: extent instanceof Float32Array ? Array.from(extent) : extent,
    });
  }
  for (const [path, { fields }] of Object.entries(specs)) {
    const dot = path.indexOf(".");
    if (dot < 0) continue;
    const prim = result.get(path.slice(0, dot));
    const value = fields.default;
    if (!prim) continue;
    // Three includes the declared type in custom attribute keys.
    const key = path.slice(dot + 1).split(" ").at(-1)!;
    if (key === "xformOp:transform" && Array.isArray(value) && value.length === 16) {
      (prim.attributes ??= Object.create(null))[key] = JSON.stringify(value);
    } else if (["string", "number", "boolean"].includes(typeof value) &&
        (key.startsWith("spheredim:") || String(value).length <= 256)) {
      (prim.attributes ??= Object.create(null))[key] = String(value);
    }
  }
  return [...result.values()];
}

// Inspect the authored root layer only. Never resolve a reference, sublayer,
// payload or texture path from the document as a URL.
export async function openTree(url: string, name: string, signal: AbortSignal): Promise<TreePrim[]> {
  signal.throwIfAborted();
  const existing = packageIndex(url);
  if (existing) return existing();
  // An artifact can be typed as a USD package without a filename extension.
  const direct = /\.usdz$/i.test(name) ? undefined : await directLayer(url, name, signal);
  const magic = direct && await direct.read(0, Math.min(4, direct.size), signal);
  const packageFile = !magic || new TextDecoder().decode(magic) === "PK\x03\x04";
  const file = packageFile ? (await openArchive(url, signal))?.[0] : direct;
  if (!file) throw Error("USDZ requires a stored root layer and byte ranges");
  const head = await file.read(0, Math.min(headerSize, file.size), signal);
  const signature = new TextDecoder().decode(head.subarray(0, 9));
  const binary = signature.startsWith("PXR-USDC");
  if (binary) {
    let remaining = 36 * 1024 * 1024;
    const crate = await indexCrate({
      ...file,
      async read(start, size, signal) {
        if (start === 0 && size === head.length) return head;
        if ((remaining -= size) < 0) throw Error("USD index too large to inspect");
        return file.read(start, size, signal);
      },
    }, signal);
    if (crate) return prims(crate.data.specsByPath);
  } else if (signature !== "#usda 1.0") {
    throw Error("Expected a USD layer");
  }
  if (file.size > layerLimit) throw Error("USD layer too large for full inspection");
  const bytes = new Uint8Array(file.size);
  bytes.set(head);
  if (file.size > head.length)
    bytes.set(await file.read(head.length, file.size - head.length, signal), head.length);
  signal.throwIfAborted();
  if (binary) return prims(new USDCParser().parseData(bytes.buffer).specsByPath);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const result = prims(new USDAParser().parseData(text).specsByPath);
  if (text.includes("spheredim:metadata:")) {
    // The generic parser leaves string escapes in nested JSON. Use the
    // stage reader for the exact values when this is a SphereDim layout.
    try {
      const layers = new Map(readStage(text).map(layer => [layer.id, layer]));
      for (const row of result) {
        const attrs = row.attributes;
        if (!attrs) continue;
        const layer = layers.get(attrs["spheredim:id"]);
        for (const [key, value] of Object.entries(layer?.metadata ?? {}))
          attrs["spheredim:metadata:" + key] = value;
      }
    } catch { /* An arbitrary USD stage may carry custom attributes too. */ }
  }
  return result;
}
