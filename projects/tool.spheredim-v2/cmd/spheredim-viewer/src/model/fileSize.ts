export function fileSize(bytes: number, base: 1000 | 1024 = 1024) {
  const units = base === 1000 ? ["B", "kB", "MB", "GB", "TB", "PB", "EB"]
    : ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];
  if (!Number.isFinite(bytes) || bytes < 0) return "Unknown size";
  let index = 0;
  while (bytes >= base && index < units.length - 1) {
    bytes /= base;
    index++;
  }
  return bytes.toLocaleString(undefined, { maximumFractionDigits: index ? 1 : 0 }) + " " + units[index];
}
