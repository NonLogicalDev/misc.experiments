/** Slider coordinates are independent of the current filtered subset. */
export const RANGE_STEPS = 1000;

export function within(value: number, minimum: string, maximum: string): boolean {
  return (minimum === '' || value >= Number(minimum)) && (maximum === '' || value <= Number(maximum));
}

export function rangeMaximum(values: number[], floor: number): number | null {
  let max = -Infinity;
  for (const value of values) if (Number.isFinite(value) && value >= 0) max = Math.max(max, value);
  return Number.isFinite(max) ? Math.max(floor, max) : null;
}

export function positionFor(value: number, max: number, logarithmic: boolean): number {
  if (max <= 0) return 0;
  const bounded = Math.max(0, Math.min(max, value));
  const fraction = logarithmic ? Math.log1p(bounded / 0.05) / Math.log1p(max / 0.05) : bounded / max;
  return Math.round(fraction * RANGE_STEPS);
}

export function valueFor(position: number, max: number, logarithmic: boolean): number {
  const fraction = Math.max(0, Math.min(RANGE_STEPS, position)) / RANGE_STEPS;
  return logarithmic ? 0.05 * Math.expm1(fraction * Math.log1p(max / 0.05)) : max * fraction;
}

export function sliderBound(position: number, max: number, logarithmic: boolean, side: 'min' | 'max'): string {
  // Reaching either outer edge restores that side's unbounded semantics.
  if ((side === 'min' && position <= 0) || (side === 'max' && position >= RANGE_STEPS)) return '';
  // Keep enough precision for the first logarithmic step to round-trip back to
  // its slider position, including libraries with very short samples.
  const value = valueFor(position, max, logarithmic);
  return String(Number(logarithmic ? value.toPrecision(12) : value.toFixed(2)));
}
