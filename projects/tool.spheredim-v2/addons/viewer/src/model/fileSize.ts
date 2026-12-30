export function fileSize(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];
  if (!Number.isFinite(bytes) || bytes < 0) return "Unknown size";
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return bytes.toLocaleString(undefined, { maximumFractionDigits: index ? 1 : 0 }) + " " + units[index];
}
