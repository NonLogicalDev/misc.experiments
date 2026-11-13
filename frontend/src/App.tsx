import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Map } from './Map';
import { backend, emptyLearned, emptyLibrary, emptyScan } from './types';
import type { FingerprintMatch, LearnedStatus, Library, Sample, ScanStatus, SimilarityMatch } from './types';

type ColorMode = 'brightness' | 'duration' | 'level' | 'crossings';
type Filters = { text: string; folder: string; format: string; channels: string; minDuration: string; maxDuration: string; minBrightness: string; maxBrightness: string; minLevel: string; maxLevel: string; minRate: string; maxRate: string };
const initialFilters: Filters = { text: '', folder: '', format: '', channels: '', minDuration: '', maxDuration: '', minBrightness: '', maxBrightness: '', minLevel: '', maxLevel: '', minRate: '', maxRate: '' };
const durationText = (duration: number) => duration < 1 ? `${Math.round(duration * 1000)} ms` : `${duration.toFixed(2)} s`;
const percent = (value: number) => `${Math.round(value * 100)}%`;
const normalizedLibrary = (value: Library): Library => ({ ...emptyLibrary, ...value, roots: value.roots ?? (value.root ? [value.root] : []), samples: value.samples ?? [], errors: value.errors ?? [] });
const within = (value: number, minimum: string, maximum: string) => (minimum === '' || value >= Number(minimum)) && (maximum === '' || value <= Number(maximum));
function boundsValid(minimum: string, maximum: string) { return minimum === '' || maximum === '' || Number(minimum) <= Number(maximum); }
function Bounds({ label, unit, minValue, maxValue, onMin, onMax, max }: { label: string; unit: string; minValue: string; maxValue: string; onMin: (s: string) => void; onMax: (s: string) => void; max?: number }) {
  const invalid = !boundsValid(minValue, maxValue);
  return <div className="bounds"><span>{label} <small>{unit}</small></span><div><input type="number" min="0" max={max} value={minValue} placeholder="Min" aria-label={`${label} minimum ${unit}`} aria-invalid={invalid} onChange={e => onMin(e.target.value)}/><span>–</span><input type="number" min="0" max={max} value={maxValue} placeholder="Max" aria-label={`${label} maximum ${unit}`} aria-invalid={invalid} onChange={e => onMax(e.target.value)}/></div>{invalid && <small className="field-error">Minimum exceeds maximum</small>}</div>;
}
export default function App() {
  const [library, setLibrary] = useState<Library>(emptyLibrary);
  const [scan, setScan] = useState<ScanStatus>(emptyScan);
  const [learned, setLearned] = useState<LearnedStatus>(emptyLearned);
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [colorMode, setColorMode] = useState<ColorMode>('brightness');
  const [selectedId, setSelectedId] = useState<string>();
  const [message, setMessage] = useState('');
  const [playing, setPlaying] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [matches, setMatches] = useState<FingerprintMatch[] | null>(null);
  const [matching, setMatching] = useState(false);
  const [similar, setSimilar] = useState<SimilarityMatch[] | null>(null);
  const [similarTo, setSimilarTo] = useState('');
  const [similarBusy, setSimilarBusy] = useState(false);
  const [page, setPage] = useState(100);
  const audio = useRef<HTMLAudioElement>(null);
  const loadedAudioId = useRef('');
  const currentSelection = useRef('');
  const audioRequest = useRef(0);
  const operation = useRef({ scan: false, learned: false });
  const selected = library.samples.find(sample => sample.id === selectedId);
  const refreshLibrary = useCallback(async () => { const api = backend(); if (api) setLibrary(normalizedLibrary(await api.GetLibrary())); }, []);
  useEffect(() => {
    let live = true;
    const poll = async () => {
      const api = backend(); if (!api) return;
      try {
        const [nextScan, nextLearned] = await Promise.all([api.GetScanStatus(), api.GetLearnedStatus()]);
        if (!live) return;
        setScan(nextScan); setLearned(nextLearned);
        const analysisRunning = nextLearned.state === 'running' || nextLearned.state === 'cancelling';
        const finished = (operation.current.scan && !nextScan.running) || (operation.current.learned && !analysisRunning);
        operation.current = { scan: nextScan.running, learned: analysisRunning };
        if (finished) await refreshLibrary();
      } catch (error) { if (live) setMessage(`Could not check background jobs: ${String(error)}`); }
    };
    refreshLibrary().catch(error => setMessage(`Could not open library: ${String(error)}`));
    void poll(); const timer = window.setInterval(poll, 1200);
    return () => { live = false; window.clearInterval(timer); };
  }, [refreshLibrary]);
  const update = (key: keyof Filters, value: string) => { setFilters(current => ({ ...current, [key]: value })); setPage(100); };
  const analysisRunning = learned.state === 'running' || learned.state === 'cancelling';
  const busy = scan.running || analysisRunning;
  const visible = useMemo(() => {
    const term = filters.text.trim().toLocaleLowerCase();
    return library.samples.filter(sample => {
      const name = sample.path.toLocaleLowerCase();
      const extension = sample.name.split('.').pop()?.toLowerCase() ?? '';
      return (!term || name.includes(term)) && (!filters.folder || sample.path.startsWith(filters.folder.endsWith('/') ? filters.folder : `${filters.folder}/`)) && (!filters.format || extension === filters.format) && (!filters.channels || (filters.channels === 'mono' ? sample.channels === 1 : sample.channels > 1)) && within(sample.duration, filters.minDuration, filters.maxDuration) && within(sample.brightness * 100, filters.minBrightness, filters.maxBrightness) && within(sample.rms * 100, filters.minLevel, filters.maxLevel) && within(sample.sampleRate, filters.minRate, filters.maxRate);
    });
  }, [library.samples, filters]);
  const colorFor = useCallback((sample: Sample) => {
    const value = colorMode === 'brightness' ? sample.brightness : colorMode === 'level' ? sample.rms : colorMode === 'crossings' ? sample.zeroCrossingRate : Math.min(sample.duration / 10, 1);
    return `hsl(${Math.round(198 + Math.max(0, Math.min(1, value)) * 125)} 80% 68%)`;
  }, [colorMode]);
  const select = (sample: Sample) => { audioRequest.current++; currentSelection.current = sample.id; audio.current?.pause(); setLoadingAudio(false); setPlaying(false); setSelectedId(sample.id); };
  const importFolder = async () => {
    const api = backend(); if (!api) { setMessage('Open Sample Space as a desktop app to add a folder.'); return; }
    try { const path = await api.ChooseDirectory(); if (path) { setMessage(''); await api.StartScanDirectory(path); setScan(current => ({ ...current, running: true })); operation.current.scan = true; } } catch (error) { setMessage(`Could not add folder: ${String(error)}`); }
  };
  const rescan = async () => { try { const api = backend(); if (!api) throw new Error('Desktop backend unavailable'); setMessage(''); await api.StartRescan(); setScan(current => ({ ...current, running: true })); operation.current.scan = true; } catch (error) { setMessage(`Could not rescan folders: ${String(error)}`); } };
  const removeRoot = async (path: string) => { try { const api = backend(); if (!api) throw new Error('Desktop backend unavailable'); await api.RemoveRoot(path); await refreshLibrary(); if (filters.folder === path) update('folder', ''); } catch (error) { setMessage(`Could not remove folder: ${String(error)}`); } };
  const analyze = async () => { try { const api = backend(); if (!api) throw new Error('Desktop backend unavailable'); setMessage(''); await api.StartLearnedAnalysis(); setLearned({ ...emptyLearned, state: 'running', message: 'Starting analysis…' }); operation.current.learned = true; } catch (error) { setMessage(`Could not start learned analysis: ${String(error)}`); } };
  const cancelAnalysis = async () => {
    try { const api = backend(); if (!api) throw new Error('Desktop backend unavailable'); setMessage(''); await api.CancelAnalysis(); setLearned(current => ({ ...current, state: 'cancelling', message: 'Stopping analysis…', errors: [] })); }
    catch (error) { setMessage(`Could not stop analysis: ${String(error)}`); }
  };
  const findRecording = async () => {
    const api = backend(); if (!api) { setMessage('Matching requires the desktop app.'); return; }
    try { const path = await api.ChooseAudio(); if (!path) return; setMatching(true); setMatches(null); setMessage(''); setMatches((await api.MatchAudio(path)) ?? []); } catch (error) { setMessage(`Could not match recording: ${String(error)}`); } finally { setMatching(false); }
  };
  const findSimilar = async () => {
    const api = backend(); if (!api || !selected) return;
    try { setSimilarBusy(true); setMessage(''); const results = await api.FindSimilar(selected.id, 50); setSimilar(results ?? []); setSimilarTo(selected.name); } catch (error) { setMessage(`Could not find similar sounds: ${String(error)}`); } finally { setSimilarBusy(false); }
  };
  const toggleAudio = async () => {
    if (!selected || !audio.current) return;
    if (!audio.current.paused) { audio.current.pause(); return; }
    const request = ++audioRequest.current;
    try {
      const api = backend(); if (!api) throw new Error('Audio playback requires the desktop app.');
      setLoadingAudio(true);
      if (loadedAudioId.current !== selected.id) {
        const source = await api.ReadAudio(selected.id);
        if (audioRequest.current !== request || currentSelection.current !== selected.id || !audio.current) return;
        audio.current.src = source; loadedAudioId.current = selected.id;
      }
      if (audioRequest.current === request && audio.current) await audio.current.play();
    } catch (error) { if (audioRequest.current === request) setMessage(`Could not play sample: ${String(error)}`); }
    finally { if (audioRequest.current === request) setLoadingAudio(false); }
  };
  return <main className="app">
    <header className="header"><div className="brand"><span className="brand-mark">✳</span><span>SAMPLE<span className="brand-light">SPACE</span></span></div><div className="header-center">YOUR SOUND LIBRARY, MAPPED</div><button className="primary" onClick={importFolder} disabled={busy}>+ Add sample folder</button></header>
    <div className="workspace">
      <aside className="sidebar"><div className="section-heading"><span>LIBRARY</span><span className="small-count">{library.roots.length} FOLDERS</span></div><div className="library-summary">{library.samples.length.toLocaleString()} sounds <button className="text-button" onClick={rescan} disabled={busy || !library.roots.length}>Rescan all</button></div>
        {library.roots.map(root => <div className="library-row" key={root}><span className="folder-icon">▧</span><div><strong title={root}>{root.split('/').filter(Boolean).pop() || root}</strong><small title={root}>{root}</small></div><button className="remove-root" disabled={busy} aria-label={`Remove ${root} from library`} title="Remove from library; files are not deleted" onClick={() => void removeRoot(root)}>×</button></div>)}
        {scan.running && <div className="job" role="status"><strong>Scanning {scan.scanned} / {scan.total || '…'}</strong><progress max={scan.total || 1} value={scan.total ? scan.scanned : undefined}/><small title={scan.current}>{scan.current}</small></div>}
        {scan.error && <p className="field-error" role="alert">{scan.error}</p>}
        <div className="rule"/><div className="section-heading"><span>REFINE</span><button className="text-button" onClick={() => { setFilters(initialFilters); setPage(100); }}>Reset</button></div>
        <label className="search"><span>⌕</span><input value={filters.text} onChange={e => update('text', e.target.value)} placeholder="Search name or path" aria-label="Search name or path" /></label>
        <label className="filter-select">Folder<select value={filters.folder} onChange={e => update('folder', e.target.value)}><option value="">All folders</option>{library.roots.map(root => <option key={root} value={root}>{root.split('/').filter(Boolean).pop()}</option>)}</select></label>
        <label className="filter-select">Format<select value={filters.format} onChange={e => update('format', e.target.value)}><option value="">All formats</option>{Array.from(new Set(library.samples.map(s => s.name.split('.').pop()?.toLowerCase()).filter((s): s is string => !!s))).sort().map(format => <option key={format} value={format}>{format.toUpperCase()}</option>)}</select></label>
        <label className="filter-select">Channels<select value={filters.channels} onChange={e => update('channels', e.target.value)}><option value="">Any</option><option value="mono">Mono</option><option value="multi">Multiple channels</option></select></label>
        <Bounds label="Duration" unit="seconds" minValue={filters.minDuration} maxValue={filters.maxDuration} onMin={v => update('minDuration', v)} onMax={v => update('maxDuration', v)}/>
        <Bounds label="Brightness" unit="%" max={100} minValue={filters.minBrightness} maxValue={filters.maxBrightness} onMin={v => update('minBrightness', v)} onMax={v => update('maxBrightness', v)}/>
        <Bounds label="RMS level" unit="%" max={100} minValue={filters.minLevel} maxValue={filters.maxLevel} onMin={v => update('minLevel', v)} onMax={v => update('maxLevel', v)}/>
        <Bounds label="Sample rate" unit="Hz" minValue={filters.minRate} maxValue={filters.maxRate} onMin={v => update('minRate', v)} onMax={v => update('maxRate', v)}/>
        <div className="rule"/><div className="section-heading"><span>SOUND ANALYSIS</span></div><button className="match-button" onClick={analyze} disabled={busy || library.samples.length < 3}>{analysisRunning ? 'Analyzing sound…' : 'Retry / rebuild sound map'}</button><p className="match-help">Learned sound analysis runs locally after scanning. Use this to retry or rebuild the map. At least three sounds are needed for a map.</p>
        {learned.state !== 'idle' && <div className="job" role="status"><strong>{learned.message || learned.state}</strong>{learned.total > 0 && <><progress max={learned.total} value={learned.completed}/><small>{learned.completed} / {learned.total}</small></>}{(learned.errors ?? []).slice(0, 3).map(error => <small className="field-error" key={error}>{error}</small>)}{analysisRunning && <button className="cancel-button" onClick={cancelAnalysis} disabled={learned.state === 'cancelling'}>{learned.state === 'cancelling' ? 'Stopping…' : 'Cancel analysis'}</button>}</div>}
        <div className="rule"/><div className="section-heading"><span>RECOGNIZE</span></div><button className="match-button" onClick={findRecording} disabled={matching || busy || library.samples.length === 0}>{matching ? 'Matching…' : '⌁ Match a recording'}</button><p className="match-help">Find candidates in your library from an audio excerpt. Votes are not confidence scores; listen to verify.</p>{matches !== null && <div className="matches">{matches.length === 0 ? <p>No candidates found.</p> : <><p>Candidates — listen to verify</p>{matches.map(match => <button key={`${match.sampleId}-${match.offsetSeconds}`} onClick={() => { const sample = library.samples.find(item => item.id === match.sampleId); if (sample) select(sample); }}><strong>{match.name}</strong><small>{match.votes} votes · {match.offsetSeconds.toFixed(1)}s offset</small></button>)}</>}</div>}
      </aside>
      <section className="main-panel"><div className="page-head"><div><div className="eyebrow">EXPLORE YOUR LIBRARY <span> / </span> SOUND MAP</div><h1>Find your sound<span>.</span></h1><p>Discover connections across your sample collection.</p></div><div className="color-control"><label htmlFor="color">COLOR BY</label><select id="color" value={colorMode} onChange={e => setColorMode(e.target.value as ColorMode)}><option value="brightness">Brightness</option><option value="duration">Duration</option><option value="level">Level</option><option value="crossings">Zero crossings</option></select></div></div>
        <Map samples={visible} selected={selectedId} onSelect={select} color={colorFor}/>
        <div className="map-caption"><div><span className="legend-gradient"/><span>LOWER {colorMode.toUpperCase()}</span><span>HIGHER {colorMode.toUpperCase()}</span></div><span>{library.projection || 'MEASURED DESCRIPTORS'}</span></div>
        <div className="results-head"><div><strong>Sounds in view</strong><span>{visible.length.toLocaleString()} samples</span></div><span>SELECT A SOUND TO INSPECT</span></div>
        <div className="results">{visible.slice(0, page).map(sample => <button key={sample.id} className={`sample-row ${selectedId === sample.id ? 'active' : ''}`} onClick={() => select(sample)}><span className="sample-dot" style={{background: colorFor(sample)}}/><span className="sample-name" title={sample.path}>{sample.name}</span><span>{durationText(sample.duration)}</span><span>{Math.round(sample.sampleRate / 1000)} kHz</span><span>↗</span></button>)}{visible.length > page && <button className="show-more" onClick={() => setPage(current => current + 100)}>Show more · {visible.length - page} remaining</button>}{visible.length === 0 && <div className="no-results">{library.samples.length ? 'No sounds match these filters.' : 'Add a folder to see your sounds.'}</div>}</div>
      </section>
      <aside className="inspector"><div className="section-heading"><span>INSPECTOR</span><span>⌁</span></div>{selected ? <><div className="inspector-visual"><span>◌</span><i style={{background:colorFor(selected)}}/></div><div className="inspector-label">SELECTED SOUND</div><h2 title={selected.name}>{selected.name}</h2><p className="path" title={selected.path}>{selected.path}</p><button className="play-button" onClick={toggleAudio} disabled={loadingAudio}>{playing ? 'Ⅱ' : '▶'} <span>{loadingAudio ? 'Loading sample…' : playing ? 'Pause sample' : 'Play sample'}</span></button><button className="match-button" onClick={findSimilar} disabled={similarBusy || busy}>{similarBusy ? 'Finding similar…' : 'Find similar sounds'}</button><div className="rule"/><div className="section-heading">SOUND CHARACTER</div><dl className="details"><div><dt>Duration</dt><dd>{durationText(selected.duration)}</dd></div><div><dt>Brightness</dt><dd>{percent(selected.brightness)}</dd></div><div><dt>RMS level</dt><dd>{percent(selected.rms)}</dd></div><div><dt>Peak</dt><dd>{percent(selected.peak)}</dd></div><div><dt>Zero crossings</dt><dd>{percent(selected.zeroCrossingRate)}</dd></div><div><dt>Format</dt><dd>{selected.sampleRate.toLocaleString()} Hz · {selected.channels === 1 ? 'mono' : `${selected.channels} channels`}</dd></div></dl></> : <div className="inspector-empty"><div>◌</div><strong>Listen a little closer</strong><p>Select a point or sound to see its character and audition it.</p></div>}
        {similar !== null && <div className="similar"><div className="section-heading">SIMILAR TO {similarTo}</div>{similar.length === 0 ? <p>No similar sounds found.</p> : similar.map(item => <button key={item.sampleId} onClick={() => { const sample = library.samples.find(s => s.id === item.sampleId); if (sample) select(sample); }}><span>{item.name}</span><small>{(item.score * 100).toFixed(0)}% similarity</small></button>)}</div>}
        <div className="about-map"><strong>ABOUT THIS MAP</strong><p>This map is an approximate projection; axes are not named sound qualities. Learned similarity compares full sound embeddings. Recording matching is separate and can return false candidates.</p></div>
      </aside>
    </div>
    <audio ref={audio} onPlay={() => setPlaying(true)} onEnded={() => setPlaying(false)} onPause={() => setPlaying(false)} />
    {(message || library.errors.length > 0) && <div className="notice" role="status"><span>{message || `${library.errors.length} file(s) could not be analyzed: ${library.errors.slice(0, 2).join('; ')}`}</span><button aria-label="Dismiss notice" onClick={() => { setMessage(''); setLibrary(current => ({...current, errors: []})); }}>×</button></div>}
  </main>;
}
