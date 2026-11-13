import { useRef, useState } from 'react';
import type { PointerEvent, WheelEvent } from 'react';
import type { Sample } from './types';

interface Props { samples: Sample[]; selected?: string; onSelect: (sample: Sample) => void; color: (sample: Sample) => string }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export function Map({ samples, selected, onSelect, color }: Props) {
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const drag = useRef<{ x: number; y: number; originX: number; originY: number } | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    const rect = canvas.current?.getBoundingClientRect();
    if (!rect) return;
    const px = (event.clientX - rect.left) / rect.width * 1000;
    const py = (event.clientY - rect.top) / rect.height * 700;
    setView(old => {
      const zoom = clamp(old.zoom * Math.exp(-event.deltaY * .001), .6, 8);
      const ratio = zoom / old.zoom;
      return { x: px - (px - old.x) * ratio, y: py - (py - old.y) * ratio, zoom };
    });
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('button, .point')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, originX: view.x, originY: view.y };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || !canvas.current) return;
    const rect = canvas.current.getBoundingClientRect();
    setView(old => ({ ...old, x: drag.current!.originX + (event.clientX - drag.current!.x) / rect.width * 1000, y: drag.current!.originY + (event.clientY - drag.current!.y) / rect.height * 700 }));
  };
  return <div className="map" ref={canvas} onWheel={wheel} onPointerDown={down} onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
    <div className="grid" />
    <div className="map-top"><span><i className="status-dot" /> SOUND MAP</span><span>{samples.length.toLocaleString()} VISIBLE</span></div>
    {samples.length === 0 && <div className="map-empty"><div className="orbit"><span>✳</span></div><strong>No sounds in view</strong><p>Add a sample folder or adjust your filters to begin exploring.</p></div>}
    <svg className="points" viewBox="0 0 1000 700" preserveAspectRatio="none" aria-label="Map of analyzed samples">
      <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
        {samples.map(sample => <g key={sample.id} transform={`translate(${80 + sample.x * 840} ${80 + (1 - sample.y) * 540})`} onClick={() => onSelect(sample)} className="point" role="button" tabIndex={0} aria-label={`Select ${sample.name}`} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onSelect(sample); }}>
          <circle r={selected === sample.id ? 12 : 8} fill={color(sample)} opacity=".18" />
          <circle r={selected === sample.id ? 5.5 : 3.5} fill={color(sample)} stroke={selected === sample.id ? '#fff' : 'none'} strokeWidth="2" />
          <title>{sample.name}</title>
        </g>)}
      </g>
    </svg>
    <div className="map-bottom"><span>DRAG TO PAN &nbsp;·&nbsp; SCROLL TO ZOOM</span><div className="zoom"><button onClick={() => setView(v => ({...v, zoom: clamp(v.zoom / 1.35, .6, 8)}))} aria-label="Zoom out">−</button><button className="zoom-value" onClick={() => setView({ x: 0, y: 0, zoom: 1 })} title="Reset view">{Math.round(view.zoom * 100)}%</button><button onClick={() => setView(v => ({...v, zoom: clamp(v.zoom * 1.35, .6, 8)}))} aria-label="Zoom in">+</button></div></div>
  </div>;
}
