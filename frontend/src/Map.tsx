import { useEffect, useRef, useState } from 'react';
import type { PointerEvent, WheelEvent } from 'react';
import type { Sample } from './types';

interface Props { samples: Sample[]; selected?: string; onSelect: (sample: Sample) => void; color: (sample: Sample) => string }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export function Map({ samples, selected, onSelect, color }: Props) {
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const drag = useRef<{ x: number; y: number; originX: number; originY: number; moved: boolean } | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const position = (sample: Sample) => ({ x: (0.08 + sample.x * 0.84) * size.width * view.zoom + view.x, y: (0.1 + (1 - sample.y) * 0.8) * size.height * view.zoom + view.y });
  useEffect(() => {
    const element = canvas.current;
    if (!element || !size.width || !size.height) return;
    const ratio = window.devicePixelRatio || 1;
    element.width = Math.round(size.width * ratio); element.height = Math.round(size.height * ratio);
    const context = element.getContext('2d');
    if (!context) return;
    context.scale(ratio, ratio);
    for (const sample of samples) {
      const { x, y } = position(sample);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < -12 || y < -12 || x > size.width + 12 || y > size.height + 12) continue;
      context.fillStyle = color(sample); context.globalAlpha = sample.id === selected ? 0.3 : 0.2;
      context.beginPath(); context.arc(x, y, sample.id === selected ? 11 : 7, 0, Math.PI * 2); context.fill();
      context.globalAlpha = 1; context.beginPath(); context.arc(x, y, sample.id === selected ? 5 : 3, 0, Math.PI * 2); context.fill();
      if (sample.id === selected) { context.strokeStyle = '#fff'; context.lineWidth = 2; context.stroke(); }
    }
  }, [samples, selected, size, view, color]);
  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    const rect = container.current?.getBoundingClientRect();
    if (!rect) return;
    const px = event.clientX - rect.left, py = event.clientY - rect.top;
    setView(old => { const zoom = clamp(old.zoom * Math.exp(-event.deltaY * .001), .6, 16); const ratio = zoom / old.zoom; return { x: px - (px - old.x) * ratio, y: py - (py - old.y) * ratio, zoom }; });
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('button')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, originX: view.x, originY: view.y, moved: false };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 3) start.moved = true;
    if (start.moved) setView(old => ({ ...old, x: start.originX + event.clientX - start.x, y: start.originY + event.clientY - start.y }));
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current; drag.current = null;
    if (!start || start.moved || !container.current) return;
    const rect = container.current.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    let closest: Sample | undefined, distance = 12;
    for (const sample of samples) { const point = position(sample); const d = Math.hypot(point.x - x, point.y - y); if (d < distance) { closest = sample; distance = d; } }
    if (closest) onSelect(closest);
  };
  return <div className="map" ref={container} onWheel={wheel} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }}>
    <div className="grid" />
    <div className="map-top"><span><i className="status-dot" /> SOUND MAP</span><span>{samples.length.toLocaleString()} VISIBLE</span></div>
    {samples.length === 0 && <div className="map-empty"><div className="orbit"><span>✳</span></div><strong>No sounds in view</strong><p>Add a sample folder or adjust your filters to begin exploring.</p></div>}
    <canvas className="points" ref={canvas} aria-label="Map of analyzed samples. Use the sound list below to select samples with the keyboard." role="img" />
    <div className="map-bottom"><span>DRAG TO PAN &nbsp;·&nbsp; SCROLL TO ZOOM</span><div className="zoom"><button onClick={() => setView(v => ({...v, zoom: clamp(v.zoom / 1.35, .6, 16)}))} aria-label="Zoom out">−</button><button className="zoom-value" onClick={() => setView({ x: 0, y: 0, zoom: 1 })} title="Reset view">{Math.round(view.zoom * 100)}%</button><button onClick={() => setView(v => ({...v, zoom: clamp(v.zoom * 1.35, .6, 16)}))} aria-label="Zoom in">+</button></div></div>
  </div>;
}
