import { useEffect, useMemo, useRef, useState } from 'react';
import { Map } from './Map';
import { backend, emptyLibrary } from './types';
import type { FingerprintMatch, Library, Sample } from './types';

type ColorMode = 'brightness' | 'duration' | 'level';
const durationText = (duration: number) => duration < 1 ? `${Math.round(duration * 1000)} ms` : `${duration.toFixed(2)} s`;
const percent = (value: number) => `${Math.round(value * 100)}%`;
const colorFor = (sample: Sample, mode: ColorMode) => {
  const value = mode === 'brightness' ? sample.brightness : mode === 'level' ? sample.rms : Math.min(sample.duration / 10, 1);
  return `hsl(${Math.round(198 + Math.max(0, Math.min(1, value)) * 125)} 80% 68%)`;
};
function Range({ label, value, max, unit, onChange }: { label: string; value: number; max: number; unit: string; onChange: (value: number) => void }) {
  return <label className="range"><span>{label}<b>{value}{unit}</b></span><input type="range" min="0" max={max} value={value} onChange={event => onChange(Number(event.target.value))} /></label>;
}
export default function App() {
  const [library, setLibrary] = useState<Library>(emptyLibrary);
  const [query, setQuery] = useState('');
  const [maxDuration, setMaxDuration] = useState(60);
  const [minBrightness, setMinBrightness] = useState(0);
  const [minLevel, setMinLevel] = useState(0);
  const [colorMode, setColorMode] = useState<ColorMode>('brightness');
  const [selectedId, setSelectedId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [playing, setPlaying] = useState(false);
  const [matches, setMatches] = useState<FingerprintMatch[] | null>(null);
  const [matching, setMatching] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const selected = library.samples.find(sample => sample.id === selectedId);
  useEffect(() => { backend()?.GetLibrary().then(result => setLibrary({ ...emptyLibrary, ...result, samples: result.samples ?? [], errors: result.errors ?? [] })).catch(error => setMessage(String(error))); }, []);
  const visible = useMemo(() => library.samples.filter(sample => sample.name.toLowerCase().includes(query.toLowerCase()) && (maxDuration === 60 || sample.duration <= maxDuration) && sample.brightness * 100 >= minBrightness && sample.rms * 100 >= minLevel), [library.samples, query, maxDuration, minBrightness, minLevel]);
  const select = (sample: Sample) => { audio.current?.pause(); setPlaying(false); setSelectedId(sample.id); };
  const importFolder = async () => {
    const api = backend();
    if (!api) { setMessage('Open Sample Space as a desktop app to add a folder.'); return; }
    try {
      setMessage('');
      const path = await api.ChooseDirectory();
      if (!path) return;
      setBusy(true);
      const result = await api.ScanDirectory(path);
      setLibrary({ ...emptyLibrary, ...result, samples: result.samples ?? [], errors: result.errors ?? [] });
      setSelectedId(undefined);
    } catch (error) { setMessage(String(error)); } finally { setBusy(false); }
  };
  const exportManifest = async () => {
    const api = backend();
    if (!api) { setMessage('Export requires the desktop app.'); return; }
    try {
      await api.ExportAnalysisManifest();
    } catch (error) { setMessage(`Could not export manifest: ${String(error)}`); }
  };
  const importAnalysis = async () => {
    const api = backend();
    if (!api) { setMessage('Import requires the desktop app.'); return; }
    try {
      const path = await api.ChooseAnalysis();
      if (!path) return;
      setBusy(true); setMessage('');
      const result = await api.ImportAnalysis(path);
      setLibrary({ ...emptyLibrary, ...result, samples: result.samples ?? [], errors: result.errors ?? [] });
    } catch (error) { setMessage(`Could not import analysis: ${String(error)}`); } finally { setBusy(false); }
  };
  const findRecording = async () => {
    const api = backend();
    if (!api) { setMessage('Matching requires the desktop app.'); return; }
    try {
      const path = await api.ChooseAudio();
      if (!path) return;
      setMatching(true); setMatches(null); setMessage('');
      setMatches((await api.MatchAudio(path)) ?? []);
    } catch (error) { setMessage(`Could not match recording: ${String(error)}`); } finally { setMatching(false); }
  };
  const toggleAudio = async () => {
    if (!selected || !audio.current) return;
    if (playing) { audio.current.pause(); setPlaying(false); return; }
    try {
      const api = backend();
      if (!api) throw new Error('Audio playback requires the desktop app.');
      audio.current.src = await api.ReadAudio(selected.id);
      await audio.current.play(); setPlaying(true);
    } catch (error) { setMessage(`Could not play sample: ${String(error)}`); }
  };
  const resetFilters = () => { setQuery(''); setMaxDuration(60); setMinBrightness(0); setMinLevel(0); };
  return <main className="app">
    <header className="header"><div className="brand"><span className="brand-mark">✳</span><span>SAMPLE<span className="brand-light">SPACE</span></span></div><div className="header-center">YOUR SOUND LIBRARY, MAPPED</div><button className="primary" onClick={importFolder} disabled={busy}>{busy ? 'Analyzing…' : '+  Add sample folder'}</button></header>
    <div className="workspace">
      <aside className="sidebar"><div className="section-heading"><span>LIBRARY</span><span className="small-count">01</span></div><div className="library-row"><span className="folder-icon">▧</span><div><strong>{library.root ? library.root.split('/').filter(Boolean).pop() : 'Your samples'}</strong><small>{library.samples.length.toLocaleString()} analyzed sounds</small></div></div>
        <div className="rule"/><div className="section-heading"><span>REFINE</span><button className="text-button" onClick={resetFilters}>Reset</button></div>
        <label className="search"><span>⌕</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search names" aria-label="Search sample names" /><kbd>⌕</kbd></label>
        <Range label="Maximum duration" value={maxDuration} max={60} unit={maxDuration === 60 ? 's+' : 's'} onChange={setMaxDuration}/>
        <Range label="Minimum brightness" value={minBrightness} max={100} unit="%" onChange={setMinBrightness}/>
        <Range label="Minimum level" value={minLevel} max={100} unit="%" onChange={setMinLevel}/>
        <div className="rule"/><div className="section-heading"><span>MAP ANALYSIS</span></div><button className="match-button" onClick={exportManifest} disabled={busy || library.samples.length === 0}>↧  Export analysis manifest</button><button className="match-button" onClick={importAnalysis} disabled={busy || library.samples.length === 0}>↥  Import learned map</button><p className="match-help">Import analysis generated for this library.</p>
        <div className="rule"/><div className="section-heading"><span>RECOGNIZE</span></div><button className="match-button" onClick={findRecording} disabled={matching || library.samples.length === 0}>{matching ? "Matching…" : "⌁  Match a recording"}</button><p className="match-help">Experimental excerpt matching against your library. Votes are uncalibrated; large libraries may take time.</p>{matches !== null && <div className="matches">{matches.length === 0 ? <p>No candidates found.</p> : <><p>Candidates — listen to verify</p>{matches.map(match => <button key={`${match.sampleId}-${match.offsetSeconds}`} onClick={() => { const sample = library.samples.find(item => item.id === match.sampleId); if (sample) select(sample); }}><strong>{match.name}</strong><small>{match.votes} votes · {match.offsetSeconds.toFixed(1)}s offset</small></button>)}</>}</div>}
        <div className="sidebar-note"><span>◉</span><div><strong>Space to explore</strong><p>Filters narrow the sounds shown. The map stays in its original arrangement.</p></div></div>
      </aside>
      <section className="main-panel"><div className="page-head"><div><div className="eyebrow">EXPLORE YOUR LIBRARY <span> / </span> SOUND MAP</div><h1>Find your sound<span>.</span></h1><p>Discover connections across your sample collection.</p></div><div className="color-control"><label htmlFor="color">COLOR BY</label><select id="color" value={colorMode} onChange={event => setColorMode(event.target.value as ColorMode)}><option value="brightness">Brightness</option><option value="duration">Duration</option><option value="level">Level</option></select></div></div>
        <Map samples={visible} selected={selectedId} onSelect={select} color={sample => colorFor(sample, colorMode)} />
        <div className="map-caption"><div><span className="legend-gradient" /> <span>LOWER {colorMode.toUpperCase()}</span><span>HIGHER {colorMode.toUpperCase()}</span></div><span>{library.projection || "BASELINE PCA · DESCRIPTOR SIMILARITY"}</span></div>
        <div className="results-head"><div><strong>Sounds in view</strong><span>{visible.length.toLocaleString()} samples</span></div><span>SELECT A SOUND TO INSPECT</span></div>
        <div className="results">{visible.slice(0, 150).map(sample => <button key={sample.id} className={`sample-row ${selectedId === sample.id ? 'active' : ''}`} onClick={() => select(sample)}><span className="sample-dot" style={{background:colorFor(sample, colorMode)}}/><span className="sample-name">{sample.name}</span><span>{durationText(sample.duration)}</span><span>{Math.round(sample.sampleRate / 1000)} kHz</span><span>↗</span></button>)}{visible.length > 150 && <div className="more">Showing first 150 of {visible.length.toLocaleString()} results. Use filters to narrow the list.</div>}{visible.length === 0 && <div className="no-results">Your sounds will appear here.</div>}</div>
      </section>
      <aside className="inspector"><div className="section-heading"><span>INSPECTOR</span><span>⌁</span></div>{selected ? <><div className="inspector-visual"><span>◌</span><i style={{background:colorFor(selected, colorMode)}}/></div><div className="inspector-label">SELECTED SOUND</div><h2 title={selected.name}>{selected.name}</h2><p className="path" title={selected.path}>{selected.path}</p><button className="play-button" onClick={toggleAudio}>{playing ? 'Ⅱ' : '▶'} <span>{playing ? 'Pause sample' : 'Play sample'}</span></button><audio ref={audio} onEnded={() => setPlaying(false)} onPause={() => setPlaying(false)}/><div className="rule"/><div className="section-heading">SOUND CHARACTER</div><dl className="details"><div><dt>Duration</dt><dd>{durationText(selected.duration)}</dd></div><div><dt>Brightness</dt><dd>{percent(selected.brightness)}</dd></div><div><dt>RMS level</dt><dd>{percent(selected.rms)}</dd></div><div><dt>Peak</dt><dd>{percent(selected.peak)}</dd></div><div><dt>Zero crossings</dt><dd>{percent(selected.zeroCrossingRate)}</dd></div><div><dt>Format</dt><dd>{selected.sampleRate.toLocaleString()} Hz · {selected.channels === 1 ? 'mono' : `${selected.channels} channels`}</dd></div></dl></> : <div className="inspector-empty"><div>◌</div><strong>Listen a little closer</strong><p>Select a point or sound to see its character and audition it.</p></div>}
        <div className="about-map"><strong>ABOUT THIS MAP</strong><p>The map is an approximate projection. Nearby points may sound similar, but the axes are not named sound qualities. Recording matching is separate from sound similarity. The default map uses PCA on measured audio descriptors; a learned map can be imported.</p></div>
      </aside>
    </div>
    {(message || library.errors.length > 0) && <div className="notice" role="status"><span>{message || `${library.errors.length} file(s) could not be analyzed: ${library.errors.slice(0, 2).join('; ')}`}</span><button onClick={() => { setMessage(''); setLibrary(current => ({...current, errors: []})); }}>×</button></div>}
  </main>;
}
