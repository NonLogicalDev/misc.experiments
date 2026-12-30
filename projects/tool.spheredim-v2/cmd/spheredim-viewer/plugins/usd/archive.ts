// USDZ stores members without compression. Read the directory first, then
// resolve local header padding only for entries the scene actually requests.
export type ArchiveEntry = {
  name: string;
  size: number;
  readonly start: number; // Absolute data offset, -1 until first read.
  read(start: number, size: number, signal: AbortSignal): Promise<Uint8Array>;
};

const footerSize = 22;
const maxDirectory = 8 * 1024 * 1024;
const maxRead = 128 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

async function exactBytes(response: Response, size: number) {
  const reader = response.body?.getReader();
  if (!reader) throw Error("Missing USDZ response body");
  const data = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw Error("Excess USDZ bytes");
      data.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== size) throw Error("Incomplete USDZ range");
  return data;
}

export async function openArchive(
  url: string,
  signal: AbortSignal,
): Promise<ArchiveEntry[] | undefined> {
  let total = 0;
  async function range(start: number, size: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const suffix = start < 0;
    const bytes = suffix ? "-" + size : start + "-" + (start + size - 1);
    const response = await fetch(url, {
      headers: { Range: "bytes=" + bytes },
      mode: "same-origin",
      redirect: "error",
      signal,
    });
    if (response.status !== 206) {
      await response.body?.cancel();
      if (suffix && response.status === 200) return;
      throw Error("USDZ range request failed (HTTP " + response.status + ")");
    }
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
      response.headers.get("Content-Range") ?? "",
    );
    const length = Number(match?.[3]);
    if (suffix) start = length - size;
    if (
      !match || !Number.isSafeInteger(length) || (total && total !== length) ||
      start < 0 || start + size > length ||
      Number(match[1]) !== start || Number(match[2]) !== start + size - 1
    ) {
      await response.body?.cancel();
      throw Error("Invalid USDZ range");
    }
    total = length;
    return exactBytes(response, size);
  }
  const tail = await range(-1, footerSize, signal);
  if (!tail) return;
  const footer = new DataView(tail.buffer);
  // Comments, multiple disks and ZIP64 use the regular loader.
  const count = footer.getUint16(10, true);
  const length = footer.getUint32(12, true);
  const offset = footer.getUint32(16, true);
  if (
    footer.getUint32(0, true) !== 0x06054b50 || footer.getUint16(20, true) ||
    footer.getUint32(4, true) || footer.getUint16(8, true) !== count ||
    !count || count === 0xffff || offset === 0xffffffff || length > maxDirectory
  ) return;
  if (length < 46 * count || offset + length !== total - footerSize)
    throw Error("Invalid USDZ directory bounds");

  const data = (await range(offset, length, signal))!;
  const dir = new DataView(data.buffer);
  const names = new Set<string>();
  const rows: {
    name: string;
    nameLength: number;
    size: number;
    header: number;
    flags: number;
  }[] = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > length || dir.getUint32(pos, true) !== 0x02014b50)
      throw Error("Invalid USDZ directory entry");
    const flags = dir.getUint16(pos + 8, true);
    const size = dir.getUint32(pos + 24, true);
    const header = dir.getUint32(pos + 42, true);
    if (
      flags & ~0x808 || dir.getUint16(pos + 10, true) !== 0 ||
      dir.getUint16(pos + 34, true) || size === 0xffffffff || header === 0xffffffff
    ) return;
    const nameLength = dir.getUint16(pos + 28, true);
    const next = pos + 46 + nameLength + dir.getUint16(pos + 30, true) +
      dir.getUint16(pos + 32, true);
    if (next > length || dir.getUint32(pos + 20, true) !== size)
      throw Error("Invalid USDZ entry size");
    const name = decoder.decode(data.subarray(pos + 46, pos + 46 + nameLength));
    if (name.endsWith("/") && !size) return; // Explicit directory record.
    if (
      /[\\:\x00-\x1f]/.test(name) || names.has(name) ||
      name.split("/").some((part) => !part || part === "." || part === "..")
    ) throw Error("Invalid USDZ entry name");
    names.add(name);
    rows.push({ name, nameLength, size, header, flags });
    pos = next;
  }
  if (pos !== length) return;
  rows.sort((a, b) => a.header - b.header);
  return rows.map(({ name, nameLength, size, header, flags }, i) => {
    const limit = rows[i + 1]?.header ?? offset;
    const prefix = 30 + nameLength;
    if (header + prefix + size > limit) throw Error("Overlapping USDZ entries");

    let dataStart = -1;
    const entry: ArchiveEntry = {
      name,
      size,
      get start() { return dataStart; },
      async read(start, bytes, signal) {
        signal.throwIfAborted();
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(bytes) ||
            start < 0 || bytes < 0 || bytes > maxRead || start + bytes > size)
          throw Error("Invalid USDZ member range");
        if (!bytes) return new Uint8Array();
        if (dataStart < 0) {
          // A whole texture can share a single request with its padded header.
          const whole = bytes === size && limit - header <= prefix + size + 65535;
          const chunk = (await range(header, whole ? limit - header : prefix, signal))!;
          const local = new DataView(chunk.buffer);
          const skip = prefix + local.getUint16(28, true);
          if (
            local.getUint32(0, true) !== 0x04034b50 ||
            local.getUint16(6, true) !== flags || local.getUint16(8, true) ||
            (!(flags & 8) && (local.getUint32(18, true) !== size || local.getUint32(22, true) !== size)) ||
            local.getUint16(26, true) !== nameLength ||
            decoder.decode(chunk.subarray(30, prefix)) !== name ||
            header + skip + size > limit
          ) throw Error("Invalid USDZ local header");
          dataStart = header + skip;
          if (whole) return chunk.subarray(skip, skip + size);
        }
        return (await range(dataStart + start, bytes, signal))!;
      },
    };
    return entry;
  });
}
