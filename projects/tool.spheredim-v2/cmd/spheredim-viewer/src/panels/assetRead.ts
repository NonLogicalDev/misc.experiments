import { assetUrl } from "../client/api";

async function range(
  id: string,
  start: number,
  end: number,
  signal: AbortSignal,
) {
  const response = await fetch(assetUrl(id), {
    signal,
    headers: { Range: "bytes=" + start + "-" + end },
  });
  if (response.status !== 206) {
    await response.body?.cancel();
    throw Error("Partial reads unavailable (HTTP " + response.status + ")");
  }
  return new Uint8Array(await response.arrayBuffer());
}
const decoder = new TextDecoder();
export async function readPrefix(
  id: string,
  limit: number,
  signal: AbortSignal,
) {
  return decoder.decode(await range(id, 0, limit - 1, signal));
}

export async function readHexPrefix(id: string, signal: AbortSignal) {
  const bytes = await range(id, 0, 255, signal);
  const rows: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.subarray(i, i + 16);
    const hex = Array.from(row, (v) => v.toString(16).padStart(2, "0")).join(
      " ",
    );
    const ascii = Array.from(row, (v) =>
      v >= 32 && v <= 126 ? String.fromCharCode(v) : ".",
    ).join("");
    rows.push(
      i.toString(16).padStart(4, "0") + "  " + hex.padEnd(47) + "  " + ascii,
    );
  }
  return rows.join("\n");
}

// Read only the directory. Never inflate members or fetch a whole capture for a preview.
export async function archiveListing(
  id: string,
  size: number,
  signal: AbortSignal,
) {
  if (!Number.isSafeInteger(size) || size < 22)
    throw Error("Archive size unavailable");
  const tail = await range(id, Math.max(0, size - 65557), size - 1, signal);
  const view = new DataView(tail.buffer);
  let i = tail.length - 22;
  while (
    i >= 0 &&
    (view.getUint32(i, true) !== 0x06054b50 ||
      i + 22 + view.getUint16(i + 20, true) !== tail.length)
  )
    i--;
  if (i < 0) throw Error("ZIP directory unavailable");
  const total = view.getUint16(i + 10, true),
    offset = view.getUint32(i + 16, true),
    length = view.getUint32(i + 12, true);
  if (!total) return "Empty archive";
  if (offset + length > size || total === 65535)
    throw Error("ZIP64 directory preview unavailable");
  const bytes = await range(
    id,
    offset,
    offset + Math.min(length, 262144) - 1,
    signal,
  );
  const directory = new DataView(bytes.buffer);
  const names: string[] = [];
  for (
    let p = 0;
    p + 46 <= bytes.length && names.length < Math.min(total, 200);
  ) {
    if (directory.getUint32(p, true) !== 0x02014b50) break;
    const n = directory.getUint16(p + 28, true);
    if (p + 46 + n > bytes.length) break;
    names.push(decoder.decode(bytes.subarray(p + 46, p + 46 + n)));
    p +=
      46 +
      n +
      directory.getUint16(p + 30, true) +
      directory.getUint16(p + 32, true);
  }
  return (
    total.toLocaleString() +
    " entries" +
    (names.length < total ? " · first " + names.length : "") +
    "\n\n" +
    names.join("\n")
  );
}
