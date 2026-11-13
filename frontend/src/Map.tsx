import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent, WheelEvent } from 'react';
import type { Sample } from './types';

export type Axis = 'projection-x' | 'projection-y' | 'brightness' | 'level' | 'duration' | 'crossings';
export const axisLabels: Record<Axis, string> = { 'projection-x': 'Projection X', 'projection-y': 'Projection Y', brightness: 'Brightness', level: 'RMS level', duration: 'Duration', crossings: 'Zero crossings' };
interface Props { samples: Sample[]; domainSamples: Sample[]; selected?: string; onSelect: (sample: Sample) => void; onAudition: (sample: Sample) => void; color: (sample: Sample) => string; xAxis: Axis; yAxis: Axis }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const axisValue = (s: Sample, axis: Axis) => axis === 'projection-x' ? s.x : axis === 'projection-y' ? s.y : axis === 'brightness' ? s.brightness : axis === 'level' ? s.rms : axis === 'duration' ? s.duration : s.zeroCrossingRate;
export function Map({ samples, domainSamples, selected, onSelect, onAudition, color, xAxis, yAxis }: Props) {
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const drag = useRef<{ pointerId: number; mode: 'pan' | 'audition'; x: number; y: number; originX: number; originY: number; moved: boolean; lastHit?: string } | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const domain = useMemo(() => {
    const bounds = (axis: Axis) => {
      if (axis === 'projection-x' || axis === 'projection-y') return [0, 1];
      let min = Infinity, max = -Infinity;
      for (const sample of domainSamples) { const v = axisValue(sample, axis); if (Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v); } }
      return Number.isFinite(min) ? [min, max] : [0, 1];
    };
    return { x: bounds(xAxis), y: bounds(yAxis) };
  }, [domainSamples, xAxis, yAxis]);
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
    return { x: (.055 + norm(axisValue(sample, xAxis), domain.x) * .89) * size.width * view.zoom + view.x, y: (.075 + (1 - norm(axisValue(sample, yAxis), domain.y)) * .84) * size.height * view.zoom + view.y };
  };
  useEffect(() => {
    const element = canvas.current; if (!element || !size.width || !size.height) return;
    const ratio = window.devicePixelRatio || 1; element.width = Math.round(size.width * ratio); element.height = Math.round(size.height * ratio);
    const context = element.getContext('2d'); if (!context) return;
    context.scale(ratio, ratio);
    for (const sample of samples) {
      const { x, y } = position(sample);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < -12 || y < -12 || x > size.width + 12 || y > size.height + 12) continue;
      context.fillStyle = color(sample); context.globalAlpha = sample.id === selected ? 1 : .86;
      context.beginPath(); context.arc(x, y, sample.id === selected ? 7 : 4.5, 0, Math.PI * 2); context.fill();
      if (sample.id === selected) { context.strokeStyle = '#f9fbff'; context.lineWidth = 2; context.beginPath(); context.arc(x, y, 10, 0, Math.PI * 2); context.stroke(); }
    }
    context.globalAlpha = 1;
  }, [samples, selected, size, view, color, domain, xAxis, yAxis]);
  const wheel = (event: WheelEvent) => {
    event.preventDefault(); const rect = container.current?.getBoundingClientRect(); if (!rect) return;
    const px = event.clientX - rect.left, py = event.clientY - rect.top;
    setView(old => { const zoom = clamp(old.zoom * Math.exp(-event.deltaY * .001), .6, 16); const ratio = zoom / old.zoom; return { x: px - (px - old.x) * ratio, y: py - (py - old.y) * ratio, zoom }; });
  };
  const hitAt = (clientX: number, clientY: number) => {
    if (!container.current) return undefined;
    const rect = container.current.getBoundingClientRect(), x = clientX - rect.left, y = clientY - rect.top;
    let closest: Sample | undefined, distance = 12;
    for (const sample of samples) { const point = position(sample), d = Math.hypot(point.x - x, point.y - y); if (d < distance) { closest = sample; distance = d; } }
    return closest;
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
    {samples.length === 0 && <div className="map-empty"><strong>No sounds in view</strong><p>Add a sample folder or adjust your filters to begin exploring.</p></div>}
    <canvas className="points" ref={canvas} aria-label="Map of analyzed samples. Use the sound pool to select samples with the keyboard." role="img" />
    <span className="axis-y">{axisLabels[yAxis]}</span>
    <div className="map-bottom"><span>{axisLabels[xAxis]} →</span><span className="map-hint">DRAG TO PAN · SHIFT + DRAG TO AUDITION · SCROLL TO ZOOM</span><div className="zoom"><button onClick={() => setView(v => ({...v, zoom: clamp(v.zoom / 1.35, .6, 16)}))} aria-label="Zoom out">−</button><button className="zoom-value" onClick={() => setView({ x: 0, y: 0, zoom: 1 })} title="Reset view">{Math.round(view.zoom * 100)}%</button><button onClick={() => setView(v => ({...v, zoom: clamp(v.zoom * 1.35, .6, 16)}))} aria-label="Zoom in">+</button></div></div>
  </div>;
}
