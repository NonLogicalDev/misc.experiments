import type { Sample } from './types';

// Names describe the actual measurements; pitch and periodicity are estimates.
export const dimensionLabels = {
  brightness: 'Brightness', level: 'RMS level', duration: 'Duration',
  crossings: 'Zero crossings', peak: 'Peak level',
  spectralFlatness: 'Spectral flatness', spectralFlux: 'Spectral flux',
  spectralRolloff: 'Spectral rolloff (Hz)', spectralBandwidth: 'Spectral bandwidth (Hz)',
  attackMs: 'Attack time (ms)', crestFactor: 'Crest factor',
  pitchHz: 'Estimated pitch (Hz)', pitchConfidence: 'Pitch confidence',
  periodicity: 'Periodicity'
} as const;
export type Dimension = keyof typeof dimensionLabels;
export type Axis = Dimension | 'projection-x' | 'projection-y' | 'seeded-x' | 'seeded-y' | 'fitted-x' | 'fitted-y';
export const axisLabels: Record<Axis, string> = {
  'projection-x': 'Projection X', 'projection-y': 'Projection Y',
  'seeded-x': 'Seeded mix X', 'seeded-y': 'Seeded mix Y', 'fitted-x': 'Group mix X', 'fitted-y': 'Group mix Y', ...dimensionLabels
};
export const dimensions = Object.keys(dimensionLabels) as Dimension[];

export function measure(sample: Sample, dimension: Dimension): number | null {
  const value = dimension === 'brightness' ? sample.brightness :
    dimension === 'level' ? sample.rms :
    dimension === 'duration' ? sample.duration :
    dimension === 'crossings' ? sample.zeroCrossingRate :
    dimension === 'peak' ? sample.peak : sample.character?.[dimension];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function hash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) h = Math.imul(h ^ input.charCodeAt(i), 16777619);
  return h >>> 0;
}
export interface SeedMix {
  parts: { key: Dimension; min: number; max: number; weight: number }[];
  evaluate(sample: Sample): number | null;
}
// The same seed and complete library give the same weights and ranges regardless
// of sample order or active filters. Missing inputs are not imputed.
export function seededMix(samples: Sample[], seed: string, axis: 'x' | 'y'): SeedMix {
  const ranges = dimensions.flatMap(key => {
    let min = Infinity, max = -Infinity, count = 0;
    for (const sample of samples) { const value = measure(sample, key); if (value !== null) { min = Math.min(min, value); max = Math.max(max, value); count++; } }
    // Only mix dimensions measured for every library sample: combining sparse
    // estimates such as pitch could otherwise make most points disappear.
    return count >= 2 && count === samples.length && max > min ? [{ key, min, max }] : [];
  });
  const chosen = ranges.sort((a, b) => hash(`${seed}:${axis}:pick:${a.key}`) - hash(`${seed}:${axis}:pick:${b.key}`) || a.key.localeCompare(b.key)).slice(0, 3);
  const parts = chosen.map(part => ({ ...part, weight: (hash(`${seed}:${axis}:weight:${part.key}`) / 0xffffffff) * 2 - 1 }));
  return { parts, evaluate(sample) {
    if (!parts.length) return null;
    let result = 0, scale = 0;
    for (const part of parts) {
      const value = measure(sample, part.key); if (value === null) return null;
      result += ((value - part.min) / (part.max - part.min)) * part.weight;
      scale += Math.abs(part.weight);
    }
    return scale ? result / scale : 0;
  } };
}
