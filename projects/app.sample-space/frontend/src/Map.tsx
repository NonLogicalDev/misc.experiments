import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent, WheelEvent } from 'react';
import type { Sample } from './types';
import { axisLabels, measure, seededMix } from './dimensions';
import type { Axis, Dimension, SeedMix } from './dimensions';
import { nearestMapTarget } from './mapTarget';

export { axisLabels } from './dimensions';
export type { Axis } from './dimensions';
interface Props { samples: Sample[]; matchedSamples: Sample[]; domainSamples: Sample[]; selected?: string; onSelect: (sample: Sample) => void; onAudition: (sample: Sample) => void; color: (sample: Sample) => string; radius: (sample: Sample) => number; xAxis: Axis; yAxis: Axis; seed: string; centers: string[]; fitted?: { x: SeedMix; y: SeedMix } }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export function Map({ samples, matchedSamples, domainSamples, selected, onSelect, onAudition, color, radius, xAxis, yAxis, seed, centers, fitted }: Props) {
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const drag = useRef<{ pointerId: number; mode: 'pan' | 'audition'; x: number; y: number; originX: number; originY: number; moved: boolean; lastHit?: string } | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const matchedIds = useMemo(() => new Set(matchedSamples.map(sample => sample.id)), [matchedSamples]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const mixes = useMemo(() => ({ x: seededMix(domainSamples, seed, 'x'), y: seededMix(domainSamples, seed, 'y') }), [domainSamples, seed]);
  const axisValue = (s: Sample, axis: Axis): number | null => axis === 'projection-x' ? s.x : axis === 'projection-y' ? s.y : axis === 'seeded-x' ? mixes.x.evaluate(s) : axis === 'seeded-y' ? mixes.y.evaluate(s) : axis === 'fitted-x' ? fitted?.x.evaluate(s) ?? null : axis === 'fitted-y' ? fitted?.y.evaluate(s) ?? null : measure(s, axis as Dimension);
  const domain = useMemo(() => {
    const bounds = (axis: Axis) => {
      if (axis === 'projection-x' || axis === 'projection-y') return [0, 1];
      let min = Infinity, max = -Infinity;
      for (const sample of domainSamples) { const v = axisValue(sample, axis); if (v !== null && Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v); } }
      return Number.isFinite(min) ? [min, max] : [0, 1];
    };
    return { x: bounds(xAxis), y: bounds(yAxis) };
  }, [domainSamples, xAxis, yAxis, mixes, fitted]);
  useEffect(() => {
    const element = container.current; if (!element) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const endOnShiftRelease = (event: KeyboardEvent) => { if (event.key === 'Shift' && drag.current?.mode === 'audition') drag.current = null; };
    const endOnBlur = () => { drag.current = null; };
    window.addEventListener('keyup', endOnShiftRelease);
    window.addEventListener('blur', endOnBlur);
    return () => { window.removeEventListener('keyup', endOnShiftRelease); window.removeEventListener('blur', endOnBlur); };
  }, []);
  const position = (sample: Sample) => {
    const norm = (v: number, range: number[]) => range[1] === range[0] ? .5 : clamp((v - range[0]) / (range[1] - range[0]), 0, 1);
    const x = axisValue(sample, xAxis), y = axisValue(sample, yAxis);
    if (x === null || y === null) return { x: NaN, y: NaN };
    return { x: (.055 + norm(x, domain.x) * .89) * size.width * view.zoom + view.x, y: (.075 + (1 - norm(y, domain.y)) * .84) * size.height * view.zoom + view.y };
  };
  // Cache screen-space Voronoi sites for pointer movement. Recompute whenever
  // zoom, pan, axes, size, or the matching set changes.
  const targets = useMemo(() => [...samples.filter(sample => !matchedIds.has(sample.id)), ...matchedSamples].map(sample => {
    const matched = matchedIds.has(sample.id);
    const pointRadius = matched ? radius(sample) : Math.max(1, radius(sample) * .32);
    const point = position(sample);
    return { item: sample, ...point, matched, radius: point.x < -12 || point.y < -12 || point.x > size.width + 12 || point.y > size.height + 12 ? -1 : pointRadius + (sample.id === selected || centers.includes(sample.id) ? 5 : 0) };
  }), [samples, matchedSamples, matchedIds, domain, mixes, size, view, xAxis, yAxis, radius, selected, centers]);
  useEffect(() => {
    const element = canvas.current; if (!element || !size.width || !size.height) return;
    const ratio = window.devicePixelRatio || 1; element.width = Math.round(size.width * ratio); element.height = Math.round(size.height * ratio);
    const context = element.getContext('2d'); if (!context) return;
    context.scale(ratio, ratio);
    // Draw nonmatches first so matching points remain visible in dense clusters.
    for (const sample of [...samples.filter(s => !matchedIds.has(s.id)), ...matchedSamples]) {
      const { x, y } = position(sample);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < -12 || y < -12 || x > size.width + 12 || y > size.height + 12) continue;
      const matched = matchedIds.has(sample.id);
      context.fillStyle = color(sample); context.globalAlpha = sample.id === selected ? 1 : matched ? .86 : .38;
      const r = matched ? radius(sample) : Math.max(1, radius(sample) * .32);
      context.beginPath(); context.arc(x, y, r, 0, Math.PI * 2); context.fill();
      if (sample.id === selected) { context.strokeStyle = '#f9fbff'; context.lineWidth = 2; context.beginPath(); context.arc(x, y, r + 3, 0, Math.PI * 2); context.stroke(); }
      if (centers.includes(sample.id)) { context.strokeStyle = '#fff'; context.lineWidth = 2; context.strokeRect(x - r - 3, y - r - 3, 2 * r + 6, 2 * r + 6); }
    }
    context.globalAlpha = 1;
  }, [samples, matchedSamples, matchedIds, selected, size, view, color, radius, domain, xAxis, yAxis, centers]);
  const wheel = (event: WheelEvent) => {
    event.preventDefault(); const rect = container.current?.getBoundingClientRect(); if (!rect) return;
    const px = event.clientX - rect.left, py = event.clientY - rect.top;
    setView(old => { const zoom = clamp(old.zoom * Math.exp(-event.deltaY * .001), .6, 16); const ratio = zoom / old.zoom; return { x: px - (px - old.x) * ratio, y: py - (py - old.y) * ratio, zoom }; });
  };
  const hitAt = (clientX: number, clientY: number) => {
    if (!container.current) return undefined;
    const rect = container.current.getBoundingClientRect(), x = clientX - rect.left, y = clientY - rect.top;
    return nearestMapTarget(targets, x, y, size.width, size.height);
  };
  const auditionAt = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = drag.current; if (!gesture || gesture.mode !== 'audition') return;
    const hit = hitAt(event.clientX, event.clientY);
    if (hit?.id !== gesture.lastHit) { gesture.lastHit = hit?.id; if (hit) onAudition(hit); }
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('button')) return;
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, mode: event.shiftKey && event.pointerType === 'mouse' ? 'audition' : 'pan', x: event.clientX, y: event.clientY, originX: view.x, originY: view.y, moved: false };
    if (drag.current.mode === 'audition') auditionAt(event);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current; if (!start || start.pointerId !== event.pointerId) return;
    if (start.mode === 'audition') { if (!event.shiftKey || !(event.buttons & 1)) { drag.current = null; return; } auditionAt(event); return; }
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 3) start.moved = true;
    if (start.moved) setView(old => ({ ...old, x: start.originX + event.clientX - start.x, y: start.originY + event.clientY - start.y }));
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current; if (!start || start.pointerId !== event.pointerId) return;
    drag.current = null; if (start.mode === 'audition' || start.moved) return;
    const closest = hitAt(event.clientX, event.clientY);
    if (closest) onSelect(closest);
  };
  return <div className="map" ref={container} onWheel={wheel} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}>
    {samples.length === 0 && <div className="map-empty"><strong>No sounds in view</strong><p>Add a sample folder to begin exploring.</p></div>}
    <canvas className="points" ref={canvas} aria-label="Map of analyzed samples. Filtered-out sounds appear smaller. Use the sound pool to select matching samples with the keyboard." role="img" />
    <span className="axis-y">{axisLabels[yAxis]}</span>
    <div className="map-bottom"><span>{axisLabels[xAxis]} →</span><span className="map-hint">DRAG TO PAN · SHIFT + DRAG TO AUDITION · SCROLL TO ZOOM</span><div className="zoom"><button onClick={() => setView(v => ({...v, zoom: clamp(v.zoom / 1.35, .6, 16)}))} aria-label="Zoom out">−</button><button className="zoom-value" onClick={() => setView({ x: 0, y: 0, zoom: 1 })} title="Reset view">{Math.round(view.zoom * 100)}%</button><button onClick={() => setView(v => ({...v, zoom: clamp(v.zoom * 1.35, .6, 16)}))} aria-label="Zoom in">+</button></div></div>
  </div>;
}
