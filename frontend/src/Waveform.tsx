import { useEffect, useRef, useState } from 'react';
import { backend } from './types';
import type { Sample } from './types';

// Fetch and decode only visible short samples. The backend returns full files,
// so concurrency and duration limits keep large libraries responsive.
const cache = new Map<string, number[]>();
const queue: Array<() => void> = [];
let inFlight = 0;
function schedule(task: () => Promise<void>) {
  const run = () => { inFlight++; void task().finally(() => { inFlight--; queue.shift()?.(); }); };
  if (inFlight < 2) run(); else queue.push(run);
}
function peakEnvelope(audio: AudioBuffer, bins = 80) {
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
  const result = new Array<number>(bins).fill(0);
  for (let bin = 0; bin < bins; bin++) {
    const start = Math.floor(bin * audio.length / bins), end = Math.max(start + 1, Math.floor((bin + 1) * audio.length / bins));
    for (const channel of channels) for (let i = start; i < end; i++) result[bin] = Math.max(result[bin], Math.abs(channel[i] || 0));
  }
  return result;
}
export function Waveform({ sample, compact = false }: { sample?: Sample; compact?: boolean }) {
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(!compact);
  useEffect(() => {
    if (!compact) { setVisible(true); return; }
    const node = box.current; if (!node) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } }, { rootMargin: '100px' });
    observer.observe(node); return () => observer.disconnect();
  }, [compact, sample?.id]);
  const cacheKey = sample ? `${sample.id}:${sample.fingerprint ?? ""}` : "";
  const previewTooLarge = !!sample && (sample.duration > 12 || sample.duration * sample.sampleRate * Math.max(1, sample.channels) * 4 > 8 * 1024 * 1024);
  useEffect(() => {
    let live = true;
    setPeaks(sample ? cache.get(cacheKey) ?? null : null);
    setFailed(false);
    if (!sample || !visible || cache.has(cacheKey) || previewTooLarge) return () => { live = false; };
    schedule(async () => {
      if (!live) return;
      const api = backend(); if (!api) { if (live) setFailed(true); return; }
      let context: AudioContext | null = null;
      try {
        const uri = await api.ReadAudio(sample.id); if (!live) return;
        const bytes = await (await fetch(uri)).arrayBuffer(); if (!live) return;
        context = new AudioContext();
        const decoded = await context.decodeAudioData(bytes); if (!live) return;
        const next = peakEnvelope(decoded);
        cache.set(cacheKey, next); if (cache.size > 200) cache.delete(cache.keys().next().value as string);
        setPeaks(next);
      } catch { if (live) setFailed(true); }
      finally { if (context) void context.close(); }
    });
    return () => { live = false; };
  }, [cacheKey, visible, compact, previewTooLarge]);
  useEffect(() => {
    const element = canvas.current; if (!element || !peaks) return;
    const draw = () => {
      const rect = element.getBoundingClientRect(), ratio = window.devicePixelRatio || 1;
      element.width = Math.max(1, Math.round(rect.width * ratio)); element.height = Math.max(1, Math.round(rect.height * ratio));
      const context = element.getContext('2d'); if (!context) return;
      context.scale(ratio, ratio); context.fillStyle = compact ? '#aab3c1' : '#a7c8e2';
      const width = rect.width / peaks.length, middle = rect.height / 2;
      // Previews show shape; measured level is displayed separately.
      const maximum = Math.max(...peaks, 0.000001);
      if (compact) peaks.forEach((peak, index) => { const height = Math.max(1, peak / maximum * (rect.height - 6)); context.fillRect(index * width, middle - height / 2, Math.max(1, width * .6), height); });
      else {
        context.beginPath();
        peaks.forEach((peak, index) => { const y = middle - Math.max(.5, peak / maximum * (rect.height - 6) / 2); if (index === 0) context.moveTo(0, y); else context.lineTo((index + .5) * width, y); });
        for (let index = peaks.length - 1; index >= 0; index--) context.lineTo((index + .5) * width, middle + Math.max(.5, peaks[index] / maximum * (rect.height - 6) / 2));
        context.closePath(); context.fill();
      }
    };
    const observer = new ResizeObserver(draw); observer.observe(element); draw(); return () => observer.disconnect();
  }, [peaks, compact]);
  return <div className={compact ? 'waveform compact-waveform' : 'waveform selected-waveform'} ref={box} aria-label={peaks && sample ? `Waveform for ${sample.name}` : undefined}>
    {peaks ? <><canvas ref={canvas} aria-label="Normalized waveform shape"/>{!compact && <span className="waveform-caption">NORMALIZED SHAPE</span>}</> : <span className="waveform-placeholder">{sample ? (previewTooLarge || failed ? (compact ? 'No preview' : 'Waveform unavailable') : (compact ? 'Loading…' : 'Loading waveform…')) : 'Waveform preview'}</span>}
  </div>;
}
