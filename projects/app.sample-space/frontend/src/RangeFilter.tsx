import { useState } from 'react';
import { RANGE_STEPS, positionFor, sliderBound, valueFor } from './filterRange';

interface Props {
  label: string;
  unit: string;
  maximum: number | null;
  logarithmic?: boolean;
  minValue: string;
  maxValue: string;
  onMin: (value: string) => void;
  onMax: (value: string) => void;
}

/** Paired native sliders remain keyboard accessible while sharing one track. */
export function RangeFilter({ label, unit, maximum, logarithmic = false, minValue, maxValue, onMin, onMax }: Props) {
  const [editing, setEditing] = useState(false);
  const max = maximum ?? 0;
  const minNumber = minValue === '' ? 0 : Number(minValue);
  const maxNumber = maxValue === '' ? max : Number(maxValue);
  const minPosition = positionFor(Number.isFinite(minNumber) ? minNumber : 0, max, logarithmic);
  const maxPosition = positionFor(Number.isFinite(maxNumber) ? maxNumber : max, max, logarithmic);
  const invalid = minValue !== '' && maxValue !== '' && Number(minValue) > Number(maxValue);
  const disabled = maximum === null || max <= 0;
  const describe = (position: number) => `${Number(valueFor(position, max, logarithmic).toFixed(logarithmic ? 3 : 2))} ${unit}`;
  const changeMin = (position: number) => {
    const next = sliderBound(Math.min(position, maxPosition), max, logarithmic, 'min');
    onMin(next !== '' && maxValue !== '' && Number(next) > Number(maxValue) ? maxValue : next);
  };
  const changeMax = (position: number) => {
    const next = sliderBound(Math.max(position, minPosition), max, logarithmic, 'max');
    onMax(next !== '' && minValue !== '' && Number(next) < Number(minValue) ? minValue : next);
  };
  return <div className="bounds range-filter">
    <span>{label} <small>{unit}</small></span>
    <div className={`range-track-wrap ${Math.abs(minPosition - maxPosition) <= 100 ? 'range-thumbs-close' : ''}`}>
      <div className="range-rail" aria-hidden="true"><span style={{left: `${Math.min(minPosition, maxPosition) / 10}%`, right: `${100 - Math.max(minPosition, maxPosition) / 10}%`}} /></div>
      <input className="range-thumb range-min" type="range" min={0} max={RANGE_STEPS} step={1} value={minPosition} disabled={disabled} aria-label={`${label} minimum`} aria-valuetext={minValue === '' ? `No minimum, ${describe(0)}` : `${minValue} ${unit}`} onChange={event => changeMin(Number(event.target.value))}/>
      <input className="range-thumb range-max" type="range" min={0} max={RANGE_STEPS} step={1} value={maxPosition} disabled={disabled} aria-label={`${label} maximum`} aria-valuetext={maxValue === '' ? `No maximum, ${describe(RANGE_STEPS)}` : `${maxValue} ${unit}`} onChange={event => changeMax(Number(event.target.value))}/>
    </div>
    <button type="button" className="range-summary" aria-expanded={editing} aria-label={`Edit exact ${label} bounds`} onClick={() => setEditing(open => !open)}>{minValue === '' ? 'Any' : Number(minValue).toLocaleString(undefined, { maximumSignificantDigits: 4 })} – {maxValue === '' ? 'Any' : Number(maxValue).toLocaleString(undefined, { maximumSignificantDigits: 4 })} <span aria-hidden="true">✎</span></button>
    {editing && <div className="range-values"><input type="number" min="0" step="any" value={minValue} placeholder="Min" aria-label={`${label} minimum ${unit}`} aria-invalid={invalid} onChange={event => onMin(event.target.value)}/><span>–</span><input type="number" min="0" step="any" value={maxValue} placeholder="Max" aria-label={`${label} maximum ${unit}`} aria-invalid={invalid} onChange={event => onMax(event.target.value)}/></div>}
    {invalid && <small className="field-error">Minimum exceeds maximum</small>}
  </div>;
}
