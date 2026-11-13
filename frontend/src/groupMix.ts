import { dimensions, measure } from './dimensions';
import type { Dimension, SeedMix } from './dimensions';
import type { Sample } from './types';

export type GroupMixResult = { ok: true; x: SeedMix; y: SeedMix; dimensions: Dimension[]; groupsUsed: number; samplesUsed: number; score: number } | { ok: false; reason: string };
type Row = { id: string; values: number[] };
type Candidate = { weights: number[]; coords: number[]; score: number; signature: string };

// Deterministic search over measured descriptor combinations. The scoring uses
// the same full-library min/max scaling as the map. This fits a view of the
// supplied groups; it does not change the groups or their learned embeddings.
export function fitGroupMix(samples: Sample[], groups: string[][]): GroupMixResult {
  const sorted = [...samples].sort((a, b) => a.id.localeCompare(b.id));
  if (sorted.length < 3) return { ok: false, reason: 'Add more analyzed sounds before fitting a map.' };
  const ranges = dimensions.flatMap(key => {
    const values = sorted.map(sample => measure(sample, key));
    if (values.some(value => value === null)) return [];
    let min = Infinity, max = -Infinity;
    for (const value of values) { min = Math.min(min, value!); max = Math.max(max, value!); }
    return max > min ? [{ key, min, max }] : [];
  });
  if (ranges.length < 2) return { ok: false, reason: 'At least two measured dimensions must be available for every sound and vary across the library.' };
  const rows: Row[] = sorted.map(sample => ({ id: sample.id, values: ranges.map(part => (measure(sample, part.key)! - part.min) / (part.max - part.min)) }));
  const byId = new Map(rows.map((row, index) => [row.id, index]));
  const used = new Set<string>();
  const classes: number[][] = [];
  for (const group of groups) {
    const ids = [...new Set(group)].filter(id => byId.has(id) && !used.has(id)).sort();
    if (ids.length < 2) continue;
    ids.forEach(id => used.add(id)); classes.push(ids.map(id => byId.get(id)!));
  }
  if (!classes.length) return { ok: false, reason: 'Choose a group containing at least two analyzed sounds.' };
  const selectedCount = used.size;
  const selectedGroups = classes.length;
  if (classes.length === 1) {
    const other = rows.flatMap((row, index) => used.has(row.id) ? [] : [index]);
    if (!other.length) return { ok: false, reason: 'A single group needs other library sounds for comparison.' };
    classes.push(other);
  }
  // A single chosen group is compacted without forcing the unrelated library
  // to form one compact group; its centroid supplies contrast only.
  const compactClasses = selectedGroups === 1 ? 1 : classes.length;
  let random = 0x9e3779b9;
  const next = () => { random ^= random << 13; random ^= random >>> 17; random ^= random << 5; return (random >>> 0) / 0x100000000; };
  const weights: number[][] = ranges.map((_, index) => ranges.map((__, j) => index === j ? 1 : 0));
  for (let trial = 0; trial < 480; trial++) weights.push(ranges.map(() => next() < .25 ? 0 : next() * 2 - 1));
  const candidates: Candidate[] = [];
  for (const vector of weights) {
    const magnitude = Math.hypot(...vector); if (magnitude < 1e-9) continue;
    const w = vector.map(v => v / magnitude);
    const projection = rows.map(row => row.values.reduce((sum, v, i) => sum + v * w[i], 0));
    let min = Infinity, max = -Infinity;
    for (const v of projection) { min = Math.min(min, v); max = Math.max(max, v); }
    if (max - min < 1e-7) continue;
    const coords = projection.map(v => (v - min) / (max - min));
    const means = classes.map(group => group.reduce((sum, i) => sum + coords[i], 0) / group.length);
    let within = 0;
    for (let k = 0; k < compactClasses; k++) within += classes[k].reduce((sum, i) => sum + (coords[i] - means[k]) ** 2, 0) / classes[k].length;
    within /= compactClasses;
    let between = 0, pairs = 0;
    for (let a = 0; a < means.length; a++) for (let b = a + 1; b < means.length; b++) { between += (means[a] - means[b]) ** 2; pairs++; }
    between /= pairs || 1;
    candidates.push({ weights: w, coords, score: between - within, signature: w.map(v => v.toFixed(8)).join(',') });
  }
  candidates.sort((a, b) => b.score - a.score || a.signature.localeCompare(b.signature));
  const x = candidates[0];
  if (!x) return { ok: false, reason: 'The available measurements cannot produce a useful map.' };
  const correlation = (a: number[], b: number[]) => {
    let am = 0, bm = 0; for (let i = 0; i < a.length; i++) { am += a[i]; bm += b[i]; } am /= a.length; bm /= b.length;
    let ab = 0, aa = 0, bb = 0;
    for (let i = 0; i < a.length; i++) { const av = a[i] - am, bv = b[i] - bm; ab += av * bv; aa += av * av; bb += bv * bv; }
    return aa && bb ? ab / Math.sqrt(aa * bb) : 1;
  };
  let y: Candidate | undefined, best = -Infinity;
  for (const candidate of candidates) {
    const corr = correlation(x.coords, candidate.coords); if (Math.abs(corr) >= .95) continue;
    const score = candidate.score - .1 * corr * corr;
    if (score > best) { best = score; y = candidate; }
  }
  if (!y) return { ok: false, reason: 'The measurements do not provide two independent map directions.' };
  const mix = (candidate: Candidate): SeedMix => {
    const parts = ranges.map((part, index) => ({ ...part, weight: candidate.weights[index] })).filter(part => Math.abs(part.weight) > 1e-12);
    return { parts, evaluate(sample) { let sum = 0, scale = 0; for (const part of parts) { const value = measure(sample, part.key); if (value === null) return null; sum += (value - part.min) / (part.max - part.min) * part.weight; scale += Math.abs(part.weight); } return scale ? sum / scale : null; } };
  };
  return { ok: true, x: mix(x), y: mix(y), dimensions: ranges.map(range => range.key), groupsUsed: selectedGroups, samplesUsed: selectedCount, score: x.score + y.score };
}
