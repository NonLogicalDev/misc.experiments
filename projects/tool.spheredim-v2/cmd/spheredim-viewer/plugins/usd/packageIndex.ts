// Renderers already parse the crate's path table. Let inspectors traverse it
// while that renderer owns the package, without holding on to mesh buffers.
export type PrimInfo = {
  path: string;
  type: string;
  extent?: unknown;
  expandable?: boolean;
};
type ReadIndex = () => PrimInfo[];
const indexes = new Map<string, Set<ReadIndex>>();
const listeners = new Set<() => void>();

export function watchIndexes(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function packageIndex(url: string): ReadIndex | undefined {
  return indexes.get(url)?.values().next().value;
}

export function exposeIndex(url: string, read: ReadIndex, signal: AbortSignal) {
  if (signal.aborted) return;
  const readers = indexes.get(url) ?? new Set<ReadIndex>();
  readers.add(read);
  indexes.set(url, readers);
  signal.addEventListener("abort", () => {
    readers.delete(read);
    if (!readers.size) indexes.delete(url);
    listeners.forEach((notify) => notify());
  }, { once: true });
  listeners.forEach((notify) => notify());
}
